import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import manifest from "../manifest.json";
import type { ExtensionStatus, NativeRequest, NativeResponse, RouteResponse, RuleSnapshot, RuntimeMessage } from "../src/shared/types";

type MessageListener = (
  message: RuntimeMessage,
  sender: chrome.runtime.MessageSender,
  respond: (response: unknown) => void,
) => void;

const listeners: {
  action?: (tab?: chrome.tabs.Tab) => void;
  message?: MessageListener;
  removed?: (tabId: number) => void;
  created?: (tab: chrome.tabs.Tab) => void;
  updated?: (tabId: number, changeInfo: { url?: string; status?: string }, tab: chrome.tabs.Tab) => void;
} = {};
const originalChrome = globalThis.chrome;
const profiles = [
  { directory: "Default", displayName: "Personal" },
  { directory: "Profile 1", displayName: "Work" },
];
const snapshot: RuleSnapshot = {
  schemaVersion: 1,
  revision: 1,
  enabled: true,
  profileRouting: {},
  rules: [{
    id: "work",
    name: "Work",
    enabled: true,
    matchType: "contains",
    pattern: "example.com",
    targetProfileDirectory: "Profile 1",
  }],
};

let localState: Record<string, unknown>;
let sessionState: Record<string, unknown>;
let timingWriteGate: Promise<void>;
let nativeRoute: Promise<NativeResponse>;
let identifiedDirectory: string | undefined;
let identity: { id: string; email: string };
let nativeAvailable: boolean;
let nativeSnapshot: RuleSnapshot;
let rejectRuleInstall: boolean;
let profilesFailure: NativeResponse | null;
let appVersion: string;
let pendingPlacements: string[];
const moveTab = mock(async (_tabId: number, _options: { windowId: number; index: number }) => ({}));
const createWindow = mock(async (_options: chrome.windows.CreateData) => ({ id: 9 }));
const updateWindow = mock(async (_windowId: number, _options: chrome.windows.UpdateInfo) => ({}));
const builtIn = { id: "1", name: "Built-in Retina Display", isInternal: true,
  bounds: { left: 0, top: 0, width: 1470, height: 956 }, workArea: { left: 0, top: 33, width: 1470, height: 923 } };
const external = { id: "2", name: "DELL U2720Q", isInternal: false,
  bounds: { left: 1470, top: 0, width: 2560, height: 1440 }, workArea: { left: 1470, top: 25, width: 2560, height: 1415 } };
let windowsList: chrome.windows.Window[];
const reload = mock(() => {});
let dynamicRules: chrome.declarativeNetRequest.Rule[];
const openOptionsPage = mock(async () => {});
const removeTab = mock(async (_tabId: number) => {});
const sendNativeMessage = mock(async (_host: string, request: NativeRequest) => {
  if (!nativeAvailable) throw new Error("Native helper is unavailable.");
  switch (request.operation) {
    case "health": return { ok: true, appVersion };
    case "listProfiles": return profilesFailure ?? { ok: true, profiles };
    case "getRuleSnapshot": return { ok: true, snapshot: nativeSnapshot };
    case "identifyProfile": return { ok: true, profileDirectory: identifiedDirectory };
    case "routeUrl": return nativeRoute;
    case "claimPlacements": {
      const claimedUrls = (request.urls ?? []).filter((url) => pendingPlacements.includes(url));
      pendingPlacements = pendingPlacements.filter((url) => !claimedUrls.includes(url));
      return { ok: true, claimedUrls, display: nativeSnapshot.profileDisplays?.[request.profileDirectory!] };
    }
    case "setProfileDisplay": {
      const profileDisplays = { ...nativeSnapshot.profileDisplays };
      if (request.display) profileDisplays[request.profileDirectory!] = request.display;
      else delete profileDisplays[request.profileDirectory!];
      nativeSnapshot = { ...nativeSnapshot, revision: nativeSnapshot.revision + 1, profileDisplays };
      return { ok: true, snapshot: nativeSnapshot };
    }
    case "setProfileRouting": {
      if (!profiles.some((profile) => profile.directory === request.profileDirectory)) throw new Error("The Chrome profile is unavailable.");
      const directory = request.profileDirectory!;
      if (!request.onlyIfUnset || !Object.hasOwn(nativeSnapshot.profileRouting ?? {}, directory)) {
        nativeSnapshot = { ...nativeSnapshot, revision: nativeSnapshot.revision + 1,
          profileRouting: { ...nativeSnapshot.profileRouting, [directory]: request.enabled! } };
      }
      return { ok: true, snapshot: nativeSnapshot };
    }
    case "saveConfig": {
      nativeSnapshot = { ...request.config!, revision: nativeSnapshot.revision + 1 };
      return { ok: true, snapshot: nativeSnapshot };
    }
    default: throw new Error(`Unexpected native operation: ${request.operation}`);
  }
});

