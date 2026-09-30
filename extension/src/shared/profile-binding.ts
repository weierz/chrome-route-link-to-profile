import type { ChromeProfile, RuleSnapshot } from "./types";

// The shared per-profile preference wins over the legacy local flag, and an
// unidentified profile never routes.
export function isProfileRoutingEnabled(
  snapshot: RuleSnapshot | null,
  profileBinding: string | null,
  legacyEnabled: unknown,
): boolean {
  return !!profileBinding && (snapshot?.profileRouting?.[profileBinding] ?? legacyEnabled) !== false;
}

export function resolveProfileBinding(
  profiles: ChromeProfile[],
  identifiedDirectory: unknown,
): string | null {
  if (profiles.length === 1) return profiles[0].directory;
  if (
    typeof identifiedDirectory === "string" &&
    profiles.some((profile) => profile.directory === identifiedDirectory)
  ) {
    return identifiedDirectory;
  }
  return null;
}
