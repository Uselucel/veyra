import { randomBytes } from "node:crypto";
import { settle, execute, withFallback, makeRemoteDecider, type Deps, type Step, type RunOutcome } from "@veyra/agent";
import { VeyraError, watDayStart, computeShare, isOperational, type VerifiedResult } from "@veyra/core";
import { env, names } from "./env";
import { q, pool } from "./db";
import { pgStore } from "./store";
import * as chain from "./chain";
import { writeStatus, settlerAddress, STATUS_KEY } from "./ens-status";

type Live = { steps: Step[]; done: RunOutcome | null; listeners: Set<(e: { type: string; data: unknown }) => void> };
const live = new Map<string, Live>();

const store = pgStore(env.RECEIPTS_TOPIC_ID);
// Lucel decides the route, paid per call; if it is slow, down or over the read ceiling, the rules do (PRD 4).
const decide = withFallback(makeRemoteDecider(chain.makeAskRoute(() => store.readsSince(watDayStart(new Date()))), { timeoutMs: env.ROUTE_TIMEOUT_MS }));

// The browser names a gig; it can never submit a result (PRD 8). What a gig shows (post, views, rate) is
// display only; the amount paid always comes from the signed result.
export type Gig = {
  id: string; campaign_id: string; creator_ens: string; brand: string; title: string;
  state: "active" | "open" | "completed"; stage: "ready" | "collecting" | null;
  verified_views: string; rate_minor: string; share_bps: number; closes: string | null; platform: "x" | "instagram" | "youtube" | "tiktok";
  post: Record<string, unknown> | null; run_id: string | null; sort: number;
};

// Every visitor sees the demo creators' gigs. A guest's own gigs show only to that guest.
// A guest sees only the gigs made for their own name; anyone else sees the demo creators' gigs.
export async function loadGigs(me?: string): Promise<Gig[]> {
  if (!pool) return [];
  const guest = Boolean(me && me.endsWith(`.${names.root}`));
  return q<Gig>(
    "select id, campaign_id, creator_ens, brand, title, state, stage, verified_views::text, rate_minor::text, share_bps, closes, platform, post, run_id, sort from gigs where id not like 'gig_try_%' and (case when $3 then creator_ens = $2 else creator_ens not like $1 end) order by sort",
    [`%.${names.root}`, me ?? "", guest],
  );
}

const newId = () => `run_${randomBytes(6).toString("hex")}`;

function deps(runId: string, fixture: { campaignId: string; creator: string }): Deps {
  const l = live.get(runId)!;
  const emit = (s: Step) => {
    const i = l.steps.findIndex((x) => x.key === s.key);
    if (i >= 0) l.steps[i] = s;
    else l.steps.push(s);
    for (const fn of l.listeners) fn({ type: "step", data: s });
  };
  return {
    now: () => new Date(),
    limits: chain.limits,
    tokenId: env.PAYOUT_TOKEN_ID,
    store,
    fetchResult: async () => chain.fetchResult(fixture.campaignId, fixture.creator, await store.readsSince(watDayStart(new Date()))),
    verifierAddress: chain.verifierAddress,
    resolveCreator: chain.resolveCreator,
    isAssociated: chain.associated,
    pay: async ({ route, to, amountMinor, memo, tokenOut, recheck }) => {
      if (route === "saucerswap") {
        if (!tokenOut) throw new VeyraError("QUOTE_REJECTED", "The swap has no output token. Nothing was spent.");
        // paySwap re-quotes, then runs recheck() between that quote and the swap.
        return chain.paySwap({ to, tokenOut, amountMinor, memo, maxSlippageBps: chain.limits.maxSlippageBps, recheck });
      }
      if (route === "uniswap") {
        if (!tokenOut) throw new VeyraError("QUOTE_REJECTED", "The swap has no output token. Nothing was spent.");
        // payUniswap re-quotes on the deepest pool, then runs recheck() between that quote and the swap.
        return chain.payUniswap({ to, tokenOut, amountMinor, maxSlippageBps: chain.limits.maxSlippageBps, recheck });
      }
      await recheck();
      if (route !== "direct") throw new VeyraError("SWAP_FAILED", `The ${route} route is not live yet. Nothing was spent.`);
      const r = await chain.payDirect(to, amountMinor, memo);
      return { transferTx: r.transactionId };
    },
    hcs: chain.hcs,
    decide,
    emit,
  };
}

