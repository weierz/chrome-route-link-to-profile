import { compiledRegex, firstConversionLoop, hasTargetURL, isSupportedWebURL, matchesRule, RULE_SUGGESTION_KEY, shadowingRule, suggestionForURL, type RuleSuggestion } from "./shared/matcher";
import { BUILT_IN_DISPLAY, displayChoices } from "./shared/display-placement";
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
let loadFailed = false;
let statusMessage = "";
let editorSnapshot = "";
let suggestion: RuleSuggestion | null = null;
let highlightTimer: ReturnType<typeof setTimeout> | undefined;
let displays: chrome.system.display.DisplayUnitInfo[] = [];
// Model name → maker, from the native app; Chrome reports only the model.
let displayMakers: Record<string, string> = {};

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

function profileEnabled(directory: string): boolean {
  return config?.profileRouting?.[directory] ?? (directory === currentProfile ? profileRoutingEnabled : true);
}

function updateControls(): void {
  const profilesLocked = !config?.enabled || isLocked() || isDirty();
  for (const input of document.querySelectorAll<HTMLInputElement>(".profile-toggle")) {
    input.checked = !!config?.enabled && profileEnabled(input.dataset.directory!);
    input.disabled = profilesLocked;
  }
  for (const select of document.querySelectorAll<HTMLSelectElement>(".profile-display")) {
    select.value = config?.profileDisplays?.[select.dataset.directory!] ?? ANY_DISPLAY;
    select.disabled = isLocked() || isDirty();
  }
  element<HTMLElement>("profiles-paused").hidden = !config || config.enabled;
  const routed = config?.enabled ? profiles.filter((profile) => profileEnabled(profile.directory)).length : 0;
  element<HTMLElement>("profiles-summary").textContent = `${routed}/${profiles.length}`;
  const editable = !!config && profiles.length > 0 && !isLocked();
  for (const id of ["add-rule-button", "add-row-button", "routing-enabled"]) {
    element<HTMLButtonElement | HTMLInputElement>(id).disabled = !editable;
  }
  element<HTMLButtonElement>("retry-button").disabled = busy;
  for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(".rule-row input, .rule-row select, .rule-row button, #rule-form input, #rule-form select, #apply-rule-button")) {
    control.disabled = !editable || (control.matches(".rule-toggle") && control.closest(".rule-row")?.getAttribute("data-missing") === "true");
  }
  element<HTMLButtonElement>("undo-delete").disabled = !editable;
  document.body.setAttribute("aria-busy", String(saving));
  element<HTMLElement>("undo-footer").hidden = !deletedRule;
  renderRoutingState();
}

