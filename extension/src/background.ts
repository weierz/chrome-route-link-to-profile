import { planPlacement } from "./shared/display-placement";
import { shouldCloseSourceAfterRoute, shouldReplaceLastProfileTab } from "./shared/link-routing";
import { findMatchingRule, isRedirectRule, isSupportedWebURL, RULE_SUGGESTION_KEY, suggestionForURL } from "./shared/matcher";
import { buildNavigationRoutingRules } from "./shared/navigation-routing";
import { isProfileRoutingEnabled, resolveProfileBinding } from "./shared/profile-binding";
import { compareVersions } from "./shared/version";
import {
  isNativeResponse,
  isRouterConfig,
  isRuleSnapshot,
  parseProfiles,
} from "./shared/protocol";
import type {
  ChromeProfile,
  ExtensionStatus,
  LinkDisposition,
  NativeRequest,
  NativeResponse,
  RouterConfig,
  RouteResponse,
  RouteRule,
  RouteTrace,
  RuleSnapshot,
  RuntimeMessage,
} from "./shared/types";

const NATIVE_HOST = "com.weierz.profilelinkrouter";
const REFRESH_ALARM = "profile-link-router-refresh";
const LEGACY_REFRESH_ALARM = "profile-traffic-control-refresh";
const PROFILE_DETECTION_ERROR = "Chrome could not identify this profile. Links will stay in this window.";
const NAVIGATION_BYPASS_PREFIX = "navigationBypass:";
const PENDING_CLOSED_ROUTE_PREFIX = "pendingClosedRoute:";
const ROUTE_TIMING_PREFIX = "routeTiming:";
const MAX_ROUTE_TIMINGS = 20;
const NAVIGATION_BYPASS_RULE_BASE = 1_000_000;
const NAVIGATION_BYPASS_PRIORITY = 1_000_000;
const SESSION_ROUTE_TTL_MS = 60_000;
// A route that arrives just after this shows the click woke a stopped service worker.
const WORKER_STARTED_AT = Date.now();
const STORAGE_KEYS = {
  profileRoutingEnabled: "profileRoutingEnabled",
  profileBinding: "profileBinding",
  profiles: "profiles",
  ruleSnapshot: "ruleSnapshot",
  connected: "connected",
  lastError: "lastError",
  lastErrorCode: "lastErrorCode",
  reloadedForVersion: "reloadedForVersion",
  lastSyncAt: "lastSyncAt",
} as const;

interface NavigationBypassRecord {
  ruleId: number;
  expiresAt: number;
}

interface PendingClosedRouteRecord {
  url: string;
  sourceProfileDirectory: string;
  targetProfileDirectory: string;
  sourceWindowId?: number;
  replacementTabId?: number;
  expiresAt: number;
  timing?: RouteTimingRecord;
}

type RouteTimingStage = "request" | "sourceClosed" | "nativeStart" | "nativeAck" | "failed";
type RouteTimingOutcome = "routed" | "notRouted" | "nativeError" | "sourceCloseError" | "fallbackError";

interface RouteTimingRecord {
  routeId: string;
  sourceTabId: number;
  disposition: LinkDisposition;
  kind: "link" | "navigation";
  clickedAt?: number;
  workerStartedAt: number;
  startedAt: number;
  stage: RouteTimingStage;
  elapsedMs: Partial<Record<RouteTimingStage, number>>;
  // The native response acknowledges dispatch, not a visible destination window.
  destinationVisibilityConfirmed: false;
  outcome?: RouteTimingOutcome;
}

function isRouteTimingRecord(value: unknown): value is RouteTimingRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<RouteTimingRecord>;
  return typeof record.routeId === "string" && typeof record.startedAt === "number" &&
    typeof record.sourceTabId === "number" && typeof record.elapsedMs === "object" &&
    record.elapsedMs !== null;
}

async function pruneRouteTimings(): Promise<void> {
  const state = await chrome.storage.session.get(null);
  const entries = Object.entries(state).filter(([key, value]) =>
    key.startsWith(ROUTE_TIMING_PREFIX) && isRouteTimingRecord(value),
  ) as [string, RouteTimingRecord][];
  const routes = new Map(entries.map(([, record]) => [record.routeId, record.startedAt]));
  const retained = new Set([...routes.entries()]
    .sort(([leftId, leftTime], [rightId, rightTime]) => rightTime - leftTime || rightId.localeCompare(leftId))
    .slice(0, MAX_ROUTE_TIMINGS)
    .map(([id]) => id));
  const expired = entries.filter(([, record]) => !retained.has(record.routeId)).map(([key]) => key);
  if (expired.length) await chrome.storage.session.remove(expired);
}

// A route writes several stages in quick succession; one prune at a time covers them all.
let pruning: Promise<void> | null = null;
let pruneAgain = false;
function schedulePruneRouteTimings(): Promise<void> {
  if (pruning) {
    pruneAgain = true;
    return pruning;
  }
  pruning = (async () => {
    try {
      do {
        pruneAgain = false;
        await pruneRouteTimings();
      } while (pruneAgain);
    } finally {
      pruning = null;
    }
  })();
  return pruning;
}

