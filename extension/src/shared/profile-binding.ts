import type { ChromeProfile } from "./types";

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
