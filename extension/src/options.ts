import type { ChromeProfile, ExtensionStatus, RouteRule, RouterConfig, RuleSnapshot } from "./shared/types";

let config: RouterConfig | null = null;
let savedConfig: RouterConfig | null = null;
let profiles: ChromeProfile[] = [];
let currentProfile: string | null = null;
let profileRoutingEnabled = true;
let connected = false;
let busy = false;
let saveUnverified = false;
let saving = false;
let connectionIssue: string | null = null;
let statusMessage = "";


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
  statusMessage = tone === "error" ? message : "";
  renderNotice();
  updateControls();
}

function renderNotice(): void {
  const issue = statusMessage || connectionIssue;
  element<HTMLElement>("connection-notice").hidden = !issue;
  element<HTMLElement>("connection-message").textContent = issue || "";
}

function updateControls(): void {
  for (const input of document.querySelectorAll<HTMLInputElement>(".profile-toggle")) {
    const directory = input.dataset.directory!;
    input.checked = !!config?.enabled && (config.profileRouting?.[directory] ?? (directory === currentProfile ? profileRoutingEnabled : true));
    input.disabled = !config?.enabled || busy || !connected || saveUnverified || isDirty();
  }
  element<HTMLElement>("profiles-paused").hidden = !config || config.enabled;
  const editable = !!config && connected && profiles.length > 0 && !busy && !saveUnverified;
  for (const id of ["add-rule-button", "routing-enabled"]) {
    element<HTMLButtonElement | HTMLInputElement>(id).disabled = !editable;
  }
  element<HTMLButtonElement>("retry-button").disabled = busy;
  for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(".rule-controls input, .rule-edit, .rule-pattern, .rule-mode, .rule-destination select, #rule-form input, #rule-form select, #apply-rule-button")) {
    control.disabled = !editable || (control.matches(".rule-controls input") && control.closest(".rule-row")?.getAttribute("data-missing") === "true");
  }
  element<HTMLButtonElement>("undo-delete").hidden = !deletedRule;
  element<HTMLButtonElement>("undo-delete").disabled = !editable;
  document.querySelector("main")!.setAttribute("aria-busy", String(saving));
  element<HTMLElement>("undo-footer").hidden = !deletedRule;
}

function markDirty(): void {
  updateControls();
  setStatus(isDirty() ? "Saving…" : "");
  // Finish the current interaction before saving.
  queueMicrotask(() => { void saveRules(); });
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
  row.dataset.enabled = String(!!profile && rule.enabled);

  const match = document.createElement("div");
  match.className = "rule-match";
  const details = document.createElement("div");
  details.className = "rule-details";

  const pattern = document.createElement("input");
  pattern.type = "text";
  pattern.className = "rule-pattern";
  pattern.id = `pattern-${rule.id}`;
  pattern.value = rule.pattern;
  pattern.autocomplete = "off";
  pattern.spellcheck = false;
  pattern.setAttribute("aria-label", `URL match for ${rule.pattern}`);
  const commitPattern = () => {
    if (busy || saveUnverified || !connected) return;
    const value = pattern.value.trim();
    let valid = !!value;
    if (valid && rule.matchType === "equals") {
      try { valid = ["http:", "https:"].includes(new URL(value).protocol); } catch { valid = false; }
    }
    if (!valid) {
      pattern.value = rule.pattern;
      setStatus("URL unchanged. Enter " + (rule.matchType === "equals" ? "a full HTTP or HTTPS URL." : "text to match."), "error");
      return;
    }
    pattern.value = value;
    if (value === rule.pattern) return;
    rule.pattern = value;
    markDirty();
  };
  pattern.addEventListener("blur", commitPattern);
  pattern.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); pattern.blur(); }
    if (event.key === "Escape") { pattern.value = rule.pattern; pattern.blur(); }
  });
  details.append(pattern);
  const mode = document.createElement("select");
  mode.className = "rule-mode";
  mode.setAttribute("aria-label", "Match type for " + rule.pattern);
  mode.append(option("contains", "URL contains"), option("equals", "Exact URL"));
  mode.value = rule.matchType;
  mode.addEventListener("change", () => {
    if (busy || saveUnverified || !connected) return;
    let valid = true;
    if (mode.value === "equals") {
      try { valid = ["http:", "https:"].includes(new URL(rule.pattern).protocol); } catch { valid = false; }
    }
    if (!valid) {
      mode.value = rule.matchType;
      setStatus("Enter a full HTTP or HTTPS URL before choosing Exact URL.", "error");
      pattern.focus();
      return;
    }
    rule.matchType = mode.value as RouteRule["matchType"];
    markDirty();
  });
  details.prepend(mode);
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "rule-edit";
  edit.textContent = "×";
  edit.title = "Delete rule";
  edit.setAttribute("aria-label", "Delete rule for " + rule.pattern);
  edit.addEventListener("click", () => deleteRule(rule.id));
  match.append(details);

  const destination = document.createElement("div");
  destination.className = "rule-destination";
  const target = document.createElement("select");
  target.id = `target-${rule.id}`;
  target.setAttribute("aria-label", `Open ${rule.pattern} in profile`);
  target.replaceChildren(...profiles.map((item) => option(item.directory, profileLabel(item))));
  if (!profile) {
    const missing = option(rule.targetProfileDirectory, "Profile unavailable");
    missing.disabled = true;
    target.prepend(missing);
  }
  target.value = rule.targetProfileDirectory;
  target.addEventListener("change", () => {
    if (busy || saveUnverified || !connected) return;
    if (!profiles.some((item) => item.directory === target.value)) return;
    rule.targetProfileDirectory = target.value;
    row.dataset.missing = "false";
    row.dataset.enabled = String(rule.enabled);
    element<HTMLInputElement>(`toggle-${rule.id}`).checked = rule.enabled;
    element<HTMLInputElement>(`toggle-${rule.id}`).title = "";
    markDirty();
  });
  destination.append(target);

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
  enabled.checked = !!profile && rule.enabled;
  if (!profile) enabled.title = "Choose an available profile to enable this rule.";
  enabled.addEventListener("change", () => {
    if (busy) return;
    rule.enabled = enabled.checked;
    row.dataset.enabled = String(rule.enabled);
    markDirty();
  });
  enabledLabel.append(enabled);
  controls.append(enabledLabel, edit);
  row.append(match, destination, controls);
  return row;
}