async function persistRouteTiming(record: RouteTimingRecord): Promise<void> {
  try {
    // Separate stage keys let writes run without delaying a close or native launch,
    // and prevent an earlier write from overwriting a later stage.
    await chrome.storage.session.set({ [`${ROUTE_TIMING_PREFIX}${record.routeId}:${record.stage}`]: record });
    await schedulePruneRouteTimings();
  } catch {
    // Optional diagnostics must never affect routing.
  }
}

function startRouteTiming(
  sourceTabId: number,
  disposition: LinkDisposition,
  startedAt: number,
  kind: RouteTimingRecord["kind"],
  clickedAt: unknown,
): RouteTimingRecord {
  const record: RouteTimingRecord = {
    routeId: crypto.randomUUID(),
    sourceTabId,
    disposition,
    kind,
    ...(typeof clickedAt === "number" && Number.isFinite(clickedAt) ? { clickedAt } : {}),
    workerStartedAt: WORKER_STARTED_AT,
    startedAt,
    stage: "request",
    elapsedMs: { request: 0 },
    destinationVisibilityConfirmed: false,
  };
  void persistRouteTiming(record);
  return record;
}

function advanceRouteTiming(
  record: RouteTimingRecord,
  stage: RouteTimingStage,
  outcome?: RouteTimingOutcome,
  timestamp = Date.now(),
): RouteTimingRecord {
  const updated: RouteTimingRecord = {
    ...record,
    stage,
    elapsedMs: { ...record.elapsedMs, [stage]: Math.max(0, timestamp - record.startedAt) },
    ...(outcome ? { outcome } : {}),
  };
  void persistRouteTiming(updated);
  if (stage === "nativeAck" || stage === "failed") logRouteTiming(updated);
  return updated;
}

function logRouteTiming(record: RouteTimingRecord): void {
  const clickToWorkerMs = record.clickedAt === undefined ? undefined : record.startedAt - record.clickedAt;
  console.info("[Profile Link Router] route", {
    routeId: record.routeId,
    kind: record.kind,
    disposition: record.disposition,
    outcome: record.outcome,
    clickToWorkerMs,
    workerAgeMs: record.startedAt - record.workerStartedAt,
    ...record.elapsedMs,
  });
}

function routeTrace(record: RouteTimingRecord, sourceClosedAt?: number): RouteTrace {
  return {
    routeId: record.routeId,
    kind: record.kind,
    disposition: record.disposition,
    ...(record.clickedAt === undefined ? {} : { clickedAt: record.clickedAt }),
    workerStartedAt: record.workerStartedAt,
    workerReceivedAt: record.startedAt,
    ...(sourceClosedAt === undefined ? {} : { sourceClosedAt }),
  };
}

class NativeError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
  }
}

function errorCode(error: unknown): string | null {
  return error instanceof NativeError ? error.code : null;
}

async function sendNative(request: NativeRequest): Promise<NativeResponse> {
  // The helper logs routes and slow requests against these timestamps.
  const trace: RouteTrace = { ...request.trace, sentAt: Date.now() };
  const value: unknown = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { ...request, trace });
  if (!isNativeResponse(value)) throw new Error("The native helper returned an invalid response.");
  if (!value.ok) {
    throw new NativeError(value.error || "The native helper rejected the request.", value.errorCode ?? null);
  }
  return value;
}

// An app update rewrites the managed extension files; reload once so Chrome runs them.
// A development copy the app does not manage is reloaded at most once per app version.
async function reloadIfAppUpdated(appVersion: unknown): Promise<void> {
  if (typeof appVersion !== "string") return;
  if (compareVersions(appVersion, chrome.runtime.getManifest().version) <= 0) return;
  const state = await chrome.storage.local.get(STORAGE_KEYS.reloadedForVersion);
  if (state.reloadedForVersion === appVersion) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.reloadedForVersion]: appVersion });
  chrome.runtime.reload();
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

// What the last sync installed, so the minute refresh skips Chrome's rule rebuild when nothing changed.
let installedNavigationRules: { key: string; ids: string } | null = null;

function ruleIdsKey(rules: { id: number }[]): string {
  return rules.map((rule) => rule.id).sort((left, right) => left - right).join(",");
}

async function clearNavigationRedirectRules(): Promise<void> {
  installedNavigationRules = null;
  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  if (existingRules.length === 0) return;
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existingRules.map((rule) => rule.id),
  });
}

async function syncNavigationRedirectRules(
  snapshot: RuleSnapshot,
  profileBinding: string | null,
  profiles: ChromeProfile[],
  profileRoutingEnabled: boolean,
): Promise<void> {
  const candidates = buildNavigationRoutingRules(
    snapshot,
    profileBinding,
    chrome.runtime.getURL("route.html"),
    profiles,
    profileRoutingEnabled,
  );
  const key = JSON.stringify(candidates);
  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  const installed = installedNavigationRules;
  if (installed && installed.key === key && installed.ids === ruleIdsKey(existingRules)) return;
  const supported = await Promise.all(candidates.map((rule) => chrome.declarativeNetRequest.isRegexSupported({
    regex: rule.condition.regexFilter,
    isCaseSensitive: rule.condition.isUrlFilterCaseSensitive,
    requireCapturing: rule.action.type === "redirect" && "regexSubstitution" in rule.action.redirect,
  })));
  // Chrome's regex engine lacks some JavaScript syntax; such a regex rule still routes clicked links.
  const supportedRules = candidates.filter((_, index) => supported[index].isSupported);
  installedNavigationRules = null;
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existingRules.map((rule) => rule.id),
    addRules: supportedRules,
  });
  installedNavigationRules = { key, ids: ruleIdsKey(supportedRules) };
}

