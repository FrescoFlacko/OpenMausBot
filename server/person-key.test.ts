import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { lendingPerson, lendingPersonKey, OWN_SERVER_LENDER, personKey } from "./person-key.ts";


type Device = Parameters<typeof lendingPersonKey>[0];
const OWN = { admin: null };
const ME = "me@example.com";
const SIGNED_IN = { admin: ME };
const device = (fields: Partial<Device> = {}): Device => ({ id: randomUUID(), scopes: ["admin", "client"], ...fields });

describe("shared computers on a self-hosted server without email sign-in", () => {

  it("every full-access device without email is one lender; nothing else changes who is who", () => {
    const desktop = device(), phone = device({ scopes: ["admin"] });
    expect(lendingPersonKey(desktop, OWN)).toBe(OWN_SERVER_LENDER);
    expect(lendingPersonKey(phone, OWN)).toBe(OWN_SERVER_LENDER);
    expect(personKey(desktop)).not.toBe(OWN_SERVER_LENDER);
  });

  it("on a server more than one person uses, each device stays its own person", () => {
    const desktop = device(), phone = device({ scopes: ["admin"] });
    expect(lendingPersonKey(desktop, null)).toBe(personKey(desktop));
    expect(lendingPerson(personKey(phone), null, () => [desktop, phone])).toBe(personKey(phone));
    expect(lendingPerson(null, OWN, () => [desktop])).toBeNull();
  });

  it("a guest or limited pairing, a team member, a script token or an email sign-in keeps its own key", () => {
    const others = [
      device({ scopes: ["client"] }),
      device({ teamRole: "admin" }),
      device({ token: true }),
      device({ owner: "someone@example.com" }),
      device({ email: "me@example.com" }),
    ];
    const desktop = device();
    for (const other of others) {
      expect(lendingPersonKey(other, OWN)).toBe(personKey(other));
      expect(lendingPerson(personKey(other), OWN, () => [desktop, other])).toBe(personKey(other));
    }
  });

  it("a device that is no longer paired, or a person relayed from another app, sees nothing of the lent PC", () => {
    const desktop = device(), revoked = device();
    expect(lendingPerson(personKey(revoked), OWN, () => [desktop])).toBe(personKey(revoked));
    expect(lendingPerson("p_relayed", OWN, () => [desktop])).toBe("p_relayed");
  });

  it("another address, a non-admin email session, or the admin's address on a server several people use keeps its own key", () => {
    const stranger = device({ email: "other@example.com" }), member = device({ email: ME, scopes: ["client"] }), desktop = device({ email: ME });
    expect(lendingPersonKey(stranger, SIGNED_IN)).toBe(personKey(stranger));
    expect(lendingPerson(personKey(stranger), SIGNED_IN, () => [stranger])).toBe(personKey(stranger));
    expect(lendingPersonKey(member, SIGNED_IN)).toBe(personKey(member));
    expect(lendingPersonKey(desktop, OWN), "no admin named").toBe(personKey(desktop));
    expect(lendingPerson(personKey(desktop), OWN, () => [desktop])).toBe(personKey(desktop));
    expect(lendingPersonKey(desktop, null)).toBe(personKey(desktop));
    expect(lendingPerson(personKey(desktop), null, () => [desktop])).toBe(personKey(desktop));
  });
});
