import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ExtensionStatus, RouterConfig } from "../src/shared/types";

async function setup(missingProfile = false, overrides: Partial<ExtensionStatus> = {}, userAgent?: string) {
  const window = new Window({
    settings: { disableCSSFileLoading: true, disableJavaScriptFileLoading: true, ...(userAgent ? { navigator: { userAgent } } : {}) },
  });
  const html = await Bun.file(new URL("../options.html", import.meta.url)).text();
  window.document.write(html.replace(/<script[^>]*><\/script>/g, ""));
  const style = window.document.createElement("style");
  style.textContent = await Bun.file(new URL("../options.css", import.meta.url)).text();
  window.document.head.append(style);
  await window.happyDOM.waitUntilComplete();
  const status: ExtensionStatus = {
    connected: true, profileRoutingEnabled: true, lastError: null, lastErrorCode: null, lastSyncAt: 1,
    profileBinding: "Default", profiles: [{ directory: "Default", displayName: "Personal" }, { directory: "Profile 1", displayName: "Work" }], extensionId: "test",
    snapshot: { schemaVersion: 1, revision: 1, enabled: true, rules: [
      { id: "one", name: "", enabled: true, matchType: "contains", pattern: "example.com", targetProfileDirectory: "Default" },
    ] },
  };
  Object.assign(status, overrides);
  const opened: string[] = [];
  if (missingProfile) status.snapshot!.rules.push({ id: "missing", name: "", enabled: true,
    matchType: "contains", pattern: "missing.example", targetProfileDirectory: "Deleted" });
  let finish!: () => void;
  let rejectSave = false;
  const writes: RouterConfig[] = [];
  const profileWrites: { directory: string; enabled: boolean }[] = [];
  Object.assign(window, { structuredClone, chrome: { runtime: { sendMessage: async (message: { type: string; config: RouterConfig; enabled: boolean; profileDirectory: string }) => {
    if (message.type === "OPEN_PRIVACY_SETTINGS") { opened.push(message.type); return { ok: true }; }
    if (message.type === "SET_PROFILE_ROUTING") {
      profileWrites.push({ directory: message.profileDirectory, enabled: message.enabled });
      status.snapshot!.profileRouting = { ...status.snapshot!.profileRouting, [message.profileDirectory]: message.enabled };
      if (message.profileDirectory === status.profileBinding) status.profileRoutingEnabled = message.enabled;
    }
    if (message.type === "SAVE_CONFIG") {
      writes.push(structuredClone(message.config));
      await new Promise<void>((resolve) => { finish = resolve; });
      if (rejectSave) throw new Error("Save failed");
      status.snapshot = { ...structuredClone(message.config), revision: status.snapshot!.revision + 1 };
    }
    return structuredClone(status);
  } } } });
  const bundle = await Bun.build({ entrypoints: [new URL("../src/options.ts", import.meta.url).pathname], target: "browser", format: "iife" });
  window.eval(await bundle.outputs[0].text());
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  await flush();
  return { window, writes, profileWrites, opened, flush, finish: () => finish(), fail: () => { rejectSave = true; } };
}

