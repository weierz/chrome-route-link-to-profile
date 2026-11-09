import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ExtensionStatus, RouterConfig } from "../src/shared/types";

async function setup(missingProfile = false, overrides: Partial<ExtensionStatus> = {}, userAgent?: string, session: Record<string, unknown> = {},
  displays: { id: string; name: string; isInternal: boolean; bounds: { left: number; top: number; width: number; height: number } }[] = []) {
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
  const displayWrites: { directory: string; display: string | null }[] = [];
  const storageListeners: ((changes: Record<string, { newValue?: unknown }>, area: string) => void)[] = [];
  const storage = {
    session: {
      get: async (key: string) => ({ [key]: session[key] }),
      remove: async (key: string) => { delete session[key]; },
    },
    onChanged: { addListener: (listener: (typeof storageListeners)[number]) => { storageListeners.push(listener); } },
  };
  const suggest = async (url: string) => {
    session.ruleSuggestion = { url, at: Date.now() };
    for (const listener of storageListeners) listener({ ruleSuggestion: { newValue: session.ruleSuggestion } }, "session");
    await flush();
  };
  const system = { display: { getInfo: async () => displays, onDisplayChanged: { addListener() {} } } };
  Object.assign(window, { structuredClone, chrome: { storage, system, runtime: { sendMessage: async (message: { type: string; config: RouterConfig; enabled: boolean; profileDirectory: string; display: string | null }) => {
    if (message.type === "OPEN_PRIVACY_SETTINGS") { opened.push(message.type); return { ok: true }; }
    if (message.type === "GET_DISPLAY_MAKERS") return { ok: true, displays: [{ name: "DELL U2720Q", maker: "Dell" }, { name: "Q24V4W1G5", maker: "AOC" }] };
    if (message.type === "SET_PROFILE_DISPLAY") {
      displayWrites.push({ directory: message.profileDirectory, display: message.display });
      const profileDisplays = { ...status.snapshot!.profileDisplays };
      if (message.display) profileDisplays[message.profileDirectory] = message.display;
      else delete profileDisplays[message.profileDirectory];
      status.snapshot = { ...status.snapshot!, revision: status.snapshot!.revision + 1, profileDisplays };
    }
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
  return { window, writes, profileWrites, displayWrites, opened, flush, session, suggest, finish: () => finish(), fail: () => { rejectSave = true; } };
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
        expect(ui.window.getComputedStyle(toggle as never).opacity).not.toBe("0.45");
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


test("current-profile control saves independently of shared rules", async () => {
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


test("rules render as an ordered table with profile colors", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    expect(doc.querySelector("[role=tablist]")).toBeNull();
    expect([...doc.querySelectorAll("#profiles-list .profile-cell")].map((item) => item.getAttribute("data-color"))).toEqual(["0", "1"]);
    expect(doc.querySelector(".rule-row .destination")!.getAttribute("data-color")).toBe("0");
    expect(doc.getElementById("handle-one")!.textContent).toBe("1");
    expect(doc.getElementById("rules-count")!.textContent).toBe("1");
    expect(doc.getElementById("routing-title")!.textContent).toBe("Routing on");
    expect(doc.getElementById("current-profile")!.textContent).toBe("This profile: Personal");
  } finally { await ui.window.happyDOM.close(); }
});

test("arrow keys on a rule's handle reorder and save the rules", async () => {
  const ui = await setup(true);
  try {
    const doc = ui.window.document;
    doc.getElementById("handle-one")!.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await ui.flush();
    expect([...doc.querySelectorAll(".rule-row")].map((row) => row.getAttribute("data-id"))).toEqual(["missing", "one"]);
    expect(ui.writes.at(-1)!.rules.map((rule) => rule.id)).toEqual(["missing", "one"]);
    expect(doc.activeElement?.id).toBe("handle-one");
    ui.finish(); await ui.flush();
  } finally { await ui.window.happyDOM.close(); }
});

test("dropdowns open a styled menu that changes the underlying select", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    const target = doc.getElementById("target-one") as unknown as HTMLSelectElement;
    target.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }) as unknown as Event);
    const menu = doc.getElementById("select-menu")!;
    expect(menu.hasAttribute("hidden")).toBe(false);
    const items = [...menu.querySelectorAll(".menu-item")];
    expect(items.map((item) => item.textContent)).toEqual(["Personal", "Work"]);
    expect(items[0].getAttribute("aria-selected")).toBe("true");
    items[1].dispatchEvent(new ui.window.Event("click"));
    await ui.flush();
    expect(menu.hasAttribute("hidden")).toBe(true);
    expect(target.value).toBe("Profile 1");
    expect(ui.writes.at(-1)!.rules[0].targetProfileDirectory).toBe("Profile 1");
    ui.finish(); await ui.flush();
  } finally { await ui.window.happyDOM.close(); }
});

test("a rule converts its URL on a line under its pattern", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    const row = doc.querySelector('[data-id="one"]')!;
    const line = row.querySelector(".convert-line") as unknown as HTMLElement;
    const add = row.querySelector(".add-convert") as unknown as HTMLButtonElement;
    const url = doc.getElementById("url-one") as unknown as HTMLInputElement;
    const error = row.querySelector(".url-error") as unknown as HTMLElement;
    expect(line.hidden).toBe(true);
    add.click();
    expect(line.hidden).toBe(false);
    url.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    expect(line.hidden).toBe(true);
    add.click();
    url.value = "https://www.example.com/";
    url.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    await ui.flush();
    expect(ui.writes).toHaveLength(0);
    expect(error.textContent).toContain("converted again");
    expect(url.value).toBe("https://www.example.com/");
    url.value = "https://chat.deepseek.com";
    url.dispatchEvent(new ui.window.Event("input") as unknown as Event);
    expect(error.hidden).toBe(true);
    url.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    await ui.flush();
    expect(ui.writes.at(-1)!.rules[0]).toMatchObject({ targetProfileDirectory: "Default", targetURL: "https://chat.deepseek.com/" });
    ui.finish(); await ui.flush();
    const saved = doc.getElementById("url-one") as unknown as HTMLInputElement;
    expect(saved.value).toBe("https://chat.deepseek.com/");
    expect((saved.closest(".convert-line") as unknown as HTMLElement).hidden).toBe(false);
    saved.value = "";
    saved.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    await ui.flush();
    expect(ui.writes.at(-1)!.rules[0].targetURL).toBeUndefined();
    ui.finish(); await ui.flush();
  } finally { await ui.window.happyDOM.close(); }
});

