import type { ChromeProfile, NativeResponse, RouterConfig, RuleSnapshot } from "./types";

export function isChromeProfile(value: unknown): value is ChromeProfile {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.directory === "string" && typeof candidate.displayName === "string";
}

export function parseProfiles(value: unknown): ChromeProfile[] {
  return Array.isArray(value) ? value.filter(isChromeProfile) : [];
}

export function isRuleSnapshot(value: unknown): value is RuleSnapshot {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.schemaVersion === 1 &&
    typeof candidate.revision === "number" &&
    typeof candidate.enabled === "boolean" &&
    Array.isArray(candidate.rules) &&
    (candidate.profileRouting === undefined || (
      candidate.profileRouting !== null && typeof candidate.profileRouting === "object" &&
      !Array.isArray(candidate.profileRouting) && Object.values(candidate.profileRouting).every((value) => typeof value === "boolean")
    ))
  );
}

export function isRouterConfig(value: unknown): value is RouterConfig {
  return isRuleSnapshot(value) &&
    "defaultAction" in value &&
    value.defaultAction === "chrome-normal";
}

export function isNativeResponse(value: unknown): value is NativeResponse {
  if (!value || typeof value !== "object") return false;
  return typeof (value as Record<string, unknown>).ok === "boolean";
}