async function applyNavigationRules(
  snapshot: RuleSnapshot,
  profileBinding: string | null,
  profiles: ChromeProfile[],
  profileRoutingEnabled: boolean,
): Promise<string | null> {
  try {
    await syncNavigationRedirectRules(snapshot, profileBinding, profiles, profileRoutingEnabled);
    return null;
  } catch (error) {
    try {
      await clearNavigationRedirectRules();
    } catch {
      // Keep the original rule-sync error for the rules page.
    }
    return error instanceof Error
      ? `Address-bar routing unavailable: ${error.message}`
      : "Address-bar routing is unavailable.";
  }
}

function navigationBypassKey(tabId: number): string {
  return `${NAVIGATION_BYPASS_PREFIX}${tabId}`;
}

function navigationBypassRuleId(tabId: number): number {
  return NAVIGATION_BYPASS_RULE_BASE + tabId;
}

function pendingClosedRouteKey(tabId: number): string {
  return `${PENDING_CLOSED_ROUTE_PREFIX}${tabId}`;
}

function isNavigationBypassRecord(value: unknown): value is NavigationBypassRecord {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.ruleId === "number" && typeof candidate.expiresAt === "number";
}

function isPendingClosedRouteRecord(value: unknown): value is PendingClosedRouteRecord {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.url === "string" &&
    isSupportedWebURL(candidate.url) &&
    typeof candidate.sourceProfileDirectory === "string" &&
    typeof candidate.targetProfileDirectory === "string" &&
    (candidate.sourceWindowId === undefined || typeof candidate.sourceWindowId === "number") &&
    (candidate.replacementTabId === undefined || typeof candidate.replacementTabId === "number") &&
    typeof candidate.expiresAt === "number"
  );
}

async function installNavigationBypass(tabId: number): Promise<void> {
  const ruleId = navigationBypassRuleId(tabId);
  const key = navigationBypassKey(tabId);
  await chrome.storage.session.set({
    [key]: { ruleId, expiresAt: Date.now() + 60_000 } satisfies NavigationBypassRecord,
  });
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [
        {
          id: ruleId,
          priority: NAVIGATION_BYPASS_PRIORITY,
          action: { type: "allowAllRequests" },
          condition: {
            regexFilter: "^https?://",
            isUrlFilterCaseSensitive: false,
            resourceTypes: ["main_frame"],
            tabIds: [tabId],
          },
        },
      ],
    });
  } catch (error) {
    await chrome.storage.session.remove(key);
    throw error;
  }
}

async function removeNavigationBypass(tabId: number): Promise<void> {
  const key = navigationBypassKey(tabId);
  const state = await chrome.storage.session.get(key);
  const record = state[key];
  if (!isNavigationBypassRecord(record)) return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [record.ruleId] });
  } finally {
    await chrome.storage.session.remove(key);
  }
}

async function cleanupExpiredSessionRoutingState(): Promise<void> {
  const state = await chrome.storage.session.get(null);
  for (const [key, value] of Object.entries(state)) {
    if (key.startsWith(NAVIGATION_BYPASS_PREFIX) && isNavigationBypassRecord(value)) {
      if (value.expiresAt > Date.now()) continue;
      const tabId = Number(key.slice(NAVIGATION_BYPASS_PREFIX.length));
      if (Number.isInteger(tabId)) await removeNavigationBypass(tabId);
      continue;
    }
    if (
      key.startsWith(PENDING_CLOSED_ROUTE_PREFIX) &&
      isPendingClosedRouteRecord(value) &&
      value.expiresAt <= Date.now()
    ) {
      await chrome.storage.session.remove(key);
    }
  }
}

async function openNavigationInCurrentProfile(tabId: number, url: string): Promise<void> {
  await installNavigationBypass(tabId);
  try {
    await chrome.tabs.update(tabId, { url });
  } catch (error) {
    await removeNavigationBypass(tabId);
    throw error;
  }
}

async function closeSourceTab(tabId: number): Promise<void> {
  await chrome.tabs.remove(tabId);
}

async function createReplacementIfLastProfileTab(
  tabId: number,
  sourceWindowId: number | undefined,
): Promise<number | undefined> {
  const openTabs = await chrome.tabs.query({});
  const openTabIds = openTabs.flatMap((tab) => typeof tab.id === "number" ? [tab.id] : []);
  if (!shouldReplaceLastProfileTab(tabId, openTabIds)) return undefined;

  const sourceTab = openTabs[0];
  const windowId = sourceWindowId ?? sourceTab?.windowId;
  if (typeof windowId !== "number") throw new Error("Could not identify the source Chrome window.");
  const replacement = await chrome.tabs.create({
    windowId,
    index: sourceTab?.index,
    active: true,
  });
  if (typeof replacement.id !== "number") throw new Error("Could not create a replacement New Tab.");
  return replacement.id;
}

