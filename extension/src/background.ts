import { findMatchingRule, isSupportedWebURL } from "./shared/matcher";
import { isChromeProfile, isNativeResponse, isRuleSnapshot } from "./shared/protocol";
import type {
  ChromeProfile,
  ExtensionStatus,
  LinkDisposition,
  NativeRequest,
  NativeResponse,
  RouteResponse,
  RuleSnapshot,
  RuntimeMessage,
} from "./shared/types";

const NATIVE_HOST = "dev.profiletrafficcontrol.nativehost";
const REFRESH_ALARM = "profile-traffic-control-refresh";
const STORAGE_KEYS = {
  profileBinding: "profileBinding",
  profiles: "profiles",
  ruleSnapshot: "ruleSnapshot",
  connected: "connected",
  lastError: "lastError",
  lastSyncAt: "lastSyncAt",
} as const;

async function sendNative(request: NativeRequest): Promise<NativeResponse> {
  const value: unknown = await chrome.runtime.sendNativeMessage(NATIVE_HOST, request);
  if (!isNativeResponse(value)) throw new Error("The macOS app returned an invalid response.");
  if (!value.ok) throw new Error(value.error || "The macOS app rejected the request.");
  return value;
}

async function updateActionStatus(): Promise<void> {
  const state = await chrome.storage.local.get([
    STORAGE_KEYS.connected,
    STORAGE_KEYS.profileBinding,
  ]);
  const ready = state.connected === true && typeof state.profileBinding === "string";
  await chrome.action.setBadgeBackgroundColor({ color: ready ? "#2563EB" : "#D97706" });
  await chrome.action.setBadgeText({ text: ready ? "" : "!" });
}

