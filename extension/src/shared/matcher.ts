import type { ChromeProfile, RouteRule, RuleSnapshot } from "./types";

export function isSupportedWebURL(value: string | URL): boolean {
  try {
    const url = typeof value === "string" ? new URL(value) : value;
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizedURLString(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return isSupportedWebURL(url) ? url.href : null;
  } catch {
    return null;
  }
}

// The toolbar hands the active tab's URL to the Rules page under this session-storage key.
export const RULE_SUGGESTION_KEY = "ruleSuggestion";

export interface RuleSuggestion {
  url: string;
  domain: string;
  fullURL: string;
}

export function suggestionForURL(value: string | undefined): RuleSuggestion | null {
  try {
    const url = new URL(value ?? "");
    if (!isSupportedWebURL(url) || !url.hostname) return null;
    return { url: url.href, domain: url.host.replace(/^www\./i, ""), fullURL: url.origin + url.pathname };
  } catch {
    return null;
  }
}

export function matchesRule(rule: RouteRule, url: URL): boolean {
  if (!rule.enabled || !isSupportedWebURL(url)) return false;
  const pattern = rule.pattern.trim();
  if (!pattern) return false;

  if (rule.matchType === "contains") {
    return url.href.toLowerCase().includes(pattern.toLowerCase());
  }

  const normalizedPattern = normalizedURLString(pattern);
  return normalizedPattern !== null && normalizedPattern === url.href;
}

export function findMatchingRule(urlValue: string | URL, snapshot: RuleSnapshot | null, profiles?: ChromeProfile[]): RouteRule | null {
  if (!snapshot?.enabled) return null;
  try {
    const url = typeof urlValue === "string" ? new URL(urlValue) : urlValue;
    if (!isSupportedWebURL(url)) return null;
    return snapshot.rules.find((rule) => (!profiles || profiles.some((profile) => profile.directory === rule.targetProfileDirectory)) && matchesRule(rule, url)) ?? null;
  } catch {
    return null;
  }
}
