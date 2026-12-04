// Settles the demo gigs seeded as completed, once, on testnet, so their receipts and runs are real.
// Usage on the server, with the app's env: node seed-runs.mjs
import { q } from "./db";
import { loadGigs, startRun, waitFor } from "./runs";

for (const gig of (await loadGigs()).filter((g) => g.state === "completed" && !g.run_id)) {
  const id = await startRun(gig.id, { seeding: true });
  const out = await waitFor(id);
  if (out.status === "paid" || out.status === "replayed") {
    await q("update gigs set run_id=$2 where id=$1 and run_id is null", [gig.id, out.payout.runId]);
    console.log(`${gig.id}: ${out.status} ${out.payout.amountMinor} via ${out.payout.transferTx ?? "?"}`);
  } else {
    console.log(`${gig.id}: ${out.status} ${"message" in out ? out.message : ""}`);
  }
}
process.exit(0);
