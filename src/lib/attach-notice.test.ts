import { describe, expect, it } from "vitest";

import { AttachError, intakeFiles } from "./composer-attachments";
import { attachNoticeText } from "./attach-notice";

describe("attachment notices", () => {
  it("word every problem in English as before, and say nothing when there is none", () => {
    expect(attachNoticeText([])).toBeNull();
    expect(attachNoticeText([{ kind: "unsupported", names: ["a.bin", "b.bin"] }, { kind: "upload-failed", name: "c.pdf", reason: "disk full" }]))
      .toBe("Unable to attach a.bin, b.bin. Choose a supported image, document, or audio file. (c.pdf: disk full)");
    expect(attachNoticeText([{ kind: "too-large", name: "big.png", limitMb: 10 }])).toBe("big.png exceeds 10 MB");
  });

  it("carry an oversized image's limit through intake, keeping the English message on the error", async () => {
    const error = new AttachError("big.png", 10 * 1024 * 1024);
    expect(error).toMatchObject({ message: "big.png exceeds 10 MB", status: 413, problem: { kind: "too-large", name: "big.png", limitMb: 10 } });
    const file = { name: "big.png", size: 1, type: "image/png", text: async () => "" };
    const out = await intakeFiles([file], { allowImages: true, getPath: () => "", uploadImage: async () => { throw error; } });
    expect(out.problems).toEqual([error.problem]);
  });
});
