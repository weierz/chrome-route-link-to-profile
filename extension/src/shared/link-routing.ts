import type { LinkDisposition } from "./types";

export interface ClickShape {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: string;
}

export function dispositionForClick(click: ClickShape): LinkDisposition {
  if (click.button === 1 || click.metaKey || click.ctrlKey) return "new-background-tab";
  if (click.shiftKey || click.target.toLowerCase() === "_blank") return "new-foreground-tab";
  return "current-tab";
}

export function shouldCloseSourceAfterRoute(disposition: LinkDisposition): boolean {
  return disposition === "current-tab";
}

export function shouldReplaceLastProfileTab(sourceTabId: number, openTabIds: number[]): boolean {
  return openTabIds.length === 1 && openTabIds[0] === sourceTabId;
}

export function shouldPreserveNativeClick(click: ClickShape): boolean {
  if (click.altKey) return true;
  if (click.button < 0 || click.button > 1) return true;
  const target = click.target.toLowerCase();
  return target !== "" && target !== "_self" && target !== "_blank";
}

export function isSameDocumentFragment(current: URL, target: URL): boolean {
  return (
    current.origin === target.origin &&
    current.pathname === target.pathname &&
    current.search === target.search &&
    current.hash !== target.hash
  );
}