export async function startRun(gigId: string, opts: { seeding?: boolean } = {}): Promise<string> {
  if (!pool) throw new Error("database not configured");
  const [gig] = await q<Gig>("select * from gigs where id=$1", [gigId]);
  if (!gig) throw new Error("Unknown gig.");
  const runnable = gig.state === "active" || (gig.state === "open" && gig.stage === "ready") || (opts.seeding && gig.state === "completed");
  if (!runnable) throw new Error(gig.state === "open" ? "This gig is still collecting views." : "This gig is already settled.");
  const fixture = { campaignId: gig.campaign_id, creator: gig.creator_ens };
  const id = newId();
  live.set(id, { steps: [], done: null, listeners: new Set() });
  await q("insert into runs (id, idempotency_key, campaign_id, creator_ens, status) values ($1,$2,$3,$4,'running')", [
    id, `${fixture.campaignId}:${fixture.creator}`, fixture.campaignId, fixture.creator,
  ]);
  void (async () => {
    const out = await settle(id, deps(id, fixture)).catch((e): RunOutcome => ({ status: "refused", code: "PAY_FAILED", message: String(e) }));
    const l = live.get(id)!;
    // PRD 5.4: the one record the creator delegated. Shown as in progress now; the receipt does not wait for it.
    const status = out.status === "paid" && settlerAddress() ? statusStep(l, fixture.creator) : null;
    l.done = out;
    const runStatus = out.status === "refused" ? (isOperational(out.code) ? "failed" : "refused") : out.status;
    await q(
      "update runs set status=$2, route=$3, amount_minor=$4, error_code=$5, error_message=$6, decided_by=$7, steps=$8, finished_at=now() where id=$1",
      [id, runStatus, "payout" in out ? out.payout.route : null, "payout" in out ? out.payout.amountMinor.toString() : null,
       out.status === "refused" ? out.code : null, out.status === "refused" ? out.message : null,
       "decidedBy" in out ? out.decidedBy : null, JSON.stringify(l.steps)],
    ).catch(() => null);
    // A paid pool gig moves to Completed with its run, so the next press goes to an unpaid gig. gig_demo_001 is
    // kept paid in place on purpose, to show the replay.
    if (out.status === "paid" || out.status === "queued") {
      await q("update gigs set state='completed', stage=null, run_id=$2 where campaign_id=$1 and (id like 'gig_pool_%' or id like 'gig_g_%') and state <> 'completed'", [fixture.campaignId, id]).catch(() => null);
    }
    for (const fn of l.listeners) fn({ type: "done", data: serialize(out) });
    if (status && "payout" in out) await status(id, out.payout.amountMinor, out.payout.route);
    setTimeout(() => live.delete(id), 10 * 60_000);
  })();
  return id;
}

const fmt6 = (m: bigint) => `${m / 1_000_000n}.${(m % 1_000_000n).toString().padStart(6, "0")}`.replace(/0{1,4}$/, "");

