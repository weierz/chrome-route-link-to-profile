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

const regexCache = new Map<string, RegExp | null>();

/** The case-insensitive regex for a pattern, or null when it isn't valid. */
export function compiledRegex(pattern: string): RegExp | null {
  let regex = regexCache.get(pattern);
  if (regex === undefined) {
    regex = null;
    try { regex = new RegExp(pattern, "i"); } catch { /* Invalid patterns match nothing. */ }
    regexCache.set(pattern, regex);
  }
  return regex;
}

/** A rule that only converts the URL, leaving it in the profile it was opened in. */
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

/**
 * Follows `start`'s converted URL through `rules` the way navigation does (the first matching
 * rule wins, and its conversion is matched again) and returns the rules that would keep
 * converting each other, or null when the conversions settle. `start` must be in `rules`.
 */
export function conversionLoop(rules: RouteRule[], start: RouteRule, profiles?: ChromeProfile[]): RouteRule[] | null {
  if (redirectLoops(start)) return [start, start];
  const chain = [start];
  let href = start.targetURL ?? "";
  for (;;) {
    let url: URL;
    try { url = new URL(href); } catch { return null; }
    const next = rules.find((rule) => hasAvailableTarget(rule, profiles) && matchesRule(rule, url));
    if (!next || !hasTargetURL(next)) return null;
    const seen = chain.indexOf(next);
    if (seen >= 0) return [...chain.slice(seen), next];
    chain.push(next);
    href = next.targetURL!;
  }
}

/** The first redirect loop among the enabled converting rules, if any. */
export function firstConversionLoop(rules: RouteRule[], profiles?: ChromeProfile[]): RouteRule[] | null {
  for (const rule of rules) {
    if (!rule.enabled || !hasTargetURL(rule) || !hasAvailableTarget(rule, profiles)) continue;
    const loop = conversionLoop(rules, rule, profiles);
    if (loop) return loop;
  }
  return null;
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

  const normalizedPattern = normalizedPatternURL(pattern);
  return normalizedPattern !== null && normalizedPattern === url.href;
}

const normalizedPatternCache = new Map<string, string | null>();

// Equals patterns are parsed once rather than on every URL they are matched against.
function normalizedPatternURL(pattern: string): string | null {
  let normalized = normalizedPatternCache.get(pattern);
  if (normalized === undefined) {
    normalized = normalizedURLString(pattern);
    normalizedPatternCache.set(pattern, normalized);
  }
  return normalized;
}

// The full URLs a starts-with pattern can begin; one without a scheme covers both.
function prefixForms(pattern: string): string[] {
  const prefix = pattern.trim().toLowerCase();
  return prefix.includes("://") ? [prefix] : [`http://${prefix}`, `https://${prefix}`];
}

/**
 * Whether `earlier` matches every URL `later` can match, so `later` never applies. Only
 * provable cases count; regex rules are never reported either way.
 */
export function shadows(earlier: RouteRule, later: RouteRule): boolean {
  const pattern = later.pattern.trim();
  const earlierPattern = earlier.pattern.trim().toLowerCase();
  if (!pattern || !earlierPattern || earlier.matchType === "regex") return false;
  switch (later.matchType) {
    case "equals": {
      const url = normalizedURLString(pattern);
      return url !== null && matchesRule({ ...earlier, enabled: true }, new URL(url));
    }
    case "startsWith": {
      const forms = prefixForms(pattern);
      if (earlier.matchType === "contains") return forms.every((form) => form.includes(earlierPattern));
      if (earlier.matchType === "startsWith") {
        return forms.every((form) => prefixForms(earlierPattern).some((prefix) => form.startsWith(prefix)));
      }
      return false;
    }
    case "contains":
      return earlier.matchType === "contains" && pattern.toLowerCase().includes(earlierPattern);
    default:
      return false;
  }
}

/** The earlier enabled rule that always matches first, so `rules[index]` never applies. */
export function shadowingRule(rules: RouteRule[], index: number, profiles?: ChromeProfile[]): RouteRule | null {
  return rules.slice(0, index).find((rule) => rule.enabled && hasAvailableTarget(rule, profiles) && shadows(rule, rules[index])) ?? null;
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
