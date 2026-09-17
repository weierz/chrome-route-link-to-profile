import type { ChromeProfile, ExtensionStatus, RouteRule, RouterConfig, RuleSnapshot } from "./shared/types";

let config: RouterConfig | null = null;
let savedConfig: RouterConfig | null = null;
let profiles: ChromeProfile[] = [];
let currentProfile: string | null = null;
let connected = false;
let busy = false;
let saveUnverified = false;
let editingRuleId: string | null = null;
let returnFocusId = "add-rule-button";
let editorSnapshot = "";

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!(found instanceof HTMLElement)) throw new Error(`Missing options element: ${id}`);
  return found as T;
}

function configFromSnapshot(snapshot: RuleSnapshot): RouterConfig {
  return { ...structuredClone(snapshot), defaultAction: "chrome-normal" };
}

function isDirty(): boolean {
  return config !== null && savedConfig !== null && JSON.stringify(config) !== JSON.stringify(savedConfig);
}

function setStatus(message: string, tone: "neutral" | "error" = "neutral"): void {
  const status = element<HTMLParagraphElement>("save-status");
  status.textContent = message;
  status.dataset.tone = tone;
}

function updateControls(): void {
  const dirty = isDirty();
  const editable = !!config && connected && profiles.length > 0 && !busy && !saveUnverified;
  for (const id of ["add-rule-button", "empty-add-button", "routing-enabled"]) {
    element<HTMLButtonElement | HTMLInputElement>(id).disabled = !editable;
  }
  element<HTMLButtonElement>("save-button").disabled = !dirty || !editable;
  element<HTMLButtonElement>("discard-button").disabled = busy || saveUnverified;
  element<HTMLButtonElement>("refresh-button").disabled = busy || (dirty && !saveUnverified);
  element<HTMLButtonElement>("retry-button").disabled = busy || (dirty && !saveUnverified);
  element<HTMLDivElement>("save-actions").hidden = !dirty;
  element<HTMLButtonElement>("refresh-button").hidden = dirty && !saveUnverified;
  element<HTMLButtonElement>("refresh-button").textContent = saveUnverified ? "Check saved rules" : "Refresh";
  document.querySelector<HTMLElement>(".page-footer")!.dataset.dirty = String(dirty);
  for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement>(".rule-controls input, .rule-controls button")) {
    control.disabled = !editable;
  }
  element<HTMLOListElement>("rules-list").setAttribute("aria-busy", String(busy));
}

function markDirty(): void {
  updateControls();
  setStatus(isDirty() ? "Unsaved changes" : "All changes saved");
}

function option(value: string, label: string): HTMLOptionElement {
  const item = document.createElement("option");
  item.value = value;
  item.textContent = label;
  return item;
}

function profileLabel(profile: ChromeProfile): string {
  const duplicate = profiles.filter((item) => item.displayName === profile.displayName).length > 1;
  return duplicate ? `${profile.displayName} · ${profile.directory}` : profile.displayName;
}

function textNode(tag: string, className: string, text: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function renderRule(rule: RouteRule): HTMLLIElement {
  const row = document.createElement("li");
  row.className = "rule-row";
  row.dataset.enabled = String(rule.enabled);
  const profile = profiles.find((item) => item.directory === rule.targetProfileDirectory);
  row.dataset.missing = String(!profile);

  const match = document.createElement("div");
  match.className = "rule-match";
  const mode = rule.matchType === "equals" ? "Exact URL" : "URL contains";
  match.append(textNode("span", "rule-pattern", rule.pattern));
  match.append(textNode("span", "rule-description", [mode, rule.name, !rule.enabled ? "Off" : ""].filter(Boolean).join(" · ")));

  const arrow = textNode("span", "route-arrow", "→");
  arrow.setAttribute("aria-hidden", "true");
  const destination = document.createElement("div");
  destination.className = "rule-destination";
  const label = profile ? profileLabel(profile) : `${rule.targetProfileDirectory} (unavailable)`;
  const avatar = textNode("span", "profile-avatar", (profile?.displayName || "?").slice(0, 1).toUpperCase());
  avatar.setAttribute("aria-hidden", "true");
  destination.append(avatar, textNode("span", "profile-name", label));

  const controls = document.createElement("div");
  controls.className = "rule-controls";
  const enabledLabel = document.createElement("label");
  enabledLabel.className = "switch-control";
  const enabled = document.createElement("input");
  enabled.id = `toggle-${rule.id}`;
  enabled.type = "checkbox";
  enabled.className = "switch";
  enabled.setAttribute("role", "switch");
  enabled.setAttribute("aria-label", `Enable rule for ${rule.pattern}`);
  enabled.checked = rule.enabled;
  enabled.addEventListener("change", () => {
    if (busy) return;
    rule.enabled = enabled.checked;
    renderRules();
    element<HTMLInputElement>(enabled.id).focus();
    markDirty();
  });
  enabledLabel.append(enabled);
  const edit = document.createElement("button");
  edit.id = `edit-${rule.id}`;
  edit.type = "button";
  edit.className = "edit-button";
  edit.title = `Edit ${rule.name || rule.pattern}`;
  edit.setAttribute("aria-label", `Edit rule for ${rule.pattern}`);
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("fill", "none");
  icon.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "m6 3 5 5-5 5");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  icon.append(path);
  edit.append(icon);
  edit.addEventListener("click", () => openEditor(rule.id));
  controls.append(enabledLabel, edit);
  row.append(match, arrow, destination, controls);
  return row;
}