test("conversions that would send URLs back and forth between rules are refused", async () => {
  const ui = await setup(false, { snapshot: { schemaVersion: 1, revision: 1, enabled: true, rules: [
    { id: "x", name: "", enabled: true, matchType: "startsWith", pattern: "twitter.com/", targetProfileDirectory: "Default", targetURL: "https://x.com/" },
    { id: "one", name: "", enabled: true, matchType: "contains", pattern: "example.com", targetProfileDirectory: "Default" },
  ] } });
  try {
    const doc = ui.window.document;
    doc.getElementById("add-rule-button")!.dispatchEvent(new ui.window.Event("click"));
    (doc.getElementById("rule-match-type") as unknown as HTMLSelectElement).value = "contains";
    (doc.getElementById("rule-pattern") as unknown as HTMLInputElement).value = "x.com";
    (doc.getElementById("rule-url") as unknown as HTMLInputElement).value = "https://twitter.com/";
    doc.getElementById("rule-form")!.dispatchEvent(new ui.window.Event("submit", { cancelable: true }));
    await ui.flush();
    expect(ui.writes).toHaveLength(0);
    expect(doc.getElementById("rule-url-error")!.textContent).toBe("Rules 1 → 2 → 1 would keep converting each other’s URLs.");
    doc.getElementById("cancel-rule-button")!.dispatchEvent(new ui.window.Event("click"));

    const url = doc.getElementById("url-one") as unknown as HTMLInputElement;
    (doc.querySelector('[data-id="one"] .add-convert') as unknown as HTMLButtonElement).click();
    url.value = "https://twitter.com/";
    url.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    await ui.flush();
    expect(ui.writes).toHaveLength(1);
    ui.finish(); await ui.flush();

    const xURL = doc.getElementById("url-x") as unknown as HTMLInputElement;
    xURL.value = "https://www.example.com/";
    xURL.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    await ui.flush();
    expect(ui.writes).toHaveLength(1);
    expect(doc.querySelector('[data-id="x"] .url-error')!.textContent).toBe("Rules 1 → 2 → 1 would keep converting each other’s URLs.");
    expect(xURL.getAttribute("aria-invalid")).toBe("true");
    xURL.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event);
    expect(xURL.value).toBe("https://x.com/");

    const pattern = doc.getElementById("pattern-one") as unknown as HTMLInputElement;
    pattern.value = "x.com";
    pattern.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    await ui.flush();
    expect(ui.writes).toHaveLength(1);
    expect(pattern.value).toBe("example.com");
    expect(doc.getElementById("connection-message")!.textContent).toContain("keep converting");
  } finally { await ui.window.happyDOM.close(); }
});