describe("quiet autosave", () => {
  for (const toggleId of ["routing-enabled", "toggle-one"]) {
    test(`${toggleId} keeps rows mounted and controls undimmed during and after saving`, async () => {
      const ui = await setup();
      try {
        const { document } = ui.window;
        const row = document.querySelector(".rule-row")!;
        const toggle = document.getElementById(toggleId) as unknown as HTMLInputElement;
        toggle.checked = false;
        toggle.dispatchEvent(new ui.window.Event("change") as unknown as Event);
        await ui.flush();
        expect(document.querySelector(".rule-row") === row).toBe(true);
        expect(ui.window.getComputedStyle(toggle as never).opacity).toBe("1");
        expect(document.getElementById("save-status")).toBeNull();
        expect(document.getElementById("refresh-button")).toBeNull();
        expect(document.getElementById("routing-state")).toBeNull();
        ui.finish();
        await ui.flush();
        expect(document.querySelector(".rule-row") === row).toBe(true);
        expect(toggle.checked).toBe(false);
        // A second toggle must update the live draft, not a detached rule object.
        toggle.checked = true;
        toggle.dispatchEvent(new ui.window.Event("change") as unknown as Event);
        await ui.flush();
        expect(ui.writes).toHaveLength(2);
        expect(toggleId === "routing-enabled" ? ui.writes[1].enabled : ui.writes[1].rules[0].enabled).toBe(true);
        ui.finish();
        await ui.flush();
      } finally { await ui.window.happyDOM.close(); }
    });
  }

  test("a failed save is reconciled and exposes recovery only in the top notice", async () => {
    const ui = await setup();
    try {
      ui.fail();
      const toggle = ui.window.document.getElementById("routing-enabled")!;
      (toggle as unknown as HTMLInputElement).checked = false;
      toggle.dispatchEvent(new ui.window.Event("change"));
      await ui.flush();
      ui.finish();
      await ui.flush();
      expect(ui.window.document.getElementById("connection-notice")!.hasAttribute("hidden")).toBe(false);
      expect(ui.window.document.getElementById("connection-message")!.textContent).toContain("weren’t saved");
      expect(ui.window.document.getElementById("refresh-button")).toBeNull();
    } finally { await ui.window.happyDOM.close(); }
  });
});


test("current-profile control saves independently on the Rules page", async () => {
  const ui = await setup();
  try {
    const toggle = ui.window.document.getElementById("profile-toggle-Default");
    expect(toggle).not.toBeNull();
    const control = toggle as unknown as HTMLInputElement;
    const row = ui.window.document.querySelector(".rule-row");
    expect(control.checked).toBe(true);
    control.checked = false;
    toggle!.dispatchEvent(new ui.window.Event("change"));
    await ui.flush();
    expect(ui.profileWrites).toEqual([{ directory: "Default", enabled: false }]);
    expect(ui.writes).toEqual([]);
    expect(control.checked).toBe(false);
    expect(ui.window.document.querySelector(".rule-row") === row).toBe(true);
    expect((ui.window.document.getElementById("routing-enabled") as unknown as HTMLInputElement).checked).toBe(true);
  } finally { await ui.window.happyDOM.close(); }
});

test("global pause shows the profile control off and resumes its saved preference", async () => {
  const ui = await setup();
  try {
    const local = ui.window.document.getElementById("profile-toggle-Default") as unknown as HTMLInputElement;
    expect(local).not.toBeNull();
    const global = ui.window.document.getElementById("routing-enabled")!;
    (global as unknown as HTMLInputElement).checked = false;
    global.dispatchEvent(new ui.window.Event("change"));
    await ui.flush();
    ui.finish();
    await ui.flush();
    expect(local.checked).toBe(false);
    expect(local.disabled).toBe(true);
    (global as unknown as HTMLInputElement).checked = true;
    global.dispatchEvent(new ui.window.Event("change"));
    await ui.flush();
    ui.finish();
    await ui.flush();
    expect(local.checked).toBe(true);
    expect(local.disabled).toBe(false);
    expect(ui.profileWrites).toEqual([]);
  } finally { await ui.window.happyDOM.close(); }
});


test("tabs preserve rule drafts and support keyboard navigation", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    const rulesTab = doc.getElementById("rules-tab")!;
    const profilesTab = doc.getElementById("profiles-tab")!;
    expect(rulesTab).not.toBeNull();
    expect(profilesTab).not.toBeNull();
    const pattern = doc.getElementById("pattern-one") as unknown as HTMLInputElement;
    pattern.value = "unfinished.example";
    rulesTab.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(profilesTab.getAttribute("aria-selected")).toBe("true");
    expect(doc.getElementById("rules-panel")!.hasAttribute("hidden")).toBe(true);
    expect(doc.getElementById("profiles-panel")!.hasAttribute("hidden")).toBe(false);
    profilesTab.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(rulesTab.getAttribute("aria-selected")).toBe("true");
    expect(doc.getElementById("pattern-one") as unknown === pattern).toBe(true);
    expect(pattern.value).toBe("unfinished.example");
  } finally { await ui.window.happyDOM.close(); }
});

