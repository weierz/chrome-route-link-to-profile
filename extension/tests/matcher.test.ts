import { describe, expect, test } from "bun:test";
import { findMatchingRule, matchesRule, normalizedURLString } from "../src/shared/matcher";
import type { RouteRule, RuleSnapshot } from "../src/shared/types";

interface MatchingFixture {
  rules: RouteRule[];
  cases: Array<{ url: string; expectedRuleId: string | null }>;
}

const fixture = (await Bun.file(new URL("../../fixtures/matching.json", import.meta.url)).json()) as MatchingFixture;
const snapshot: RuleSnapshot = {
  schemaVersion: 1,
  revision: 1,
  enabled: true,
  rules: fixture.rules,
};

describe("route matcher", () => {
  for (const testCase of fixture.cases) {
    test(`matches ${testCase.url}`, () => {
      expect(findMatchingRule(testCase.url, snapshot)?.id ?? null).toBe(testCase.expectedRuleId);
    });
  }

  test("normalizes exact URLs", () => {
    expect(normalizedURLString(" https://EXAMPLE.com ")).toBe("https://example.com/");
    expect(
      matchesRule(
        {
          id: "rule",
          name: "Exact",
          enabled: true,
          matchType: "equals",
          pattern: "https://EXAMPLE.com",
          targetProfileDirectory: "Default",
        },
        new URL("https://example.com/"),
      ),
    ).toBe(true);
  });

  test("honors the global enabled state", () => {
    expect(findMatchingRule("https://docs.google.com/document/1", { ...snapshot, enabled: false })).toBeNull();
  });
});


test("missing destinations are skipped without masking a later available match", () => {
  const missing = { id: "missing", name: "", enabled: true, matchType: "contains" as const, pattern: "example.com", targetProfileDirectory: "Deleted" };
  const valid = { ...missing, id: "valid", pattern: "example", targetProfileDirectory: "Default" };
  const config = { schemaVersion: 1, revision: 1, enabled: true, rules: [missing, valid] };
  expect(findMatchingRule("https://example.com/", config, [{ directory: "Default", displayName: "Personal" }])?.id).toBe("valid");
  expect(findMatchingRule("https://example.com/", { ...config, rules: [missing] }, [])).toBeNull();
});
