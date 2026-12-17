import { describe, expect, it } from "vitest";

import { laterLine, notYetLine, refusedLine, sentLine } from "../../server/host/devs-report-words";

describe("report receipts", () => {
  it.each([false, true])("keeps contact variants (later=%s)", (later) => {
    for (const contact of [undefined, "reply@example.test"]) {
      const make = later ? laterLine : sentLine;
      expect(make("report-42", contact, "en")).toBe(`Sent to the MausBot team (report report-42)${later ? " after an earlier try did not go through" : ""}. Milind and Omkar get it by email${contact ? ` and will reply to ${contact}` : ""}.`);
    }
  });

  it.each([undefined, 1, 120_000])("keeps complete wait lines and singular/plural minutes (%s)", (retryAfterMs) => {
    const outcome = { ok: false as const, retry: true as const, why: "limited" as const, ...(retryAfterMs ? { retryAfterMs } : {}) };
    const minutes = retryAfterMs ? Math.ceil(retryAfterMs / 60_000) : 0;
    expect(notYetLine(outcome, "en")).toBe(`Not sent yet: the MausBot team takes only a few reports an hour from each app. The report is saved and goes on its own${minutes ? ` in about ${minutes} minute${minutes === 1 ? "" : "s"}` : " as soon as it can"}, so there is no need to send it again.`);
  });

  it("words refusal lines, with the diagnostic kept as data", () => {
    expect(refusedLine("too large. \n", "en")).toBe("The MausBot team's server refused this bug report, so nothing was sent: too large.");
    expect(refusedLine("too large. \n", "pt-br")).toBe(refusedLine("too large. \n", "en"));
  });
});

