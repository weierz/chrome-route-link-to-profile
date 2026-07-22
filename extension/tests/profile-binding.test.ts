import { describe, expect, test } from "bun:test";
import { resolveProfileBinding } from "../src/shared/profile-binding";

const profiles = [
  { directory: "Default", displayName: "Personal" },
  { directory: "Profile 1", displayName: "Work" },
];

describe("automatic profile binding", () => {
  test("preserves a valid existing selection", () => {
    expect(resolveProfileBinding("Profile 1", profiles, "Default")).toBe("Profile 1");
  });

  test("binds the only local profile without account identity", () => {
    expect(resolveProfileBinding(null, [profiles[0]], null)).toBe("Default");
  });

  test("uses a locally identified current profile", () => {
    expect(resolveProfileBinding(null, profiles, "Profile 1")).toBe("Profile 1");
  });

  test("never guesses between multiple unidentified profiles", () => {
    expect(resolveProfileBinding(null, profiles, null)).toBeNull();
    expect(resolveProfileBinding("Deleted Profile", profiles, "Unknown Profile")).toBeNull();
  });
});
