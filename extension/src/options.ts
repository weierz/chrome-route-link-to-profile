import { isSupportedWebURL } from "./shared/matcher";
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
let browserAccessDenied = false;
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

function isLocked(): boolean {
  return busy || saveUnverified || !connected;
}

function setError(message = ""): void {
  statusMessage = message;
  renderNotice();
  updateControls();
}

function renderNotice(): void {
  const issue = statusMessage || connectionIssue;
  // The privacy pane can only be opened on macOS, where the native message names its path.
  const accessIssue = browserAccessDenied && issue === connectionIssue && navigator.userAgent.includes("Mac");
  element<HTMLElement>("connection-notice").hidden = !issue;
  element<HTMLElement>("connection-message").textContent = issue || "";
  element<HTMLElement>("connection-title").hidden = !accessIssue;
  element<HTMLButtonElement>("privacy-button").hidden = !accessIssue;
}

function updateControls(): void {
  const profilesLocked = !config?.enabled || isLocked() || isDirty();
  for (const input of document.querySelectorAll<HTMLInputElement>(".profile-toggle")) {
    const directory = input.dataset.directory!;
    input.checked = !!config?.enabled && (config.profileRouting?.[directory] ?? (directory === currentProfile ? profileRoutingEnabled : true));
    input.disabled = profilesLocked;
  }
  element<HTMLElement>("profiles-paused").hidden = !config || config.enabled;
  const editable = !!config && profiles.length > 0 && !isLocked();
  for (const id of ["add-rule-button", "routing-enabled"]) {
    element<HTMLButtonElement | HTMLInputElement>(id).disabled = !editable;
  }
  element<HTMLButtonElement>("retry-button").disabled = busy;
  for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(".rule-controls input, .rule-edit, .rule-pattern, .rule-mode, .rule-destination select, #rule-form input, #rule-form select, #apply-rule-button")) {
    control.disabled = !editable || (control.matches(".rule-controls input") && control.closest(".rule-row")?.getAttribute("data-missing") === "true");
  }
  element<HTMLButtonElement>("undo-delete").disabled = !editable;
  document.querySelector("main")!.setAttribute("aria-busy", String(saving));
  element<HTMLElement>("undo-footer").hidden = !deletedRule;
}

