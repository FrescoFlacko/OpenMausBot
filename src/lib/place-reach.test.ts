import { describe, expect, it } from "vitest";

import { placeDiagnosis, type PlaceReach } from "./place-reach";
import { remoteAccessDiagnosisText } from "./remote-access-diagnosis";

describe("a saved computer that can't be reached", () => {
  const devices = (reach: PlaceReach, origin = "http://192.168.1.40:8799") => [null, {
    name: "Office NUC", status: "offline", address: origin, version: "0.1.180", reach,
  }] as const;

  it("checks step by step, stops at the first that failed, and copies only words and codes", () => {
    const [, nuc] = devices("not-running");
    const diagnosis = placeDiagnosis(nuc!, "0.1.181")!;
    expect(diagnosis.steps.map((step) => [step.id, step.result])).toEqual([["reach", "ok"], ["app", "failed"], ["signin", "unchecked"], ["version", "unchecked"]]);
    expect(diagnosis.next).toHaveLength(1);
    const copied = remoteAccessDiagnosisText(diagnosis);
    expect(copied).toContain("state: not-running");
    expect(copied).not.toContain("192.168.1.40");
  });

  it("names the private network as a step only when it is what failed", () => {
    const [, nuc] = devices("not-answering", "http://office-nuc.tail4c2e.ts.net:8799");
    expect(placeDiagnosis(nuc!)!.steps[0]!.id).toBe("reach");
    expect(placeDiagnosis({ ...nuc!, reach: "tailscale-off" })!.steps.map((step) => [step.id, step.result])[0]).toEqual(["network", "failed"]);
  });
});
