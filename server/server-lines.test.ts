import { describe, expect, it } from "vitest";

import { serverLine } from "./server-lines.ts";

describe("serverLine", () => {
  it("writes the line with its values filled in", () => {
    expect(serverLine(undefined, "server.reports.sent", { report: "r-1" })).toBe("Sent to the MausBot team (report r-1). Milind and Omkar get it by email.");
    expect(serverLine("en", "server.reports.when.minutes", { count: 5 })).toBe("in about 5 minutes");
  });

  it("writes any other language in English", () => {
    for (const language of ["de-AT", "pt-br", "zh-Hant", "nl"]) expect(serverLine(language, "server.reports.when.soon")).toBe("as soon as it can");
  });

  it("leaves a {name} it was given no value for as it is", () => {
    expect(serverLine("en", "server.reports.refused", {})).toBe("The MausBot team's server refused this bug report, so nothing was sent: {detail}.");
  });
});