function markDirty(): void {
  setError();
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

function profileOptions(): HTMLOptionElement[] {
  return profiles.map((profile) => option(profile.directory, profileLabel(profile)));
}

function switchInput(id: string, label: string): HTMLInputElement {
  const input = document.createElement("input");
  input.id = id;
  input.type = "checkbox";
  input.className = "switch";
  input.setAttribute("role", "switch");
  input.setAttribute("aria-label", label);
  return input;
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
    if (isLocked()) return;
    const value = pattern.value.trim();
    if (!value || (rule.matchType === "equals" && !isSupportedWebURL(value))) {
      pattern.value = rule.pattern;
      setError("URL unchanged. Enter " + (rule.matchType === "equals" ? "a full HTTP or HTTPS URL." : "text to match."));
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
    if (isLocked()) return;
    if (mode.value === "equals" && !isSupportedWebURL(rule.pattern)) {
      mode.value = rule.matchType;
      setError("Enter a full HTTP or HTTPS URL before choosing Exact URL.");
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
  target.replaceChildren(...profileOptions());
  if (!profile) {
    const missing = option(rule.targetProfileDirectory, "Profile unavailable");
    missing.disabled = true;
    target.prepend(missing);
  }
  target.value = rule.targetProfileDirectory;
  target.addEventListener("change", () => {
    if (isLocked()) return;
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
  const enabled = switchInput(`toggle-${rule.id}`, `Enable rule for ${rule.pattern}`);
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

function renderRoutingDescription(): void {
  element<HTMLElement>("routing-description").textContent = config?.enabled
    ? "Routing is enabled for all profiles."
    : "Routing is paused for all profiles.";
}

function renderRules(): void {
  const rules = config?.rules ?? [];
  element<HTMLOListElement>("rules-list").replaceChildren(...rules.map(renderRule));
  element<HTMLDivElement>("empty-state").hidden = !config || rules.length !== 0;
  element<HTMLDivElement>("loading-state").hidden = config !== null;
  element<HTMLInputElement>("routing-enabled").checked = config?.enabled ?? false;
  renderRoutingDescription();
  updateControls();
}

function renderStatus(status: ExtensionStatus): void {
  connected = status.connected;
  browserAccessDenied = status.lastErrorCode === "browserAccessDenied";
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
    ? "Couldn’t connect. Open the Profile Link Router app, then try again."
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
      const input = switchInput(`profile-toggle-${profile.directory}`, `Link routing from ${profileLabel(profile)}`);
      input.classList.add("profile-toggle");
      input.dataset.directory = profile.directory;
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
  if (!config || isLocked() || !profiles.length) return;
  const form = element<HTMLFormElement>("rule-form");
  if (form.hidden) {
    form.reset();
    const target = element<HTMLSelectElement>("rule-target");
    target.replaceChildren(...profileOptions());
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
  const value = pattern.value.trim();
  pattern.setCustomValidity(!value ? "Enter text to match in the URL." : exact && !isSupportedWebURL(value) ? "Enter a full HTTP or HTTPS URL, such as https://example.com/." : "");
  const target = element<HTMLSelectElement>("rule-target");
  target.setCustomValidity(profiles.some((profile) => profile.directory === target.value) ? "" : "Choose an available Chrome profile.");
  if (!element<HTMLFormElement>("rule-form").reportValidity()) return;

  const rule: RouteRule = {
    id: crypto.randomUUID(),
    name: "",
    enabled: true,
    matchType: element<HTMLSelectElement>("rule-match-type").value as RouteRule["matchType"],
    pattern: value,
    targetProfileDirectory: target.value,
  };
  config.rules.push(rule);
  closeEditor();
  renderRules();
  markDirty();
}

let deletedRule: { rule: RouteRule; index: number } | null = null;
function deleteRule(id: string): void {
  if (!config || isLocked()) return;
  const index = config.rules.findIndex((rule) => rule.id === id);
  if (index < 0) return;
  deletedRule = { rule: structuredClone(config.rules[index]), index };
  config.rules.splice(index, 1);
  renderRules();
  element<HTMLButtonElement>("undo-delete").focus();
  markDirty();
}
function undoDelete(): void {
  if (!config || !deletedRule || isLocked()) return;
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
  setError();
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
    setError(checkingSave && isDirty() ? "Changes weren’t saved. Retry when ready." : "");
  } catch (error) {
    setError(saveUnverified
      ? "Couldn’t confirm the saved rules. Keep this page open and try again."
      : error instanceof Error ? error.message : "Couldn’t load rules.");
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
    setError(`Choose a valid pattern and profile for “${invalid.pattern}”.`);
    element<HTMLSelectElement>("target-" + invalid.id).focus();
    return;
  }
  const focusId = document.activeElement?.id;
  saving = true;
  busy = true;
  setError();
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
    setError();
  } catch {
    saveUnverified = true;
    setError();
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
  if (!config?.enabled || isLocked() || isDirty()) return;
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
    setError();
  } catch (error) {
    config.profileRouting = previous;
    try {
      applyReadback(assertStatus(await chrome.runtime.sendMessage({ type: "REFRESH" })));
    } catch { /* Preserve the draft and show the error if reconciliation is unavailable. */ }
    setError(error instanceof Error ? error.message : "Couldn’t save this profile’s routing setting.");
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
      renderRoutingDescription();
      markDirty();
    }
  });
  element<HTMLButtonElement>("add-rule-button").addEventListener("click", () => openEditor());
  element<HTMLButtonElement>("privacy-button").addEventListener("click", async () => {
    try {
      assertStatus(await chrome.runtime.sendMessage({ type: "OPEN_PRIVACY_SETTINGS" }));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t open Privacy & Security settings.");
    }
  });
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
