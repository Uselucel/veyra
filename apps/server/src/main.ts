import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { streamSSE } from "hono/streaming";
import { env } from "./env";
import { securityHeaders, rateLimit } from "./security";
import { dbOk, q, pool } from "./db";
import { loadGigs, startRun, subscribe, stopPayout, releaseDue, serialize } from "./runs";
import * as chain from "./chain";
import { verifiedResultJsonSchema } from "@veyra/core";

const PUBLIC = join(process.cwd(), "public");
const app = new Hono();
app.use("*", securityHeaders);

const visitor = (c: { req: { header(n: string): string | undefined } }) =>
  createHash("sha256").update(`${env.HASH_SALT ?? "veyra"}:${c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for") ?? "?"}`).digest("hex").slice(0, 32);
const runLimit = rateLimit(5, 10 * 60_000);
const stopLimit = rateLimit(20, 10 * 60_000);

const agent = new Hono();

const revision = process.env.REVISION ?? (existsSync("REVISION") ? readFileSync("REVISION", "utf8").trim() : "dev");
agent.get("/health", async (c) => c.json({ ok: true, db: await dbOk(), hedera: Boolean(chain.hedera), revision }));

let ident: { at: number; value: Promise<Record<string, unknown>> } | null = null;
const creatorAccounts = async () => {
  const out: Record<string, string | null> = {};
  for (const ens of new Set((await loadGigs().catch(() => [])).map((g) => g.creator_ens))) {
    out[ens] = await chain.creatorAccount(ens).catch(() => null);
  }
  return out;
};
const identity = () => {
  if (!ident || Date.now() - ident.at > 60_000) {
    ident = {
      at: Date.now(),
      value: Promise.all([chain.identity().catch(() => ({})), creatorAccounts().catch(() => ({}))]).then(([id, creators]) => ({ ...id, creators })),
    };
  }
  return ident.value;
};

agent.get("/state", async (c) => {
  const id = await identity();
  const L = chain.limits;
  const gigs = await loadGigs().catch(() => []);
  const runIds = gigs.map((g) => g.run_id).filter((x): x is string => Boolean(x));
  const payouts = pool
    ? await q("select idempotency_key, campaign_id, creator_ens, recipient, amount_minor::text, route, status, release_at, transfer_tx, swap_tx, out_token_id, out_amount_minor::text, receipt_topic, receipt_seq, views, rate_minor, share_bps, created_at, paid_at, run_id from payouts where run_id = any($1) or status = 'queued' order by created_at desc", [runIds]).catch(() => [])
    : [];
  const refusals = pool
    ? await q(
        `select kind, summary, created_at from (
           select distinct on (kind, summary) kind, summary, created_at, id from decisions
           where kind in ('refused','injection_ignored','replayed','stopped') order by kind, summary, id desc
         ) d order by id desc limit 5`,
      ).catch(() => [])
    : [];
  return c.json(
    serialize({
      identity: id,
      gigs,
      limits: {
        perPayoutMinor: L.perPayoutMinor, perDayMinor: L.perDayMinor, reviewWindowSec: L.reviewWindowSec,
        perReadMinor: L.perReadMinor, readsPerDayMinor: L.readsPerDayMinor, maxSlippageBps: L.maxSlippageBps, replayWindowSec: L.replayWindowSec,
      },
      reasoning: { endpoint: env.ROUTE_ENDPOINT, fallback: "rules" },
      payouts,
      refusals,
    }),
  );
});

// The signed-in creator's own wallet. Names only, read from public ENS records.
const wallets = new Map<string, { at: number; value: Promise<unknown> }>();
agent.get("/wallet", async (c) => {
  const name = (c.req.query("ens") ?? "").toLowerCase();
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.eth$/.test(name)) return c.json({ error: "Not an ENS name." }, 400);
  let hit = wallets.get(name);
  if (!hit || Date.now() - hit.at > 30_000) {
    hit = { at: Date.now(), value: chain.creatorWallet(name) };
    hit.value.catch(() => wallets.delete(name));
    if (wallets.size > 200) wallets.clear();
    wallets.set(name, hit);
  }
  try {
    return c.json(serialize(await hit.value));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Could not read that name." }, 502);
  }
});

agent.post("/runs", async (c) => {
  if (!runLimit(visitor(c))) return c.json({ error: "Too many runs from here. Try again in a few minutes." }, 429);
  const body = (await c.req.json().catch(() => ({}))) as { gig?: unknown };
  const gig = typeof body.gig === "string" && /^gig_[a-z0-9_]{1,40}$/.test(body.gig) ? body.gig : "";
  if (!gig) return c.json({ error: "Unknown gig." }, 400);
  try {
    return c.json({ id: await startRun(gig) });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Could not start." }, 503);
  }
});