function markDirty(): void {
  setError();
  renderShadows();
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

// Older rules that only convert have no profile. They keep converting until one is chosen.
const NO_PROFILE = "";

function profileOptions(): HTMLOptionElement[] {
  return profiles.map((profile) => option(profile.directory, profileLabel(profile)));
}

/** Why `value` can't be a pattern of this match type, or "" when it can. */
function patternProblem(matchType: RouteRule["matchType"], value: string): string {
  if (!value) return "Enter text to match in the URL.";
  if (matchType === "equals" && !isSupportedWebURL(value)) return "Enter a full HTTP or HTTPS URL, such as https://example.com/.";
  if (matchType === "regex" && !compiledRegex(value)) return "Enter a valid regular expression.";
  return "";
}

/** Why these rules can't be saved together because conversions would loop, or "". */
function loopProblem(rules: RouteRule[]): string {
  const loop = firstConversionLoop(rules, profiles);
  if (!loop) return "";
  if (loop.length === 2 && loop[0] === loop[1]) return "That URL matches this rule’s pattern, so it would be converted again.";
  return `Rules ${loop.map((rule) => rules.indexOf(rule) + 1).join(" → ")} would keep converting each other’s URLs.`;
}

/**
 * Why `changed` can't replace `original` (or, without one, be added first), judged by its
 * converted URL and by every redirect loop the change would create. "" when it can.
 */
function conversionProblem(changed: RouteRule, original: RouteRule | null = null): string {
  if (hasTargetURL(changed) && !isSupportedWebURL(changed.targetURL!)) return "Enter a full HTTP or HTTPS URL to convert to.";
  const rules = config?.rules ?? [];
  return loopProblem(original ? rules.map((rule) => rule === original ? changed : rule) : [changed, ...rules]);
}

/** Whether the rule can open somewhere: in an existing profile, or, for an older rule, by converting. */
function hasDestination(rule: RouteRule): boolean {
  return rule.targetProfileDirectory === NO_PROFILE
    ? hasTargetURL(rule)
    : profiles.some((profile) => profile.directory === rule.targetProfileDirectory);
}

function fromTemplate<T extends HTMLElement>(id: string): T {
  return element<HTMLTemplateElement>(id).content.firstElementChild!.cloneNode(true) as T;
}

/** Colors `container` (and the dot inside it) by the profile's position in the list. */
function paintProfile(container: HTMLElement, directory: string): void {
  const index = profiles.findIndex((profile) => profile.directory === directory);
  container.dataset.color = directory === NO_PROFILE ? "current" : index < 0 ? "missing" : String(index % 8);
}

function textNode(tag: string, className: string, text: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

let draggedRuleId: string | null = null;

function clearDropMarks(): void {
  for (const row of document.querySelectorAll<HTMLElement>(".rule-row[data-drop]")) delete row.dataset.drop;
}

function renderRule(rule: RouteRule, index: number, rules: RouteRule[]): HTMLLIElement {
  const row = fromTemplate<HTMLLIElement>("rule-template");
  const available = hasDestination(rule);
  row.dataset.id = rule.id;
  row.dataset.mode = rule.matchType;
  row.dataset.missing = String(!available);
  row.dataset.enabled = String(available && rule.enabled);

  // Reorder by dragging the handle, or with the arrow keys while it has focus.
  const handle = row.querySelector<HTMLButtonElement>(".handle")!;
  handle.id = `handle-${rule.id}`;
  handle.querySelector(".rule-number")!.textContent = String(index + 1);
  handle.setAttribute("aria-label", `Rule ${index + 1} of ${rules.length}, ${rule.pattern}. Use the up and down arrow keys to move it.`);
  handle.addEventListener("keydown", (event) => {
    const offset = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!offset) return;
    event.preventDefault();
    moveRule(rule.id, index + offset);
  });
  handle.addEventListener("pointerdown", () => { row.draggable = !isLocked(); });
  handle.addEventListener("pointerup", () => { row.draggable = false; });
  row.addEventListener("dragstart", (event) => {
    draggedRuleId = rule.id;
    row.classList.add("dragging");
    event.dataTransfer?.setData("text/plain", rule.pattern);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  });
  row.addEventListener("dragend", () => {
    draggedRuleId = null;
    row.draggable = false;
    row.classList.remove("dragging");
    clearDropMarks();
  });
  row.addEventListener("dragover", (event) => {
    if (!draggedRuleId || draggedRuleId === rule.id) return;
    event.preventDefault();
    const box = row.getBoundingClientRect();
    const position = event.clientY < box.top + box.height / 2 ? "before" : "after";
    if (row.dataset.drop === position) return;
    clearDropMarks();
    row.dataset.drop = position;
  });
  row.addEventListener("drop", (event) => {
    event.preventDefault();
    const id = draggedRuleId;
    const after = row.dataset.drop === "after";
    clearDropMarks();
    const from = config?.rules.findIndex((item) => item.id === id) ?? -1;
    if (!id || from < 0) return;
    const to = index + (after ? 1 : 0);
    moveRule(id, from < to ? to - 1 : to);
  });

  const pattern = row.querySelector<HTMLInputElement>(".rule-pattern")!;
  pattern.id = `pattern-${rule.id}`;
  pattern.value = rule.pattern;
  pattern.setAttribute("aria-label", `URL match for ${rule.pattern}`);
  const commitPattern = () => {
    if (isLocked()) return;
    const value = pattern.value.trim();
    if (patternProblem(rule.matchType, value)) {
      pattern.value = rule.pattern;
      setError("URL unchanged. " + patternProblem(rule.matchType, value));
      return;
    }
    const problem = conversionProblem({ ...rule, pattern: value }, rule);
    if (problem) {
      pattern.value = rule.pattern;
      setError("URL unchanged. " + problem);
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

  const warning = row.querySelector<HTMLButtonElement>(".shadow-warning")!;
  warning.addEventListener("click", () => { if (warning.dataset.rule) highlightRule(warning.dataset.rule); });

  const mode = row.querySelector<HTMLSelectElement>(".rule-mode")!;
  mode.setAttribute("aria-label", "Match type for " + rule.pattern);
  mode.value = rule.matchType;
  mode.addEventListener("change", () => {
    if (isLocked()) return;
    const invalid = patternProblem(mode.value as RouteRule["matchType"], rule.pattern);
    if (invalid) {
      mode.value = rule.matchType;
      setError(invalid);
      pattern.focus();
      return;
    }
    const loop = conversionProblem({ ...rule, matchType: mode.value as RouteRule["matchType"] }, rule);
    if (loop) {
      mode.value = rule.matchType;
      setError(loop);
      return;
    }
    rule.matchType = mode.value as RouteRule["matchType"];
    row.dataset.mode = rule.matchType;
    markDirty();
  });

  const enabled = row.querySelector<HTMLInputElement>(".rule-toggle")!;
  enabled.id = `toggle-${rule.id}`;
  enabled.setAttribute("aria-label", `Enable rule for ${rule.pattern}`);
  enabled.checked = available && rule.enabled;
  if (!available) enabled.title = "Choose an available profile to enable this rule.";
  enabled.addEventListener("change", () => {
    if (busy) return;
    rule.enabled = enabled.checked;
    row.dataset.enabled = String(rule.enabled);
    markDirty();
  });

  // The converted URL sits under the pattern, shown only while the rule converts or one is being added.
  const convertLine = row.querySelector<HTMLElement>(".convert-line")!;
  const addConversion = row.querySelector<HTMLButtonElement>(".add-convert")!;
  const urlError = row.querySelector<HTMLElement>(".url-error")!;
  const convertedURL = row.querySelector<HTMLInputElement>(".rule-url")!;
  convertedURL.id = `url-${rule.id}`;
  convertedURL.setAttribute("aria-label", `Convert ${rule.pattern} to URL`);
  convertedURL.setAttribute("aria-describedby", urlError.id = `url-error-${rule.id}`);
  convertedURL.value = rule.targetURL ?? "";
  const showConversion = (shown: boolean) => {
    convertLine.hidden = !shown;
    addConversion.hidden = shown;
    if (!shown) urlError.hidden = true;
  };
  const showURLProblem = (problem: string) => {
    urlError.textContent = problem;
    urlError.hidden = !problem;
    convertedURL.setAttribute("aria-invalid", String(!!problem));
  };
  showConversion(hasTargetURL(rule));
  addConversion.setAttribute("aria-label", `Convert ${rule.pattern} to another URL`);
  addConversion.addEventListener("click", () => {
    if (isLocked()) return;
    showConversion(true);
    convertedURL.focus();
  });
  const commitURL = () => {
    if (isLocked()) return;
    const value = convertedURL.value.trim();
    const href = value && isSupportedWebURL(value) ? new URL(value).href : value || undefined;
    const problem = href
      ? conversionProblem({ ...rule, targetURL: href }, rule)
      : rule.targetProfileDirectory === NO_PROFILE ? "Choose a profile before removing the URL." : "";
    showURLProblem(problem);
    if (problem) return;
    convertedURL.value = href ?? "";
    if (!href) showConversion(false);
    if (href === rule.targetURL) return;
    if (href) rule.targetURL = href;
    else delete rule.targetURL;
    markDirty();
  };
  convertedURL.addEventListener("blur", commitURL);
  convertedURL.addEventListener("input", () => showURLProblem(""));
  convertedURL.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); commitURL(); if (urlError.hidden) convertedURL.blur(); }
    if (event.key === "Escape") {
      convertedURL.value = rule.targetURL ?? "";
      showURLProblem("");
      if (!hasTargetURL(rule)) { showConversion(false); addConversion.focus(); } else convertedURL.blur();
    }
  });

  const destination = row.querySelector<HTMLElement>(".destination")!;
  const target = row.querySelector<HTMLSelectElement>(".rule-target")!;
  target.id = `target-${rule.id}`;
  target.setAttribute("aria-label", `Open ${rule.pattern} in profile`);
  target.replaceChildren(...profileOptions());
  if (!profiles.some((profile) => profile.directory === rule.targetProfileDirectory)) {
    const missing = option(rule.targetProfileDirectory, rule.targetProfileDirectory === NO_PROFILE ? "Choose profile" : "Profile unavailable");
    missing.disabled = true;
    target.prepend(missing);
  }
  target.value = rule.targetProfileDirectory;
  paintProfile(destination, rule.targetProfileDirectory);
  target.addEventListener("change", () => {
    if (isLocked()) return;
    if (!profiles.some((item) => item.directory === target.value)) return;
    rule.targetProfileDirectory = target.value;
    row.dataset.missing = "false";
    row.dataset.enabled = String(rule.enabled);
    paintProfile(destination, target.value);
    enabled.checked = rule.enabled;
    enabled.title = "";
    markDirty();
  });

  const remove = row.querySelector<HTMLButtonElement>(".rule-delete")!;
  remove.setAttribute("aria-label", "Delete rule for " + rule.pattern);
  remove.addEventListener("click", () => deleteRule(rule.id));
  return row;
}

