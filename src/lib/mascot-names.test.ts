import { describe, expect, it } from "vitest";

import { BOT_BODY_IDS } from "../../shared/bot-body";
import { en } from "@/locales";
import { MAUS_COLOR_NAMES, PICKABLE_STATES } from "./mascot";
import { expressionName, silhouetteName } from "./mascot-names";

describe("mascot names", () => {
  const keys = [
    ...BOT_BODY_IDS.map((id) => `mascot.body.${id}`),
    ...MAUS_COLOR_NAMES.map((color) => `mascot.color.${color}`),
    ...PICKABLE_STATES.map((state) => `mascot.expression.${state}`),
  ];

  it("has an English name for every body, colour and face the pickers show", () => {
    for (const key of keys) expect(Object.hasOwn(en, key), key).toBe(true);
  });

  it("falls back to the id or name it was given when the catalog has none", () => {
    expect(expressionName("unknown-face")).toBe("unknown-face");
    expect(silhouetteName("Not a body")).toBe("Not a body");
  });
});