async function queueRouteAfterSourceClose(
  tabId: number,
  sourceWindowId: number | undefined,
  url: string,
  sourceProfileDirectory: string,
  targetProfileDirectory: string,
  timing: RouteTimingRecord,
): Promise<void> {
  const key = pendingClosedRouteKey(tabId);
  let replacementTabId: number | undefined;
  try {
    replacementTabId = await createReplacementIfLastProfileTab(tabId, sourceWindowId);
    await chrome.storage.session.set({
      [key]: {
        url,
        sourceProfileDirectory,
        targetProfileDirectory,
        ...(typeof sourceWindowId === "number" ? { sourceWindowId } : {}),
        ...(typeof replacementTabId === "number" ? { replacementTabId } : {}),
        expiresAt: Date.now() + SESSION_ROUTE_TTL_MS,
        timing,
      } satisfies PendingClosedRouteRecord,
    });
    await closeSourceTab(tabId);
  } catch (error) {
    await chrome.storage.session.remove(key);
    if (typeof replacementTabId === "number") {
      try {
        await chrome.tabs.remove(replacementTabId);
      } catch {
        // The replacement may already have been closed by Chrome or the user.
      }
    }
    throw error;
  }
}

async function openClosedSourceFallback(
  sourceWindowId: number | undefined,
  url: string,
  replacementTabId?: number,
): Promise<void> {
  if (typeof replacementTabId === "number") {
    try {
      await chrome.tabs.get(replacementTabId);
      await openNavigationInCurrentProfile(replacementTabId, url);
      return;
    } catch {
      // The replacement may have been closed before fallback was needed.
    }
  }
  let tab: chrome.tabs.Tab | undefined;
  if (typeof sourceWindowId === "number") {
    try {
      tab = await chrome.tabs.create({ windowId: sourceWindowId, url: "about:blank", active: true });
    } catch {
      // The last source tab may have closed its window.
    }
  }
  if (!tab) {
    const createdWindow = await chrome.windows.create({ url: "about:blank", focused: true });
    tab = createdWindow?.tabs?.[0];
  }
  if (typeof tab?.id !== "number") throw new Error("Could not restore the link in the source profile.");
  await openNavigationInCurrentProfile(tab.id, url);
}

async function handleClosedSourceRoute(tabId: number): Promise<void> {
  const sourceClosedAt = Date.now();
  const key = pendingClosedRouteKey(tabId);
  const state = await chrome.storage.session.get(key);
  const record = state[key];
  if (!isPendingClosedRouteRecord(record)) return;
  let timing = isRouteTimingRecord(record.timing)
    ? advanceRouteTiming(record.timing, "sourceClosed", undefined, sourceClosedAt)
    : null;
  await chrome.storage.session.remove(key);

  try {
    if (timing) timing = advanceRouteTiming(timing, "nativeStart");
    const response = await sendNative({
      operation: "routeUrl",
      url: record.url,
      sourceProfileDirectory: record.sourceProfileDirectory,
      targetProfileDirectory: record.targetProfileDirectory,
      ...(timing ? { trace: routeTrace(timing, sourceClosedAt) } : {}),
    });
    if (timing) timing = advanceRouteTiming(timing, "nativeAck", response.routed === true ? "routed" : "notRouted");
    if (response.routed === true) return;
    await openClosedSourceFallback(record.sourceWindowId, record.url, record.replacementTabId);
  } catch (error) {
    if (timing) advanceRouteTiming(timing, "failed", "nativeAck" in timing.elapsedMs ? "fallbackError" : "nativeError");
    const message = error instanceof Error ? error.message : "Routing failed.";
    await chrome.storage.local.set({
      [STORAGE_KEYS.connected]: false,
      [STORAGE_KEYS.lastError]: message,
      [STORAGE_KEYS.lastErrorCode]: errorCode(error),
    });
    try {
      await clearNavigationRedirectRules();
    } catch {
      // The per-tab fallback bypass still prevents a redirect loop.
    }
    await updateActionStatus();
    try {
      await openClosedSourceFallback(record.sourceWindowId, record.url, record.replacementTabId);
    } catch (fallbackError) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.lastError]: fallbackError instanceof Error
          ? `${message} ${fallbackError.message}`
          : message,
      });
    }
  }
}

async function identifyCurrentProfile(profiles: ChromeProfile[]): Promise<string | null> {
  if (profiles.length === 1) return profiles[0].directory;
  try {
    const identity = await chrome.identity.getProfileUserInfo({ accountStatus: "ANY" });
    if (!identity.id && !identity.email) return null;
    const response = await sendNative({
      operation: "identifyProfile",
      ...(identity.id ? { profileAccountId: identity.id } : {}),
      ...(identity.email ? { profileAccountEmail: identity.email } : {}),
    });
    return typeof response.profileDirectory === "string" ? response.profileDirectory : null;
  } catch {
    return null;
  }
}