function moveRule(id: string, to: number): void {
  if (!config || isLocked()) return;
  const from = config.rules.findIndex((rule) => rule.id === id);
  if (from < 0 || to < 0 || to >= config.rules.length || to === from) return;
  config.rules.splice(to, 0, ...config.rules.splice(from, 1));
  renderRules();
  document.getElementById(`handle-${id}`)?.focus();
  markDirty();
}

const routingCopy = {
  loading: ["Routing", "Loading your rules…"],
  on: ["Routing on", "Matching links open in their profile."],
  paused: ["Routing paused", "Links open where you click them. Rules are kept."],
  unavailable: ["Routing unavailable", "Rules couldn’t be loaded."],
  offline: ["Routing unavailable", "Links open normally until the app reconnects."],
} as const;

function renderRoutingState(): void {
  const state = !config ? (loadFailed ? "unavailable" : "loading") : !connected ? "offline" : config.enabled ? "on" : "paused";
  const localOff = state === "on" && !!currentProfile && !profileEnabled(currentProfile);
  element<HTMLElement>("routing-status").dataset.state = state;
  element<HTMLElement>("routing-title").textContent = routingCopy[state][0];
  element<HTMLElement>("routing-description").textContent = localOff
    ? "Off for this profile. Other profiles still route links."
    : routingCopy[state][1];
}

function renderTableState(): void {
  const editing = !element<HTMLFormElement>("rule-form").hidden;
  element<HTMLDivElement>("empty-state").hidden = !config || config.rules.length !== 0 || editing;
  element<HTMLButtonElement>("add-row-button").hidden = !config || editing;
}

