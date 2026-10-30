import { describe, expect, test } from "bun:test";
import {
  buildNavigationRoutingRules,
  originalURLFromRoutePage,
} from "../src/shared/navigation-routing";
import type { RuleSnapshot } from "../src/shared/types";

const routePageURL = "chrome-extension://extension-id/route.html";
const snapshot: RuleSnapshot = {
  schemaVersion: 1,
  revision: 1,
  enabled: true,
  rules: [
    {
      id: "specific",
      name: "Specific",
      enabled: true,
      matchType: "equals",
      pattern: "https://example.com/report",
      targetProfileDirectory: "Profile 2",
    },
    {
      id: "broad",
      name: "Broad",
      enabled: true,
      matchType: "contains",
      pattern: "example.com",
      targetProfileDirectory: "Profile 2",
    },
    {
      id: "same-profile",
      name: "Same profile",
      enabled: true,
      matchType: "contains",
      pattern: "internal.example",
      targetProfileDirectory: "Default",
    },
  ],
};

describe("top-level navigation routing", () => {
  test("builds ordered redirect and same-profile allow rules", () => {
    const rules = buildNavigationRoutingRules(snapshot, "Default", routePageURL);
    expect(rules).toHaveLength(3);
    expect(rules[0].priority).toBeGreaterThan(rules[1].priority);
    expect(rules.every((rule) => rule.condition.resourceTypes[0] === "main_frame")).toBe(true);
    expect(rules.every((rule) => rule.condition.requestMethods[0] === "get")).toBe(true);
    expect(rules[2].action.type).toBe("allow");
  });

  test("a first same-profile match suppresses later redirects", () => {
    const firstMatchSnapshot: RuleSnapshot = {
      ...snapshot,
      rules: [
        { ...snapshot.rules[1], id: "stay", targetProfileDirectory: "Default" },
        { ...snapshot.rules[1], id: "leave", targetProfileDirectory: "Profile 2" },
      ],
    };
    const rules = buildNavigationRoutingRules(firstMatchSnapshot, "Default", routePageURL);
    expect(rules[0].action.type).toBe("allow");
    expect(rules[0].priority).toBeGreaterThan(rules[1].priority);
  });

  test("mirrors exact and case-insensitive contains matching", () => {
    const rules = buildNavigationRoutingRules(snapshot, "Default", routePageURL);
    expect(new RegExp(rules[0].condition.regexFilter, "i").test("https://example.com/report")).toBe(true);
    expect(new RegExp(rules[0].condition.regexFilter, "i").test("https://example.com/report/extra")).toBe(false);
    expect(new RegExp(rules[1].condition.regexFilter, "i").test("https://EXAMPLE.COM/other")).toBe(true);
    expect(rules[0].condition.isUrlFilterCaseSensitive).toBe(true);
    expect(rules[1].condition.isUrlFilterCaseSensitive).toBe(false);
  });

  test("starts-with patterns match from the host unless they include a scheme", () => {
    const prefixSnapshot: RuleSnapshot = {
      ...snapshot,
      rules: [
        { ...snapshot.rules[1], matchType: "startsWith", pattern: "github.com/acme" },
        { ...snapshot.rules[1], matchType: "startsWith", pattern: "https://docs.example/a" },
      ],
    };
    const [hostRule, schemeRule] = buildNavigationRoutingRules(prefixSnapshot, "Default", routePageURL);
    const host = new RegExp(hostRule.condition.regexFilter, "i");
    expect(host.test("http://GITHUB.com/acme/app")).toBe(true);
    expect(host.test("https://github.com/other/acme")).toBe(false);
    expect(host.test("https://www.github.com/acme")).toBe(false);
    const scheme = new RegExp(schemeRule.condition.regexFilter, "i");
    expect(scheme.test("https://docs.example/a/b")).toBe(true);
    expect(scheme.test("http://docs.example/a/b")).toBe(false);
    expect(hostRule.condition.isUrlFilterCaseSensitive).toBe(false);
  });

  test("regex patterns keep their anchors and capture the whole URL", () => {
    const regexSnapshot: RuleSnapshot = {
      ...snapshot,
      rules: [
        { ...snapshot.rules[1], matchType: "regex", pattern: "^https://tracker\\.example/issues/\\d+$" },
        { ...snapshot.rules[1], matchType: "regex", pattern: "(" },
      ],
    };
    const rules = buildNavigationRoutingRules(regexSnapshot, "Default", routePageURL);
    expect(rules).toHaveLength(1);
    const regex = new RegExp(rules[0].condition.regexFilter, "i");
    expect("https://TRACKER.example/issues/42".replace(regex, "$1")).toBe("https://TRACKER.example/issues/42");
    expect(regex.test("https://tracker.example/issues/new")).toBe(false);
    expect(regex.test("https://evil.example/?https://tracker.example/issues/1")).toBe(false);
  });

  test("escapes regex characters in literal patterns", () => {
    const literalSnapshot: RuleSnapshot = {
      ...snapshot,
      rules: [{ ...snapshot.rules[1], pattern: "example.com/a+b?c" }],
    };
    const [rule] = buildNavigationRoutingRules(literalSnapshot, "Default", routePageURL);
    expect(new RegExp(rule.condition.regexFilter, "i").test("https://example.com/a+b?c=1")).toBe(true);
    expect(new RegExp(rule.condition.regexFilter, "i").test("https://example.com/abbbc=1")).toBe(false);
  });

  test("disables interception when routing or binding is unavailable", () => {
    expect(buildNavigationRoutingRules({ ...snapshot, enabled: false }, "Default", routePageURL)).toEqual([]);
    expect(buildNavigationRoutingRules(snapshot, null, routePageURL)).toEqual([]);
  });

  test("recovers the complete original URL from the handoff page", () => {
    const original = "https://example.com/path?first=1&second=2";
    expect(originalURLFromRoutePage(`${routePageURL}?url=${original}`, routePageURL)).toBe(original);
    expect(originalURLFromRoutePage(`${routePageURL}?url=not-a-url`, routePageURL)).toBeNull();
  });
});

