import { describe, expect, it } from "vitest";
import { cleanLabel, avatarSeed } from "../src/guests";
import { guestGig, poolShareMinor } from "../src/demo-pool";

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
});