function unusedEvent() {
  return { addListener() {} };
}

beforeAll(async () => {
  globalThis.chrome = {
    runtime: {
      id: "test-extension",
      getURL: (path: string) => `chrome-extension://test-extension/${path}`,
      sendNativeMessage,
      openOptionsPage,
      getManifest: () => manifest,
      reload,
      onInstalled: unusedEvent(),
      onStartup: unusedEvent(),
      onMessage: { addListener: (listener: MessageListener) => { listeners.message = listener; } },
    },
    action: {
      onClicked: { addListener: (listener: (tab?: chrome.tabs.Tab) => void) => { listeners.action = listener; } },
      setBadgeBackgroundColor: async () => {},
      setBadgeText: async () => {},
    },
    identity: {
      getProfileUserInfo: async () => identity,
      onSignInChanged: unusedEvent(),
    },
    storage: {
      local: {
        get: async (keys: string | string[]) => Object.fromEntries(
          (typeof keys === "string" ? [keys] : keys).map((key) => [key, localState[key]]),
        ),
        set: async (values: Record<string, unknown>) => { Object.assign(localState, values); },
      },
      session: {
        get: async (keys: string | string[] | null) => keys === null ? { ...sessionState } : Object.fromEntries(
          (typeof keys === "string" ? [keys] : keys).map((key) => [key, sessionState[key]]),
        ),
        set: async (values: Record<string, unknown>) => {
          if (Object.keys(values).some((key) => key.startsWith("routeTiming:"))) await timingWriteGate;
          Object.assign(sessionState, values);
        },
        remove: async (keys: string | string[]) => {
          for (const key of typeof keys === "string" ? [keys] : keys) delete sessionState[key];
        },
      },
      onChanged: unusedEvent(),
    },
    declarativeNetRequest: {
      updateSessionRules: async () => {},
      getDynamicRules: async () => dynamicRules,
      isRegexSupported: async () => ({ isSupported: true }),
      updateDynamicRules: async (options: {
        removeRuleIds?: number[];
        addRules?: chrome.declarativeNetRequest.Rule[];
      }) => {
        if (rejectRuleInstall && options.addRules?.length) {
          throw new Error("Chrome rejected the redirect rules.");
        }
        dynamicRules = dynamicRules.filter((rule) => !options.removeRuleIds?.includes(rule.id));
        dynamicRules.push(...options.addRules ?? []);
      },
    },
    alarms: { onAlarm: unusedEvent() },
    system: { display: { getInfo: async () => [builtIn, external] } },
    windows: {
      get: async (id: number) => windowsList.find((window) => window.id === id),
      getAll: async () => windowsList,
      update: updateWindow,
      create: createWindow,
    },
    tabs: {
      onRemoved: { addListener: (listener: (tabId: number) => void) => { listeners.removed = listener; } },
      onCreated: { addListener: (listener: (tab: chrome.tabs.Tab) => void) => { listeners.created = listener; } },
      onUpdated: { addListener: (listener: NonNullable<typeof listeners.updated>) => { listeners.updated = listener; } },
      get: async (id: number) => ({ id, windowId: 1 }),
      move: moveTab,
      query: async () => [{ id: 42, windowId: 1 }, { id: 43, windowId: 1 }],
      remove: removeTab,
      update: async () => ({}),
      create: async () => ({ id: 44, windowId: 1 }),
    },
    webNavigation: { onCommitted: unusedEvent(), onErrorOccurred: unusedEvent() },
  } as unknown as typeof chrome;
  await import("../src/background");
});