test("Profiles can change another profile without changing this profile or shared rules", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    const other = doc.getElementById("profile-toggle-Profile 1") as unknown as HTMLInputElement;
    expect(other).not.toBeNull();
    other.checked = false;
    other.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    expect(ui.profileWrites).toEqual([{ directory: "Profile 1", enabled: false }]);
    expect(ui.writes).toEqual([]);
    expect(other.checked).toBe(false);
    expect((doc.getElementById("profile-toggle-Default") as unknown as HTMLInputElement).checked).toBe(true);
  } finally { await ui.window.happyDOM.close(); }
});


test("an unavailable destination stays inactive without blocking unrelated saves or reassignment", async () => {
  const ui = await setup(true);
  try {
    const doc = ui.window.document;
    const missing = doc.getElementById("toggle-missing") as unknown as HTMLInputElement;
    expect(missing.checked).toBe(false);
    expect(missing.disabled).toBe(true);
    const valid = doc.getElementById("toggle-one") as unknown as HTMLInputElement;
    valid.checked = false;
    valid.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    expect(ui.writes).toHaveLength(1);
    expect(ui.writes[0].rules.find(rule => rule.id === "missing")?.targetProfileDirectory).toBe("Deleted");
    ui.finish(); await ui.flush();
    const target = doc.getElementById("target-missing") as unknown as HTMLSelectElement;
    target.value = "Default";
    target.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    expect(ui.writes).toHaveLength(2);
    expect(ui.writes[1].rules.find(rule => rule.id === "missing")?.targetProfileDirectory).toBe("Default");
    ui.finish(); await ui.flush();
    expect(missing.disabled).toBe(false);
    expect(missing.checked).toBe(true);
  } finally { await ui.window.happyDOM.close(); }
});

describe("browser data permission", () => {
  const denied: Partial<ExtensionStatus> = {
    connected: false,
    snapshot: null,
    lastError: "macOS is blocking access to Google Chrome data. Go to \uf8ff → System Settings → Privacy & Security → Files & Folders → Profile Link Router, then turn on Google Chrome.",
    lastErrorCode: "browserAccessDenied",
  };
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

  test("macOS shows the exact settings path with a button that opens Privacy & Security", async () => {
    const ui = await setup(false, denied, mac);
    try {
      const doc = ui.window.document;
      expect(doc.getElementById("connection-title")!.hasAttribute("hidden")).toBe(false);
      expect(doc.getElementById("connection-message")!.textContent).toContain("Files & Folders → Profile Link Router");
      const button = doc.getElementById("privacy-button") as unknown as HTMLButtonElement;
      expect(button.hasAttribute("hidden")).toBe(false);
      button.dispatchEvent(new ui.window.Event("click") as unknown as Event);
      await ui.flush();
      expect(ui.opened).toEqual(["OPEN_PRIVACY_SETTINGS"]);
    } finally { await ui.window.happyDOM.close(); }
  });

  test("other errors and other systems show only the message", async () => {
    for (const [overrides, agent] of [[{ ...denied, lastErrorCode: null }, mac], [denied, undefined]] as const) {
      const ui = await setup(false, overrides, agent);
      try {
        const doc = ui.window.document;
        expect(doc.getElementById("connection-notice")!.hasAttribute("hidden")).toBe(false);
        expect(doc.getElementById("privacy-button")!.hasAttribute("hidden")).toBe(true);
        expect(doc.getElementById("connection-title")!.hasAttribute("hidden")).toBe(true);
      } finally { await ui.window.happyDOM.close(); }
    }
  });
});
