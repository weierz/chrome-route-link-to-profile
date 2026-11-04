import { originalURLFromRoutePage } from "./shared/navigation-routing";
import type { RouteResponse } from "./shared/types";

function setStatus(message: string, tone: "neutral" | "error" = "neutral"): void {
  const element = document.getElementById("route-status");
  if (!(element instanceof HTMLParagraphElement)) return;
  element.textContent = message;
  element.dataset.tone = tone;
}

async function routeNavigation(): Promise<void> {
  const routePageURL = chrome.runtime.getURL("route.html");
  const originalURL = originalURLFromRoutePage(location.href, routePageURL);
  if (!originalURL) {
    setStatus("The original web address could not be recovered.", "error");
    return;
  }

  try {
    const response: RouteResponse = await chrome.runtime.sendMessage({
      type: "ROUTE_NAVIGATION",
      url: originalURL,
      // The address-bar navigation was redirected here as this page began loading.
      clickedAt: Math.round(performance.timeOrigin),
    });
    if (response?.routed) {
      setStatus("Opened in the matching Chrome profile.");
      return;
    }
    if (!response?.fallbackOpened) {
      setStatus(response?.error || "The link could not be routed.", "error");
    }
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "The link could not be routed.", "error");
  }
}

document.addEventListener("DOMContentLoaded", () => {
  void routeNavigation();
});
