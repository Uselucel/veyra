// veyra-settle as a Hedera Agent Kit plugin. It wraps the settle run Veyra already serves: start a run for
// a gig, wait for it to finish, and hand back the receipt. The run itself buys the signed result, works
// out the share, picks the route and pays; the calling agent can only name the gig.
//
// The plugin matches the kit's Plugin and Tool shapes structurally, so it adds no dependency on the kit:
//   import { veyraSettlePlugin } from "@veyra/agent-kit";
//   new HederaLangchainToolkit({ client, configuration: { plugins: [veyraSettlePlugin()] } });
import { z } from "zod/v3"; // the kit validates tool parameters with Zod 3

export const VEYRA_SETTLE_TOOL = "veyra_settle_tool";
export const DEFAULT_BASE_URL = "https://veyra.lucel.co";

export type VeyraSettleOptions = {
  /** Where Veyra runs. Defaults to the live testnet deployment. */
  baseUrl?: string;
  /** How long to wait for a run to finish before giving up on it (it keeps running). Default 120 s. */
  timeoutMs?: number;
  /** Pause between status checks. Default 2 s. */
  pollMs?: number;
  fetch?: typeof fetch;
};

export const settleParameters = z.object({
  gig: z
    .string()
    .regex(/^gig_[a-z0-9_]{1,40}$/)
    .describe("The id of the gig to settle, for example gig_pool_012. Veyra fixes the amount and who is paid."),
});
export type SettleParams = z.infer<typeof settleParameters>;

type Run = { id: string; status: string; route: string | null; amount_minor: string | null; error_code: string | null; error_message: string | null; decided_by: string | null };
type Payout = { status: string; route: string | null; creator_ens: string; recipient: string; amount_minor: string; transfer_tx: string | null; swap_tx: string | null; out_token_id: string | null; out_amount_minor: string | null; receipt_topic: string | null; receipt_seq: string | null };
export type SettleOutcome = { runId: string; status: string; run: Run; payout: Payout | null; decisions: { kind: string; summary: string; hcs_seq: number | null }[] };

const DONE = new Set(["paid", "queued", "refused", "failed", "replayed", "stopped"]);
const usdc = (minor: string | null) => (minor == null ? "?" : (Number(minor) / 1e6).toFixed(6).replace(/0+$/, "").replace(/\.$/, ""));

/** Starts a settle run for one gig and waits for its outcome. This is the function the tool wraps. */
export async function settle(params: SettleParams, o: VeyraSettleOptions = {}): Promise<SettleOutcome> {
  const { gig } = settleParameters.parse(params);
  const base = (o.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const f = o.fetch ?? fetch;
  const json = async (path: string, init?: RequestInit) => {
    const res = await f(base + path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : `Veyra answered ${res.status}`);
    return body;
  };
  const { id } = (await json("/agent/runs", { method: "POST", body: JSON.stringify({ gig }) })) as { id: string };
  const until = Date.now() + (o.timeoutMs ?? 120_000);
  for (;;) {
    const r = (await json(`/agent/runs/${encodeURIComponent(id)}`)) as { run: Run; decisions: SettleOutcome["decisions"] };
    if (DONE.has(r.run.status) || Date.now() > until) {
      const payout = r.run.status === "paid" || r.run.status === "queued" || r.run.status === "replayed" ? ((await json(`/agent/runs/${encodeURIComponent(id)}/payout`).catch(() => null)) as Payout | null) : null;
      return { runId: id, status: r.run.status, run: r.run, payout, decisions: r.decisions ?? [] };
    }
    await new Promise((ok) => setTimeout(ok, o.pollMs ?? 2_000));
  }
}

/** One plain sentence for the calling agent to relay. */
export function describeOutcome(out: SettleOutcome): string {
  const p = out.payout;
  if (out.status === "paid" && p) {
    const got = p.swap_tx && p.out_amount_minor ? `${usdc(p.out_amount_minor)} of ${p.out_token_id} (swapped from ${usdc(p.amount_minor)} USDC, swap ${p.swap_tx})` : `${usdc(p.amount_minor)} USDC`;
    return `Paid ${p.creator_ens} ${got} to ${p.recipient} by ${p.route}. Transfer ${p.transfer_tx}. Receipt on topic ${p.receipt_topic} message ${p.receipt_seq}.`;
  }
  if (out.status === "queued" && p) return `${usdc(p.amount_minor)} USDC to ${p.creator_ens} is above the per payout limit, so it waits for the creator's Stop before it sends.`;
  if (out.status === "replayed") return "That gig was already paid, so nothing was paid again.";
  if (out.status === "refused" || out.status === "failed") return `Not paid (${out.run.error_code ?? out.status}): ${out.run.error_message ?? "no reason given"}.`;
  return `Run ${out.runId} is still ${out.status}. Check it again later.`;
}

/** The kit's Plugin shape: a name and the tools it adds. */
export function veyraSettlePlugin(o: VeyraSettleOptions = {}) {
  return {
    name: "veyra-settle",
    version: "0.1.0",
    description: "Settle a creator payout through Veyra: verified views in, a paid and receipted Hedera transfer out.",
    tools: (_context: unknown) => [
      {
        method: VEYRA_SETTLE_TOOL,
        name: "Settle a creator payout with Veyra",
        description:
          "Settles one gig through Veyra. Veyra buys the signed view count, works out the creator's share, reads the creator's ENS payout records, chooses the route (direct or a SaucerSwap swap), pays on Hedera and writes a receipt. You only give the gig id; you cannot change the amount or the recipient.",
        parameters: settleParameters,
        execute: async (_client: unknown, _context: unknown, params: SettleParams) => {
          try {
            const out = await settle(params, o);
            return { raw: out, humanMessage: describeOutcome(out) };
          } catch (e) {
            const message = `Veyra could not settle that gig: ${e instanceof Error ? e.message : String(e)}`;
            return { raw: { error: message }, humanMessage: message };
          }
        },
      },
    ],
  };
}
