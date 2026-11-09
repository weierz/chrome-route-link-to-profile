// Where a routed tab goes so its profile's links open on the chosen display.

export const BUILT_IN_DISPLAY = "builtIn";

export interface Bounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DisplayLike {
  id: string;
  name: string;
  isInternal: boolean;
  isPrimary?: boolean;
  bounds: Bounds;
  workArea: Bounds;
}

export interface WindowLike {
  id?: number;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  focused?: boolean;
  incognito?: boolean;
  state?: string;
  type?: string;
}

export type Placement =
  | { action: "none" }
  | { action: "moveTab"; windowId: number }
  | { action: "moveWindow"; bounds: Bounds }
  | { action: "newWindow"; bounds: Bounds };

// Monitors that share a name are told apart by Chrome's display id.
const DISPLAY_ID_PREFIX = "id:";

/** How a choice of this display is saved: built-in, its name, or its id when another display shares the name. */
export function displayKey(display: DisplayLike, displays: DisplayLike[]): string {
  if (display.isInternal) return BUILT_IN_DISPLAY;
  const shared = displays.filter((other) => !other.isInternal && other.name === display.name).length > 1;
  return shared || !display.name ? `${DISPLAY_ID_PREFIX}${display.id}` : display.name;
}

export function findDisplay(displays: DisplayLike[], preference: string | undefined): DisplayLike | null {
  if (!preference) return null;
  if (preference === BUILT_IN_DISPLAY) return displays.find((display) => display.isInternal) ?? null;
  if (preference.startsWith(DISPLAY_ID_PREFIX)) {
    return displays.find((display) => display.id === preference.slice(DISPLAY_ID_PREFIX.length)) ?? null;
  }
  return displays.find((display) => !display.isInternal && display.name === preference) ?? null;
}

/** Where a display sits relative to the built-in one, or the main one, as arranged in macOS. */
function displayPosition(display: DisplayLike, displays: DisplayLike[]): string {
  const anchor = displays.find((other) => other.isInternal) ?? displays.find((other) => other.isPrimary);
  if (!anchor || anchor === display) return "";
  const dx = (display.bounds.left + display.bounds.width / 2) - (anchor.bounds.left + anchor.bounds.width / 2);
  const dy = (display.bounds.top + display.bounds.height / 2) - (anchor.bounds.top + anchor.bounds.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? "left" : "right";
  return dy < 0 ? "above" : "below";
}

/** The display's name, led by its maker when the name doesn't already say it. */
export function displayName(display: DisplayLike, makers: Record<string, string> = {}): string {
  const name = display.name || (display.isInternal ? "Built-in display" : "Display");
  const maker = display.isInternal ? undefined : makers[display.name];
  return maker && !name.toLowerCase().startsWith(maker.toLowerCase()) ? `${maker} ${name}` : name;
}

/** Every connected display, built-in first then left to right, with labels that tell them apart. */
export function displayChoices(displays: DisplayLike[], makers: Record<string, string> = {}): { value: string; label: string }[] {
  return [...displays]
    .sort((a, b) => Number(b.isInternal) - Number(a.isInternal) || a.bounds.left - b.bounds.left || a.bounds.top - b.bounds.top)
    .map((display) => {
      const name = displayName(display, makers);
      const details = [`${display.bounds.width}×${display.bounds.height}`, displayPosition(display, displays)].filter(Boolean);
      return { value: displayKey(display, displays), label: `${name} · ${details.join(", ")}` };
    });
}

function overlap(a: Bounds, b: Bounds): number {
  const width = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const height = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

function windowBounds(window: WindowLike): Bounds | null {
  const { left, top, width, height } = window;
  if ([left, top, width, height].some((value) => typeof value !== "number")) return null;
  return { left: left!, top: top!, width: width!, height: height! };
}

/** The display showing most of the window. */
export function displayOfWindow(displays: DisplayLike[], window: WindowLike): DisplayLike | null {
  const bounds = windowBounds(window);
  if (!bounds) return null;
  let best: DisplayLike | null = null;
  let bestArea = 0;
  for (const display of displays) {
    const area = overlap(bounds, display.bounds);
    if (area > bestArea) { best = display; bestArea = area; }
  }
  return best;
}

/** The window's size, kept within the display's work area and centred on it. */
export function boundsOnDisplay(display: DisplayLike, window: WindowLike): Bounds {
  const area = display.workArea;
  const fills = window.state === "maximized" || window.state === "fullscreen";
  const width = Math.round(Math.min(fills ? area.width : window.width ?? area.width, area.width));
  const height = Math.round(Math.min(fills ? area.height : window.height ?? area.height, area.height));
  return {
    left: Math.round(area.left + (area.width - width) / 2),
    top: Math.round(area.top + (area.height - height) / 2),
    width,
    height,
  };
}

/**
 * Puts the tab in a window already on the display, or brings a window it has to itself
 * over, or opens a new window there. Other tabs never move with it.
 */
export function planPlacement(
  displays: DisplayLike[],
  preference: string | undefined,
  source: WindowLike,
  sourceTabCount: number,
  windows: WindowLike[],
): Placement {
  const target = findDisplay(displays, preference);
  if (!target || source.incognito) return { action: "none" };
  if (displayOfWindow(displays, source)?.id === target.id) return { action: "none" };
  const there = windows.filter((window) =>
    typeof window.id === "number" && window.id !== source.id && !window.incognito &&
    (window.type ?? "normal") === "normal" && window.state !== "minimized" &&
    displayOfWindow(displays, window)?.id === target.id);
  const destination = there.find((window) => window.focused) ?? there[0];
  if (destination) return { action: "moveTab", windowId: destination.id! };
  const bounds = boundsOnDisplay(target, source);
  return sourceTabCount <= 1 ? { action: "moveWindow", bounds } : { action: "newWindow", bounds };
}
