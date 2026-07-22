import { describe, expect, test } from "bun:test";
import {
  dispositionForClick,
  isSameDocumentFragment,
  shouldCloseSourceAfterRoute,
  shouldPreserveNativeClick,
  shouldReplaceLastProfileTab,
} from "../src/shared/link-routing";

const normalClick = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  target: "",
};

describe("link click semantics", () => {
  test("keeps normal clicks in the current tab", () => {
    expect(dispositionForClick(normalClick)).toBe("current-tab");
  });

  test("preserves background-tab modifiers", () => {
    expect(dispositionForClick({ ...normalClick, metaKey: true })).toBe("new-background-tab");
    expect(dispositionForClick({ ...normalClick, button: 1 })).toBe("new-background-tab");
  });

  test("treats shift and blank targets as foreground tabs", () => {
    expect(dispositionForClick({ ...normalClick, shiftKey: true })).toBe("new-foreground-tab");
    expect(dispositionForClick({ ...normalClick, target: "_blank" })).toBe("new-foreground-tab");
  });

  test("closes only a successfully routed current-tab source", () => {
    expect(shouldCloseSourceAfterRoute("current-tab")).toBe(true);
    expect(shouldCloseSourceAfterRoute("new-background-tab")).toBe(false);
    expect(shouldCloseSourceAfterRoute("new-foreground-tab")).toBe(false);
  });

  test("replaces the source only when it is the profile's last tab", () => {
    expect(shouldReplaceLastProfileTab(42, [42])).toBe(true);
    expect(shouldReplaceLastProfileTab(42, [42, 43])).toBe(false);
    expect(shouldReplaceLastProfileTab(42, [43])).toBe(false);
  });

  test("does not take over option-click or named frames", () => {
    expect(shouldPreserveNativeClick({ ...normalClick, altKey: true })).toBe(true);
    expect(shouldPreserveNativeClick({ ...normalClick, target: "report-frame" })).toBe(true);
  });

  test("does not route same-document fragments", () => {
    expect(
      isSameDocumentFragment(
        new URL("https://example.com/page#one"),
        new URL("https://example.com/page#two"),
      ),
    ).toBe(true);
  });
});