function renderRules(): void {
  const rules = config?.rules ?? [];
  element<HTMLOListElement>("rules-list").replaceChildren(...rules.map(renderRule));
  element<HTMLDivElement>("empty-state").hidden = !config || rules.length !== 0;
  element<HTMLDivElement>("loading-state").hidden = config !== null;
  element<HTMLInputElement>("routing-enabled").checked = config?.enabled ?? false;
  element<HTMLElement>("routing-description").textContent = config?.enabled
    ? "Routing is enabled for all profiles."
    : "Routing is paused for all profiles.";
  updateControls();
}

function renderStatus(status: ExtensionStatus): void {
  connected = status.connected;
  profileRoutingEnabled = status.profileRoutingEnabled !== false;
  currentProfile = status.profileBinding;
  const profile = profiles.find((item) => item.directory === currentProfile);
  const profileElement = element<HTMLElement>("current-profile");
  profileElement.replaceChildren();
  if (profile) {
    profileElement.append("This profile: ", textNode("strong", "", profileLabel(profile)));
  } else {
    profileElement.textContent = "Current profile unavailable";
  }
  connectionIssue = status.lastError || (!connected
    ? "Couldn’t connect. Open the Profile Traffic Control app, then try again."
    : !currentProfile
      ? "Chrome couldn’t identify this profile. Sign in to Chrome with a unique account, then try again. Links will open here until the profile is identified."
      : null);
  renderProfiles();
  renderNotice();
}

let profileRoster = "";
function renderProfiles(): void {
  const roster = JSON.stringify([profiles, currentProfile]);
  if (roster !== profileRoster) {
    profileRoster = roster;
    element<HTMLElement>("profiles-list").replaceChildren(...profiles.map((profile) => {
      const row = document.createElement("li");
      const label = document.createElement("label");
      label.className = "profile-row";
      const name = textNode("span", "profile-name", profileLabel(profile));
      if (profile.directory === currentProfile) name.append(textNode("span", "profile-current", "This profile"));
      const input = document.createElement("input");
      input.id = `profile-toggle-${profile.directory}`;
      input.type = "checkbox";
      input.className = "switch profile-toggle";
      input.dataset.directory = profile.directory;
      input.setAttribute("role", "switch");
      input.setAttribute("aria-label", `Link routing from ${profileLabel(profile)}`);
      input.addEventListener("change", () => { void saveProfileRouting(input); });
      label.append(name, input);
      row.append(label);
      return row;
    }));
  }
  element<HTMLElement>("profiles-empty").hidden = profiles.length > 0;
}