// Starts the status step, then returns the function that writes veyra.status on the creator's name and
// files it on the trail. Failure leaves the payout as it is and says so on the step.
function statusStep(l: Live, creator: string) {
  const put = (state: Step["state"], detail: string) => {
    const s: Step = { key: "status", label: "Wrote the status", detail, state, at: new Date().toISOString() };
    const i = l.steps.findIndex((x) => x.key === s.key);
    if (i >= 0) l.steps[i] = s; else l.steps.push(s);
    for (const fn of l.listeners) fn({ type: "step", data: s });
  };
  put("on", `Writing ${STATUS_KEY} on ${creator}, the one record it was given`);
  return async (runId: string, amountMinor: bigint, route: string) => {
    const value = `paid ${fmt6(amountMinor)} USDC via ${route}, ${runId}, ${new Date().toISOString().slice(0, 16)}Z`;
    try {
      const tx = await writeStatus(creator, value);
      put("done", `${STATUS_KEY} on ${creator} now reads "${value}" (Sepolia ${tx})`);
      const summary = `Wrote ${STATUS_KEY} on ${creator}, the one record its owner delegated to the agent.`;
      const seq = await chain.hcs({ v: 1, run: runId, kind: "status", summary, name: creator, key: STATUS_KEY, value, tx }).catch(() => null);
      await store.decision(runId, "status", summary, { name: creator, key: STATUS_KEY, value, tx }, seq);
    } catch (e) {
      put("fail", `Could not write ${STATUS_KEY} on ${creator}: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]}. The payout stands.`);
    }
    await q("update runs set steps=$2 where id=$1", [runId, JSON.stringify(l.steps)]).catch(() => null);
  };
}

export async function waitFor(id: string): Promise<RunOutcome> {
  for (;;) {
    const l = live.get(id);
    if (l?.done) return l.done;
    await new Promise((r) => setTimeout(r, 500));
  }
}

// Waits for the run and then for its status write, so the next run's write on Sepolia starts after it.
export async function waitSettled(id: string): Promise<RunOutcome> {
  const out = await waitFor(id);
  for (let i = 0; i < 120; i++) {
    const l = live.get(id);
    if (!l || !l.steps.some((s) => s.key === "status" && s.state === "on")) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  return out;
}

export function subscribe(id: string, fn: (e: { type: string; data: unknown }) => void): (() => void) | null {
  const l = live.get(id);
  if (!l) return null;
  for (const s of l.steps) fn({ type: "step", data: s });
  if (l.done) fn({ type: "done", data: serialize(l.done) });
  l.listeners.add(fn);
  return () => l.listeners.delete(fn);
}

export function serialize(o: unknown): unknown {
  return JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

export async function stopPayout(key: string): Promise<boolean> {
  const r = await q("update payouts set status='stopped', stopped_at=now() where idempotency_key=$1 and status='queued' and release_at > now() returning run_id", [key]);
  if (r.length) await store.decision(String((r[0] as { run_id: string }).run_id), "stopped", "The creator stopped this payout in the review window. Nothing was sent.", { key });
  return r.length === 1;
}

export async function releaseDue(): Promise<void> {
  if (!pool) return;
  const due = await q<{ idempotency_key: string; run_id: string; result: VerifiedResult; recipient: string; route: "direct" }>(
    "update payouts set status='paying' where idempotency_key in (select idempotency_key from payouts where status='queued' and release_at <= now() limit 3) returning idempotency_key, run_id, result, recipient, route",
  );
  for (const p of due) {
    const runId = p.run_id;
    live.set(runId, live.get(runId) ?? { steps: [], done: null, listeners: new Set() });
    const d = deps(runId, { campaignId: p.result.campaignId, creator: p.result.creator.ens });
    const trail = async (kind: string, summary: string, detail: Record<string, unknown> = {}) => {
      const seq = await d.hcs({ v: 1, run: runId, kind, summary, ...detail }).catch(() => null);
      await store.decision(runId, kind, summary, detail, seq);
      return seq;
    };
    try {
      await trail("released", "Review window passed with no Stop. Releasing.", { key: p.idempotency_key });
      const out = await execute({ deps: d, runId, key: p.idempotency_key, result: p.result, amount: computeShare(p.result), account: p.recipient, route: p.route, decidedBy: "review window", released: true, trail, step: () => {} });
      await q("update runs set status=$2, finished_at=now() where id=$1", [runId, out.status]);
    } catch (e) {
      await store.update(p.idempotency_key, { status: "failed" });
      await trail("refused", e instanceof Error ? e.message : String(e), {}).catch(() => null);
    }
  }
}