async function refreshNativeData(): Promise<ExtensionStatus> {
  try {
    const [health, profilesResponse, snapshotResponse] = await Promise.all([
      sendNative({ operation: "health" }),
      sendNative({ operation: "listProfiles" }),
      sendNative({ operation: "getRuleSnapshot" }),
    ]);
    const profiles = Array.isArray(profilesResponse.profiles)
      ? profilesResponse.profiles.filter(isChromeProfile)
      : [];
    const snapshot = isRuleSnapshot(snapshotResponse.snapshot) ? snapshotResponse.snapshot : null;
    if (!snapshot) throw new Error("The app did not provide a valid rule snapshot.");
    const lastSyncAt = Date.now();
    await chrome.storage.local.set({
      [STORAGE_KEYS.connected]: health.ok,
      [STORAGE_KEYS.profiles]: profiles,
      [STORAGE_KEYS.ruleSnapshot]: snapshot,
      [STORAGE_KEYS.lastError]: null,
      [STORAGE_KEYS.lastSyncAt]: lastSyncAt,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not connect to the macOS app.";
    await chrome.storage.local.set({
      [STORAGE_KEYS.connected]: false,
      [STORAGE_KEYS.lastError]: message,
    });
  }
  await updateActionStatus();
  return getStatus();
}

async function getStatus(): Promise<ExtensionStatus> {
  const state = await chrome.storage.local.get([
    STORAGE_KEYS.connected,
    STORAGE_KEYS.lastError,
    STORAGE_KEYS.lastSyncAt,
    STORAGE_KEYS.profileBinding,
    STORAGE_KEYS.profiles,
    STORAGE_KEYS.ruleSnapshot,
  ]);
  return {
    connected: state.connected === true,
    lastError: typeof state.lastError === "string" ? state.lastError : null,
    lastSyncAt: typeof state.lastSyncAt === "number" ? state.lastSyncAt : null,
    profileBinding: typeof state.profileBinding === "string" ? state.profileBinding : null,
    profiles: Array.isArray(state.profiles) ? state.profiles.filter(isChromeProfile) : [],
    snapshot: isRuleSnapshot(state.ruleSnapshot) ? state.ruleSnapshot : null,
    extensionId: chrome.runtime.id,
  };
}

async function setProfileBinding(profileDirectory: string): Promise<ExtensionStatus> {
  const response = await sendNative({ operation: "listProfiles" });
  const profiles = Array.isArray(response.profiles) ? response.profiles.filter(isChromeProfile) : [];
  if (!profiles.some((profile) => profile.directory === profileDirectory)) {
    throw new Error("That Chrome profile no longer exists.");
  }
  await chrome.storage.local.set({
    [STORAGE_KEYS.profileBinding]: profileDirectory,
    [STORAGE_KEYS.profiles]: profiles,
  });
  await updateActionStatus();
  return getStatus();
}

async function openFallback(
  tabId: number,
  windowId: number | undefined,
  url: string,
  disposition: LinkDisposition,
): Promise<void> {
  if (disposition === "current-tab") {
    await chrome.tabs.update(tabId, { url });
    return;
  }
  await chrome.tabs.create({
    url,
    active: disposition === "new-foreground-tab",
    ...(typeof windowId === "number" ? { windowId } : {}),
  });
}

async function routeURL(
  message: Extract<RuntimeMessage, { type: "ROUTE_URL" }>,
  sender: chrome.runtime.MessageSender,
): Promise<RouteResponse> {
  if (!isSupportedWebURL(message.url) || typeof sender.tab?.id !== "number") {
    return { routed: false, reason: "invalidRequest" };
  }
  const state = await chrome.storage.local.get([
    STORAGE_KEYS.profileBinding,
    STORAGE_KEYS.ruleSnapshot,
  ]);
  const binding = typeof state.profileBinding === "string" ? state.profileBinding : null;
  const snapshot: RuleSnapshot | null = isRuleSnapshot(state.ruleSnapshot) ? state.ruleSnapshot : null;
  const rule = findMatchingRule(message.url, snapshot);

  if (!binding || !rule || rule.targetProfileDirectory !== message.targetProfileDirectory) {
    await openFallback(sender.tab.id, sender.tab.windowId, message.url, message.disposition);
    return { routed: false, fallbackOpened: true, reason: "staleOrUnbound" };
  }
  if (binding === rule.targetProfileDirectory) {
    await openFallback(sender.tab.id, sender.tab.windowId, message.url, message.disposition);
    return { routed: false, fallbackOpened: true, reason: "sameProfile" };
  }

  try {
    const response = await sendNative({
      operation: "routeUrl",
      url: message.url,
      sourceProfileDirectory: binding,
      targetProfileDirectory: rule.targetProfileDirectory,
    });
    if (response.routed === true) return { routed: true, reason: response.reason };
    await openFallback(sender.tab.id, sender.tab.windowId, message.url, message.disposition);
    return { routed: false, fallbackOpened: true, reason: response.reason || "notRouted" };
  } catch (error) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.connected]: false,
      [STORAGE_KEYS.lastError]: error instanceof Error ? error.message : "Routing failed.",
    });
    await updateActionStatus();
    await openFallback(sender.tab.id, sender.tab.windowId, message.url, message.disposition);
    return {
      routed: false,
      fallbackOpened: true,
      error: error instanceof Error ? error.message : "Routing failed.",
    };
  }
}

async function handleMessage(message: RuntimeMessage, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (message.type) {
    case "GET_STATUS":
      return getStatus();
    case "REFRESH":
      return refreshNativeData();
    case "SET_PROFILE_BINDING":
      return setProfileBinding(message.profileDirectory);
    case "OPEN_APP":
      return sendNative({ operation: "openApp" });
    case "ROUTE_URL":
      return routeURL(message, sender);
  }
}

async function initialize(): Promise<void> {
  await chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: 1 });
  await refreshNativeData();
}

chrome.runtime.onInstalled.addListener(() => {
  void initialize();
});

chrome.runtime.onStartup.addListener(() => {
  void initialize();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === REFRESH_ALARM) void refreshNativeData();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && (changes.profileBinding || changes.connected)) {
    void updateActionStatus();
  }
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  (async () => {
    try {
      sendResponse(await handleMessage(message, sender));
    } catch (error) {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : "Unexpected extension error.",
      });
    }
  })();
  return true;
});
