import { describe, expect, it } from "vitest";
import { groupDisplayBulletin } from "./group-name";

describe("groupDisplayBulletin", () => {
  const departmentEnglish =
    "Default team group for the Server department. Start a new thread for each project, request, or discussion.";
  const teamEnglish = "Default all-team coordination group. Use threads here to coordinate across departments and keep everyone aligned.";

  it("words the default in English the app's way: departments, not teams", () => {
    expect(groupDisplayBulletin({ bulletin: departmentEnglish })).toBe(
      "Default group for the Server department. Start a new thread for each project, request, or discussion.",
    );
    expect(groupDisplayBulletin({ bulletin: teamEnglish })).toBe(
      "Default group for all departments. Use threads here to coordinate across departments and keep everyone aligned.",
    );
  });
});
