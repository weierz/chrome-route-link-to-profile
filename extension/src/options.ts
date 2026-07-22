import type {
  ChromeProfile,
  ExtensionStatus,
  RouteRule,
  RouterConfig,
  RuleSnapshot,
} from "./shared/types";

let config: RouterConfig | null = null;
let savedConfig: RouterConfig | null = null;
let profiles: ChromeProfile[] = [];

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!(found instanceof HTMLElement)) throw new Error(`Missing options element: ${id}`);
  return found as T;
}

function cloneConfig(value: RouterConfig): RouterConfig {
  return structuredClone(value);
}

function configFromSnapshot(snapshot: RuleSnapshot): RouterConfig {
  return { ...structuredClone(snapshot), defaultAction: "chrome-normal" };
}

function isDirty(): boolean {
  return config !== null && savedConfig !== null && JSON.stringify(config) !== JSON.stringify(savedConfig);
}

function setStatus(message: string, tone: "neutral" | "success" | "error" = "neutral"): void {
  const status = element<HTMLParagraphElement>("save-status");
  status.textContent = message;
  status.dataset.tone = tone;
}

function markDirty(): void {
  const dirty = isDirty();
  element<HTMLButtonElement>("save-button").disabled = !dirty || profiles.length === 0;
  element<HTMLButtonElement>("reload-button").disabled = !dirty;
  setStatus(dirty ? "Unsaved changes" : "Rules are up to date.");
}

function updateRule(id: string, update: (rule: RouteRule) => void): void {
  const rule = config?.rules.find((candidate) => candidate.id === id);
  if (!rule) return;
  update(rule);
  markDirty();
}

function option(value: string, label: string, selected: boolean): HTMLOptionElement {
  const item = document.createElement("option");
  item.value = value;
  item.textContent = label;
  item.selected = selected;
  return item;
}

function actionButton(label: string, title: string, className: string, action: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.title = title;
  button.addEventListener("click", action);
  return button;
}

function renderRule(rule: RouteRule, index: number): HTMLElement {
  const card = document.createElement("article");
  card.className = "rule-card";
  card.dataset.enabled = String(rule.enabled);

  const heading = document.createElement("div");
  heading.className = "rule-heading";
  const enabled = document.createElement("input");
  enabled.type = "checkbox";
  enabled.className = "rule-enabled";
  enabled.title = "Enable this rule";
  enabled.checked = rule.enabled;
  enabled.addEventListener("change", () => {
    updateRule(rule.id, (candidate) => { candidate.enabled = enabled.checked; });
    card.dataset.enabled = String(enabled.checked);
  });
  const name = document.createElement("input");
  name.type = "text";
  name.className = "rule-name";
  name.placeholder = "Route name";
  name.value = rule.name;
  name.addEventListener("input", () => updateRule(rule.id, (candidate) => { candidate.name = name.value; }));

  const actions = document.createElement("div");
  actions.className = "rule-actions";
  const up = actionButton("↑", "Move rule up", "icon-button", () => moveRule(index, -1));
  up.disabled = index === 0;
  const down = actionButton("↓", "Move rule down", "icon-button", () => moveRule(index, 1));
  down.disabled = index === (config?.rules.length ?? 0) - 1;
  const remove = actionButton("Delete", "Delete rule", "icon-button danger", () => removeRule(rule.id));
  actions.append(up, down, remove);
  heading.append(enabled, name, actions);

  const fields = document.createElement("div");
  fields.className = "rule-fields";
  const matchType = document.createElement("select");
  matchType.className = "match-type";
  matchType.append(
    option("contains", "Contains", rule.matchType === "contains"),
    option("equals", "Equals", rule.matchType === "equals"),
  );
  matchType.addEventListener("change", () => {
    updateRule(rule.id, (candidate) => { candidate.matchType = matchType.value as "contains" | "equals"; });
  });
  const pattern = document.createElement("input");
  pattern.type = "text";
  pattern.className = "pattern";
  pattern.placeholder = "example.com";
  pattern.value = rule.pattern;
  pattern.addEventListener("input", () => updateRule(rule.id, (candidate) => { candidate.pattern = pattern.value; }));
  const arrow = document.createElement("span");
  arrow.className = "arrow";
  arrow.textContent = "→";
  const target = document.createElement("select");
  target.className = "target-profile";
  for (const profile of profiles) {
    target.append(option(
      profile.directory,
      `${profile.displayName} · ${profile.directory}`,
      profile.directory === rule.targetProfileDirectory,
    ));
  }
  target.addEventListener("change", () => {
    updateRule(rule.id, (candidate) => { candidate.targetProfileDirectory = target.value; });
  });
  fields.append(matchType, pattern, arrow, target);
  card.append(heading, fields);
  return card;
}

