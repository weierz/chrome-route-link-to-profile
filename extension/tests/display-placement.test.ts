import { describe, expect, test } from "bun:test";
import { boundsOnDisplay, displayChoices, displayKey, findDisplay, planPlacement, type DisplayLike, type WindowLike } from "../src/shared/display-placement";

const builtIn: DisplayLike = { id: "1", name: "Built-in Retina Display", isInternal: true,
  bounds: { left: 0, top: 0, width: 1470, height: 956 }, workArea: { left: 0, top: 33, width: 1470, height: 923 } };
const external: DisplayLike = { id: "2", name: "DELL U2720Q", isInternal: false,
  bounds: { left: 1470, top: 0, width: 2560, height: 1440 }, workArea: { left: 1470, top: 25, width: 2560, height: 1415 } };
const displays = [builtIn, external];
const onExternal: WindowLike = { id: 1, left: 1600, top: 50, width: 1800, height: 1200, state: "normal", type: "normal" };
const onBuiltIn: WindowLike = { id: 2, left: 50, top: 50, width: 1200, height: 800, state: "normal", type: "normal" };

describe("finding the chosen display", () => {
  test("built-in matches the internal screen and names match external ones", () => {
    expect(findDisplay(displays, "builtIn")).toBe(builtIn);
    expect(findDisplay(displays, "DELL U2720Q")).toBe(external);
    expect(findDisplay(displays, "Built-in Retina Display")).toBeNull();
    expect(findDisplay(displays, "LG UltraFine")).toBeNull();
    expect(findDisplay(displays, undefined)).toBeNull();
  });
});

describe("planning a placement", () => {
  test("leaves tabs already on the display, or with no display connected", () => {
    expect(planPlacement(displays, "builtIn", onBuiltIn, 3, [onBuiltIn])).toEqual({ action: "none" });
    expect(planPlacement([external], "builtIn", onExternal, 3, [onExternal])).toEqual({ action: "none" });
    expect(planPlacement(displays, "builtIn", { ...onExternal, incognito: true }, 3, [])).toEqual({ action: "none" });
  });

  test("prefers the focused window already on the display", () => {
    const other = { ...onBuiltIn, id: 3, focused: true };
    const minimized = { ...onBuiltIn, id: 4, state: "minimized" };
    expect(planPlacement(displays, "builtIn", onExternal, 3, [onExternal, minimized, onBuiltIn, other]))
      .toEqual({ action: "moveTab", windowId: 3 });
  });

  test("moves a window that holds only the routed tab, otherwise opens one", () => {
    const bounds = { left: 0, top: 33, width: 1470, height: 923 };
    expect(planPlacement(displays, "builtIn", onExternal, 1, [onExternal])).toEqual({ action: "moveWindow", bounds });
    expect(planPlacement(displays, "builtIn", onExternal, 4, [onExternal])).toEqual({ action: "newWindow", bounds });
  });

  test("keeps the window's size when it fits and centres it", () => {
    expect(boundsOnDisplay(external, onBuiltIn)).toEqual({ left: 2150, top: 333, width: 1200, height: 800 });
    expect(boundsOnDisplay(builtIn, { ...onExternal, state: "maximized" })).toEqual(builtIn.workArea);
  });
});

describe("listing displays", () => {
  const twin = (id: string, left: number): DisplayLike => ({ ...external, id, bounds: { ...external.bounds, left } });

  test("lists each display with its size and side of the built-in screen", () => {
    expect(displayChoices([external, builtIn])).toEqual([
      { value: "builtIn", label: "Built-in Retina Display · 1470×956" },
      { value: "DELL U2720Q", label: "DELL U2720Q · 2560×1440, right" },
    ]);
  });

  test("leads with the maker when the name doesn't already", () => {
    const aoc = { ...external, name: "Q24V4W1G5" };
    expect(displayChoices([builtIn, aoc], { Q24V4W1G5: "AOC", "Built-in Retina Display": "Apple" }).map((choice) => choice.label)).toEqual([
      "Built-in Retina Display · 1470×956", "AOC Q24V4W1G5 · 2560×1440, right",
    ]);
    expect(displayChoices([external], { "DELL U2720Q": "Dell" })[0].label).toBe("DELL U2720Q · 2560×1440");
  });

  test("tells identical monitors apart by id", () => {
    const left = twin("7", -2560);
    const right = twin("8", 1470);
    const all = [builtIn, left, right];
    expect(displayChoices(all).map((choice) => choice.value)).toEqual(["builtIn", "id:7", "id:8"]);
    expect(displayChoices(all).map((choice) => choice.label)).toEqual([
      "Built-in Retina Display · 1470×956", "DELL U2720Q · 2560×1440, left", "DELL U2720Q · 2560×1440, right",
    ]);
    expect(findDisplay(all, displayKey(right, all))).toBe(right);
    expect(findDisplay([builtIn, left], "id:8")).toBeNull();
  });
});