test("an older rule without a profile asks for one but keeps converting", async () => {
  const ui = await setup(false, { snapshot: { schemaVersion: 1, revision: 1, enabled: true, rules: [
    { id: "legacy", name: "", enabled: true, matchType: "equals", pattern: "https://www.deepseek.com/", targetProfileDirectory: "", targetURL: "https://chat.deepseek.com/" },
  ] } });
  try {
    const doc = ui.window.document;
    const target = doc.getElementById("target-legacy") as unknown as HTMLSelectElement;
    expect([...target.options].map((item) => item.textContent)).toEqual(["Choose profile", "Personal", "Work"]);
    expect((doc.getElementById("toggle-legacy") as unknown as HTMLInputElement).checked).toBe(true);
    const url = doc.getElementById("url-legacy") as unknown as HTMLInputElement;
    url.value = "";
    url.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    await ui.flush();
    expect(ui.writes).toHaveLength(0);
    expect(doc.querySelector('[data-id="legacy"] .url-error')!.textContent).toContain("Choose a profile");
    target.value = "Profile 1";
    target.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    expect(ui.writes.at(-1)!.rules[0]).toMatchObject({ targetProfileDirectory: "Profile 1", targetURL: "https://chat.deepseek.com/" });
    ui.finish(); await ui.flush();
  } finally { await ui.window.happyDOM.close(); }
});

test("the composer adds a rule that converts the URL and opens it in a profile", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    doc.getElementById("add-rule-button")!.dispatchEvent(new ui.window.Event("click"));
    (doc.getElementById("rule-match-type") as unknown as HTMLSelectElement).value = "equals";
    (doc.getElementById("rule-pattern") as unknown as HTMLInputElement).value = "https://www.deepseek.com/";
    (doc.getElementById("rule-target") as unknown as HTMLSelectElement).value = "Profile 1";
    (doc.getElementById("rule-url") as unknown as HTMLInputElement).value = "https://chat.deepseek.com/";
    doc.getElementById("rule-form")!.dispatchEvent(new ui.window.Event("submit", { cancelable: true }));
    await ui.flush();
    expect(ui.writes.at(-1)!.rules[0]).toMatchObject({ matchType: "equals", pattern: "https://www.deepseek.com/", targetProfileDirectory: "Profile 1", targetURL: "https://chat.deepseek.com/" });
    ui.finish(); await ui.flush();
  } finally { await ui.window.happyDOM.close(); }
});

test("the composer completes patterns from this window's tabs", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    Object.assign((ui.window as unknown as { chrome: object }).chrome, { tabs: { query: async () => [
      { url: "https://www.github.com/acme/app?tab=1", title: "acme/app" },
      { url: "https://docs.example/", title: "Docs" },
      { url: "chrome://settings/", title: "Settings" },
    ] } });
    doc.getElementById("add-rule-button")!.dispatchEvent(new ui.window.Event("click"));
    await ui.flush();
    const input = doc.getElementById("rule-pattern") as unknown as HTMLInputElement;
    const menu = doc.getElementById("pattern-menu")!;
    const labels = () => [...menu.querySelectorAll(".menu-label")].map((item) => item.textContent);
    expect(menu.hasAttribute("hidden")).toBe(false);
    expect(labels()).toEqual(["github.com", "https://www.github.com/acme/app", "docs.example"]);
    input.value = "ACME";
    input.dispatchEvent(new ui.window.Event("input") as unknown as Event);
    expect(labels()).toEqual(["https://www.github.com/acme/app"]);
    input.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "ArrowDown" }) as unknown as Event);
    expect(input.getAttribute("aria-activedescendant")).toBe("pattern-option-0");
    input.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "Enter", cancelable: true }) as unknown as Event);
    expect(input.value).toBe("https://www.github.com/acme/app");
    expect(menu.hasAttribute("hidden")).toBe(true);
  } finally { await ui.window.happyDOM.close(); }
});