function renderRules(): void {
  const list = element<HTMLDivElement>("rules-list");
  const empty = element<HTMLDivElement>("empty-state");
  list.replaceChildren();
  const rules = config?.rules ?? [];
  empty.hidden = rules.length !== 0;
  for (const [index, rule] of rules.entries()) list.append(renderRule(rule, index));
  markDirty();
}

function renderStatus(status: ExtensionStatus): void {
  const connected = status.connected;
  element<HTMLSpanElement>("connection-dot").dataset.connected = String(connected);
  element<HTMLElement>("connection-label").textContent = connected
    ? "Native helper connected"
    : "Native helper unavailable";
  element<HTMLElement>("profile-count").textContent =
    `${profiles.length} Chrome profile${profiles.length === 1 ? "" : "s"}`;
  element<HTMLButtonElement>("add-rule-button").disabled = !connected || profiles.length === 0;
}

function moveRule(index: number, offset: number): void {
  if (!config) return;
  const target = index + offset;
  if (target < 0 || target >= config.rules.length) return;
  const [rule] = config.rules.splice(index, 1);
  config.rules.splice(target, 0, rule);
  renderRules();
}

function removeRule(id: string): void {
  if (!config) return;
  config.rules = config.rules.filter((rule) => rule.id !== id);
  renderRules();
}

function addRule(): void {
  if (!config || profiles.length === 0) return;
  config.rules.push({
    id: crypto.randomUUID(),
    name: "New route",
    enabled: true,
    matchType: "contains",
    pattern: "example.com",
    targetProfileDirectory: profiles[0].directory,
  });
  renderRules();
}

function assertStatus(value: unknown): ExtensionStatus {
  if (value && typeof value === "object" && (value as Record<string, unknown>).ok === false) {
    throw new Error(String((value as Record<string, unknown>).error ?? "The extension request failed."));
  }
  return value as ExtensionStatus;
}

async function loadRules(): Promise<void> {
  setStatus("Loading rules…");
  try {
    const status = assertStatus(await chrome.runtime.sendMessage({ type: "REFRESH" }));
    if (!status.snapshot) throw new Error(status.lastError || "No rules were returned by the native helper.");
    profiles = status.profiles;
    config = configFromSnapshot(status.snapshot);
    savedConfig = cloneConfig(config);
    element<HTMLInputElement>("routing-enabled").checked = config.enabled;
    renderStatus(status);
    renderRules();
    if (status.lastError) setStatus(status.lastError, "error");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not load rules.", "error");
  }
}

async function saveRules(): Promise<void> {
  if (!config) return;
  const invalid = config.rules.find((rule) => !rule.pattern.trim() || !rule.targetProfileDirectory);
  if (invalid) {
    setStatus(`Complete the pattern and destination for “${invalid.name || "Untitled route"}”.`, "error");
    return;
  }
  setStatus("Saving rules…");
  try {
    const status = assertStatus(await chrome.runtime.sendMessage({ type: "SAVE_CONFIG", config }));
    if (!status.snapshot) throw new Error("The native helper did not return the saved rules.");
    config = configFromSnapshot(status.snapshot);
    savedConfig = cloneConfig(config);
    profiles = status.profiles;
    renderStatus(status);
    renderRules();
    setStatus("Rules saved. Other profiles will refresh within one minute.", "success");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Could not save rules.", "error");
  }
}

document.addEventListener("DOMContentLoaded", () => {
  element<HTMLInputElement>("routing-enabled").addEventListener("change", (event) => {
    const input = event.currentTarget;
    if (config && input instanceof HTMLInputElement) {
      config.enabled = input.checked;
      markDirty();
    }
  });
  element<HTMLButtonElement>("add-rule-button").addEventListener("click", addRule);
  element<HTMLButtonElement>("refresh-button").addEventListener("click", () => { void loadRules(); });
  element<HTMLButtonElement>("reload-button").addEventListener("click", () => { void loadRules(); });
  element<HTMLButtonElement>("save-button").addEventListener("click", () => { void saveRules(); });
  void loadRules();
});

