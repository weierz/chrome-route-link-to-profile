import type { ChromeProfile } from "./types";

export function resolveProfileBinding(
  existingBinding: unknown,
  profiles: ChromeProfile[],
  identifiedDirectory: unknown,
): string | null {
  if (
    typeof existingBinding === "string" &&
    profiles.some((profile) => profile.directory === existingBinding)
  ) {
    return existingBinding;
  }
  if (profiles.length === 1) return profiles[0].directory;
  if (
    typeof identifiedDirectory === "string" &&
    profiles.some((profile) => profile.directory === identifiedDirectory)
  ) {
    return identifiedDirectory;
  }
  return null;
}