function renderRules(): void {
  const rules = config?.rules ?? [];
  element<HTMLOListElement>("rules-list").replaceChildren(...rules.map(renderRule));
  element<HTMLDivElement>("empty-state").hidden = !config || rules.length !== 0;
  element<HTMLDivElement>("loading-state").hidden = config !== null;
  element<HTMLInputElement>("routing-enabled").checked = config?.enabled ?? false;
  element<HTMLElement>("routing-state").textContent = config?.enabled ? "On" : "Off";
  element<HTMLElement>("routing-description").textContent = config?.enabled
    ? "Open matching links in their assigned profiles."
    : "Routing is paused. Your rules are kept below.";
  updateControls();
}

function renderStatus(status: ExtensionStatus): void {
  connected = status.connected;
  currentProfile = status.profileBinding;
  const profile = profiles.find((item) => item.directory === currentProfile);
  const profileElement = element<HTMLElement>("current-profile");
  profileElement.replaceChildren();
  if (profile) {
    profileElement.append("This profile: ", textNode("strong", "", profileLabel(profile)));
  } else {
    profileElement.textContent = "Current profile unavailable";
  }
  const issue = status.lastError || (!connected
    ? "Couldn’t connect. Open the Profile Traffic Control app, then try again."
    : !currentProfile
      ? "Chrome couldn’t identify this profile. Sign in to Chrome with a unique account, then try again. Links will open here until the profile is identified."
      : null);
  element<HTMLElement>("connection-notice").hidden = !issue;
  element<HTMLElement>("connection-message").textContent = issue || "";
}

function editorValues(): string {
  return JSON.stringify([...new FormData(element<HTMLFormElement>("rule-form")).entries()]);
}

function updatePatternHelp(): void {
  element<HTMLInputElement>("rule-pattern").setCustomValidity("");
  const exact = element<HTMLSelectElement>("rule-match-type").value === "equals";
  element<HTMLElement>("pattern-help").textContent = exact
    ? "Use the full URL, including https://. The whole URL must match."
    : "Matches this text anywhere in the full URL.";
  element<HTMLInputElement>("rule-pattern").placeholder = exact ? "https://example.com/" : "example.com";
}

function openEditor(id: string | null = null): void {
  if (!config || busy || saveUnverified || !connected || !profiles.length) return;
  const rule = config.rules.find((item) => item.id === id);
  editingRuleId = rule?.id ?? null;
  returnFocusId = rule ? `edit-${rule.id}` : "add-rule-button";
  element<HTMLElement>("dialog-title").textContent = rule ? "Edit rule" : "Add rule";
  element<HTMLButtonElement>("apply-rule-button").textContent = rule ? "Apply changes" : "Add rule";
  element<HTMLButtonElement>("delete-rule-button").hidden = !rule;
  element<HTMLInputElement>("rule-name").value = rule?.name ?? "";
  element<HTMLInputElement>("rule-pattern").value = rule?.pattern ?? "";
  element<HTMLInputElement>("rule-pattern").setCustomValidity("");
  element<HTMLSelectElement>("rule-match-type").value = rule?.matchType ?? "contains";
  const target = element<HTMLSelectElement>("rule-target");
  target.replaceChildren(...profiles.map((profile) => option(profile.directory, profileLabel(profile))));
  if (rule && !profiles.some((profile) => profile.directory === rule.targetProfileDirectory)) {
    const missing = option(rule.targetProfileDirectory, `${rule.targetProfileDirectory} (unavailable)`);
    missing.disabled = true;
    target.prepend(missing);
  }
  target.value = rule?.targetProfileDirectory ?? currentProfile ?? profiles[0].directory;
  target.setCustomValidity("");
  const position = element<HTMLSelectElement>("rule-position");
  const count = config.rules.length + (rule ? 0 : 1);
  position.replaceChildren(...Array.from({ length: count }, (_, index) => option(String(index), index === 0 ? "1 — first" : String(index + 1))));
  position.value = String(rule ? config.rules.indexOf(rule) : count - 1);
  updatePatternHelp();
  editorSnapshot = editorValues();
  element<HTMLDialogElement>("rule-dialog").showModal();
}