function selectTab(tab: "rules" | "profiles", focus = false): void {
  for (const name of ["rules", "profiles"] as const) {
    const selected = name === tab;
    const button = element<HTMLButtonElement>(`${name}-tab`);
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    element<HTMLElement>(`${name}-panel`).hidden = !selected;
    if (selected && focus) button.focus();
  }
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

function openEditor(): void {
  if (!config || busy || saveUnverified || !connected || !profiles.length) return;
  const form = element<HTMLFormElement>("rule-form");
  if (form.hidden) {
    form.reset();
    const target = element<HTMLSelectElement>("rule-target");
    target.replaceChildren(...profiles.map((profile) => option(profile.directory, profileLabel(profile))));
    target.value = currentProfile ?? profiles[0].directory;
    target.setCustomValidity("");
    updatePatternHelp();
    editorSnapshot = editorValues();
    form.hidden = false;
    element<HTMLButtonElement>("add-rule-button").setAttribute("aria-expanded", "true");
  }
  element<HTMLInputElement>("rule-pattern").focus();
  form.scrollIntoView({ block: "nearest" });
}

function closeEditor(): void {
  element<HTMLFormElement>("rule-form").hidden = true;
  element<HTMLButtonElement>("add-rule-button").setAttribute("aria-expanded", "false");
  element<HTMLButtonElement>("add-rule-button").focus();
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

  const rule: RouteRule = {
    id: crypto.randomUUID(),
    name: "",
    enabled: true,
    matchType: element<HTMLSelectElement>("rule-match-type").value as RouteRule["matchType"],
    pattern: pattern.value.trim(),
    targetProfileDirectory: target.value,
  };
  config.rules.push(rule);
  closeEditor();
  renderRules();
  markDirty();

}

let deletedRule: { rule: RouteRule; index: number } | null = null;
function deleteRule(id: string): void {
  if (!config || busy || saveUnverified || !connected) return;
  const index = config.rules.findIndex((rule) => rule.id === id);
  if (index < 0) return;
  deletedRule = { rule: structuredClone(config.rules[index]), index };
  config.rules.splice(index, 1);
  renderRules();
  element<HTMLButtonElement>("undo-delete").focus();
  markDirty();
}
function undoDelete(): void {
  if (!config || !deletedRule || busy || saveUnverified || !connected) return;
  config.rules.splice(Math.min(deletedRule.index, config.rules.length), 0, deletedRule.rule);
  deletedRule = null;
  renderRules();
  element<HTMLButtonElement>("add-rule-button").focus();
  markDirty();
}

function assertStatus(value: unknown): ExtensionStatus {
  if (!value || typeof value !== "object") throw new Error("The extension did not respond. Try refreshing.");
  if ((value as Record<string, unknown>).ok === false) {
    throw new Error(String((value as Record<string, unknown>).error ?? "The extension request failed."));
  }
  return value as ExtensionStatus;
}

async function loadRules(): Promise<void> {
  if (busy) return;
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
    const checkingSave = saveUnverified || isDirty();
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
      ? isDirty() ? "Changes weren’t saved. Retry when ready." : ""
      : status.connected ? "" : "Showing the last saved rules.", checkingSave && isDirty() ? "error" : "neutral");
  } catch (error) {
    setStatus(saveUnverified
      ? "Couldn’t confirm the saved rules. Keep this page open and try again."
      : error instanceof Error ? error.message : "Couldn’t load rules.", "error");
    if (!config) {
      element<HTMLDivElement>("loading-state").textContent = "Rules couldn’t be loaded. Resolve the issue above, then try again.";
      element<HTMLElement>("routing-description").textContent = "Routing is unavailable until your rules can be loaded.";
    }
  } finally {
    busy = false;
    updateControls();
  }
}

async function saveRules(): Promise<void> {
  if (!config || busy || saveUnverified || !isDirty()) return;
  const invalid = config.rules.find((rule) => !rule.pattern.trim() || (
    !profiles.some((profile) => profile.directory === rule.targetProfileDirectory) &&
    !savedConfig?.rules.some((saved) => saved.id === rule.id && saved.targetProfileDirectory === rule.targetProfileDirectory)
  ));
  if (invalid) {
    setStatus(`Choose a valid pattern and profile for “${invalid.pattern}”.`, "error");
    element<HTMLSelectElement>("target-" + invalid.id).focus();
    return;
  }
  const focusId = document.activeElement?.id;
  saving = true;
  busy = true;
  updateControls();
  setStatus("Saving…");
  try {
    const status = assertStatus(await chrome.runtime.sendMessage({ type: "SAVE_CONFIG", config: structuredClone(config) }));
    if (!status.snapshot) throw new Error("The saved rules weren’t returned. Refresh to check before trying again.");
    const returned = configFromSnapshot(status.snapshot);
    const unchanged = JSON.stringify({ ...config, revision: returned.revision }) === JSON.stringify(returned)
      && JSON.stringify(profiles) === JSON.stringify(status.profiles);
    if (unchanged) {
      // Keep the live rule objects and their controls when only the revision changed.
      config.revision = returned.revision;
    } else {
      config = returned;
    }
    savedConfig = structuredClone(config);
    profiles = status.profiles;
    renderStatus(status);
    if (!unchanged) renderRules();
    setStatus("");
  } catch (error) {
    saveUnverified = true;
    setStatus("Checking whether your changes were saved…");
  } finally {
    saving = false;
    busy = false;
    updateControls();
    if (focusId && (!document.activeElement || document.activeElement === document.body || document.activeElement.id === focusId)) {
      document.getElementById(focusId)?.focus();
    }
  }
  if (saveUnverified) await loadRules();
}