agent.get("/runs/:id/events", (c) => {
  const id = c.req.param("id");
  if (!/^run_[0-9a-f]{12}$/.test(id)) return c.text("not found", 404);
  return streamSSE(c, async (stream) => {
    let finished = false;
    const unsub = subscribe(id, (e) => {
      void stream.writeSSE({ event: e.type, data: JSON.stringify(e.data) });
      if (e.type === "done") finished = true;
    });
    if (!unsub) {
      const [r] = await q("select status, error_code, error_message, steps from runs where id=$1", [id]).catch(() => []);
      await stream.writeSSE({ event: "done", data: JSON.stringify(r ?? { status: "unknown" }) });
      return;
    }
    stream.onAbort(() => unsub());
    for (let i = 0; i < 240 && !finished; i++) await stream.sleep(500);
    unsub();
  });
});

agent.post("/payouts/:key/stop", async (c) => {
  if (!stopLimit(visitor(c))) return c.json({ error: "Too many requests." }, 429);
  const key = c.req.param("key");
  if (!/^[A-Za-z0-9_-]{1,64}:[a-z0-9.-]{3,255}$/.test(key)) return c.json({ error: "Bad key." }, 400);
  return c.json({ stopped: await stopPayout(key) });
});

// The payout a run produced or, for a second run on the same result, the one it replayed.
agent.get("/runs/:id/payout", async (c) => {
  const id = c.req.param("id");
  if (!/^run_[0-9a-f]{12}$/.test(id)) return c.json({ error: "not found" }, 404);
  const [p] = await q("select p.idempotency_key, p.campaign_id, p.creator_ens, p.recipient, p.amount_minor::text, p.route, p.status, p.release_at, p.transfer_tx, p.swap_tx, p.out_token_id, p.out_amount_minor::text, p.receipt_topic, p.receipt_seq, p.views, p.rate_minor, p.share_bps, p.created_at, p.paid_at, p.run_id from payouts p join runs r on r.idempotency_key = p.idempotency_key where r.id = $1", [id]).catch(() => []);
  return p ? c.json(serialize(p)) : c.json({ error: "not found" }, 404);
});

agent.get("/runs/:id", async (c) => {
  const [r] = await q("select id, campaign_id, creator_ens, status, route, amount_minor::text, error_code, error_message, decided_by, steps, created_at, finished_at from runs where id=$1", [c.req.param("id")]).catch(() => []);
  if (!r) return c.json({ error: "not found" }, 404);
  const decisions = await q("select kind, summary, hcs_seq, created_at from decisions where run_id=$1 order by id", [c.req.param("id")]).catch(() => []);
  return c.json(serialize({ run: r, decisions, topic: env.RECEIPTS_TOPIC_ID ?? null, network: env.HEDERA_NETWORK }));
});

// The app's screens are real paths. /agent is a screen; /agent/* is the API under it.
const SCREENS = ["/payouts", "/wallets", "/agent", "/rules"] as const;
const page = (c: Context) => { c.header("Cache-Control", "no-store"); return c.html(html()); };
for (const path of SCREENS) app.get(path, page);
app.route("/agent", agent);

const html = () => (existsSync(join(PUBLIC, "index.html")) ? readFileSync(join(PUBLIC, "index.html"), "utf8") : "<!doctype html><title>Veyra</title>");
app.use("/assets/*", serveStatic({ root: "./public", onFound: (_p, c) => { c.header("Cache-Control", "public, max-age=3600"); } }));
const schemaJson = JSON.stringify(verifiedResultJsonSchema(), null, 2);
app.get("/schema/verified-result/v1.json", (c) => { c.header("Cache-Control", "public, max-age=300"); return c.body(schemaJson, 200, { "content-type": "application/schema+json" }); });
// ERC-8004 agentURI: the registration file the registry entry points at.
app.get("/.well-known/agent-registration.json", (c) => {
  c.header("Cache-Control", "public, max-age=300");
  c.header("Access-Control-Allow-Origin", "*");
  return c.json(chain.registrationFile());
});
app.get("/favicon.ico", (c) => c.body(null, 204));
app.get("/robots.txt", (c) => c.text("User-agent: *\nAllow: /\n"));
app.get("/", page);
app.get("/whitepaper", (c) => {
  const f = join(PUBLIC, "whitepaper.html");
  c.header("Cache-Control", "no-store");
  return existsSync(f) ? c.html(readFileSync(f, "utf8")) : c.redirect("/", 302);
});
app.notFound((c) => (c.req.path.startsWith("/agent") ? c.json({ error: "not found" }, 404) : c.redirect("/", 302)));

setInterval(() => void releaseDue().catch(() => null), 15_000).unref();

const port = env.PORT;
serve({ fetch: app.fetch, port }, () => console.log(`veyra listening on ${port}`));