// Marks rules that never apply because an earlier rule always matches their URLs first.
function renderShadows(): void {
  const rules = config?.rules ?? [];
  const list = element<HTMLOListElement>("rules-list");
  rules.forEach((rule, index) => {
    const row = list.querySelector<HTMLElement>(`[data-id="${CSS.escape(rule.id)}"]`);
    const warning = row?.querySelector<HTMLButtonElement>(".shadow-warning");
    if (!row || !warning) return;
    const earlier = rule.enabled ? shadowingRule(rules, index, profiles) : null;
    row.toggleAttribute("data-shadowed", !!earlier);
    warning.hidden = !earlier;
    if (!earlier) return;
    const number = rules.indexOf(earlier) + 1;
    warning.dataset.rule = earlier.id;
    warning.title = `Rule ${number} matches these URLs first`;
    warning.setAttribute("aria-label", `Never applies: rule ${number}, ${earlier.pattern}, matches these URLs first. Show rule ${number}.`);
  });
}

function renderRules(): void {
  const rules = config?.rules ?? [];
  element<HTMLOListElement>("rules-list").replaceChildren(...rules.map(renderRule));
  renderShadows();
  const count = element<HTMLElement>("rules-count");
  count.hidden = rules.length === 0;
  count.textContent = String(rules.length);
  element<HTMLElement>("table-foot").hidden = rules.length < 2;
  element<HTMLDivElement>("loading-state").hidden = config !== null;
  element<HTMLInputElement>("routing-enabled").checked = config?.enabled ?? false;
  renderTableState();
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
  renderDisplays();
  renderNotice();
}

let profileRoster = "";
function renderProfiles(): void {
  const roster = JSON.stringify([profiles, currentProfile]);
  if (roster !== profileRoster) {
    profileRoster = roster;
    element<HTMLElement>("profiles-list").replaceChildren(...profiles.map((profile) => {
      const row = fromTemplate<HTMLLIElement>("profile-template");
      paintProfile(row.querySelector<HTMLElement>(".profile-row")!, profile.directory);
      const name = row.querySelector<HTMLElement>(".profile-name")!;
      name.textContent = profileLabel(profile);
      if (profile.directory === currentProfile) name.append(textNode("span", "profile-tag", "This profile"));
      const input = row.querySelector<HTMLInputElement>(".profile-toggle")!;
      input.id = `profile-toggle-${profile.directory}`;
      input.setAttribute("aria-label", `Link routing from ${profileLabel(profile)}`);
      input.dataset.directory = profile.directory;
      input.addEventListener("change", () => { void saveProfileRouting(input); });
      return row;
    }));
  }
  element<HTMLElement>("profiles-empty").hidden = profiles.length > 0;
}

const ANY_DISPLAY = "";

function displayOptions(chosen: string | undefined): HTMLOptionElement[] {
  const choices = displayChoices(displays, displayMakers);
  const items = [option(ANY_DISPLAY, "Any display"), ...choices.map((choice) => option(choice.value, choice.label))];
  if (chosen && !choices.some((choice) => choice.value === chosen)) {
    const name = chosen === BUILT_IN_DISPLAY ? "Built-in display" : chosen.startsWith("id:") ? "Display" : chosen;
    items.push(option(chosen, `${name} (disconnected)`));
  }
  return items;
}

let displayRoster = "";
function renderDisplays(): void {
  const chosen = Object.values(config?.profileDisplays ?? {});
  const roster = JSON.stringify([profiles, currentProfile, displayChoices(displays, displayMakers), chosen]);
  // Choosing a display only matters with more than one, or to undo an earlier choice.
  element<HTMLElement>("displays-section").hidden = profiles.length === 0 || (displays.length < 2 && chosen.length === 0);
  if (roster === displayRoster) return;
  displayRoster = roster;
  element<HTMLElement>("displays-list").replaceChildren(...profiles.map((profile) => {
    const row = fromTemplate<HTMLLIElement>("display-template");
    paintProfile(row.querySelector<HTMLElement>(".display-row")!, profile.directory);
    const name = row.querySelector<HTMLElement>(".profile-name")!;
    name.textContent = profileLabel(profile);
    const select = row.querySelector<HTMLSelectElement>(".profile-display")!;
    select.id = `profile-display-${profile.directory}`;
    select.dataset.directory = profile.directory;
    select.setAttribute("aria-label", `Display for links opened in ${profileLabel(profile)}`);
    select.append(...displayOptions(config?.profileDisplays?.[profile.directory]));
    select.value = config?.profileDisplays?.[profile.directory] ?? ANY_DISPLAY;
    select.addEventListener("change", () => { void saveProfileDisplay(select); });
    return row;
  }));
  updateControls();
}

async function loadDisplays(): Promise<void> {
  try {
    displays = await chrome.system.display.getInfo();
  } catch {
    displays = [];
  }
  renderDisplays();
  if (!displays.some((display) => !display.isInternal)) return;
  try {
    const response = await chrome.runtime.sendMessage({ type: "GET_DISPLAY_MAKERS" }) as { displays?: { name: string; maker: string }[] } | undefined;
    displayMakers = Object.fromEntries((response?.displays ?? []).map((info) => [info.name, info.maker]));
  } catch {
    // Without makers the menu shows the model names Chrome reports.
  }
  renderDisplays();
}