function applyEditor(event: SubmitEvent): void {
  event.preventDefault();
  if (!config || busy) return;
  const pattern = element<HTMLInputElement>("rule-pattern");
  const exact = element<HTMLSelectElement>("rule-match-type").value === "equals";
  let validURL = false;
  try { validURL = ["http:", "https:"].includes(new URL(pattern.value.trim()).protocol); } catch { /* A contains pattern need not be a URL. */ }
  pattern.setCustomValidity(!pattern.value.trim() ? "Enter text to match in the URL." : exact && !validURL ? "Enter a full HTTP or HTTPS URL, such as https://example.com/." : "");
  const target = element<HTMLSelectElement>("rule-target");
  target.setCustomValidity(profiles.some((profile) => profile.directory === target.value) ? "" : "Choose an available Chrome profile.");
  if (!element<HTMLFormElement>("rule-form").reportValidity()) return;
  const existing = config.rules.find((rule) => rule.id === editingRuleId);
  const rule: RouteRule = {
    id: existing?.id ?? crypto.randomUUID(),
    name: element<HTMLInputElement>("rule-name").value.trim(),
    enabled: existing?.enabled ?? true,
    matchType: element<HTMLSelectElement>("rule-match-type").value as RouteRule["matchType"],
    pattern: pattern.value.trim(),
    targetProfileDirectory: target.value,
  };
  config.rules = config.rules.filter((item) => item.id !== rule.id);
  config.rules.splice(Number(element<HTMLSelectElement>("rule-position").value), 0, rule);
  returnFocusId = `edit-${rule.id}`;
  renderRules();
  markDirty();
  element<HTMLDialogElement>("rule-dialog").close();
}

function deleteRule(): void {
  if (!config || !editingRuleId || busy) return;
  const index = config.rules.findIndex((rule) => rule.id === editingRuleId);
  config.rules = config.rules.filter((rule) => rule.id !== editingRuleId);
  const next = config.rules[Math.min(index, config.rules.length - 1)];
  returnFocusId = next ? `edit-${next.id}` : "add-rule-button";
  renderRules();
  markDirty();
  element<HTMLDialogElement>("rule-dialog").close();
  setStatus(isDirty() ? "Rule removed. Save to apply, or discard to undo." : "All changes saved");
}

function assertStatus(value: unknown): ExtensionStatus {
  if (!value || typeof value !== "object") throw new Error("The extension did not respond. Try refreshing.");
  if ((value as Record<string, unknown>).ok === false) {
    throw new Error(String((value as Record<string, unknown>).error ?? "The extension request failed."));
  }
  return value as ExtensionStatus;
}

