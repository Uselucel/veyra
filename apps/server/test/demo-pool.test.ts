import { describe, expect, it } from "vitest";
import { poolGig, poolFixture, poolShareMinor, pendingGig, PENDING_POOL } from "../src/demo-pool";

describe("demo pool", () => {
  const first = Array.from({ length: 12 }, (_, i) => poolGig(i + 1));

  it("is a pure function of the number, with distinct fixed ids", () => {
    expect(poolGig(7)).toEqual(poolGig(7));
    expect(new Set(first.map((g) => g.campaignId)).size).toBe(12);
    expect(first[0]!.campaignId).toBe("cmp_pool_001");
  });

  it("spreads twelve across tabs, creators and platforms", () => {
    expect(first.filter((g) => g.state === "active").length).toBeGreaterThanOrEqual(3);
    expect(first.filter((g) => g.state === "open" && g.stage === "ready").length).toBeGreaterThanOrEqual(6);
    expect(new Set(first.map((g) => g.creator)).size).toBe(4);
    expect(new Set(first.map((g) => g.platform)).size).toBeGreaterThanOrEqual(3);
  });

  it("keeps swap payouts under half a USDC and the whole pool well inside the treasury float", () => {
    for (const g of first.filter((x) => x.creator === "dayo.eth")) expect(poolShareMinor(g)).toBeLessThan(500_000n);
    const total = first.reduce((a, g) => a + poolShareMinor(g), 0n);
    expect(total).toBeLessThan(20_000_000n);
  });

  it("signs the same numbers the card shows", () => {
    const g = first[3]!;
    expect(poolFixture(g)).toMatchObject({ campaignId: g.campaignId, creator: { ens: g.creator }, verifiedViews: g.views, creatorShareBps: g.shareBps, rate: { amountMinor: g.rateMinor } });
  });

  it("keeps fixed collecting gigs for the Pending tab, apart from the settleable pool", () => {
    const pend = Array.from({ length: PENDING_POOL }, (_, i) => pendingGig(i + 1));
    expect(pend.every((g) => g.state === "open" && g.stage === "collecting")).toBe(true);
    expect(new Set([...pend, ...first].map((g) => g.id)).size).toBe(PENDING_POOL + 12);
    expect(() => pendingGig(PENDING_POOL + 1)).toThrow();
  });
});

describe("Unichain gig", () => {
  it("is fixed by its number, belongs to kemi.eth, and never shares an id with the others", async () => {
    const { unichainGig, poolGig, pendingGig } = await import("../src/demo-pool");
    expect(unichainGig(1)).toEqual(unichainGig(1));
    expect(unichainGig(1)).toMatchObject({ id: "gig_pool_u01", creator: "kemi.eth", state: "open", stage: "ready" });
    const ids = [unichainGig(1), unichainGig(2), poolGig(1), pendingGig(1)].map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(() => unichainGig(0)).toThrow();
  });
});