async function saveProfileDisplay(select: HTMLSelectElement): Promise<void> {
  if (!config || isLocked() || isDirty()) return;
  const directory = select.dataset.directory!;
  const display = select.value || null;
  const previous = { ...config.profileDisplays };
  busy = true;
  saving = true;
  updateControls();
  const applyReadback = (status: ExtensionStatus) => {
    if (!status.snapshot) throw new Error("Couldn’t confirm the display.");
    for (const target of [config!, savedConfig!]) {
      target.profileDisplays = { ...status.snapshot.profileDisplays };
      target.revision = status.snapshot.revision;
    }
    renderStatus(status);
  };
  try {
    applyReadback(assertStatus(await chrome.runtime.sendMessage({ type: "SET_PROFILE_DISPLAY", profileDirectory: directory, display })));
    setError();
  } catch (error) {
    config.profileDisplays = previous;
    try {
      applyReadback(assertStatus(await chrome.runtime.sendMessage({ type: "REFRESH" })));
    } catch { /* Keep the previous choice and show the error if reconciliation is unavailable. */ }
    setError(error instanceof Error ? error.message : "Couldn’t save the display.");
  } finally {
    busy = false;
    saving = false;
    updateControls();
    if (!document.activeElement || document.activeElement === document.body) document.getElementById(select.id)?.focus();
  }
}

function editorValues(): string {
  return JSON.stringify([...new FormData(element<HTMLFormElement>("rule-form")).entries()]);
}

function updatePatternMode(): void {
  element<HTMLInputElement>("rule-pattern").setCustomValidity("");
  const mode = element<HTMLSelectElement>("rule-match-type").value;
  element<HTMLInputElement>("rule-pattern").placeholder = ({ equals: "https://example.com/", startsWith: "example.com/path", regex: "example\\.com/(docs|wiki)/", contains: "example.com" } as Record<string, string>)[mode] ?? "example.com";
  element<HTMLFormElement>("rule-form").dataset.mode = mode;
}

let editorOpener: HTMLElement | null = null;

function openEditor(opener: HTMLElement): void {
  if (!config || isLocked() || !profiles.length) return;
  const form = element<HTMLFormElement>("rule-form");
  if (form.hidden) {
    form.reset();
    const target = element<HTMLSelectElement>("rule-target");
    target.replaceChildren(...profileOptions());
    target.value = currentProfile ?? profiles[0].directory;
    target.setCustomValidity("");
    element<HTMLElement>("rule-url-error").hidden = true;
    element<HTMLInputElement>("rule-url").removeAttribute("aria-invalid");
    paintProfile(element<HTMLElement>("rule-destination"), target.value);
    suggestion = null;
    element<HTMLElement>("rule-suggestions").hidden = true;
    updatePatternMode();
    editorSnapshot = editorValues();
    editorOpener = opener;
    form.hidden = false;
    element<HTMLButtonElement>("add-rule-button").setAttribute("aria-expanded", "true");
    renderTableState();
  }
  element<HTMLInputElement>("rule-pattern").focus();
  form.scrollIntoView({ block: "nearest" });
}

function closeEditor(): void {
  element<HTMLFormElement>("rule-form").hidden = true;
  renderTableState();
  element<HTMLButtonElement>("add-rule-button").setAttribute("aria-expanded", "false");
  (editorOpener?.isConnected && !editorOpener.hidden ? editorOpener : element<HTMLButtonElement>("add-rule-button")).focus();
}

function applyEditor(event: SubmitEvent): void {
  event.preventDefault();
  if (!config || busy) return;
  const pattern = element<HTMLInputElement>("rule-pattern");
  const matchType = element<HTMLSelectElement>("rule-match-type").value as RouteRule["matchType"];
  const value = pattern.value.trim();
  pattern.setCustomValidity(patternProblem(matchType, value));
  const target = element<HTMLSelectElement>("rule-target");
  const convertedURL = element<HTMLInputElement>("rule-url");
  const converted = convertedURL.value.trim();
  target.setCustomValidity(profiles.some((profile) => profile.directory === target.value) ? "" : "Choose an available profile.");
  if (!element<HTMLFormElement>("rule-form").reportValidity()) return;

  const rule: RouteRule = {
    id: crypto.randomUUID(),
    name: "",
    enabled: true,
    matchType,
    pattern: value,
    targetProfileDirectory: target.value,
    ...(converted ? { targetURL: isSupportedWebURL(converted) ? new URL(converted).href : converted } : {}),
  };
  const problem = conversionProblem(rule);
  const urlError = element<HTMLElement>("rule-url-error");
  urlError.textContent = problem;
  urlError.hidden = !problem;
  convertedURL.setAttribute("aria-invalid", String(!!problem));
  if (problem) { convertedURL.focus(); return; }
  // New rules go first so they take effect over older, broader ones.
  config.rules.unshift(rule);
  closeEditor();
  renderRules();
  highlightRule(rule.id);
  markDirty();
}

