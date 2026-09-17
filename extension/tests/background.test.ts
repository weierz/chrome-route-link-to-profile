import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import manifest from "../manifest.json";
import type { ExtensionStatus, NativeRequest, RuleSnapshot, RuntimeMessage } from "../src/shared/types";

type MessageListener = (
  message: RuntimeMessage,
  sender: chrome.runtime.MessageSender,
  respond: (response: unknown) => void,
) => void;

const listeners: { action?: () => void; message?: MessageListener } = {};
const originalChrome = globalThis.chrome;
const profiles = [
  { directory: "Default", displayName: "Personal" },
  { directory: "Profile 1", displayName: "Work" },
];
const snapshot: RuleSnapshot = {
  schemaVersion: 1,
  revision: 1,
  enabled: true,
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
let identifiedDirectory: string | undefined;
let identity: { id: string; email: string };
let nativeAvailable: boolean;
let nativeSnapshot: RuleSnapshot;
let rejectRuleInstall: boolean;
let dynamicRules: chrome.declarativeNetRequest.Rule[];
const openOptionsPage = mock(async () => {});
const sendNativeMessage = mock(async (_host: string, request: NativeRequest) => {
  if (!nativeAvailable) throw new Error("Native helper is unavailable.");
  switch (request.operation) {
    case "health": return { ok: true };
    case "listProfiles": return { ok: true, profiles };
    case "getRuleSnapshot": return { ok: true, snapshot: nativeSnapshot };
    case "identifyProfile": return { ok: true, profileDirectory: identifiedDirectory };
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
      onInstalled: unusedEvent(),
      onStartup: unusedEvent(),
      onMessage: { addListener: (listener: MessageListener) => { listeners.message = listener; } },
    },
    action: {
      onClicked: { addListener: (listener: () => void) => { listeners.action = listener; } },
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
      onChanged: unusedEvent(),
    },
    declarativeNetRequest: {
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
    tabs: { onRemoved: unusedEvent() },
    webNavigation: { onCommitted: unusedEvent(), onErrorOccurred: unusedEvent() },
  } as unknown as typeof chrome;
  await import("../src/background");
});

afterAll(() => { globalThis.chrome = originalChrome; });

beforeEach(() => {
  localState = { profileBinding: "Default" };
  identifiedDirectory = "Profile 1";
  identity = { id: "work-account", email: "work@example.com" };
  nativeAvailable = true;
  nativeSnapshot = structuredClone(snapshot);
  rejectRuleInstall = false;
  dynamicRules = [];
  openOptionsPage.mockClear();
  sendNativeMessage.mockClear();
});

async function message(request: RuntimeMessage): Promise<ExtensionStatus> {
  return new Promise((resolve) => {
    listeners.message!(request, {}, (response) => resolve(response as ExtensionStatus));
  });
}

describe("toolbar and automatic profile detection", () => {
  test("toolbar click opens the rules page directly, including when the helper is offline", () => {
    nativeAvailable = false;
    expect("default_popup" in manifest.action).toBe(false);
    listeners.action!();
    expect(openOptionsPage).toHaveBeenCalledTimes(1);
    expect(sendNativeMessage).not.toHaveBeenCalled();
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
