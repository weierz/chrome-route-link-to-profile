import { describe, expect, test } from "bun:test";
import { resolveProfileBinding } from "../src/shared/profile-binding";

const profiles = [
  { directory: "Default", displayName: "Personal" },
  { directory: "Profile 1", displayName: "Work" },
];

describe("automatic profile binding", () => {
  test("binds the only local profile without account identity", () => {
    expect(resolveProfileBinding([profiles[0]], null)).toBe("Default");
  });

  test("uses a locally identified current profile", () => {
    expect(resolveProfileBinding(profiles, "Profile 1")).toBe("Profile 1");
  });

  test("never guesses between multiple unidentified profiles", () => {
    expect(resolveProfileBinding(profiles, null)).toBeNull();
    expect(resolveProfileBinding(profiles, "Unknown Profile")).toBeNull();
    expect(resolveProfileBinding([], "Default")).toBeNull();
  });
});
