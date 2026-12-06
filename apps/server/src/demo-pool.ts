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
  stage: "ready" | "collecting" | null;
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

// Two gigs still collecting views, so the Pending tab is never empty. They settle only once they close,
// so a judge sees them waiting, not a button. Fixed ids like the rest: rerunning writes nothing new.
export const PENDING_POOL = 2;
export function pendingGig(n: number): PoolGig {
  if (!Number.isInteger(n) || n < 1 || n > PENDING_POOL) throw new Error(`pending pool numbers run from 1 to ${PENDING_POOL}`);
  const id = String(n).padStart(2, "0");
  const [creator, platform, brand, title, views, rateMinor] = (
    [
      ["amaka.eth", "instagram", "Ade Threads", "Owambe lookbook", 3140, 750_000],
      ["tobi.eth", "youtube", "Bolt Fibre", "Home internet review", 2275, 1_000_000],
    ] as const
  )[n - 1]!;
  return {
    id: `gig_pool_p${id}`,
    campaignId: `cmp_pool_p${id}`,
    creator,
    brand,
    title,
    platform,
    state: "open",
    stage: "collecting",
    views,
    rateMinor,
    shareBps: 7000,
    closes: n === 1 ? "closes Sun" : "closes Mon",
    sort: 90 + n,
  };
}

// kemi.eth asks to be paid in ETH on Unichain (ENSIP-31), so its gigs go through Uniswap v4 there. The seeder
// keeps one of these unpaid; each settled one is replaced by the next number, never reused.
export function unichainGig(n: number): PoolGig {
  if (!Number.isInteger(n) || n < 1 || n > 99) throw new Error("Unichain pool numbers run from 1 to 99");
  const id = String(n).padStart(2, "0");
  return {
    id: `gig_pool_u${id}`,
    campaignId: `cmp_pool_u${id}`,
    creator: "kemi.eth",
    brand: "Eko Kicks",
    title: "Street run drop",
    platform: "tiktok",
    state: "open",
    stage: "ready",
    // About 0.5 USDC to the creator: small, so the swap stays inside the slippage ceiling on the test pool.
    views: 1000 + Math.floor(mix(n, 3) * 400),
    rateMinor: 750_000,
    shareBps: 7000,
    closes: "closed today",
    sort: 80 + n,
  };
}

// Try to break it, "Go over the ceiling": a signed result worth more than the per-payout ceiling. Settling it
// queues the payout for the review window instead of paying. It is never listed among the gigs.
// Ten of them, so each press queues a fresh one; after that a press replays the last decision.
export const CEILING_POOL = 10;
export function ceilingGig(n = 0): PoolGig {
  if (!Number.isInteger(n) || n < 0 || n > CEILING_POOL) throw new Error(`ceiling gigs run from 0 to ${CEILING_POOL}`);
  const sfx = n ? `_${String(n).padStart(2, "0")}` : "";
  return {
    id: `gig_try_ceiling${sfx}`,
    campaignId: `cmp_try_ceiling${sfx}`,
    creator: "enzo.eth",
    brand: "Big Brand",
    title: "Over the ceiling",
    platform: "x",
    state: "active",
    stage: null,
    // 500,000 views at $1 CPM, 70% to the creator: 350 USDC, above the 250 USDC per-payout ceiling.
    views: 500_000,
    rateMinor: 1_000_000,
    shareBps: 7000,
    closes: null,
    sort: 9999,
  };
}

// Two small gigs for a guest's own name, made when they take it. Kept small so the treasury lasts a day
// of visitors: about 0.35 to 0.70 USDC each.
export const GUEST_GIGS = 2;
export function guestGig(name: string, n: number): PoolGig {
  const label = name.split(".")[0]!;
  let h = 0;
  for (const ch of label) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  const [brand, title] = BRANDS[(h + n) % BRANDS.length]!;
  const platforms: Platform[] = ["x", "instagram", "youtube", "tiktok"];
  return {
    id: `gig_g_${label}_${n}`,
    campaignId: `cmp_g_${label}_${n}`,
    creator: name,
    brand,
    title,
    platform: platforms[(h + n) % platforms.length]!,
    state: "open",
    stage: "ready",
    views: 500 + Math.floor(mix(h, n) * 500),
    rateMinor: 1_000_000,
    shareBps: 7000,
    closes: "closed today",
    sort: n,
  };
}

