import { describe, expect, it } from "vitest";

import { localizedEngineCliReason } from "./engine-cli-reason";

describe("localizedEngineCliReason", () => {
  it("names the mounted tool folders for a CLI the bots' sandbox cannot see", () => {
    expect(localizedEngineCliReason("", { code: "cli-outside-box-mounts", params: { cli: "/data/tools/grok/grok", roots: "tools/npm, tools/antigravity-acp, tools/standalone" } }))
      .toBe("`/data/tools/grok/grok` is in the data folder, which the bots' sandbox hides from turns. Put it under tools/npm, tools/antigravity-acp, tools/standalone, or set a path outside the data folder.");
  });

  it("passes the test-cli parameters through to the translated message", () => {
    expect(localizedEngineCliReason("", { code: "cli-test-output-limit", params: { cli: "codex", kilobytes: 64 } }))
      .toBe("`codex` produced more than 64 KiB of output during its version check. Run it with --version on the server, then try again.");
    expect(localizedEngineCliReason("", { code: "cli-test-exit-error", params: { cli: "codex", exitCode: "7", detail: "bad version detail" } }))
      .toBe("`codex` exited with error 7 during its version check. Details: bad version detail");
  });
});