// The site's domain and this page's path as chips; the chip matching the field is checked.
function renderSuggestions(): void {
  const group = element<HTMLElement>("rule-suggestions");
  const path = suggestion ? new URL(suggestion.fullURL).pathname : "/";
  group.hidden = path === "/";
  if (!suggestion || path === "/") return;
  const pattern = element<HTMLInputElement>("rule-pattern");
  const mode = element<HTMLSelectElement>("rule-match-type");
  const choices = [
    { value: suggestion.domain, label: suggestion.domain, matchType: "contains" },
    { value: suggestion.fullURL, label: path, matchType: "equals" },
  ];
  group.replaceChildren(...choices.map((choice) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "suggestion mono";
    chip.title = choice.value;
    chip.setAttribute("role", "radio");
    chip.setAttribute("aria-checked", String(pattern.value.trim() === choice.value && mode.value === choice.matchType));
    chip.innerHTML = '<svg aria-hidden="true"><use href="#i-check"/></svg>';
    // Long page URLs clip at the start so the path stays visible.
    const label = document.createElement("span");
    label.append(textNode("bdi", "", choice.label));
    chip.append(label);
    chip.addEventListener("click", () => {
      mode.value = choice.matchType;
      pattern.value = choice.value;
      updatePatternMode();
      renderSuggestions();
      pattern.focus();
    });
    return chip;
  }));
}

// The composer's pattern field completes from the sites open in this window.
interface TabChoice { value: string; title: string }
let tabChoices: TabChoice[] = [];
let patternActive = -1;

async function loadTabChoices(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const seen = new Set<string>();
    tabChoices = [];
    for (const tab of tabs) {
      const site = suggestionForURL(tab.url);
      if (!site) continue;
      const values = new URL(site.fullURL).pathname === "/" ? [site.domain] : [site.domain, site.fullURL];
      for (const value of values) {
        if (seen.has(value)) continue;
        seen.add(value);
        tabChoices.push({ value, title: tab.title ?? "" });
      }
    }
  } catch {
    tabChoices = [];
  }
}

function patternMatches(): TabChoice[] {
  const value = element<HTMLInputElement>("rule-pattern").value.trim();
  const query = value.toLowerCase();
  return tabChoices.filter((choice) => choice.value !== value && choice.value.toLowerCase().includes(query)).slice(0, 8);
}

function closePatternMenu(): void {
  const input = element<HTMLInputElement>("rule-pattern");
  element<HTMLElement>("pattern-menu").hidden = true;
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
  patternActive = -1;
}