// The whole set a guest name gets, all paid to that name: one post being tracked, four ready to settle, one
// over the per-payout ceiling that waits in review once settled, and two small ones settled for real before
// anyone takes the name. Same pure-function rule as the pool: the same name always gives the same rows.
export type GuestRole = "active" | "open" | "pending" | "completed";
export type GuestGig = PoolGig & { role: GuestRole; post: Record<string, unknown> | null };
const TRACKED_POST = {
  platform: "x", account: "ETHGlobal", handle: "@ETHGlobal", date: "7 Nov", text: "THE RESULTS ARE IN. 1,402 hackers.",
  url: "https://x.com/ETHGlobal/status/2119051995428577790", likes: 352, reposts: 38,
};
export function guestSet(name: string): GuestGig[] {
  const label = name.split(".")[0]!;
  let h = 0;
  for (const ch of label) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  const platforms: Platform[] = ["x", "instagram", "youtube", "tiktok"];
  const base = { creator: name, shareBps: 7000, post: null };
  // About 0.63 USDC: 18,000 to 18,900 views at $0.05 CPM, so a guest's press costs the treasury little.
  const active: GuestGig = {
    ...base, id: `gig_g_${label}_a`, campaignId: `cmp_g_${label}_a`, brand: "ETHGlobal", title: "ETHGlobal post", platform: "x",
    state: "active", stage: null, views: 18_000 + Math.floor(mix(h, 7) * 900), rateMinor: 50_000, closes: null, sort: 0, role: "active", post: TRACKED_POST,
  };
  const open: GuestGig[] = [1, 2, 3, 4].map((n) => ({ ...guestGig(name, n), role: "open", post: null }));
  // 500,000 views at $1 CPM, 70% to the creator: 350 USDC, above the 250 USDC ceiling, so it queues for review.
  const [pb, pt] = BRANDS[(h + 8) % BRANDS.length]!;
  const pending: GuestGig = {
    ...base, id: `gig_g_${label}_p`, campaignId: `cmp_g_${label}_p`, brand: pb, title: pt, platform: platforms[(h + 1) % 4]!,
    state: "open", stage: "ready", views: 500_000, rateMinor: 1_000_000, closes: "closed today", sort: 10, role: "pending",
  };
  // About 0.10 to 0.18 USDC each: settled at mint time so every guest opens on real receipts.
  const completed: GuestGig[] = [1, 2].map((n) => {
    const [brand, title] = BRANDS[(h + n + 5) % BRANDS.length]!;
    return {
      ...base, id: `gig_g_${label}_c${n}`, campaignId: `cmp_g_${label}_c${n}`, brand, title, platform: platforms[(h + n + 2) % 4]!,
      state: "open", stage: "ready", views: 150 + Math.floor(mix(h, 10 + n) * 110), rateMinor: 1_000_000,
      closes: n === 1 ? "closed Thu" : "closed Fri", sort: 20 + n, role: "completed",
    };
  });
  return [active, ...open, pending, ...completed];
}

// A fresh batch for a guest who has settled everything: one tracked post, four open and one for review, the
// same shape as the first set. Their completed history stays. Batch 1 and up; batch 0 is guestSet.
export function guestBatch(name: string, k: number): GuestGig[] {
  if (!Number.isInteger(k) || k < 1 || k > 99) throw new Error("guest batches run from 1 to 99");
  const label = name.split(".")[0]!;
  let h = 0;
  for (const ch of label) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  const platforms: Platform[] = ["x", "instagram", "youtube", "tiktok"];
  const pre = `${label}_b${k}`;
  const base = { creator: name, shareBps: 7000, post: null };
  const active: GuestGig = {
    ...base, id: `gig_g_${pre}_a`, campaignId: `cmp_g_${pre}_a`, brand: "ETHGlobal", title: "ETHGlobal post", platform: "x",
    state: "active", stage: null, views: 18_000 + Math.floor(mix(h + k, 7) * 900), rateMinor: 50_000, closes: null, sort: k * 100, role: "active", post: TRACKED_POST,
  };
  const open: GuestGig[] = [1, 2, 3, 4].map((n) => {
    const [brand, title] = BRANDS[(h + k * 4 + n) % BRANDS.length]!;
    return {
      ...base, id: `gig_g_${pre}_${n}`, campaignId: `cmp_g_${pre}_${n}`, brand, title, platform: platforms[(h + n) % 4]!,
      state: "open", stage: "ready", views: 500 + Math.floor(mix(h + k, n) * 500), rateMinor: 1_000_000, closes: "closed today", sort: k * 100 + n, role: "open",
    };
  });
  const [pb, pt] = BRANDS[(h + k + 8) % BRANDS.length]!;
  const pending: GuestGig = {
    ...base, id: `gig_g_${pre}_p`, campaignId: `cmp_g_${pre}_p`, brand: pb, title: pt, platform: platforms[(h + k + 1) % 4]!,
    state: "open", stage: "ready", views: 500_000, rateMinor: 1_000_000, closes: "closed today", sort: k * 100 + 10, role: "pending",
  };
  return [active, ...open, pending];
}
