import { describe, expect, it } from "vitest";
import { cleanLabel, avatarSeed } from "../src/guests";
import { guestGig, guestSet, guestBatch, poolShareMinor } from "../src/demo-pool";

describe("guest names", () => {
  it("keeps letters only, lower case, 2 to 16 of them", () => {
    expect(cleanLabel("  Adé ")).toBe("ade");
    expect(cleanLabel("Mary-Jane 2")).toBe("maryjane");
    expect(cleanLabel("x")).toBeNull();
    expect(cleanLabel("123")).toBeNull();
    expect(cleanLabel("a".repeat(30))).toHaveLength(16);
  });

  it("seeds the avatar the way the dashboard does, so the card and the header match", () => {
    expect(avatarSeed("Ada.veyra.eth")).toBe(avatarSeed("ada.veyra.eth"));
    expect(avatarSeed("ada.veyra.eth")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("gives a guest two small settleable gigs under their own name", () => {
    const g = guestGig("ada.veyra.eth", 1);
    expect(g).toMatchObject({ creator: "ada.veyra.eth", campaignId: "cmp_g_ada_1", state: "open", stage: "ready" });
    expect(poolShareMinor(g)).toBeLessThanOrEqual(700_000n);
    expect(guestGig("ada.veyra.eth", 1)).toEqual(g);
  });

  it("gives every guest a full set paid to their own name", () => {
    const set = guestSet("lena.veyra.eth");
    expect(set.every((g) => g.creator === "lena.veyra.eth")).toBe(true);
    expect(set.map((g) => g.role)).toEqual(["active", "open", "open", "open", "open", "pending", "completed", "completed"]);
    expect(new Set(set.map((g) => g.id)).size).toBe(set.length);
    expect(set.find((g) => g.role === "active")!.post).toMatchObject({ platform: "x" });
    // Only the review one passes the 250 USDC ceiling; the rest stay small so the treasury lasts.
    expect(poolShareMinor(set.find((g) => g.role === "pending")!)).toBeGreaterThan(250_000_000n);
    for (const g of set.filter((g) => g.role !== "pending")) expect(poolShareMinor(g)).toBeLessThan(1_000_000n);
    expect(new Set(set.filter((g) => g.role === "open").map((g) => g.platform)).size).toBe(4);
    expect(guestSet("lena.veyra.eth")).toEqual(set);
  });

  it("gives a guest who settled everything a fresh batch with new ids", () => {
    const first = new Set(guestSet("lena.veyra.eth").map((g) => g.id));
    const b1 = guestBatch("lena.veyra.eth", 1);
    const b2 = guestBatch("lena.veyra.eth", 2);
    expect(b1.map((g) => g.role)).toEqual(["active", "open", "open", "open", "open", "pending"]);
    for (const g of [...b1, ...b2]) expect(first.has(g.id)).toBe(false);
    expect(new Set([...b1, ...b2].map((g) => g.campaignId)).size).toBe(12);
    expect(b1.every((g) => g.creator === "lena.veyra.eth")).toBe(true);
    // A label ending in a digit cannot collide with another name's batch.
    expect(guestBatch("maya.veyra.eth", 2)[0]!.id).not.toBe(guestSet("maya2.veyra.eth")[0]!.id);
  });
});