afterAll(() => { globalThis.chrome = originalChrome; });

beforeEach(() => {
  localState = { profileBinding: "Default", profiles };
  sessionState = {};
  timingWriteGate = Promise.resolve();
  nativeRoute = Promise.resolve({ ok: true, routed: true });
  identifiedDirectory = "Profile 1";
  identity = { id: "work-account", email: "work@example.com" };
  nativeAvailable = true;
  nativeSnapshot = structuredClone(snapshot);
  rejectRuleInstall = false;
  profilesFailure = null;
  appVersion = manifest.version;
  reload.mockClear();
  dynamicRules = [];
  openOptionsPage.mockClear();
  removeTab.mockClear();
  sendNativeMessage.mockClear();
  pendingPlacements = [];
  windowsList = [];
  moveTab.mockClear();
  createWindow.mockClear();
  updateWindow.mockClear();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function flushDiagnostics(): Promise<void> {
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
}

function diagnostics() {
  return Object.entries(sessionState).filter(([key]) => key.startsWith("routeTiming:")).map(([, value]) => value) as {
    routeId: string;
    stage: string;
    elapsedMs: Record<string, number>;
    destinationVisibilityConfirmed: boolean;
    outcome?: string;
  }[];
}

function route(disposition: "current-tab" | "new-background-tab"): Promise<RouteResponse> {
  localState.ruleSnapshot = snapshot;
  return new Promise((resolve) => {
    listeners.message!({
      type: "ROUTE_URL",
      url: "https://example.com/private?token=secret",
      targetProfileDirectory: "Profile 1",
      disposition,
    }, { tab: { id: 42, windowId: 1 } as chrome.tabs.Tab }, (response) => resolve(response as RouteResponse));
  });
}

describe("local routing timings", () => {
  test("measures delayed removal and native acknowledgement without dispatching twice", async () => {
    let now = 1000;
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    const native = deferred<NativeResponse>();
    nativeRoute = native.promise;
    try {
      expect((await route("current-tab")).routed).toBe(true);
      await flushDiagnostics();
      expect(removeTab).toHaveBeenCalledWith(42);
      expect(sendNativeMessage).not.toHaveBeenCalled();
      expect(diagnostics().map((record) => record.stage)).toEqual(["request"]);

      now = 1300;
      listeners.removed!(42);
      await flushDiagnostics();
      expect(sendNativeMessage).toHaveBeenCalledTimes(1);
      expect(diagnostics().find((record) => record.stage === "nativeStart")?.elapsedMs).toEqual({
        request: 0, sourceClosed: 300, nativeStart: 300,
      });
      expect(diagnostics().some((record) => record.stage === "nativeAck")).toBe(false);

      now = 1700;
      native.resolve({ ok: true, routed: true });
      await flushDiagnostics();
      const completed = diagnostics().find((record) => record.stage === "nativeAck");
      expect(completed?.elapsedMs.nativeAck).toBe(700);
      expect(completed?.destinationVisibilityConfirmed).toBe(false);
      expect(completed?.outcome).toBe("routed");
      listeners.removed!(42);
      await flushDiagnostics();
      expect(sendNativeMessage).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(diagnostics())).not.toMatch(/example|secret|Profile 1|work-account|work@example/);
    } finally {
      clock.mockRestore();
    }
  });

  test("blocked diagnostic writes do not delay tab close or native launch", async () => {
    const writes = deferred<void>();
    timingWriteGate = writes.promise;
    expect((await route("current-tab")).routed).toBe(true);
    expect(removeTab).toHaveBeenCalledTimes(1);
    listeners.removed!(42);
    await flushDiagnostics();
    expect(sendNativeMessage).toHaveBeenCalledTimes(1);
    expect(diagnostics()).toEqual([]);
    writes.resolve();
    await flushDiagnostics();
    expect(diagnostics().some((record) => record.stage === "nativeAck")).toBe(true);
  });

  test("new-tab routes expose native wait and omit URL-bearing native errors", async () => {
    const native = deferred<NativeResponse>();
    nativeRoute = native.promise;
    const pending = route("new-background-tab");
    await flushDiagnostics();
    expect(removeTab).not.toHaveBeenCalled();
    expect(diagnostics().some((record) => record.stage === "nativeStart")).toBe(true);
    expect(diagnostics().some((record) => record.stage === "sourceClosed")).toBe(false);
    native.reject(new Error("Failed to open https://example.com/private?token=secret"));
    expect((await pending).fallbackOpened).toBe(true);
    await flushDiagnostics();
    expect(diagnostics().find((record) => record.stage === "failed")?.outcome).toBe("nativeError");
    expect(JSON.stringify(diagnostics())).not.toMatch(/example|secret|Profile 1/);
    expect(sendNativeMessage).toHaveBeenCalledTimes(1);
  });

  test("retains at most twenty routes without pruning unrelated session state", async () => {
    sessionState.unrelated = "keep";
    for (let index = 0; index < 23; index += 1) {
      await route("new-background-tab");
      await flushDiagnostics();
    }
    expect(new Set(diagnostics().map((record) => record.routeId)).size).toBe(20);
    expect(sessionState.unrelated).toBe("keep");
    expect(sendNativeMessage).toHaveBeenCalledTimes(23);
  });
});

async function message(request: RuntimeMessage): Promise<ExtensionStatus> {
  return new Promise((resolve) => {
    listeners.message!(request, {}, (response) => resolve(response as ExtensionStatus));
  });
}

describe("toolbar and automatic profile detection", () => {
  test("toolbar opens Rules directly without a popup, even offline", async () => {
    nativeAvailable = false;
    expect("default_popup" in manifest.action).toBe(false);
    listeners.action!({ url: "chrome://newtab/" } as chrome.tabs.Tab);
    await flushDiagnostics();
    expect(openOptionsPage).toHaveBeenCalledTimes(1);
    expect(sessionState.ruleSuggestion).toBeUndefined();
    expect(sendNativeMessage).not.toHaveBeenCalled();
  });

  test("toolbar hands the active website to Rules as a suggestion", async () => {
    listeners.action!({ url: "https://www.notion.so/team" } as chrome.tabs.Tab);
    await flushDiagnostics();
    expect(sessionState.ruleSuggestion).toMatchObject({ url: "https://www.notion.so/team" });
    expect(openOptionsPage).toHaveBeenCalledTimes(1);
  });

  test("fresh Chrome identity replaces a previously selected profile", async () => {
    const status = await message({ type: "REFRESH" });
    expect(status.profileBinding).toBe("Profile 1");
    expect(status.connected).toBe(true);
    expect(status.lastError).toBeNull();
    expect(dynamicRules[0].action.type).toBe("allow");
    expect(sendNativeMessage.mock.calls.some(([, request]) =>
      request.operation === "identifyProfile" && request.profileAccountId === "work-account",
    )).toBe(true);
  });

  test("unknown identity clears the old binding and all navigation interception", async () => {
    await message({ type: "REFRESH" });
    expect(dynamicRules).toHaveLength(1);
    identifiedDirectory = undefined;
    const status = await message({ type: "REFRESH" });
    expect(status.profileBinding).toBeNull();
    expect(status.connected).toBe(true);
    expect(status.lastError).toContain("could not identify this profile");
    expect(dynamicRules).toEqual([]);
  });

  test("signed-out profiles never reuse a previous manual selection", async () => {
    identity = { id: "", email: "" };
    const status = await message({ type: "REFRESH" });
    expect(status.profileBinding).toBeNull();
    expect(sendNativeMessage.mock.calls.some(([, request]) => request.operation === "identifyProfile")).toBe(false);
  });

  test("a failed refresh clears any previous binding", async () => {
    nativeAvailable = false;
    const status = await message({ type: "REFRESH" });
    expect(status.profileBinding).toBeNull();
    expect(status.connected).toBe(false);
    expect(status.lastError).toBe("Native helper is unavailable.");
  });

  test("saving rules also rechecks the current profile", async () => {
    const status = await message({
      type: "SAVE_CONFIG",
      config: { ...snapshot, defaultAction: "chrome-normal" },
    });
    expect(status.profileBinding).toBe("Profile 1");
    expect(localState.profileBinding).toBe("Profile 1");
    expect(dynamicRules[0].action.type).toBe("allow");
  });

  test("a redirect install failure returns the canonical saved rules and clears stale redirects", async () => {
    await message({ type: "REFRESH" });
    expect(dynamicRules).toHaveLength(1);
    identifiedDirectory = "Default";
    rejectRuleInstall = true;
    const status = await message({
      type: "SAVE_CONFIG",
      config: {
        ...snapshot,
        defaultAction: "chrome-normal",
        rules: [{ ...snapshot.rules[0], name: "Updated work", pattern: "work.example.com" }],
      },
    });

    expect(status.connected).toBe(true);
    expect(status.snapshot).toEqual(nativeSnapshot);
    expect(status.snapshot?.revision).toBe(2);
    expect(status.snapshot?.rules[0].pattern).toBe("work.example.com");
    expect(localState.ruleSnapshot).toEqual(nativeSnapshot);
    expect(status.lastError).toBe("Address-bar routing unavailable: Chrome rejected the redirect rules.");
    expect(dynamicRules).toEqual([]);
    expect(sendNativeMessage.mock.calls.filter(([, request]) => request.operation === "saveConfig")).toHaveLength(1);
  });
});


describe("profile routing control", () => {
  test("pausing survives refresh without changing shared rules and resumes redirects", async () => {
    identifiedDirectory = "Default";
    await message({ type: "REFRESH" });
    expect(dynamicRules).toHaveLength(1);
    const paused = await message({ type: "SET_PROFILE_ROUTING", enabled: false });
    expect(paused.profileRoutingEnabled).toBe(false);
    expect(dynamicRules).toEqual([]);
    expect(nativeSnapshot.enabled).toBe(true);
    expect(sendNativeMessage.mock.calls.some(([, request]) => request.operation === "saveConfig")).toBe(false);
    const refreshed = await message({ type: "REFRESH" });
    expect(refreshed.profileRoutingEnabled).toBe(false);
    expect(dynamicRules).toEqual([]);
    const resumed = await message({ type: "SET_PROFILE_ROUTING", enabled: true });
    expect(resumed.profileRoutingEnabled).toBe(true);
    expect(dynamicRules).toHaveLength(1);
  });

  test("paused profiles reject stale click and navigation requests", async () => {
    localState.profileRoutingEnabled = false;
    expect((await route("new-background-tab")).routed).toBe(false);
    const result = await new Promise<RouteResponse>((resolve) => {
      listeners.message!({ type: "ROUTE_NAVIGATION", url: "https://example.com/" },
        { tab: { id: 42, windowId: 1 } as chrome.tabs.Tab },
        (response) => resolve(response as RouteResponse));
    });
    expect(result.routed).toBe(false);
    expect(removeTab).not.toHaveBeenCalled();
    expect(sendNativeMessage).not.toHaveBeenCalled();
  });

  test("a new profile defaults on and local enable cannot override the global pause", async () => {
    nativeSnapshot.enabled = false;
    const status = await message({ type: "REFRESH" });
    expect(status.profileRoutingEnabled).toBe(true);
    await message({ type: "SET_PROFILE_ROUTING", enabled: false });
    await message({ type: "SET_PROFILE_ROUTING", enabled: true });
    expect(dynamicRules).toEqual([]);
    expect(nativeSnapshot.enabled).toBe(false);
  });

  test("offline shared changes fail without changing the cached preference", async () => {
    nativeAvailable = false;
    localState.profileRoutingEnabled = true;
    const status = await message({ type: "SET_PROFILE_ROUTING", enabled: false }) as unknown as { ok: boolean };
    expect(status.ok).toBe(false);
    expect(localState.profileRoutingEnabled).toBe(true);
  });

  test("another profile can be paused without pausing this profile", async () => {
    identifiedDirectory = "Default";
    await message({ type: "REFRESH" });
    const result = await message({ type: "SET_PROFILE_ROUTING", profileDirectory: "Profile 1", enabled: false });
    expect(result.snapshot?.profileRouting).toEqual({ "Profile 1": false });
    expect(result.profileRoutingEnabled).toBe(true);
    expect(dynamicRules).toHaveLength(1);
    identifiedDirectory = "Profile 1";
    const remote = await message({ type: "REFRESH" });
    expect(remote.profileRoutingEnabled).toBe(false);
    expect(dynamicRules).toHaveLength(0);
  });

  test("legacy local pauses migrate once and never overwrite a shared preference", async () => {
    identifiedDirectory = "Default";
    localState.profileRoutingEnabled = false;
    const migrated = await message({ type: "REFRESH" });
    expect(migrated.snapshot?.profileRouting?.Default).toBe(false);
    nativeSnapshot.profileRouting!.Default = true;
    const remoteResume = await message({ type: "REFRESH" });
    expect(remoteResume.profileRoutingEnabled).toBe(true);
    expect(dynamicRules).toHaveLength(1);
  });

  test("unknown profiles are rejected without changing stored preferences", async () => {
    const result = await message({ type: "SET_PROFILE_ROUTING", profileDirectory: "missing", enabled: false }) as unknown as { ok: boolean };
    expect(result.ok).toBe(false);
    expect(nativeSnapshot.profileRouting).toEqual({});
  });
});


test("unrelated edits save when an old destination is missing, without installing its redirect", async () => {
  const missing = { ...snapshot.rules[0], id: "missing", pattern: "missing.example", targetProfileDirectory: "Deleted" };
  nativeSnapshot.rules.push(missing);
  identifiedDirectory = "Default";
  const status = await message({ type: "SAVE_CONFIG", config: {
    ...nativeSnapshot, defaultAction: "chrome-normal", rules: [missing, { ...snapshot.rules[0], pattern: "updated.example" }],
  } });
  expect(status.snapshot?.rules).toHaveLength(2);
  expect(status.snapshot?.rules[0].targetProfileDirectory).toBe("Deleted");
  expect(dynamicRules).toHaveLength(1);
  expect(dynamicRules[0].condition.regexFilter).toContain("updated");
});

test("an unchanged refresh keeps the installed redirects, and reinstalls any that went missing", async () => {
  const update = spyOn(chrome.declarativeNetRequest, "updateDynamicRules");
  try {
    await message({ type: "REFRESH" });
    expect(dynamicRules).toHaveLength(1);
    update.mockClear();
    await message({ type: "REFRESH" });
    expect(update).not.toHaveBeenCalled();
    expect(dynamicRules).toHaveLength(1);
    dynamicRules = [];
    await message({ type: "REFRESH" });
    expect(update).toHaveBeenCalledTimes(1);
    expect(dynamicRules).toHaveLength(1);
    nativeSnapshot.rules[0].pattern = "changed.example";
    await message({ type: "REFRESH" });
    expect(update).toHaveBeenCalledTimes(2);
    expect(dynamicRules[0].condition.regexFilter).toContain("changed");
  } finally {
    update.mockRestore();
  }
});


test("a click to a known missing destination keeps the source tab open and does not dispatch", async () => {
  localState.profiles = [profiles[0]];
  const result = await route("current-tab");
  expect(result.routed).toBe(false);
  expect(result.fallbackOpened).toBe(true);
  expect(removeTab).not.toHaveBeenCalled();
  expect(sendNativeMessage).not.toHaveBeenCalled();
});

describe("native errors and app updates", () => {
  test("a privacy denial is reported with its code and cleared after access returns", async () => {
    profilesFailure = { ok: false, error: "macOS is blocking access to Google Chrome data.", errorCode: "browserAccessDenied" };
    const denied = await message({ type: "REFRESH" });
    expect(denied.lastErrorCode).toBe("browserAccessDenied");
    expect(denied.lastError).toContain("blocking access");
    profilesFailure = null;
    const restored = await message({ type: "REFRESH" });
    expect(restored.lastErrorCode).toBeNull();
    expect(restored.connected).toBe(true);
  });

  test("a newer app reloads the extension once for that version", async () => {
    appVersion = "999.0.0";
    await message({ type: "REFRESH" });
    await message({ type: "REFRESH" });
    expect(reload).toHaveBeenCalledTimes(1);
    appVersion = manifest.version;
    await message({ type: "REFRESH" });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("display placement", () => {
  function arrive(tab: Partial<chrome.tabs.Tab>): Promise<void> {
    listeners.created!({ windowId: 1, ...tab } as chrome.tabs.Tab);
    return new Promise((resolve) => setTimeout(resolve, 200));
  }

  test("a routed tab moves to the profile's window on its display", async () => {
    nativeSnapshot.profileDisplays = { Default: "builtIn" };
    pendingPlacements = ["https://example.com/"];
    windowsList = [
      { id: 1, left: 1600, top: 50, width: 1200, height: 900, state: "normal", type: "normal", tabs: [{}, {}] },
      { id: 2, left: 100, top: 50, width: 1200, height: 800, state: "normal", type: "normal" },
    ] as chrome.windows.Window[];
    await arrive({ id: 7, pendingUrl: "https://example.com/" });
    expect(moveTab).toHaveBeenCalledWith(7, { windowId: 2, index: -1 });
    expect(updateWindow).toHaveBeenCalledWith(2, { focused: true });
  });

  test("a routed tab gets a new window when the display has none", async () => {
    nativeSnapshot.profileDisplays = { Default: "builtIn" };
    pendingPlacements = ["https://example.com/"];
    windowsList = [{ id: 1, left: 1600, top: 50, width: 1200, height: 800, state: "normal", type: "normal", tabs: [{}, {}] }] as chrome.windows.Window[];
    await arrive({ id: 7, pendingUrl: "https://example.com/" });
    expect(createWindow).toHaveBeenCalledWith({ tabId: 7, focused: true, left: 135, top: 95, width: 1200, height: 800 });
  });

  test("a routed tab whose URL arrives after it opens is still placed", async () => {
    nativeSnapshot.profileDisplays = { Default: "builtIn" };
    pendingPlacements = ["https://example.com/"];
    windowsList = [
      { id: 1, left: 1600, top: 50, width: 1200, height: 900, state: "normal", type: "normal", tabs: [{}, {}] },
      { id: 2, left: 100, top: 50, width: 1200, height: 800, state: "normal", type: "normal" },
    ] as chrome.windows.Window[];
    listeners.created!({ id: 7, windowId: 1, url: "" } as chrome.tabs.Tab);
    listeners.updated!(7, { status: "loading" }, { id: 7, windowId: 1, url: "", pendingUrl: "https://example.com/" } as chrome.tabs.Tab);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(moveTab).toHaveBeenCalledWith(7, { windowId: 2, index: -1 });
  });

  test("tabs the user opened are never claimed or moved", async () => {
    nativeSnapshot.profileDisplays = { Default: "builtIn" };
    windowsList = [{ id: 1, left: 1600, top: 50, width: 1200, height: 800, state: "normal", type: "normal", tabs: [{}, {}] }] as chrome.windows.Window[];
    await arrive({ id: 7, pendingUrl: "https://example.com/" });
    await arrive({ id: 8, openerTabId: 3, pendingUrl: "https://example.com/" });
    await arrive({ id: 9, pendingUrl: "chrome://newtab/" });
    expect(sendNativeMessage.mock.calls.filter(([, request]) => request.operation === "claimPlacements")).toHaveLength(1);
    expect(moveTab).not.toHaveBeenCalled();
    expect(createWindow).not.toHaveBeenCalled();
  });

  test("the display choice is saved and confirmed", async () => {
    const status = await new Promise<ExtensionStatus>((resolve) => {
      listeners.message!({ type: "SET_PROFILE_DISPLAY", profileDirectory: "Profile 1", display: "DELL U2720Q" }, {},
        (response) => resolve(response as ExtensionStatus));
    });
    expect(status.snapshot?.profileDisplays).toEqual({ "Profile 1": "DELL U2720Q" });
  });
});