// Serialize settings updates so an in-flight refresh cannot undo a profile pause.
let settingsUpdate: Promise<unknown> = Promise.resolve();
async function serializeSettings<T>(update: () => Promise<T>): Promise<T> {
  const previous = settingsUpdate;
  const next = (async () => {
    try { await previous; } catch { /* A failed update must not block later changes. */ }
    return update();
  })();
  settingsUpdate = next;
  return next;
}

function refreshNativeData(): Promise<ExtensionStatus> {
  return serializeSettings(refreshNativeDataImpl);
}

async function setProfileRouting(enabled: boolean, profileDirectory?: string): Promise<ExtensionStatus> {
  if (typeof enabled !== "boolean") throw new Error("Choose whether routing is on or off.");
  const directory = profileDirectory ?? (await getStatus()).profileBinding;
  if (!directory) throw new Error("Choose an available Chrome profile.");
  const response = await sendNative({ operation: "setProfileRouting", profileDirectory: directory, enabled });
  if (!isRuleSnapshot(response.snapshot) || response.snapshot.profileRouting?.[directory] !== enabled) {
    throw new Error("The profile preference could not be confirmed. Update the Profile Link Router app and try again.");
  }
  return refreshNativeDataImpl();
}

async function setProfileDisplay(profileDirectory: string, display: string | null): Promise<ExtensionStatus> {
  if (typeof profileDirectory !== "string" || !profileDirectory) throw new Error("Choose an available Chrome profile.");
  if (display !== null && typeof display !== "string") throw new Error("Choose a display.");
  const response = await sendNative({ operation: "setProfileDisplay", profileDirectory, display });
  if (!isRuleSnapshot(response.snapshot) || (response.snapshot.profileDisplays?.[profileDirectory] ?? null) !== (display || null)) {
    throw new Error("The display could not be confirmed. Update the Profile Link Router app and try again.");
  }
  return refreshNativeDataImpl();
}

