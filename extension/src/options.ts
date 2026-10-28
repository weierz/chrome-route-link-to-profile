import { isRedirectRule, isSupportedWebURL, matchesRule, redirectLoops, RULE_SUGGESTION_KEY, suggestionForURL, type RuleSuggestion } from "./shared/matcher";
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

// The destination menu's last choice redirects to another URL instead of a profile.
const URL_TARGET = ":url";

function profileOptions(): HTMLOptionElement[] {
  return [...profiles.map((profile) => option(profile.directory, profileLabel(profile))), option(URL_TARGET, "URL")];
}

function redirectIcon(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("redirect-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = '<use href="#i-redirect"/>';
  return svg;
}

/** Why `value` can't be a redirect destination for `rule`, or "" when it can. */
function redirectProblem(rule: Pick<RouteRule, "matchType" | "pattern">, value: string): string {
  if (!isSupportedWebURL(value)) return "Enter a full HTTP or HTTPS URL to redirect to.";
  if (redirectLoops({ ...rule, id: "", name: "", enabled: true, targetProfileDirectory: "" }, value)) {
    return "The redirect URL matches this rule’s pattern, so it would redirect again.";
  }
  return "";
}

function fromTemplate<T extends HTMLElement>(id: string): T {
  return element<HTMLTemplateElement>(id).content.firstElementChild!.cloneNode(true) as T;
}

/** Colors `container` (and the dot inside it) by the profile's position in the list. */
function paintProfile(container: HTMLElement, directory: string): void {
  const index = profiles.findIndex((profile) => profile.directory === directory);
  container.dataset.color = index < 0 ? "missing" : String(index % 8);
}

/** Shows a destination cell as a profile or, for `URL_TARGET`, as a redirect URL field. */
function paintDestination(container: HTMLElement, value: string): void {
  const redirect = value === URL_TARGET;
  container.toggleAttribute("data-redirect", redirect);
  container.querySelector<HTMLInputElement>(".target-url")!.hidden = !redirect;
  paintProfile(container, value);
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
  const profile = profiles.find((item) => item.directory === rule.targetProfileDirectory);
  const available = isRedirectRule(rule) || !!profile;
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
    if (!value || (rule.matchType === "equals" && !isSupportedWebURL(value))) {
      pattern.value = rule.pattern;
      setError("URL unchanged. Enter " + (rule.matchType === "equals" ? "a full HTTP or HTTPS URL." : "text to match."));
      return;
    }
    if (isRedirectRule(rule) && redirectProblem({ ...rule, pattern: value }, rule.targetURL!)) {
      pattern.value = rule.pattern;
      setError("URL unchanged. " + redirectProblem({ ...rule, pattern: value }, rule.targetURL!));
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

  const mode = row.querySelector<HTMLSelectElement>(".rule-mode")!;
  mode.setAttribute("aria-label", "Match type for " + rule.pattern);
  mode.value = rule.matchType;
  mode.addEventListener("change", () => {
    if (isLocked()) return;
    if (mode.value === "equals" && !isSupportedWebURL(rule.pattern)) {
      mode.value = rule.matchType;
      setError("Enter a full HTTP or HTTPS URL before choosing Exact URL.");
      pattern.focus();
      return;
    }
    const loop = isRedirectRule(rule) && redirectProblem({ ...rule, matchType: mode.value as RouteRule["matchType"] }, rule.targetURL!);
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

  const destination = row.querySelector<HTMLElement>(".destination")!;
  const target = row.querySelector<HTMLSelectElement>(".rule-target")!;
  const redirectURL = row.querySelector<HTMLInputElement>(".rule-url")!;
  target.id = `target-${rule.id}`;
  target.setAttribute("aria-label", `Open ${rule.pattern} in profile`);
  target.replaceChildren(...profileOptions());
  if (!available) {
    const missing = option(rule.targetProfileDirectory, "Profile unavailable");
    missing.disabled = true;
    target.prepend(missing);
  }
  const savedTarget = () => isRedirectRule(rule) ? URL_TARGET : rule.targetProfileDirectory;
  target.value = savedTarget();
  paintDestination(destination, target.value);
  redirectURL.id = `url-${rule.id}`;
  redirectURL.setAttribute("aria-label", `Redirect ${rule.pattern} to URL`);
  redirectURL.value = rule.targetURL ?? "";
  target.addEventListener("change", () => {
    if (isLocked()) return;
    if (target.value === URL_TARGET) {
      // The rule changes once a valid URL is entered.
      paintDestination(destination, URL_TARGET);
      redirectURL.focus();
      return;
    }
    if (!profiles.some((item) => item.directory === target.value)) return;
    rule.targetProfileDirectory = target.value;
    delete rule.targetURL;
    redirectURL.value = "";
    row.dataset.missing = "false";
    row.dataset.enabled = String(rule.enabled);
    paintDestination(destination, target.value);
    enabled.checked = rule.enabled;
    enabled.title = "";
    markDirty();
  });
  const commitURL = () => {
    if (isLocked()) return;
    const value = redirectURL.value.trim();
    if (!value && !isRedirectRule(rule)) {
      target.value = savedTarget();
      paintDestination(destination, target.value);
      return;
    }
    const problem = redirectProblem(rule, value);
    if (problem) {
      redirectURL.value = rule.targetURL ?? "";
      if (!isRedirectRule(rule)) {
        target.value = savedTarget();
        paintDestination(destination, target.value);
      }
      setError(problem);
      return;
    }
    const href = new URL(value).href;
    redirectURL.value = href;
    if (href === rule.targetURL) return;
    rule.targetURL = href;
    rule.targetProfileDirectory = "";
    row.dataset.missing = "false";
    row.dataset.enabled = String(rule.enabled);
    enabled.checked = rule.enabled;
    enabled.title = "";
    markDirty();
  };
  redirectURL.addEventListener("blur", commitURL);
  redirectURL.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); redirectURL.blur(); }
    if (event.key === "Escape") { redirectURL.value = rule.targetURL ?? ""; redirectURL.blur(); }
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

function renderRules(): void {
  const rules = config?.rules ?? [];
  element<HTMLOListElement>("rules-list").replaceChildren(...rules.map(renderRule));
  const count = element<HTMLElement>("rules-count");
  count.hidden = rules.length === 0;
  count.textContent = String(rules.length);
  element<HTMLElement>("rule-number").textContent = String(rules.length + 1);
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

function editorValues(): string {
  return JSON.stringify([...new FormData(element<HTMLFormElement>("rule-form")).entries()]);
}

function updatePatternMode(): void {
  element<HTMLInputElement>("rule-pattern").setCustomValidity("");
  const mode = element<HTMLSelectElement>("rule-match-type").value;
  element<HTMLInputElement>("rule-pattern").placeholder = mode === "equals" ? "https://example.com/" : mode === "startsWith" ? "example.com/path" : "example.com";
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
    element<HTMLInputElement>("rule-url").setCustomValidity("");
    paintDestination(element<HTMLElement>("rule-destination"), target.value);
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
  const exact = element<HTMLSelectElement>("rule-match-type").value === "equals";
  const value = pattern.value.trim();
  pattern.setCustomValidity(!value ? "Enter text to match in the URL." : exact && !isSupportedWebURL(value) ? "Enter a full HTTP or HTTPS URL, such as https://example.com/." : "");
  const target = element<HTMLSelectElement>("rule-target");
  const redirect = target.value === URL_TARGET;
  const matchType = element<HTMLSelectElement>("rule-match-type").value as RouteRule["matchType"];
  const redirectURL = element<HTMLInputElement>("rule-url");
  target.setCustomValidity(redirect || profiles.some((profile) => profile.directory === target.value) ? "" : "Choose an available profile.");
  redirectURL.setCustomValidity(redirect ? redirectProblem({ matchType, pattern: value }, redirectURL.value.trim()) : "");
  if (!element<HTMLFormElement>("rule-form").reportValidity()) return;

  const rule: RouteRule = {
    id: crypto.randomUUID(),
    name: "",
    enabled: true,
    matchType,
    pattern: value,
    targetProfileDirectory: redirect ? "" : target.value,
    ...(redirect ? { targetURL: new URL(redirectURL.value.trim()).href } : {}),
  };
  config.rules.push(rule);
  closeEditor();
  renderRules();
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

// Shows the rule for the tab the toolbar was clicked on, or starts one from its domain.
function suggestRule(next: RuleSuggestion): void {
  if (!config) return;
  const url = new URL(next.url);
  const existing = config.rules.find((rule) => matchesRule({ ...rule, enabled: true }, url));
  if (existing) {
    highlightRule(existing.id);
    return;
  }
  const form = element<HTMLFormElement>("rule-form");
  if (!form.hidden && editorValues() !== editorSnapshot) return; // Keep a draft the user is typing.
  openEditor(element<HTMLButtonElement>("add-rule-button"));
  if (form.hidden) return;
  suggestion = next;
  element<HTMLSelectElement>("rule-match-type").value = "contains";
  const pattern = element<HTMLInputElement>("rule-pattern");
  pattern.value = next.domain;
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
  const invalid = config.rules.find((rule) => !rule.pattern.trim() || (isRedirectRule(rule) ? !!redirectProblem(rule, rule.targetURL!) : (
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
      if (item.value === URL_TARGET) {
        button.append(redirectIcon());
      } else {
        const dot = textNode("span", "dot", "");
        paintProfile(dot, item.value);
        button.append(dot);
      }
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
  for (const type of ["scroll", "resize"]) addEventListener(type, () => { if (menuSelect) closeMenu(false); }, true);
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
    if (!profilesMenu.contains(event.target as Node)) toggleProfiles(false);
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
  element<HTMLInputElement>("rule-pattern").addEventListener("input", (event) => {
    (event.currentTarget as HTMLInputElement).setCustomValidity("");
    renderSuggestions();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes[RULE_SUGGESTION_KEY]?.newValue) void applyStoredSuggestion().catch(() => {});
  });
  element<HTMLSelectElement>("rule-target").addEventListener("change", (event) => {
    const target = event.currentTarget as HTMLSelectElement;
    target.setCustomValidity("");
    paintDestination(element<HTMLElement>("rule-destination"), target.value);
    if (target.value === URL_TARGET) element<HTMLInputElement>("rule-url").focus();
  });
  element<HTMLInputElement>("rule-url").addEventListener("input", (event) => {
    (event.currentTarget as HTMLInputElement).setCustomValidity("");
  });
  window.addEventListener("beforeunload", (event) => {
    const inlineDraft = config?.rules.some((rule) => (document.getElementById(`pattern-${rule.id}`) as HTMLInputElement | null)?.value !== rule.pattern
      || (document.getElementById(`url-${rule.id}`) as HTMLInputElement | null)?.value !== (rule.targetURL ?? ""));
    if (inlineDraft || isDirty() || (!element<HTMLFormElement>("rule-form").hidden && editorValues() !== editorSnapshot)) event.preventDefault();
  });
  void loadRules();
});
