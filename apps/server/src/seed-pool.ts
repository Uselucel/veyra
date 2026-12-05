// Tops the demo pool back up to a number of unpaid gigs (default 12). One command on the server:
//   FIXTURES_DIR=~/veyra-data/fixtures node seed-pool.mjs [target]
// It writes the issuer's result file first, then the gig, both under fixed ids, so it is safe to rerun.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { q } from "./db";
import { poolGig, poolFixture, poolShareMinor, pendingGig, PENDING_POOL, unichainGig, type PoolGig } from "./demo-pool";

const target = Number(process.argv[2] ?? 12);
const dir = process.env.FIXTURES_DIR;
if (!dir) throw new Error("FIXTURES_DIR is not set (the issuer's folder of demo results)");
if (!Number.isInteger(target) || target < 1 || target > 60) throw new Error("target must be 1 to 60");
mkdirSync(dir, { recursive: true });

// Unpaid and settleable: tracked or ready, and no payout has been made or queued for its campaign.
const unpaid = async () =>
  Number(
    (
      await q<{ n: string }>(
        `select count(*)::text as n from gigs g
          where (g.state = 'active' or (g.state = 'open' and g.stage = 'ready'))
            and not exists (select 1 from payouts p where p.campaign_id = g.campaign_id and p.status in ('paid','paying','queued'))`,
      )
    )[0]!.n,
  );

const insert = (g: PoolGig) =>
  q(
    `insert into gigs (id, campaign_id, creator_ens, brand, title, state, stage, verified_views, rate_minor, share_bps, closes, platform, post, sort)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,null,$13) on conflict (id) do nothing`,
    [g.id, g.campaignId, g.creator, g.brand, g.title, g.state, g.stage, g.views, g.rateMinor, g.shareBps, g.closes, g.platform, g.sort],
  );

// The Pending tab's gigs: always there, never settleable, so they don't count toward the target.
for (let n = 1; n <= PENDING_POOL; n++) await insert(pendingGig(n));

// One unpaid gig for the Unichain creator, so the Uniswap route is always reachable from the app.
// A failed one counts as used: it may have swapped already, so it replays rather than pays twice.
const unpaidOn = async (creator: string) =>
  (await q("select 1 from gigs g where g.creator_ens = $1 and g.state = 'open' and g.stage = 'ready' and not exists (select 1 from payouts p where p.campaign_id = g.campaign_id and p.status in ('paid','paying','queued','failed'))", [creator])).length;
if (!(await unpaidOn("kemi.eth"))) {
  for (let n = 1; n <= 99; n++) {
    const g = unichainGig(n);
    if ((await q("select 1 from gigs where id = $1 or campaign_id = $2", [g.id, g.campaignId])).length) continue;
    const file = join(dir, `${g.campaignId}.json`);
    if (!existsSync(file)) writeFileSync(file, JSON.stringify(poolFixture(g), null, 2) + "\n");
    await insert(g);
    console.log(`added ${g.id} kemi.eth (Unichain) ${(Number(poolShareMinor(g)) / 1e6).toFixed(2)} USDC`);
    break;
  }
}

let have = await unpaid();
const added: string[] = [];
for (let n = 1; n <= 999 && have < target; n++) {
  const g = poolGig(n);
  const [exists] = await q("select 1 from gigs where id = $1 or campaign_id = $2", [g.id, g.campaignId]);
  if (exists) continue;
  const file = join(dir, `${g.campaignId}.json`);
  if (!existsSync(file)) writeFileSync(file, JSON.stringify(poolFixture(g), null, 2) + "\n");
  await insert(g);
  have++;
  added.push(`${g.id} ${g.creator} ${g.state}${g.stage ? `/${g.stage}` : ""} ${(Number(poolShareMinor(g)) / 1e6).toFixed(2)} USDC`);
}
console.log(added.length ? `added ${added.length}:\n  ${added.join("\n  ")}` : "nothing to add");
console.log(`unpaid settleable gigs: ${have}`);
process.exit(0);
