// The demo pool: unpaid gigs a judge can settle, one payout per press. Every gig is a pure function of its
// number, so seeding twice, or after a redeploy, writes the same rows and files and never duplicates them.

export type Platform = "x" | "instagram" | "youtube" | "tiktok";
export type PoolGig = {
  id: string;
  campaignId: string;
  creator: string;
  brand: string;
  title: string;
  platform: Platform;
  state: "active" | "open";
  stage: "ready" | null;
  views: number;
  rateMinor: number;
  shareBps: number;
  closes: string | null;
  sort: number;
};

// Creators with their own names and Hedera accounts. dayo.eth asks for another Hedera token, so its gigs go
// through SaucerSwap; its amounts stay small because testnet pools are shallow and the ceiling is 0.5%.
const CREATORS: { ens: string; platform: Platform; swap?: boolean }[] = [
  { ens: "enzo.eth", platform: "x" },
  { ens: "amaka.eth", platform: "instagram" },
  { ens: "tobi.eth", platform: "youtube" },
  { ens: "dayo.eth", platform: "x", swap: true },
];

const BRANDS: [string, string][] = [
  ["Kelo Wear", "Harmattan capsule"],
  ["Abeni Studio", "Studio sessions"],
  ["Ama Water", "Refill week"],
  ["Sunday Pages", "Reading month"],
  ["Lagos Bites", "Jollof taste test"],
  ["Nimbus Audio", "Earbuds unboxing"],
  ["Tola Skincare", "Shea night routine"],
  ["Ride Eko", "First ride free"],
  ["Pocket Pay", "Pay day"],
  ["Ojo Coffee", "Morning pour"],
  ["Kora Games", "Launch stream"],
  ["Ilu Books", "Author live"],
];
const CLOSES = ["closed Fri", "closed Sat", "closed today", "closed Thu"];

// A small deterministic spread so views and rates look like real gigs, not a counter.
const mix = (n: number, salt: number) => {
  let x = (n * 2654435761 + salt * 40503) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 1274126177) >>> 0;
  return x / 2 ** 32;
};

export function poolGig(n: number): PoolGig {
  if (!Number.isInteger(n) || n < 1 || n > 999) throw new Error("pool numbers run from 1 to 999");
  const c = CREATORS[(n - 1) % CREATORS.length]!;
  const [brand, title] = BRANDS[(n - 1) % BRANDS.length]!;
  const id = String(n).padStart(3, "0");
  // About 1 in 3 is being tracked now; the rest have closed and are ready to settle.
  const active = n % 3 === 1;
  let views: number;
  let rateMinor: number;
  if (c.swap) {
    // About 0.30 to 0.45 USDC: inside the 0.5% slippage ceiling on the testnet pool.
    views = 1800 + Math.floor(mix(n, 1) * 800);
    rateMinor = 250_000;
  } else {
    // About 0.6 to 2.2 USDC each, so a full pool of twelve costs the treasury well under its float.
    views = 1200 + Math.floor(mix(n, 1) * 3800);
    rateMinor = [500_000, 750_000, 1_000_000][Math.floor(mix(n, 2) * 3)]!;
  }
  return {
    id: `gig_pool_${id}`,
    campaignId: `cmp_pool_${id}`,
    creator: c.ens,
    brand,
    title,
    platform: c.platform,
    state: active ? "active" : "open",
    stage: active ? null : "ready",
    views,
    rateMinor,
    shareBps: 7000,
    closes: active ? null : CLOSES[n % CLOSES.length]!,
    sort: 100 + n,
  };
}

// What Lucel's issuer signs for that gig: the same numbers the screen shows.
export function poolFixture(g: PoolGig) {
  return {
    campaignId: g.campaignId,
    creator: { ens: g.creator },
    post: { platform: g.platform, url: `https://veyra.lucel.co/demo/${g.campaignId}` },
    verifiedViews: g.views,
    rate: { type: "cpm" as const, amountMinor: g.rateMinor, currency: "USD" as const, decimals: 6 as const },
    creatorShareBps: g.shareBps,
  };
}

export const poolShareMinor = (g: PoolGig) => ((BigInt(g.views) * BigInt(g.rateMinor)) / 1000n * BigInt(g.shareBps)) / 10_000n;