function renderPatternMenu(): void {
  const input = element<HTMLInputElement>("rule-pattern");
  const menu = element<HTMLElement>("pattern-menu");
  const matches = patternMatches();
  if (document.activeElement !== input || !matches.length) {
    closePatternMenu();
    return;
  }
  patternActive = Math.min(patternActive, matches.length - 1);
  menu.replaceChildren(...matches.map((choice, index) => {
    const item = document.createElement("div");
    item.id = `pattern-option-${index}`;
    item.className = "menu-item pattern-option";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(index === patternActive));
    item.title = choice.value;
    item.append(textNode("span", "menu-label mono", choice.value), textNode("span", "menu-note", choice.title));
    // Keep focus in the field while choosing.
    item.addEventListener("mousedown", (event) => {
      event.preventDefault();
      choosePattern(choice.value);
    });
    return item;
  }));
  menu.hidden = false;
  input.setAttribute("aria-expanded", "true");
  if (patternActive >= 0) input.setAttribute("aria-activedescendant", `pattern-option-${patternActive}`);
  else input.removeAttribute("aria-activedescendant");
  const box = input.getBoundingClientRect();
  menu.style.minWidth = `${box.width}px`;
  menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${box.bottom + 4}px`;
}

function choosePattern(value: string): void {
  const pattern = element<HTMLInputElement>("rule-pattern");
  const mode = element<HTMLSelectElement>("rule-match-type");
  pattern.value = value;
  pattern.setCustomValidity("");
  if (patternProblem(mode.value as RouteRule["matchType"], value)) mode.value = "contains";
  updatePatternMode();
  renderSuggestions();
  closePatternMenu();
}

function handlePatternKey(event: KeyboardEvent): void {
  if (event.isComposing) return;
  const open = !element<HTMLElement>("pattern-menu").hidden;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const count = patternMatches().length;
    if (!count) return;
    event.preventDefault();
    patternActive = !open || patternActive < 0
      ? (event.key === "ArrowDown" ? 0 : count - 1)
      : (patternActive + (event.key === "ArrowDown" ? 1 : count - 1)) % count;
    renderPatternMenu();
  } else if (event.key === "Enter" && open && patternActive >= 0) {
    event.preventDefault();
    choosePattern(patternMatches()[patternActive].value);
  } else if (event.key === "Escape" && open) {
    event.stopPropagation();
    closePatternMenu();
  }
}

function highlightRule(id: string): void {
  const row = element<HTMLOListElement>("rules-list").querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
  if (!row) return;
  clearTimeout(highlightTimer);
  row.classList.remove("suggested");
  void row.offsetWidth; // Restart the highlight on a repeat click.
  row.classList.add("suggested");
  row.scrollIntoView({ block: "nearest" });
  highlightTimer = setTimeout(() => row.classList.remove("suggested"), 2400);
}

// Starts a rule for the tab the toolbar was clicked on: its domain, or this exact page when a
// rule already covers the site. A rule for exactly this page is highlighted instead.
function suggestRule(next: RuleSuggestion): void {
  if (!config) return;
  const url = new URL(next.url);
  const matching = config.rules.filter((rule) => matchesRule({ ...rule, enabled: true }, url));
  const exact = matching.find((rule) => rule.matchType === "equals");
  const existing = exact ?? matching[0];
  if (existing) highlightRule(existing.id);
  if (exact) return;
  const form = element<HTMLFormElement>("rule-form");
  if (!form.hidden && editorValues() !== editorSnapshot) return; // Keep a draft the user is typing.
  openEditor(element<HTMLButtonElement>("add-rule-button"));
  if (form.hidden) return;
  suggestion = next;
  element<HTMLSelectElement>("rule-match-type").value = existing ? "equals" : "contains";
  const pattern = element<HTMLInputElement>("rule-pattern");
  pattern.value = existing ? next.fullURL : next.domain;
  updatePatternMode();
  renderSuggestions();
  editorSnapshot = editorValues();
  pattern.setSelectionRange(pattern.value.length, pattern.value.length);
}

async function applyStoredSuggestion(): Promise<void> {
  if (!config || isLocked() || !profiles.length) return;
  const stored = (await chrome.storage.session.get(RULE_SUGGESTION_KEY))[RULE_SUGGESTION_KEY] as { url?: unknown } | undefined;
  if (!stored) return;
  await chrome.storage.session.remove(RULE_SUGGESTION_KEY);
  const next = typeof stored.url === "string" ? suggestionForURL(stored.url) : null;
  if (next) suggestRule(next);
}

let deletedRule: { rule: RouteRule; index: number } | null = null;
let undoTimer: ReturnType<typeof setTimeout> | undefined;
// The undo toast stays while pointed at or focused, then fades out after a pause.
function holdUndo(hold: boolean): void {
  clearTimeout(undoTimer);
  if (!hold && deletedRule) undoTimer = setTimeout(() => { deletedRule = null; updateControls(); }, 8000);
}
function deleteRule(id: string): void {
  if (!config || isLocked()) return;
  const index = config.rules.findIndex((rule) => rule.id === id);
  if (index < 0) return;
  deletedRule = { rule: structuredClone(config.rules[index]), index };
  config.rules.splice(index, 1);
  element<HTMLElement>("undo-message").textContent = `Deleted rule for ${deletedRule.rule.pattern}.`;
  renderRules();
  element<HTMLButtonElement>("undo-delete").focus();
  markDirty();
}
function undoDelete(): void {
  if (!config || !deletedRule || isLocked()) return;
  config.rules.splice(Math.min(deletedRule.index, config.rules.length), 0, deletedRule.rule);
  deletedRule = null;
  holdUndo(true);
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
    loadFailed = false;
    renderRules();
    setError(checkingSave && isDirty() ? "Changes weren’t saved. Retry when ready." : "");
  } catch (error) {
    setError(saveUnverified
      ? "Couldn’t confirm the saved rules. Keep this page open and try again."
      : error instanceof Error ? error.message : "Couldn’t load rules.");
    if (!config) {
      loadFailed = true;
      element<HTMLDivElement>("loading-state").textContent = "Rules couldn’t be loaded. Resolve the issue above, then try again.";
    }
  } finally {
    busy = false;
    updateControls();
  }
  try {
    await applyStoredSuggestion();
  } catch { /* A missed suggestion leaves the page as a plain Rules view. */ }
}

async function saveRules(): Promise<void> {
  if (!config || busy || saveUnverified || !isDirty()) return;
  const loop = loopProblem(config.rules);
  if (loop) {
    setError(`${loop} Change one of them to save.`);
    return;
  }
  const invalid = config.rules.find((rule) => !rule.pattern.trim() || (hasTargetURL(rule) && !isSupportedWebURL(rule.targetURL!)) || (rule.targetProfileDirectory === NO_PROFILE ? !hasTargetURL(rule) : (
    !profiles.some((profile) => profile.directory === rule.targetProfileDirectory) &&
    !savedConfig?.rules.some((saved) => saved.id === rule.id && saved.targetProfileDirectory === rule.targetProfileDirectory)
  )));
  if (invalid) {
    setError(`Choose a valid pattern and destination for “${invalid.pattern}”.`);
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

// Selects keep their native value and change events; only the popup is drawn here.
let menuSelect: HTMLSelectElement | null = null;

function closeMenu(restoreFocus = true): void {
  const select = menuSelect;
  menuSelect = null;
  element<HTMLElement>("select-menu").hidden = true;
  if (restoreFocus) select?.focus();
}

function openMenu(select: HTMLSelectElement): void {
  if (select.disabled) return;
  const menu = element<HTMLElement>("select-menu");
  menu.setAttribute("aria-label", select.getAttribute("aria-label") ?? "Options");
  menu.replaceChildren(...[...select.options].map((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "menu-item";
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", String(item.value === select.value));
    button.disabled = item.disabled;
    button.innerHTML = '<svg aria-hidden="true"><use href="#i-check"/></svg>';
    if (select.classList.contains("rule-target") || select.id === "rule-target") {
      const dot = textNode("span", "dot", "");
      paintProfile(dot, item.value);
      button.append(dot);
    }
    button.append(textNode("span", "menu-label", item.textContent ?? ""));
    button.addEventListener("click", () => {
      closeMenu();
      if (select.value === item.value) return;
      select.value = item.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    return button;
  }));
  menuSelect = select;
  menu.hidden = false;
  const box = select.getBoundingClientRect();
  menu.style.minWidth = `${box.width}px`;
  menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8))}px`;
  const below = box.bottom + 4 + menu.offsetHeight <= innerHeight;
  menu.style.top = `${below ? box.bottom + 4 : Math.max(8, box.top - 4 - menu.offsetHeight)}px`;
  (menu.querySelector<HTMLElement>('[aria-selected="true"]:not(:disabled)') ?? menu.querySelector<HTMLElement>(".menu-item:not(:disabled)"))?.focus();
}

