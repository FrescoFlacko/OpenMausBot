import { describe, expect, it } from "vitest";

import { placeReach } from "../../electron/place-reach.mjs";
import { placeDiagnosis } from "./place-reach";
import { remoteAccessDiagnosisText } from "./remote-access-diagnosis";

describe("a saved computer that can't be reached", () => {
  const devices = (status: Record<string, unknown>, origin = "http://192.168.1.40:8799") => [null, {
    name: "Office NUC", status: "offline", address: origin, version: "0.1.180", reach: placeReach({ origin, status } as never) ?? undefined,
  }] as const;

  it("carries why on its row, from the check's cause", () => {
    expect(devices({ state: "cantReach", cause: "refused" })[1]).toMatchObject({ reach: "not-running" });
    expect(devices({ state: "signedOut" })[1]).toMatchObject({ reach: "access-removed" });
    expect(devices({ state: "cantReach", cause: "refused" }, "http://127.0.0.1:8799")[1]!.reach).toBe("this-machine-only");
    expect(devices({ state: "connected" })[1]!.reach).toBeUndefined();
  });

  it("checks step by step, stops at the first that failed, and copies only words and codes", () => {
    const [, nuc] = devices({ state: "cantReach", cause: "refused" });
    const diagnosis = placeDiagnosis(nuc!, "0.1.181")!;
    expect(diagnosis.steps.map((step) => [step.id, step.result])).toEqual([["reach", "ok"], ["app", "failed"], ["signin", "unchecked"], ["version", "unchecked"]]);
    expect(diagnosis.next).toHaveLength(1);
    const copied = remoteAccessDiagnosisText(diagnosis);
    expect(copied).toContain("state: not-running");
    expect(copied).not.toContain("192.168.1.40");
  });

  it("names the private network as a step only when it is what failed", () => {
    const [, nuc] = devices({ state: "cantReach", cause: "timeout" }, "http://office-nuc.tail4c2e.ts.net:8799");
    expect(placeDiagnosis(nuc!)!.steps[0]!.id).toBe("reach");
    expect(placeDiagnosis({ ...nuc!, reach: "tailscale-off" })!.steps.map((step) => [step.id, step.result])[0]).toEqual(["network", "failed"]);
  });
});
