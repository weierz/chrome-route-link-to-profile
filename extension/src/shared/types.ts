export type MatchType = "contains" | "startsWith" | "equals" | "regex";

export interface RouteRule {
  id: string;
  name: string;
  enabled: boolean;
  matchType: MatchType;
  pattern: string;
  targetProfileDirectory: string;
  // "" keeps matching URLs in the profile they were opened in; that needs a targetURL.
  // When set, matching URLs are converted to this URL before they open.
  targetURL?: string;
}

export interface RuleSnapshot {
  schemaVersion: number;
  revision: number;
  enabled: boolean;
  rules: RouteRule[];
  profileRouting?: Record<string, boolean>;
  // Per destination profile: "builtIn" or a display's name.
  profileDisplays?: Record<string, string>;
}

export interface RouterConfig extends RuleSnapshot {
  defaultAction: "chrome-normal";
}

export interface ChromeProfile {
  directory: string;
  displayName: string;
}

export interface NativeRequest {
  operation:
    | "health"
    | "listProfiles"
    | "getRuleSnapshot"
    | "identifyProfile"
    | "routeUrl"
    | "saveConfig"
    | "setProfileRouting"
    | "setProfileDisplay"
    | "claimPlacements"
    | "listDisplays"
    | "openPrivacySettings";
  profileDirectory?: string;
  enabled?: boolean;
  onlyIfUnset?: boolean;
  url?: string;
  sourceProfileDirectory?: string;
  targetProfileDirectory?: string;
  profileAccountId?: string;
  profileAccountEmail?: string;
  config?: RouterConfig;
  trace?: RouteTrace;
  display?: string | null;
  urls?: string[];
}

// Epoch-millisecond timestamps the native helper logs with each route.
export interface RouteTrace {
  routeId?: string;
  kind?: "link" | "navigation";
  disposition?: LinkDisposition;
  clickedAt?: number;
  workerStartedAt?: number;
  workerReceivedAt?: number;
  sourceClosedAt?: number;
  sentAt?: number;
}

export interface NativeResponse {
  ok: boolean;
  error?: string;
  errorCode?: string;
  profiles?: ChromeProfile[];
  snapshot?: RuleSnapshot;
  routed?: boolean;
  reason?: string;
  targetProfileDirectory?: string;
  profileDirectory?: string;
  appVersion?: string;
  claimedUrls?: string[];
  display?: string;
  displays?: DisplayInfo[];
}

// A connected display's maker, which Chrome does not report.
export interface DisplayInfo {
  name: string;
  maker: string;
}

export type LinkDisposition = "current-tab" | "new-background-tab" | "new-foreground-tab";

export interface ExtensionStatus {
  profileRoutingEnabled: boolean;
  connected: boolean;
  lastError: string | null;
  // "browserAccessDenied" when an OS privacy permission blocks reading browser profiles.
  lastErrorCode: string | null;
  lastSyncAt: number | null;
  profileBinding: string | null;
  profiles: ChromeProfile[];
  snapshot: RuleSnapshot | null;
  extensionId: string;
}

export type RuntimeMessage =
  | { type: "GET_STATUS" }
  | { type: "REFRESH" }
  | { type: "OPEN_PRIVACY_SETTINGS" }
  | { type: "SET_PROFILE_ROUTING"; enabled: boolean; profileDirectory?: string }
  | { type: "SET_PROFILE_DISPLAY"; profileDirectory: string; display: string | null }
  | { type: "GET_DISPLAY_MAKERS" }
  | { type: "SAVE_CONFIG"; config: RouterConfig }
  | { type: "ROUTE_NAVIGATION"; url: string; clickedAt?: number }
  | {
      type: "ROUTE_URL";
      url: string;
      targetProfileDirectory: string;
      disposition: LinkDisposition;
      clickedAt?: number;
    };

export interface RouteResponse {
  routed: boolean;
  fallbackOpened?: boolean;
  reason?: string;
  error?: string;
}
