import { describe, expect, test } from "bun:test";
import { isChromeProfile, isNativeResponse, isRouterConfig, isRuleSnapshot } from "../src/shared/protocol";

describe("native protocol validation", () => {
  test("validates profiles", () => {
    expect(isChromeProfile({ directory: "Default", displayName: "Personal" })).toBe(true);
    expect(isChromeProfile({ directory: "Default" })).toBe(false);
  });

  test("validates snapshots", () => {
    expect(isRuleSnapshot({ schemaVersion: 1, revision: 2, enabled: true, rules: [] })).toBe(true);
    expect(isRuleSnapshot({ schemaVersion: 2, revision: 2, enabled: true, rules: [] })).toBe(false);
  });

  test("validates responses", () => {
    expect(isNativeResponse({ ok: true })).toBe(true);
    expect(isNativeResponse({ error: "missing ok" })).toBe(false);
  });

  test("validates editable router configurations", () => {
    expect(isRouterConfig({
      schemaVersion: 1,
      revision: 1,
      enabled: true,
      rules: [],
      defaultAction: "chrome-normal",
    })).toBe(true);
    expect(isRouterConfig({ schemaVersion: 1, revision: 1, enabled: true, rules: [] })).toBe(false);
  });
});
