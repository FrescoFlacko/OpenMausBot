import { describe, expect, it } from "vitest";

import { applyBrand, DEFAULT_BRAND } from "./brand";
import { activeLocale, intlLocale, t, tFromServer } from "./i18n";
import { en } from "@/locales";

describe("t", () => {
  it("returns the English catalog value", () => {
    expect(t("engines.cloud")).toBe("Cloud");
  });

  it("shows the key itself when English does not carry it, instead of throwing", () => {
    // A dynamic call site that names a key a later build removed must not unmount the view it renders.
    const unknown = "engines.inventedLater" as Parameters<typeof t>[0];
    expect(t(unknown)).toBe("engines.inventedLater");
    expect(t(unknown, { name: "Maus" })).toBe("engines.inventedLater");
  });

  it("fills {app} with the product's name, a white-label brand's own name, or the name a caller passes", () => {
    expect(t("routines.runsOn.localHint")).toBe("Starts while MausBot is open here.");
    expect(t("routines.runsOn.localHint", { app: "Acme" })).toBe("Starts while Acme is open here.");
    applyBrand({ brand: { name: "Acme Bots" }, source: "file", file: "/brand.json" });
    try {
      expect(t("routines.runsOn.localHint")).toBe("Starts while Acme Bots is open here.");
    } finally {
      applyBrand({ brand: DEFAULT_BRAND, source: "default", file: "" });
    }
  });

  it("ships English as its only catalog", () => {
    const files = Object.keys(import.meta.glob("../locales/*.json")).map((path) => path.split("/").at(-1));
    expect(files).toEqual(["en.json"]);
    expect(activeLocale()).toBe("en");
  });
});

describe("tFromServer", () => {
  it("falls back to the server's text for a key this build does not carry", () => {
    expect(tFromServer("approval.held.inventedLater", "A note from a newer server.")).toBe("A note from a newer server.");
  });

  it.each(["constructor", "toString", "__proto__"])("rejects inherited catalog property %s", (key) => {
    expect(tFromServer(key, "A note from the server.")).toBe("A note from the server.");
  });

  it("shows a card that carries only text, and nothing when it carries neither", () => {
    expect(tFromServer(undefined, "Routine could not be applied: disk full")).toBe("Routine could not be applied: disk full");
    expect(tFromServer(undefined, undefined)).toBeUndefined();
  });

  it("prefers the catalog over stale text saved with an older card", () => {
    expect(tFromServer("approval.held.undelivered", "Auto mode couldn't answer this one.")).toBe(en["approval.held.undelivered"]);
  });
});

describe("intlLocale", () => {
  it("formats in the system's English region, and plain English for any other system language", () => {
    expect(intlLocale("en-GB")).toBe("en-GB");
    expect(intlLocale("en-in")).toBe("en-IN");
    expect(intlLocale("de-DE")).toBe("en");
  });

  it("falls back to English for a missing, empty or malformed system tag", () => {
    for (const system of [undefined, "", "en-!", "en--US", "!!"]) {
      expect(intlLocale(system), String(system)).toBe("en");
      expect(() => new Intl.DateTimeFormat(intlLocale(system))).not.toThrow();
    }
  });
});