async function loadRules(): Promise<void> {
  if (busy || (isDirty() && !saveUnverified)) return;
  busy = true;
  updateControls();
  setStatus("Loading rules…");
  try {
    const status = assertStatus(await chrome.runtime.sendMessage({ type: "REFRESH" }));
    profiles = status.profiles;
    renderStatus(status);
    if (!status.snapshot) throw new Error(status.lastError || "Couldn’t load rules. Try again.");
    if (saveUnverified && !status.connected) throw new Error("Saved rules could not be checked.");
    const snapshotConfig = configFromSnapshot(status.snapshot);
    const checkingSave = saveUnverified;
    if (checkingSave && config) {
      // Keep the draft while comparing it with a fresh native readback.
      config.revision = snapshotConfig.revision;
    } else {
      config = snapshotConfig;
    }
    savedConfig = structuredClone(snapshotConfig);
    saveUnverified = false;
    renderRules();
    setStatus(checkingSave
      ? isDirty() ? "Your draft has not been saved. Try saving again, or discard it." : "Changes saved and verified."
      : status.connected ? "All changes saved" : "Showing the last saved rules.");
  } catch (error) {
    setStatus(saveUnverified
      ? "Couldn’t confirm the saved rules. Keep this page open and use Check saved rules to retry."
      : error instanceof Error ? error.message : "Couldn’t load rules.", "error");
    if (!config) {
      element<HTMLDivElement>("loading-state").textContent = "Rules couldn’t be loaded. Resolve the issue above, then try again.";
      element<HTMLElement>("routing-state").textContent = "Unavailable";
      element<HTMLElement>("routing-description").textContent = "Routing is unavailable until your rules can be loaded.";
    }
  } finally {
    busy = false;
    updateControls();
  }
}

async function saveRules(): Promise<void> {
  if (!config || busy || saveUnverified || !isDirty()) return;
  const invalid = config.rules.find((rule) => !rule.pattern.trim() || !profiles.some((profile) => profile.directory === rule.targetProfileDirectory));
  if (invalid) {
    setStatus(`Choose a valid pattern and profile for “${invalid.name || invalid.pattern}”.`, "error");
    openEditor(invalid.id);
    return;
  }
  busy = true;
  updateControls();
  setStatus("Saving changes…");
  try {
    const status = assertStatus(await chrome.runtime.sendMessage({ type: "SAVE_CONFIG", config: structuredClone(config) }));
    if (!status.snapshot) throw new Error("The saved rules weren’t returned. Refresh to check before trying again.");
    config = configFromSnapshot(status.snapshot);
    savedConfig = structuredClone(config);
    profiles = status.profiles;
    renderStatus(status);
    renderRules();
    setStatus("Saved. Other profiles update within a minute.");
    element<HTMLButtonElement>("add-rule-button").focus();
  } catch (error) {
    saveUnverified = true;
    setStatus("Checking whether your changes were saved…");
  } finally {
    busy = false;
    updateControls();
    if (!isDirty()) element<HTMLButtonElement>("add-rule-button").focus();
  }
  if (saveUnverified) await loadRules();
}

function discardChanges(): void {
  if (!savedConfig || busy || saveUnverified) return;
  config = structuredClone(savedConfig);
  renderRules();
  setStatus("Changes discarded");
  element<HTMLButtonElement>("add-rule-button").focus();
}

document.addEventListener("DOMContentLoaded", () => {
  element<HTMLInputElement>("routing-enabled").addEventListener("change", (event) => {
    const input = event.currentTarget;
    if (config && !busy && input instanceof HTMLInputElement) {
      config.enabled = input.checked;
      renderRules();
      markDirty();
    }
  });
  for (const id of ["add-rule-button", "empty-add-button"]) element<HTMLButtonElement>(id).addEventListener("click", () => openEditor());
  for (const id of ["refresh-button", "retry-button"]) element<HTMLButtonElement>(id).addEventListener("click", () => { void loadRules(); });
  element<HTMLButtonElement>("discard-button").addEventListener("click", discardChanges);
  element<HTMLButtonElement>("save-button").addEventListener("click", () => { void saveRules(); });
  element<HTMLFormElement>("rule-form").addEventListener("submit", applyEditor);
  element<HTMLButtonElement>("cancel-rule-button").addEventListener("click", () => element<HTMLDialogElement>("rule-dialog").close());
  element<HTMLButtonElement>("delete-rule-button").addEventListener("click", deleteRule);
  element<HTMLSelectElement>("rule-match-type").addEventListener("change", updatePatternHelp);
  element<HTMLInputElement>("rule-pattern").addEventListener("input", (event) => (event.currentTarget as HTMLInputElement).setCustomValidity(""));
  element<HTMLSelectElement>("rule-target").addEventListener("change", (event) => (event.currentTarget as HTMLSelectElement).setCustomValidity(""));
  element<HTMLDialogElement>("rule-dialog").addEventListener("close", () => {
    document.getElementById(returnFocusId)?.focus();
    editingRuleId = null;
  });
  window.addEventListener("beforeunload", (event) => {
    if (isDirty() || (element<HTMLDialogElement>("rule-dialog").open && editorValues() !== editorSnapshot)) event.preventDefault();
  });
  void loadRules();
});