function setUpMenus(): void {
  const menu = element<HTMLElement>("select-menu");
  document.addEventListener("mousedown", (event) => {
    const select = (event.target as Element).closest?.("select.select");
    if (select instanceof HTMLSelectElement) {
      event.preventDefault();
      if (menuSelect === select) closeMenu();
      else { select.focus(); openMenu(select); }
    } else if (menuSelect && !menu.contains(event.target as Node)) {
      closeMenu(false);
    }
  });
  document.addEventListener("keydown", (event) => {
    const select = event.target;
    if (select instanceof HTMLSelectElement && select.matches(".select") && [" ", "Enter", "ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      openMenu(select);
    }
  });
  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled)")];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      items[(index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    }
  });
  for (const type of ["scroll", "resize"]) addEventListener(type, () => {
    if (menuSelect) closeMenu(false);
    if (!element<HTMLElement>("pattern-menu").hidden) renderPatternMenu();
  }, true);
}

function toggleProfiles(open: boolean, restoreFocus = false): void {
  const button = element<HTMLButtonElement>("profiles-button");
  element<HTMLElement>("profiles-panel").hidden = !open;
  button.setAttribute("aria-expanded", String(open));
  if (restoreFocus) button.focus();
}

document.addEventListener("DOMContentLoaded", () => {
  setUpMenus();
  const profilesMenu = document.querySelector<HTMLElement>(".profiles-menu")!;
  element<HTMLButtonElement>("profiles-button").addEventListener("click", () => toggleProfiles(element<HTMLElement>("profiles-panel").hidden === true));
  document.addEventListener("mousedown", (event) => {
    // The display menus open outside the panel and must not close it.
    const target = event.target as Node;
    if (!profilesMenu.contains(target) && !element<HTMLElement>("select-menu").contains(target)) toggleProfiles(false);
  });
  profilesMenu.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !element<HTMLElement>("profiles-panel").hidden) toggleProfiles(false, true);
  });
  element<HTMLInputElement>("routing-enabled").addEventListener("change", (event) => {
    const input = event.currentTarget;
    if (config && !busy && input instanceof HTMLInputElement) {
      config.enabled = input.checked;
      markDirty();
    }
  });
  for (const id of ["add-rule-button", "add-row-button"]) {
    const button = element<HTMLButtonElement>(id);
    button.addEventListener("click", () => openEditor(button));
  }
  element<HTMLFormElement>("rule-form").addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing) closeEditor();
  });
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
  const undoFooter = element<HTMLElement>("undo-footer");
  undoFooter.addEventListener("mouseenter", () => holdUndo(true));
  undoFooter.addEventListener("mouseleave", () => holdUndo(undoFooter.contains(document.activeElement)));
  undoFooter.addEventListener("focusin", () => holdUndo(true));
  undoFooter.addEventListener("focusout", (event) => holdUndo(undoFooter.contains(event.relatedTarget as Node | null)));
  element<HTMLSelectElement>("rule-match-type").addEventListener("change", () => {
    updatePatternMode();
    renderSuggestions();
  });
  const patternInput = element<HTMLInputElement>("rule-pattern");
  patternInput.addEventListener("input", () => {
    patternInput.setCustomValidity("");
    renderSuggestions();
    patternActive = -1;
    renderPatternMenu();
  });
  patternInput.addEventListener("focus", () => { void loadTabChoices().then(renderPatternMenu); });
  patternInput.addEventListener("blur", closePatternMenu);
  patternInput.addEventListener("keydown", handlePatternKey);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[RULE_SUGGESTION_KEY]?.newValue) void applyStoredSuggestion().catch(() => {});
  });
  element<HTMLSelectElement>("rule-target").addEventListener("change", (event) => {
    const target = event.currentTarget as HTMLSelectElement;
    target.setCustomValidity("");
    paintProfile(element<HTMLElement>("rule-destination"), target.value);
  });
  element<HTMLInputElement>("rule-url").addEventListener("input", (event) => {
    element<HTMLElement>("rule-url-error").hidden = true;
    (event.currentTarget as HTMLInputElement).removeAttribute("aria-invalid");
  });
  window.addEventListener("beforeunload", (event) => {
    const inlineDraft = config?.rules.some((rule) => (document.getElementById(`pattern-${rule.id}`) as HTMLInputElement | null)?.value !== rule.pattern
      || (document.getElementById(`url-${rule.id}`) as HTMLInputElement | null)?.value !== (rule.targetURL ?? ""));
    if (inlineDraft || isDirty() || (!element<HTMLFormElement>("rule-form").hidden && editorValues() !== editorSnapshot)) event.preventDefault();
  });
  void loadRules();
  void loadDisplays();
  chrome.system?.display?.onDisplayChanged?.addListener(() => { void loadDisplays(); });
});