async function saveProfileRouting(input: HTMLInputElement): Promise<void> {
  if (busy || !config?.enabled || !connected || saveUnverified || isDirty()) return;
  const directory = input.dataset.directory!;
  const previous = { ...config.profileRouting };
  config.profileRouting = { ...previous, [directory]: input.checked };
  busy = true;
  saving = true;
  updateControls();
  const applyReadback = (status: ExtensionStatus) => {
    if (!status.snapshot) throw new Error("Couldn’t confirm profile settings.");
    config!.profileRouting = { ...status.snapshot.profileRouting };
    config!.revision = status.snapshot.revision;
    savedConfig!.profileRouting = { ...status.snapshot.profileRouting };
    savedConfig!.revision = status.snapshot.revision;
    renderStatus(status);
  };
  try {
    const status = assertStatus(await chrome.runtime.sendMessage({
      type: "SET_PROFILE_ROUTING", profileDirectory: directory, enabled: input.checked,
    }));
    applyReadback(status);
    setStatus("");
  } catch (error) {
    config.profileRouting = previous;
    try {
      applyReadback(assertStatus(await chrome.runtime.sendMessage({ type: "REFRESH" })));
    } catch { /* Preserve the draft and show the error if reconciliation is unavailable. */ }
    setStatus(error instanceof Error ? error.message : "Couldn’t save this profile’s routing setting.", "error");
  } finally {
    busy = false;
    saving = false;
    updateControls();
    if (!document.activeElement || document.activeElement === document.body) input.focus();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  for (const name of ["rules", "profiles"] as const) {
    const tab = element<HTMLButtonElement>(`${name}-tab`);
    tab.addEventListener("click", () => selectTab(name));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      selectTab(event.key === "Home" ? "rules" : event.key === "End" ? "profiles" : name === "rules" ? "profiles" : "rules", true);
    });
  }
  element<HTMLInputElement>("routing-enabled").addEventListener("change", (event) => {
    const input = event.currentTarget;
    if (config && !busy && input instanceof HTMLInputElement) {
      config.enabled = input.checked;
      element<HTMLElement>("routing-description").textContent = input.checked
        ? "Routing is enabled for all profiles." : "Routing is paused for all profiles.";
      markDirty();
    }
  });
  element<HTMLButtonElement>("add-rule-button").addEventListener("click", () => openEditor());
  element<HTMLButtonElement>("retry-button").addEventListener("click", () => {
    if (isDirty() && connected && !saveUnverified) void saveRules();
    else void loadRules();
  });
  element<HTMLFormElement>("rule-form").addEventListener("submit", applyEditor);
  element<HTMLButtonElement>("cancel-rule-button").addEventListener("click", closeEditor);
  element<HTMLButtonElement>("undo-delete").addEventListener("click", undoDelete);
  element<HTMLSelectElement>("rule-match-type").addEventListener("change", updatePatternHelp);
  element<HTMLInputElement>("rule-pattern").addEventListener("input", (event) => (event.currentTarget as HTMLInputElement).setCustomValidity(""));
  element<HTMLSelectElement>("rule-target").addEventListener("change", (event) => (event.currentTarget as HTMLSelectElement).setCustomValidity(""));
  window.addEventListener("beforeunload", (event) => {
    const inlineDraft = config?.rules.some((rule) => (document.getElementById(`pattern-${rule.id}`) as HTMLInputElement | null)?.value !== rule.pattern);
    if (inlineDraft || isDirty() || (!element<HTMLFormElement>("rule-form").hidden && editorValues() !== editorSnapshot)) event.preventDefault();
  });
  void loadRules();
});
