import { compiledRegex, conversionLoop, hasAvailableTarget, hasTargetURL, isRedirectRule, isSupportedWebURL, normalizedURLString } from "./matcher";
import type { ChromeProfile, MatchType, RuleSnapshot } from "./types";

export interface NavigationRoutingRule {
  id: number;
  priority: number;
  action:
    | { type: "redirect"; redirect: { regexSubstitution: string } | { url: string } }
    | { type: "allow" };
  condition: {
    regexFilter: string;
    isUrlFilterCaseSensitive: boolean;
    resourceTypes: ["main_frame"];
    requestMethods: ["get"];
  };
}

const MAX_NAVIGATION_RULES = 5_000;

function escapedRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function regexForRule(matchType: MatchType, pattern: string): string | null {
  const trimmed = pattern.trim();
  if (!trimmed) return null;
  if (matchType === "contains") {
    return `^(https?://.*${escapedRegexLiteral(trimmed)}.*)$`;
  }
  if (matchType === "regex") {
    // Wrapped so the whole URL is captured for the route page; anchors in the pattern still hold.
    return compiledRegex(trimmed) ? `^(.*(?:${trimmed}).*)$` : null;
  }
  if (matchType === "startsWith") {
    return trimmed.includes("://")
      ? `^(${escapedRegexLiteral(trimmed)}.*)$`
      : `^(https?://${escapedRegexLiteral(trimmed)}.*)$`;
  }
  const normalized = normalizedURLString(trimmed);
  return normalized ? `^(${escapedRegexLiteral(normalized)})$` : null;
}

// Redirect-only rules apply in every profile; rules with a profile need this profile identified
// and routing on. A rule's URL conversion happens here when it stays in this profile, and in the
// native app when it opens in another.
export function buildNavigationRoutingRules(
  snapshot: RuleSnapshot | null,
  profileBinding: string | null,
  routePageURL: string,
  profiles?: ChromeProfile[],
  routeProfiles = true,
): NavigationRoutingRule[] {
  if (!snapshot?.enabled) return [];

  const rules: NavigationRoutingRule[] = [];
  for (const [index, rule] of snapshot.rules.entries()) {
    if (rules.length >= MAX_NAVIGATION_RULES) break;
    if (!rule.enabled || !hasAvailableTarget(rule, profiles)) continue;
    const convert = hasTargetURL(rule);
    // A conversion that leads back to itself, directly or through other rules, is never installed.
    if (convert && (!isSupportedWebURL(rule.targetURL!) || conversionLoop(snapshot.rules, rule, profiles))) continue;
    if (!isRedirectRule(rule) && (!profileBinding || !routeProfiles)) continue;
    const regexFilter = regexForRule(rule.matchType, rule.pattern);
    if (!regexFilter) continue;
    const stays = isRedirectRule(rule) || rule.targetProfileDirectory === profileBinding;
    rules.push({
      id: index + 1,
      priority: snapshot.rules.length - index,
      action: stays
        ? convert ? { type: "redirect", redirect: { url: new URL(rule.targetURL!).href } } : { type: "allow" }
        : { type: "redirect", redirect: { regexSubstitution: `${routePageURL}?url=\\1` } },
      condition: {
        regexFilter,
        isUrlFilterCaseSensitive: rule.matchType === "equals",
        resourceTypes: ["main_frame"],
        requestMethods: ["get"],
      },
    });
  }
  return rules;
}

export function originalURLFromRoutePage(locationHref: string, routePageURL: string): string | null {
  const prefix = `${routePageURL}?url=`;
  if (!locationHref.startsWith(prefix)) return null;
  const rawValue = locationHref.slice(prefix.length);
  if (isSupportedWebURL(rawValue)) return new URL(rawValue).href;
  try {
    const decoded = decodeURIComponent(rawValue);
    return isSupportedWebURL(decoded) ? new URL(decoded).href : null;
  } catch {
    return null;
  }
}