test("regex patterns must compile", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    const mode = doc.querySelector(".rule-mode") as unknown as HTMLSelectElement;
    const pattern = doc.getElementById("pattern-one") as unknown as HTMLInputElement;
    mode.value = "regex";
    mode.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    expect(ui.writes.at(-1)!.rules[0].matchType).toBe("regex");
    ui.finish(); await ui.flush();
    pattern.value = "example.com/(";
    pattern.dispatchEvent(new ui.window.Event("blur") as unknown as Event);
    expect(pattern.value).toBe("example.com");
    expect(doc.getElementById("connection-message")!.textContent).toContain("valid regular expression");
  } finally { await ui.window.happyDOM.close(); }
});

test("a rule an earlier rule always matches first is flagged until it moves above it", async () => {
  const ui = await setup(false, { snapshot: { schemaVersion: 1, revision: 1, enabled: true, rules: [
    { id: "broad", name: "", enabled: true, matchType: "contains", pattern: "deepseek.com", targetProfileDirectory: "Default" },
    { id: "convert", name: "", enabled: true, matchType: "startsWith", pattern: "https://www.deepseek.com/", targetProfileDirectory: "Default", targetURL: "https://chat.deepseek.com/" },
  ] } });
  try {
    const doc = ui.window.document;
    const warning = () => doc.querySelector('[data-id="convert"] .shadow-warning')!;
    expect(warning().hasAttribute("hidden")).toBe(false);
    expect(warning().getAttribute("title")).toBe("Rule 1 matches these URLs first");
    expect(doc.querySelector('[data-id="broad"] .shadow-warning')!.hasAttribute("hidden")).toBe(true);
    doc.getElementById("handle-convert")!.dispatchEvent(new ui.window.KeyboardEvent("keydown", { key: "ArrowUp" }));
    await ui.flush();
    expect(warning().hasAttribute("hidden")).toBe(true);
    expect(doc.querySelector('[data-id="broad"] .shadow-warning')!.hasAttribute("hidden")).toBe(true);
    ui.finish(); await ui.flush();
  } finally { await ui.window.happyDOM.close(); }
});

