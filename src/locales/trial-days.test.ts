import { expect, it } from "vitest";

import en from "./en.json";

const SPLIT = ["cloudIntro.badge", "cloudBuy.card.trial", "cloudBuy.pay.planTrial", "usageMeter.confirm.trial", "usageMeter.confirm.trialNoDate", "roomCard.priceTrial"];
const ONE_DAY_DROPS_TODAY = ["usageMeter.confirm.trial", "usageMeter.confirm.trialNoDate", "roomCard.priceTrial"];

it("has both wordings of a trial's length, and only the longer one counts days", () => {
  const pack = en as Record<string, string | undefined>;
  for (const key of SPLIT) {
    expect(pack[`${key}.one`], `${key}.one`).toBeTruthy();
    expect(pack[`${key}.many`], `${key}.many`).toBeTruthy();
    expect(pack[`${key}.one`], `${key}.one`).not.toContain("{days}");
    expect(pack[key], `${key} is gone`).toBeUndefined();
  }
});

it("keeps what a longer trial read in English, and takes the promise about today out of the shorter one's", () => {
  const english = en as Record<string, string>;
  for (const key of ONE_DAY_DROPS_TODAY) {
    expect(english[`${key}.many`]!.toLowerCase()).toContain("nothing is charged today");
    expect(english[`${key}.one`]!.toLowerCase()).not.toContain("charged");
  }
});

it("takes the promise out of the shorter wording: it is always shorter than the longer one", () => {
  const pack = en as Record<string, string>;
  for (const key of ONE_DAY_DROPS_TODAY) expect(pack[`${key}.one`]!.length, key).toBeLessThan(pack[`${key}.many`]!.length);
});
