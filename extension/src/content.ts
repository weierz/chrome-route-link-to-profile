import { dispositionForClick, isSameDocumentFragment, shouldPreserveNativeClick } from "./shared/link-routing";
import { findMatchingRule, isRedirectRule, isSupportedWebURL } from "./shared/matcher";
import { isProfileRoutingEnabled } from "./shared/profile-binding";
import { isRuleSnapshot, parseProfiles } from "./shared/protocol";
import type { ChromeProfile, RouteResponse, RuleSnapshot } from "./shared/types";

let cachedSnapshot: RuleSnapshot | null = null;
let profileBinding: string | null = null;
let profileRoutingEnabled = true;
let profiles: ChromeProfile[] = [];

async function refreshCache(): Promise<void> {
  try {
    const state = await chrome.storage.local.get(["ruleSnapshot", "profileBinding", "profileRoutingEnabled", "profiles"]);
    profiles = parseProfiles(state.profiles);
    profileRoutingEnabled = state.profileRoutingEnabled !== false;
    cachedSnapshot = isRuleSnapshot(state.ruleSnapshot) ? state.ruleSnapshot : null;
    profileBinding = typeof state.profileBinding === "string" ? state.profileBinding : null;
  } catch {
    cachedSnapshot = null;
    profileBinding = null;
  }
}

function anchorFromEvent(event: MouseEvent): HTMLAnchorElement | null {
  for (const node of event.composedPath()) {
    if (node instanceof HTMLAnchorElement) return node;
    if (node instanceof Element) {
      const anchor = node.closest("a[href]");
      if (anchor instanceof HTMLAnchorElement) return anchor;
    }
  }
  return null;
}

function localFallback(url: string, disposition: "current-tab" | "new-background-tab" | "new-foreground-tab"): void {
  if (disposition === "current-tab") {
    window.location.assign(url);
    return;
  }
  window.open(url, "_blank", "noopener");
}

async function requestRoute(
  url: string,
  targetProfileDirectory: string,
  disposition: "current-tab" | "new-background-tab" | "new-foreground-tab",
  clickedAt: number,
): Promise<void> {
  try {
    const response: RouteResponse = await chrome.runtime.sendMessage({
      type: "ROUTE_URL",
      url,
      targetProfileDirectory,
      disposition,
      clickedAt,
    });
    if (!response?.routed && !response?.fallbackOpened) localFallback(url, disposition);
  } catch {
    localFallback(url, disposition);
  }
}

function handleMouseEvent(event: MouseEvent): void {
  if (!isProfileRoutingEnabled(cachedSnapshot, profileBinding, profileRoutingEnabled) || !event.isTrusted || event.defaultPrevented) return;
  const anchor = anchorFromEvent(event);
  if (!anchor || anchor.hasAttribute("download")) return;

  const click = {
    button: event.button,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    target: anchor.target,
  };
  if (shouldPreserveNativeClick(click)) return;

  let targetURL: URL;
  try {
    targetURL = new URL(anchor.href, document.baseURI);
  } catch {
    return;
  }
  if (!isSupportedWebURL(targetURL) || isSameDocumentFragment(new URL(location.href), targetURL)) return;

  const rule = findMatchingRule(targetURL, cachedSnapshot, profiles);
  // Redirect rules are applied by the browser as the link navigates.
  if (!rule || isRedirectRule(rule) || !profileBinding || rule.targetProfileDirectory === profileBinding) return;

  event.preventDefault();
  event.stopImmediatePropagation();
  // Event timestamps count from the page's time origin, so this is when the click happened.
  const clickedAt = Math.round(performance.timeOrigin + event.timeStamp);
  void requestRoute(targetURL.href, rule.targetProfileDirectory, dispositionForClick(click), clickedAt);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.profiles) profiles = parseProfiles(changes.profiles.newValue);
  if (changes.profileRoutingEnabled) {
    profileRoutingEnabled = changes.profileRoutingEnabled.newValue !== false;
  }
  if (changes.ruleSnapshot) {
    cachedSnapshot = isRuleSnapshot(changes.ruleSnapshot.newValue) ? changes.ruleSnapshot.newValue : null;
  }
  if (changes.profileBinding) {
    profileBinding = typeof changes.profileBinding.newValue === "string"
      ? changes.profileBinding.newValue
      : null;
  }
});

document.addEventListener("click", handleMouseEvent, { capture: true });
document.addEventListener("auxclick", handleMouseEvent, { capture: true });
void refreshCache();