test("deleting a rule offers undo in a toast", async () => {
  const ui = await setup();
  try {
    const doc = ui.window.document;
    doc.querySelector(".rule-delete")!.dispatchEvent(new ui.window.Event("click"));
    await ui.flush();
    expect(doc.querySelector(".rule-row")).toBeNull();
    // Controls locked by the pending save keep full opacity instead of flashing.
    expect(doc.body.getAttribute("aria-busy")).toBe("true");
    expect(doc.getElementById("empty-state")!.hasAttribute("hidden")).toBe(false);
    expect(doc.getElementById("undo-footer")!.hasAttribute("hidden")).toBe(false);
    expect(doc.getElementById("undo-message")!.textContent).toContain("example.com");
    ui.finish(); await ui.flush();
    doc.getElementById("undo-delete")!.dispatchEvent(new ui.window.Event("click"));
    await ui.flush();
    expect(doc.getElementById("pattern-one")).not.toBeNull();
    expect(doc.getElementById("undo-footer")!.hasAttribute("hidden")).toBe(true);
    expect(ui.writes.at(-1)!.rules.map((rule) => rule.id)).toEqual(["one"]);
    ui.finish(); await ui.flush();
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

describe("toolbar site suggestion", () => {
  test("opens the composer with the domain, www removed, and offers the full URL as a chip", async () => {
    const ui = await setup(false, {}, undefined, { ruleSuggestion: { url: "https://www.notion.so/team/page?x=1#top", at: 1 } });
    try {
      const { document } = ui.window;
      const form = document.getElementById("rule-form") as unknown as HTMLFormElement;
      const pattern = document.getElementById("rule-pattern") as unknown as HTMLInputElement;
      const mode = document.getElementById("rule-match-type") as unknown as HTMLSelectElement;
      const chips = () => [...document.querySelectorAll("#rule-suggestions .suggestion")] as unknown as HTMLButtonElement[];
      const checked = () => chips().map((chip) => chip.getAttribute("aria-checked"));
      expect(form.hidden).toBe(false);
      expect(pattern.value).toBe("notion.so");
      expect(mode.value).toBe("contains");
      expect(ui.session.ruleSuggestion).toBeUndefined();
      expect(document.querySelector(".composer-help")).toBeNull();
      expect(chips().map((chip) => chip.textContent)).toEqual(["notion.so", "/team/page"]);
      expect(chips()[1].title).toBe("https://www.notion.so/team/page");
      expect(checked()).toEqual(["true", "false"]);
      chips()[1].click();
      expect(pattern.value).toBe("https://www.notion.so/team/page");
      expect(mode.value).toBe("equals");
      expect(checked()).toEqual(["false", "true"]);
      chips()[0].click();
      expect(pattern.value).toBe("notion.so");
      (document.getElementById("apply-rule-button") as unknown as HTMLButtonElement).click();
      await ui.flush();
      expect(ui.writes.at(-1)!.rules[0]).toMatchObject({ matchType: "contains", pattern: "notion.so", targetProfileDirectory: "Default" });
    } finally {
      await ui.window.happyDOM.close();
    }
  });

  test("a site an existing rule covers highlights that rule and suggests this exact page", async () => {
    const ui = await setup();
    try {
      const { document } = ui.window;
      await ui.suggest("https://docs.example.com/guide?x=1");
      expect((document.getElementById("rule-form") as unknown as HTMLFormElement).hidden).toBe(false);
      expect((document.getElementById("rule-pattern") as unknown as HTMLInputElement).value).toBe("https://docs.example.com/guide");
      expect((document.getElementById("rule-match-type") as unknown as HTMLSelectElement).value).toBe("equals");
      expect([...document.querySelectorAll(".suggestion")].map((chip) => chip.getAttribute("aria-checked"))).toEqual(["false", "true"]);
      expect(document.querySelector('[data-id="one"]')!.classList.contains("suggested")).toBe(true);
    } finally {
      await ui.window.happyDOM.close();
    }
  });

  test("a page with its own exact rule only highlights that rule", async () => {
    const ui = await setup();
    try {
      const { document } = ui.window;
      (document.getElementById("add-rule-button") as unknown as HTMLButtonElement).click();
      const pattern = document.getElementById("rule-pattern") as unknown as HTMLInputElement;
      pattern.value = "https://docs.example.com/guide";
      (document.getElementById("rule-match-type") as unknown as HTMLSelectElement).value = "equals";
      (document.getElementById("apply-rule-button") as unknown as HTMLButtonElement).click();
      await ui.flush();
      ui.finish(); await ui.flush();
      const exactId = ui.writes.at(-1)!.rules.find((rule) => rule.matchType === "equals")!.id;
      await ui.suggest("https://docs.example.com/guide");
      expect((document.getElementById("rule-form") as unknown as HTMLFormElement).hidden).toBe(true);
      expect(document.querySelector(`[data-id="${exactId}"]`)!.classList.contains("suggested")).toBe(true);
    } finally {
      await ui.window.happyDOM.close();
    }
  });

  test("a click while the page is open fills a clean composer but keeps a typed draft", async () => {
    const ui = await setup();
    try {
      const { document } = ui.window;
      const pattern = document.getElementById("rule-pattern") as unknown as HTMLInputElement;
      await ui.suggest("http://localhost:3000/app");
      expect(pattern.value).toBe("localhost:3000");
      pattern.value = "my-draft";
      pattern.dispatchEvent(new ui.window.Event("input") as unknown as Event);
      expect([...document.querySelectorAll(".suggestion")].map((chip) => chip.getAttribute("aria-checked"))).toEqual(["false", "false"]);
      await ui.suggest("https://github.com/");
      expect(pattern.value).toBe("my-draft");
    } finally {
      await ui.window.happyDOM.close();
    }
  });

  test("a home page suggests only its domain, without chips", async () => {
    const ui = await setup(false, {}, undefined, { ruleSuggestion: { url: "https://www.github.com/", at: 1 } });
    try {
      const { document } = ui.window;
      expect((document.getElementById("rule-pattern") as unknown as HTMLInputElement).value).toBe("github.com");
      expect((document.getElementById("rule-suggestions") as unknown as HTMLElement).hidden).toBe(true);
    } finally {
      await ui.window.happyDOM.close();
    }
  });

  test("pages that are not websites open the plain Rules view", async () => {
    const ui = await setup(false, {}, undefined, { ruleSuggestion: { url: "chrome://newtab/", at: 1 } });
    try {
      expect((ui.window.document.getElementById("rule-form") as unknown as HTMLFormElement).hidden).toBe(true);
    } finally {
      await ui.window.happyDOM.close();
    }
  });
});

describe("display choice", () => {
  const displays = [
    { id: "2", name: "Q24V4W1G5", isInternal: false, bounds: { left: -200, top: -1440, width: 2560, height: 1440 } },
    { id: "1", name: "Built-in Retina Display", isInternal: true, bounds: { left: 0, top: 0, width: 1470, height: 956 } },
  ];

  test("is hidden with one display and offers each display with more", async () => {
    const single = await setup(false, {}, undefined, {}, [displays[1]]);
    expect(single.window.document.getElementById("displays-column")!.getAttribute("style") ?? "").toContain("hidden");
    expect(single.window.document.getElementById("profile-toggle-Default")).not.toBeNull();
    const ui = await setup(false, {}, undefined, {}, displays);
    const doc = ui.window.document;
    expect(doc.getElementById("displays-column")!.getAttribute("style") ?? "").not.toContain("hidden");
    const select = doc.getElementById("profile-display-Default") as unknown as HTMLSelectElement;
    expect([...select.options].map((item) => [item.value, item.textContent])).toEqual([
      ["", "Any display"], ["builtIn", "Built-in Retina Display · 1470×956"], ["Q24V4W1G5", "AOC Q24V4W1G5 · 2560×1440, above"],
    ]);
    select.value = "builtIn";
    select.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    expect(ui.displayWrites).toEqual([{ directory: "Default", display: "builtIn" }]);
    expect(ui.writes).toHaveLength(0);
    expect((doc.getElementById("profile-display-Default") as unknown as HTMLSelectElement).value).toBe("builtIn");
    const tag = doc.querySelector(".rule-row .display-tag")!;
    expect(tag.hasAttribute("hidden")).toBe(false);
    expect(tag.textContent).toBe("Built-in");
  });

  test("keeps a disconnected choice visible so it can be cleared", async () => {
    const ui = await setup(false, { snapshot: { schemaVersion: 1, revision: 1, enabled: true, rules: [], profileDisplays: { "Profile 1": "LG UltraFine" } } },
      undefined, {}, [displays[1]]);
    const doc = ui.window.document;
    expect(doc.getElementById("displays-column")!.getAttribute("style") ?? "").not.toContain("hidden");
    const select = doc.getElementById("profile-display-Profile 1") as unknown as HTMLSelectElement;
    expect(select.value).toBe("LG UltraFine");
    expect(select.selectedOptions[0].textContent).toBe("LG UltraFine (disconnected)");
    select.value = "";
    select.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    expect(ui.displayWrites).toEqual([{ directory: "Profile 1", display: null }]);
  });
});

test("rules no routing profile can send links to are dimmed", async () => {
  const ui = await setup(false, { snapshot: { schemaVersion: 1, revision: 1, enabled: true, rules: [
    { id: "home", name: "", enabled: true, matchType: "contains", pattern: "github.com", targetProfileDirectory: "Default" },
    { id: "work", name: "", enabled: true, matchType: "contains", pattern: "slack.com", targetProfileDirectory: "Profile 1" },
  ] } });
  try {
    const doc = ui.window.document;
    const row = (id: string) => doc.querySelector(`[data-id="${id}"]`)!;
    expect(row("home").hasAttribute("data-unreachable")).toBe(false);
    expect(row("work").hasAttribute("data-unreachable")).toBe(false);
    const personal = doc.getElementById("profile-toggle-Default") as unknown as HTMLInputElement;
    personal.checked = false;
    personal.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    // Only Personal could send links to Work, so Work's rule can't fire in Chrome.
    expect(row("work").hasAttribute("data-unreachable")).toBe(true);
    expect(row("home").hasAttribute("data-unreachable")).toBe(false);
    personal.checked = true;
    personal.dispatchEvent(new ui.window.Event("change") as unknown as Event);
    await ui.flush();
    expect(row("work").hasAttribute("data-unreachable")).toBe(false);
  } finally { await ui.window.happyDOM.close(); }
});
