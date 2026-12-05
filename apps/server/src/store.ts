import type { PayoutRow, Store } from "@veyra/agent";
import { q } from "./db";

type Row = {
  idempotency_key: string; run_id: string; status: PayoutRow["status"]; amount_minor: string; recipient: string;
  route: PayoutRow["route"]; transfer_tx: string | null; swap_tx: string | null; receipt_topic: string | null;
  receipt_seq: string | null; release_at: Date | null;
};
const toRow = (r: Row): PayoutRow => ({
  idempotencyKey: r.idempotency_key, runId: r.run_id, status: r.status, amountMinor: BigInt(r.amount_minor),
  recipient: r.recipient, route: r.route, transferTx: r.transfer_tx, swapTx: r.swap_tx, receiptTopic: r.receipt_topic,
  receiptSeq: r.receipt_seq ? Number(r.receipt_seq) : null, releaseAt: r.release_at,
});

export function pgStore(topicId: string | undefined): Store {
  return {
    async findPayout(key) {
      const [r] = await q<Row>("select * from payouts where idempotency_key = $1", [key]);
      return r ? toRow(r) : null;
    },
    async paidSince(since) {
      const [r] = await q<{ s: string | null }>(
        "select sum(amount_minor)::text as s from payouts where status in ('paid','paying') and coalesce(paid_at, created_at) >= $1",
        [since],
      );
      return BigInt(r?.s ?? "0");
    },
    async reserve(row) {
      const res = await q(
        `insert into payouts (idempotency_key, run_id, campaign_id, creator_ens, recipient, amount_minor, token_id, route, status, release_at, receipt_topic, views, rate_minor, share_bps, result)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         on conflict (idempotency_key) do nothing returning idempotency_key`,
        [row.idempotencyKey, row.runId, row.result.campaignId, row.result.creator.ens, row.recipient, row.amountMinor.toString(), row.tokenId,
         row.route, row.status, row.releaseAt ?? null, topicId ?? null, row.result.verifiedViews, row.result.rate.amountMinor, row.result.creatorShareBps, JSON.stringify(row.result)],
      );
      return res.length === 1;
    },
    async update(key, p) {
      await q(
        `update payouts set
           status = coalesce($2, status), transfer_tx = coalesce($3, transfer_tx), swap_tx = coalesce($4, swap_tx),
           receipt_seq = coalesce($5, receipt_seq), paid_at = case when $2 = 'paid' then now() else paid_at end,
           out_token_id = coalesce($6, out_token_id), out_amount_minor = coalesce($7, out_amount_minor)
         where idempotency_key = $1`,
        [key, p.status ?? null, p.transferTx ?? null, p.swapTx ?? null, p.receiptSeq ?? null, p.outTokenId ?? null, p.outAmountMinor?.toString() ?? null],
      );
    },
    async decision(runId, kind, summary, detail, seq) {
      await q("insert into decisions (run_id, kind, summary, detail, hcs_seq) values ($1,$2,$3,$4,$5)", [runId, kind, summary, JSON.stringify(detail), seq ?? null]);
    },
    async read(runId, url, amount, tx) {
      await q("insert into reads (run_id, url, amount_minor, transaction) values ($1,$2,$3,$4)", [runId, url, amount.toString(), tx]);
    },
    async readsSince(since) {
      const [r] = await q<{ s: string | null }>("select sum(amount_minor)::text as s from reads where created_at >= $1", [since]);
      return BigInt(r?.s ?? "0");
    },
  };
}