describe("URL redirect rules", () => {
  const redirectSnapshot: RuleSnapshot = {
    ...snapshot,
    rules: [
      { id: "deepseek", name: "", enabled: true, matchType: "equals", pattern: "https://www.deepseek.com/", targetProfileDirectory: "", targetURL: "https://chat.deepseek.com/" },
      { id: "loop", name: "", enabled: true, matchType: "contains", pattern: "loop.example", targetProfileDirectory: "", targetURL: "https://loop.example/next" },
      snapshot.rules[1],
    ],
  };

  test("redirect to their URL and skip ones that would redirect to themselves", () => {
    const rules = buildNavigationRoutingRules(redirectSnapshot, "Default", routePageURL, [{ directory: "Default", displayName: "Me" }, { directory: "Profile 2", displayName: "Work" }]);
    expect(rules).toHaveLength(2);
    expect(rules[0].action).toEqual({ type: "redirect", redirect: { url: "https://chat.deepseek.com/" } });
    expect(rules[0].priority).toBeGreaterThan(rules[1].priority);
  });

  test("convert in place when the rule's profile is this one, and route the original URL otherwise", () => {
    const converting: RuleSnapshot = {
      ...snapshot,
      rules: [
        { id: "here", name: "", enabled: true, matchType: "contains", pattern: "here.example", targetProfileDirectory: "Default", targetURL: "https://new.example/" },
        { id: "there", name: "", enabled: true, matchType: "contains", pattern: "there.example", targetProfileDirectory: "Profile 2", targetURL: "https://new.example/" },
      ],
    };
    const [here, there] = buildNavigationRoutingRules(converting, "Default", routePageURL);
    expect(here.action).toEqual({ type: "redirect", redirect: { url: "https://new.example/" } });
    expect(there.action).toEqual({ type: "redirect", redirect: { regexSubstitution: `${routePageURL}?url=\\1` } });
    expect(buildNavigationRoutingRules(converting, "Default", routePageURL, undefined, false)).toEqual([]);
  });

  test("skip conversions that loop through other rules", () => {
    const looping: RuleSnapshot = {
      ...snapshot,
      rules: [
        { id: "x", name: "", enabled: true, matchType: "contains", pattern: "x.com", targetProfileDirectory: "Default", targetURL: "https://twitter.com/" },
        { id: "twitter", name: "", enabled: true, matchType: "startsWith", pattern: "twitter.com/", targetProfileDirectory: "Default", targetURL: "https://x.com/" },
        { id: "ok", name: "", enabled: true, matchType: "contains", pattern: "old.example", targetProfileDirectory: "Default", targetURL: "https://new.example/" },
      ],
    };
    expect(buildNavigationRoutingRules(looping, "Default", routePageURL).map((rule) => rule.id)).toEqual([3]);
  });

  test("apply without an identified profile or with profile routing off", () => {
    expect(buildNavigationRoutingRules(redirectSnapshot, null, routePageURL).map((rule) => rule.id)).toEqual([1]);
    expect(buildNavigationRoutingRules(redirectSnapshot, "Default", routePageURL, undefined, false).map((rule) => rule.id)).toEqual([1]);
    expect(buildNavigationRoutingRules({ ...redirectSnapshot, enabled: false }, "Default", routePageURL)).toEqual([]);
  });
});