async function refreshNativeDataImpl(): Promise<ExtensionStatus> {
  try {
    const [health, profilesResponse, snapshotResponse] = await Promise.all([
      sendNative({ operation: "health" }),
      sendNative({ operation: "listProfiles" }),
      sendNative({ operation: "getRuleSnapshot" }),
    ]);
    await reloadIfAppUpdated(health.appVersion);
    const profiles = parseProfiles(profilesResponse.profiles);
    let snapshot = isRuleSnapshot(snapshotResponse.snapshot) ? snapshotResponse.snapshot : null;
    if (!snapshot) throw new Error("The native helper did not provide a valid rule snapshot.");
    // The current Chrome identity is authoritative, including after sign-in changes.
    // Never reuse an old manual selection when Chrome cannot identify this profile.
    const identifiedDirectory = await identifyCurrentProfile(profiles);
    const profileBinding = resolveProfileBinding(profiles, identifiedDirectory);
    const legacy = await chrome.storage.local.get(STORAGE_KEYS.profileRoutingEnabled);
    if (profileBinding && legacy.profileRoutingEnabled === false && snapshot.profileRouting &&
        !Object.hasOwn(snapshot.profileRouting, profileBinding)) {
      const migrated = await sendNative({ operation: "setProfileRouting", profileDirectory: profileBinding, enabled: false, onlyIfUnset: true });
      if (!isRuleSnapshot(migrated.snapshot)) throw new Error("Could not preserve the profile routing preference.");
      snapshot = migrated.snapshot;
    }
    const profileRoutingEnabled = !profileBinding ||
      isProfileRoutingEnabled(snapshot, profileBinding, legacy.profileRoutingEnabled);
    const navigationRoutingError = await applyNavigationRules(snapshot, profileBinding, profiles, profileRoutingEnabled);
    const lastSyncAt = Date.now();
    await chrome.storage.local.set({
      [STORAGE_KEYS.profileRoutingEnabled]: profileRoutingEnabled,
      [STORAGE_KEYS.connected]: health.ok,
      [STORAGE_KEYS.profileBinding]: profileBinding,
      [STORAGE_KEYS.profiles]: profiles,
      [STORAGE_KEYS.ruleSnapshot]: snapshot,
      [STORAGE_KEYS.lastError]: navigationRoutingError ?? (profileBinding
        ? null
        : PROFILE_DETECTION_ERROR),
      [STORAGE_KEYS.lastErrorCode]: null,
      [STORAGE_KEYS.lastSyncAt]: lastSyncAt,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not connect to the native helper.";
    try {
      await clearNavigationRedirectRules();
    } catch {
      // Link clicks retain their existing fail-open behavior.
    }
    await chrome.storage.local.set({
      [STORAGE_KEYS.connected]: false,
      [STORAGE_KEYS.profileBinding]: null,
      [STORAGE_KEYS.lastError]: message,
      [STORAGE_KEYS.lastErrorCode]: errorCode(error),
    });
  }
  await updateActionStatus();
  return getStatus();
}

async function getStatus(): Promise<ExtensionStatus> {
  const state = await chrome.storage.local.get([
    STORAGE_KEYS.connected,
    STORAGE_KEYS.lastError,
    STORAGE_KEYS.lastErrorCode,
    STORAGE_KEYS.lastSyncAt,
    STORAGE_KEYS.profileBinding,
    STORAGE_KEYS.profiles,
    STORAGE_KEYS.ruleSnapshot,
    STORAGE_KEYS.profileRoutingEnabled,
  ]);
  const profileBinding = typeof state.profileBinding === "string" ? state.profileBinding : null;
  const snapshot = isRuleSnapshot(state.ruleSnapshot) ? state.ruleSnapshot : null;
  return {
    profileRoutingEnabled: profileBinding
      ? isProfileRoutingEnabled(snapshot, profileBinding, state.profileRoutingEnabled)
      : state.profileRoutingEnabled !== false,
    connected: state.connected === true,
    lastError: typeof state.lastError === "string" ? state.lastError : null,
    lastErrorCode: typeof state.lastErrorCode === "string" ? state.lastErrorCode : null,
    lastSyncAt: typeof state.lastSyncAt === "number" ? state.lastSyncAt : null,
    profileBinding,
    profiles: parseProfiles(state.profiles),
    snapshot,
    extensionId: chrome.runtime.id,
  };
}

async function saveConfig(config: RouterConfig): Promise<ExtensionStatus> {
  if (!isRouterConfig(config)) throw new Error("The rules configuration is invalid.");
  const profileResponse = await sendNative({ operation: "listProfiles" });
  const profiles = parseProfiles(profileResponse.profiles);
  const response = await sendNative({ operation: "saveConfig", config });
  const snapshot = isRuleSnapshot(response.snapshot) ? response.snapshot : null;
  if (!snapshot) throw new Error("The native helper did not return the saved rules.");
  const identifiedDirectory = await identifyCurrentProfile(profiles);
  const profileBinding = resolveProfileBinding(profiles, identifiedDirectory);
  const legacy = await chrome.storage.local.get(STORAGE_KEYS.profileRoutingEnabled);
  const navigationRoutingError = await applyNavigationRules(
    snapshot,
    profileBinding,
    profiles,
    isProfileRoutingEnabled(snapshot, profileBinding, legacy.profileRoutingEnabled),
  );
  await chrome.storage.local.set({
    [STORAGE_KEYS.connected]: true,
    [STORAGE_KEYS.profileBinding]: profileBinding,
    [STORAGE_KEYS.profiles]: profiles,
    [STORAGE_KEYS.ruleSnapshot]: snapshot,
    [STORAGE_KEYS.lastError]: navigationRoutingError ?? (profileBinding ? null : PROFILE_DETECTION_ERROR),
    [STORAGE_KEYS.lastErrorCode]: null,
    [STORAGE_KEYS.lastSyncAt]: Date.now(),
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

async function loadRoutingContext(url: string): Promise<{ binding: string | null; rule: RouteRule | null }> {
  const state = await chrome.storage.local.get([
    STORAGE_KEYS.profileBinding,
    STORAGE_KEYS.ruleSnapshot,
    STORAGE_KEYS.profileRoutingEnabled,
    STORAGE_KEYS.profiles,
  ]);
  const binding = typeof state.profileBinding === "string" ? state.profileBinding : null;
  const snapshot = isRuleSnapshot(state.ruleSnapshot) ? state.ruleSnapshot : null;
  const rule = isProfileRoutingEnabled(snapshot, binding, state.profileRoutingEnabled)
    ? findMatchingRule(url, snapshot, parseProfiles(state.profiles))
    : null;
  return { binding, rule };
}

async function routeURL(
  message: Extract<RuntimeMessage, { type: "ROUTE_URL" }>,
  sender: chrome.runtime.MessageSender,
): Promise<RouteResponse> {
  const requestedAt = Date.now();
  if (!isSupportedWebURL(message.url) || typeof sender.tab?.id !== "number") {
    return { routed: false, reason: "invalidRequest" };
  }
  const { binding, rule } = await loadRoutingContext(message.url);

  if (!binding || !rule || rule.targetProfileDirectory !== message.targetProfileDirectory) {
    await openFallback(sender.tab.id, sender.tab.windowId, message.url, message.disposition);
    return { routed: false, fallbackOpened: true, reason: "staleOrUnbound" };
  }
  if (binding === rule.targetProfileDirectory) {
    await openFallback(sender.tab.id, sender.tab.windowId, message.url, message.disposition);
    return { routed: false, fallbackOpened: true, reason: "sameProfile" };
  }

  let timing = startRouteTiming(sender.tab.id, message.disposition, requestedAt, "link", message.clickedAt);
  try {
    if (shouldCloseSourceAfterRoute(message.disposition)) {
      await queueRouteAfterSourceClose(
        sender.tab.id,
        sender.tab.windowId,
        message.url,
        binding,
        rule.targetProfileDirectory,
        timing,
      );
      return { routed: true, reason: "sourceClosed" };
    }
    timing = advanceRouteTiming(timing, "nativeStart");
    const response = await sendNative({
      operation: "routeUrl",
      url: message.url,
      sourceProfileDirectory: binding,
      targetProfileDirectory: rule.targetProfileDirectory,
      trace: routeTrace(timing),
    });
    timing = advanceRouteTiming(timing, "nativeAck", response.routed === true ? "routed" : "notRouted");
    if (response.routed === true) return { routed: true, reason: response.reason };
    await openFallback(sender.tab.id, sender.tab.windowId, message.url, message.disposition);
    return { routed: false, fallbackOpened: true, reason: response.reason || "notRouted" };
  } catch (error) {
    advanceRouteTiming(timing, "failed", shouldCloseSourceAfterRoute(message.disposition)
      ? "sourceCloseError"
      : "nativeAck" in timing.elapsedMs ? "fallbackError" : "nativeError");
    await chrome.storage.local.set({
      [STORAGE_KEYS.connected]: false,
      [STORAGE_KEYS.lastError]: error instanceof Error ? error.message : "Routing failed.",
      [STORAGE_KEYS.lastErrorCode]: errorCode(error),
    });
    try {
      await clearNavigationRedirectRules();
    } catch {
      // The clicked link still opens through the existing local fallback.
    }
    await updateActionStatus();
    await openFallback(sender.tab.id, sender.tab.windowId, message.url, message.disposition);
    return {
      routed: false,
      fallbackOpened: true,
      error: error instanceof Error ? error.message : "Routing failed.",
    };
  }
}

async function routeNavigation(
  message: Extract<RuntimeMessage, { type: "ROUTE_NAVIGATION" }>,
  sender: chrome.runtime.MessageSender,
): Promise<RouteResponse> {
  const requestedAt = Date.now();
  const tabId = sender.tab?.id;
  if (!isSupportedWebURL(message.url) || typeof tabId !== "number") {
    return { routed: false, reason: "invalidRequest" };
  }
  const { binding, rule } = await loadRoutingContext(message.url);

  if (!binding || !rule || isRedirectRule(rule) || rule.targetProfileDirectory === binding) {
    await openNavigationInCurrentProfile(tabId, message.url);
    return { routed: false, fallbackOpened: true, reason: "staleOrSameProfile" };
  }

  const timing = startRouteTiming(tabId, "current-tab", requestedAt, "navigation", message.clickedAt);
  try {
    await queueRouteAfterSourceClose(
      tabId,
      sender.tab?.windowId,
      message.url,
      binding,
      rule.targetProfileDirectory,
      timing,
    );
    return { routed: true, reason: "sourceClosed" };
  } catch (error) {
    advanceRouteTiming(timing, "failed", "sourceCloseError");
    const messageText = error instanceof Error ? error.message : "Routing failed.";
    await chrome.storage.local.set({
      [STORAGE_KEYS.connected]: false,
      [STORAGE_KEYS.lastError]: messageText,
      [STORAGE_KEYS.lastErrorCode]: errorCode(error),
    });
    try {
      await clearNavigationRedirectRules();
    } catch {
      // The per-tab bypass below still prevents a redirect loop.
    }
    await updateActionStatus();
    await openNavigationInCurrentProfile(tabId, message.url);
    return { routed: false, fallbackOpened: true, error: messageText };
  }
}

async function handleMessage(message: RuntimeMessage, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (message.type) {
    case "GET_STATUS":
      return getStatus();
    case "REFRESH":
      return refreshNativeData();
    case "OPEN_PRIVACY_SETTINGS":
      await sendNative({ operation: "openPrivacySettings" });
      return { ok: true };
    case "SAVE_CONFIG":
      return serializeSettings(() => saveConfig(message.config));
    case "SET_PROFILE_ROUTING":
      return serializeSettings(() => setProfileRouting(message.enabled, message.profileDirectory));
    case "GET_DISPLAY_MAKERS": {
      const response = await sendNative({ operation: "listDisplays" });
      return { ok: true, displays: Array.isArray(response.displays) ? response.displays : [] };
    }
    case "SET_PROFILE_DISPLAY":
      return serializeSettings(() => setProfileDisplay(message.profileDirectory, message.display));
    case "ROUTE_NAVIGATION":
      return routeNavigation(message, sender);
    case "ROUTE_URL":
      return routeURL(message, sender);
  }
}

// Routed links arrive as tabs Chrome opens from the command line, in whichever window
// it picks. Tabs opened from a page have an opener and are never routed arrivals.
const PLACEMENT_BATCH_MS = 150;
const PLACEMENT_WATCH_MS = 10_000;
const placementCandidates = new Map<number, string>();
// Tabs opened without an opener, and when, until their first web URL is known.
const newTabs = new Map<number, number>();
let placementTimer: ReturnType<typeof setTimeout> | undefined;

function placementURL(tab: chrome.tabs.Tab): string | null {
  const url = tab.pendingUrl || tab.url;
  return typeof tab.id === "number" && typeof tab.openerTabId !== "number" && !tab.incognito && url && isSupportedWebURL(url)
    ? url
    : null;
}

function queuePlacementCandidates(tabs: chrome.tabs.Tab[]): void {
  for (const tab of tabs) {
    const url = placementURL(tab);
    if (url) placementCandidates.set(tab.id!, url);
  }
  if (!placementCandidates.size || placementTimer) return;
  // One native call covers a burst, such as a launch that restores many tabs.
  placementTimer = setTimeout(() => {
    placementTimer = undefined;
    const batch = new Map(placementCandidates);
    placementCandidates.clear();
    void placeRoutedTabs(batch).catch(() => { /* Placement never affects where the link opened. */ });
  }, PLACEMENT_BATCH_MS);
}

async function placeRoutedTabs(candidates: Map<number, string>): Promise<void> {
  const state = await chrome.storage.local.get(STORAGE_KEYS.profileBinding);
  const profileDirectory = typeof state.profileBinding === "string" ? state.profileBinding : null;
  if (!profileDirectory) return;
  const response = await sendNative({ operation: "claimPlacements", profileDirectory, urls: [...new Set(candidates.values())] });
  const claimed = new Set(response.claimedUrls ?? []);
  if (!claimed.size || !response.display) return;
  for (const [tabId, url] of candidates) {
    if (!claimed.delete(url)) continue;
    try {
      await placeTab(tabId, response.display);
    } catch {
      // The tab may have closed; it stays wherever Chrome opened it.
    }
  }
}

async function placeTab(tabId: number, display: string): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  const [displays, source, windows] = await Promise.all([
    chrome.system.display.getInfo(),
    chrome.windows.get(tab.windowId, { populate: true }),
    chrome.windows.getAll({ windowTypes: ["normal"] }),
  ]);
  const plan = planPlacement(displays, display, source, source.tabs?.length ?? 1, windows);
  switch (plan.action) {
    case "none":
      return;
    case "moveTab":
      await chrome.tabs.move(tabId, { windowId: plan.windowId, index: -1 });
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(plan.windowId, { focused: true });
      return;
    case "moveWindow": {
      const restore = source.state === "maximized" || source.state === "fullscreen" ? source.state : null;
      // A maximized or full-screen window keeps its display until it is a normal window again.
      if (restore) await chrome.windows.update(source.id!, { state: "normal" });
      await chrome.windows.update(source.id!, { ...plan.bounds, focused: true });
      if (restore) await chrome.windows.update(source.id!, { state: restore });
      return;
    }
    case "newWindow": {
      const created = await chrome.windows.create({ tabId, focused: true, ...plan.bounds });
      if (source.state === "maximized" && typeof created?.id === "number") {
        await chrome.windows.update(created.id, { state: "maximized" });
      }
      return;
    }
  }
}

chrome.tabs.onCreated.addListener((tab) => {
  if (placementURL(tab)) {
    queuePlacementCandidates([tab]);
  } else if (typeof tab.id === "number" && typeof tab.openerTabId !== "number" && !tab.incognito) {
    // Chrome can add a tab for a link from the command line before its URL is set.
    newTabs.set(tab.id, Date.now());
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const createdAt = newTabs.get(tabId);
  if (createdAt === undefined || !(changeInfo.url || changeInfo.status)) return;
  if (Date.now() - createdAt > PLACEMENT_WATCH_MS) {
    newTabs.delete(tabId);
    return;
  }
  if (!placementURL(tab)) return;
  newTabs.delete(tabId);
  queuePlacementCandidates([tab]);
});

async function initialize(): Promise<void> {
  await chrome.alarms.clear(LEGACY_REFRESH_ALARM);
  await chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: 1 });
  await cleanupExpiredSessionRoutingState();
  await refreshNativeData();
  // A link that launched Chrome opened before this worker could see the tab appear.
  try {
    queuePlacementCandidates(await chrome.tabs.query({}));
  } catch { /* Placement is optional. */ }
}

chrome.runtime.onInstalled.addListener(() => {
  void initialize();
});

chrome.runtime.onStartup.addListener(() => {
  void initialize();
});

async function openRulesForTab(tab: chrome.tabs.Tab | undefined): Promise<void> {
  const suggestion = suggestionForURL(tab?.url);
  try {
    // A fresh timestamp lets an already open Rules page notice a repeat click on the same site.
    if (suggestion) await chrome.storage.session.set({ [RULE_SUGGESTION_KEY]: { url: suggestion.url, at: Date.now() } });
    else await chrome.storage.session.remove(RULE_SUGGESTION_KEY);
  } finally {
    await chrome.runtime.openOptionsPage();
  }
}

chrome.action.onClicked.addListener((tab) => {
  void openRulesForTab(tab);
});

chrome.identity.onSignInChanged.addListener(() => {
  void refreshNativeData();
});

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId === 0) void removeNavigationBypass(details.tabId);
});

chrome.webNavigation.onErrorOccurred.addListener((details) => {
  if (details.frameId === 0) void removeNavigationBypass(details.tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  newTabs.delete(tabId);
  void removeNavigationBypass(tabId);
  void handleClosedSourceRoute(tabId);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === REFRESH_ALARM) {
    void cleanupExpiredSessionRoutingState();
    void refreshNativeData();
  }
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
