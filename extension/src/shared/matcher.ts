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

export function hasTargetURL(rule: RouteRule): boolean {
  return typeof rule.targetURL === "string" && rule.targetURL !== "";
}

/** A rule that only converts the URL, leaving it in the profile it was opened in. */
const regexCache = new Map<string, RegExp | null>();

/** The case-insensitive regex for a pattern, or null when it isn't valid. */
export function compiledRegex(pattern: string): RegExp | null {
  if (!regexCache.has(pattern)) {
    let regex: RegExp | null = null;
    try { regex = new RegExp(pattern, "i"); } catch { /* Invalid patterns match nothing. */ }
    regexCache.set(pattern, regex);
  }
  return regexCache.get(pattern)!;
}

export function isRedirectRule(rule: RouteRule): boolean {
  return rule.targetProfileDirectory === "" && hasTargetURL(rule);
}

/** A redirect whose destination matches its own pattern would redirect forever. */
export function redirectLoops(rule: RouteRule, targetURL = rule.targetURL ?? ""): boolean {
  try {
    return matchesRule({ ...rule, enabled: true }, new URL(targetURL));
  } catch {
    return false;
  }
}

/** Redirect-only rules need no profile; routing rules need their destination to exist. */
export function hasAvailableTarget(rule: RouteRule, profiles?: ChromeProfile[]): boolean {
  return isRedirectRule(rule) || !profiles || profiles.some((profile) => profile.directory === rule.targetProfileDirectory);
}

export function matchesRule(rule: RouteRule, url: URL): boolean {
  if (!rule.enabled || !isSupportedWebURL(url)) return false;
  const pattern = rule.pattern.trim();
  if (!pattern) return false;

  if (rule.matchType === "contains") {
    return url.href.toLowerCase().includes(pattern.toLowerCase());
  }
  if (rule.matchType === "regex") {
    const regex = compiledRegex(pattern);
    return regex !== null && regex.test(url.href);
  }
  if (rule.matchType === "startsWith") {
    // A pattern without a scheme matches from the host, so it covers both HTTP and HTTPS.
    const href = url.href.toLowerCase();
    const prefix = pattern.toLowerCase();
    return (prefix.includes("://") ? href : href.slice(url.protocol.length + 2)).startsWith(prefix);
  }

  const normalizedPattern = normalizedURLString(pattern);
  return normalizedPattern !== null && normalizedPattern === url.href;
}

export function findMatchingRule(urlValue: string | URL, snapshot: RuleSnapshot | null, profiles?: ChromeProfile[]): RouteRule | null {
  if (!snapshot?.enabled) return null;
  try {
    const url = typeof urlValue === "string" ? new URL(urlValue) : urlValue;
    if (!isSupportedWebURL(url)) return null;
    return snapshot.rules.find((rule) => hasAvailableTarget(rule, profiles) && matchesRule(rule, url)) ?? null;
  } catch {
    return null;
  }
}
