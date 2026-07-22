import type { ExtensionStatus } from "./shared/types";

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!(found instanceof HTMLElement)) throw new Error(`Missing popup element: ${id}`);
  return found as T;
}

function setMessage(message: string, tone: "neutral" | "success" | "error" = "neutral"): void {
  const status = element<HTMLParagraphElement>("message");
  status.textContent = message;
  status.dataset.tone = tone;
}

function render(status: ExtensionStatus): void {
  const connectionDot = element<HTMLSpanElement>("connection-dot");
  const connectionLabel = element<HTMLSpanElement>("connection-label");
  const profileSelect = element<HTMLSelectElement>("profile-select");
  const rulesCount = element<HTMLSpanElement>("rules-count");
  const syncTime = element<HTMLSpanElement>("sync-time");

  connectionDot.dataset.connected = String(status.connected);
  connectionLabel.textContent = status.connected ? "macOS app connected" : "macOS app unavailable";
  profileSelect.replaceChildren();

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Select this Chrome profile…";
  placeholder.disabled = true;
  placeholder.selected = !status.profileBinding;
  profileSelect.append(placeholder);

  for (const profile of status.profiles) {
    const option = document.createElement("option");
    option.value = profile.directory;
    option.textContent = `${profile.displayName} · ${profile.directory}`;
    option.selected = profile.directory === status.profileBinding;
    profileSelect.append(option);
  }
  profileSelect.disabled = !status.connected || status.profiles.length === 0;

  const activeRules = status.snapshot?.rules.filter((rule) => rule.enabled).length ?? 0;
  rulesCount.textContent = String(activeRules);
  syncTime.textContent = status.lastSyncAt
    ? new Date(status.lastSyncAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "Never";

  if (status.lastError) setMessage(status.lastError, "error");
  else if (!status.profileBinding) {
    setMessage("Couldn’t identify this Chrome profile automatically. Choose it once.");
  }
  else if (!status.snapshot?.enabled) setMessage("Routing is paused in the macOS app.");
  else setMessage("Ready to route matching links.", "success");
}

async function refresh(): Promise<void> {
  setMessage("Checking the macOS app…");
  try {
    const status: ExtensionStatus = await chrome.runtime.sendMessage({ type: "REFRESH" });
    render(status);
  } catch (error) {
    setMessage(error instanceof Error ? error.message : "Could not refresh status.", "error");
  }
}

async function bindProfile(profileDirectory: string): Promise<void> {
  try {
    const status: ExtensionStatus = await chrome.runtime.sendMessage({
      type: "SET_PROFILE_BINDING",
      profileDirectory,
    });
    render(status);
    setMessage("Chrome profile selection updated.", "success");
  } catch (error) {
    setMessage(error instanceof Error ? error.message : "Could not bind this profile.", "error");
  }
}

async function openApp(): Promise<void> {
  try {
    const response = await chrome.runtime.sendMessage({ type: "OPEN_APP" });
    if (response?.ok === false) throw new Error(response.error || "Could not open the macOS app.");
    window.close();
  } catch (error) {
    setMessage(error instanceof Error ? error.message : "Could not open the macOS app.", "error");
  }
}

document.addEventListener("DOMContentLoaded", () => {
  element<HTMLButtonElement>("refresh-button").addEventListener("click", () => {
    void refresh();
  });
  element<HTMLButtonElement>("open-app-button").addEventListener("click", () => {
    void openApp();
  });
  element<HTMLSelectElement>("profile-select").addEventListener("change", (event) => {
    const select = event.currentTarget;
    if (select instanceof HTMLSelectElement && select.value) void bindProfile(select.value);
  });
  void refresh();
});
