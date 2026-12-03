import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DEFAULT_LIMITS, signResult, type UnsignedResult, type VerifiedResult } from "@veyra/core";
import type { Deps, PayoutRow, RouteOption, Store } from "../src";

export const verifierKey = generatePrivateKey();
export const verifierAddr = privateKeyToAccount(verifierKey).address;
export const NOW = new Date("2026-12-05T14:05:00Z");

export const unsigned = (over: Partial<UnsignedResult> = {}): UnsignedResult => ({
  schema: "veyra.verified-result/v1",
  campaignId: "cmp_demo_001",
  creator: { ens: "enzo.eth" },
  post: { platform: "x", url: "https://x.com/ETHGlobal/status/2119051995428577790" },
  verifiedViews: 37530,
  rate: { type: "cpm", amountMinor: 2_500_000, currency: "USD", decimals: 6 },
  creatorShareBps: 7000,
  verifiedAt: "2026-12-05T14:00:00Z",
  verifier: "verifier.veyra.eth",
  ...over,
});

export function memoryStore(): Store & { rows: Map<string, PayoutRow>; decisions: { kind: string; summary: string }[] } {
  const rows = new Map<string, PayoutRow>();
  const decisions: { kind: string; summary: string }[] = [];
  return {
    rows,
    decisions,
    async findPayout(k) { return rows.get(k) ?? null; },
    async paidSince() { let s = 0n; for (const r of rows.values()) if (r.status === "paid" || r.status === "paying") s += r.amountMinor; return s; },
    async reserve(r) { if (rows.has(r.idempotencyKey)) return false; const { result: _r, tokenId: _t, ...row } = r; rows.set(r.idempotencyKey, row); return true; },
    async update(k, p) { const r = rows.get(k); if (r) rows.set(k, { ...r, ...p }); },
    async decision(_run, kind, summary) { decisions.push({ kind, summary }); },
    async read() {},
    async readsSince() { return 0n; },
  };
}

export async function makeDeps(opts: { result?: VerifiedResult | unknown; notes?: { key: string; value: string; suspicious: boolean }[]; options?: RouteOption[]; associated?: boolean; store?: ReturnType<typeof memoryStore> } = {}) {
  const store = opts.store ?? memoryStore();
  const body = opts.result ?? (await signResult(verifierKey, unsigned()));
  const transfers: { to: string; amountMinor: bigint }[] = [];
  const hcs: Record<string, unknown>[] = [];
  const deps: Deps = {
    now: () => NOW,
    limits: DEFAULT_LIMITS,
    tokenId: "0.0.429274",
    store,
    fetchResult: async () => ({ body, url: "https://lucel.example/r", paidMinor: 10_000n, tx: "0.0.1@1" }),
    verifierAddress: async () => verifierAddr,
    resolveCreator: async () => ({ account: "0.0.5123456", options: opts.options ?? [{ route: "direct", summary: "Treasury holds USDC" }], notes: opts.notes ?? [] }),
    isAssociated: async () => opts.associated ?? true,
    pay: async (a) => { await a.recheck(); transfers.push({ to: a.to, amountMinor: a.amountMinor }); return { transferTx: `0.0.2@${transfers.length}` }; },
    hcs: async (m) => { hcs.push(m); return hcs.length; },
    decide: async (c) => ({ route: c.options[0]!.route, reason: "test", by: "test" }),
    emit: () => {},
  };
  return { deps, store, transfers, hcs };
}
