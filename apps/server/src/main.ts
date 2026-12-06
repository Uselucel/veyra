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
import { delegation, tryOtherRecord } from "./ens-status";
import * as guests from "./guests";
import { gate, readSession, startSession, endSession, walletMessage, checkWallet } from "./session";
import { createAvatar } from "@dicebear/core";
import * as openPeeps from "@dicebear/open-peeps";
import { verifiedResultJsonSchema, watDayStart } from "@veyra/core";

const PUBLIC = join(process.cwd(), "public");
const app = new Hono();
app.use("*", securityHeaders);
// Every route goes through the gate; see session.ts for the few that are open without a session.
app.use("*", gate);

const visitor = (c: { req: { header(n: string): string | undefined } }) =>
  createHash("sha256").update(`${env.HASH_SALT ?? "veyra"}:${c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for") ?? "?"}`).digest("hex").slice(0, 32);
const runLimit = rateLimit(5, 10 * 60_000);
const stopLimit = rateLimit(20, 10 * 60_000);
const tryLimit = rateLimit(30, 10 * 60_000);
const ENS_NAME = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.eth$/;
const guestLimit = rateLimit(20, 10 * 60_000);
const mintLimit = rateLimit(2, 30 * 60_000);
const mintAll = rateLimit(20, 60 * 60_000);

const agent = new Hono();

const revision = process.env.REVISION ?? (existsSync("REVISION") ? readFileSync("REVISION", "utf8").trim() : "dev");
agent.get("/health", async (c) => c.json({ ok: true, db: await dbOk(), hedera: Boolean(chain.hedera), revision }));

const guestAccounts = new Map<string, { at: number; value: Promise<string | null> }>();
const guestAccount = (name: string) => {
  let hit = guestAccounts.get(name);
  if (!hit || Date.now() - hit.at > 60_000) {
    hit = { at: Date.now(), value: chain.creatorAccount(name).catch(() => null) };
    if (guestAccounts.size > 500) guestAccounts.clear();
    guestAccounts.set(name, hit);
  }
  return hit.value;
};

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
  // Whose gigs these are comes from the session, never from the request.
  const who = readSession(c);
  const me = who && ENS_NAME.test(who.label) ? who.label : "";
  // A guest's name is topped up to the full set before its gigs are read, so no guest lands on a short page.
  if (ENS_NAME.test(me) && me.endsWith(`.${env.ENS_ROOT}`)) await guests.ensureGuest(me).catch(() => null);
  const gigs = await loadGigs(ENS_NAME.test(me) ? me : undefined).catch(() => []);
  // A guest's own name is not among the demo creators, so its account is looked up here.
  const creators = (id as { creators?: Record<string, string | null> }).creators ?? {};
  const mine = ENS_NAME.test(me) && !(me in creators) ? { ...id, creators: { ...creators, [me]: await guestAccount(me) } } : id;
  const runIds = gigs.map((g) => g.run_id).filter((x): x is string => Boolean(x));
  const payouts = pool
    ? await q("select idempotency_key, campaign_id, creator_ens, recipient, amount_minor::text, route, status, release_at, transfer_tx, swap_tx, out_token_id, out_amount_minor::text, receipt_topic, receipt_seq, views, rate_minor, share_bps, created_at, paid_at, run_id from payouts where run_id = any($1) or (status = 'queued' and campaign_id = any($2)) order by created_at desc", [runIds, gigs.map((g) => g.campaign_id)]).catch(() => [])
    : [];
  const refusals = pool
    ? await q(
        // Why the agent said no: a rule doing its job. Not the demo's own setup: runs that seed a guest's
        // settled and review gigs, a held 350 USDC payout the testnet treasury cannot cover, or a read budget
        // spent filling the demo.
        `select kind, summary, created_at from (
           select distinct on (d.kind, d.summary) d.kind, d.summary, d.created_at, d.id
             from decisions d left join runs r on r.id = d.run_id
            where d.kind in ('refused','injection_ignored','replayed','stopped')
              and coalesce(r.campaign_id, '') !~ '^cmp_g_.+_(c[0-9]+|p)$'
              and d.summary not like 'Transfer failed%'
              and d.summary not like 'Today''s read ceiling is used up%'
            order by d.kind, d.summary, d.id desc
         ) d order by id desc limit 5`,
      ).catch(() => [])
    : [];
  // What the Agent screen leads with: the last five runs, the latest trail entries and what it spent today.
  const runs = pool
    ? await q(
        `select r.id, r.status, r.route, r.amount_minor::text, r.decided_by, r.error_code, r.error_message, coalesce(r.finished_at, r.created_at) as at,
                g.brand, g.title, g.platform, r.creator_ens
           from runs r left join lateral (select brand, title, platform from gigs where campaign_id = r.campaign_id limit 1) g on true
          where r.status <> 'running' order by r.created_at desc limit 5`,
      ).catch(() => [])
    : [];
  const trail = pool
    ? await q("select kind, summary, hcs_seq, created_at, case when kind='status' then detail->>'tx' end as tx, case when kind='status' then detail->>'name' end as name from decisions where hcs_seq is not null order by hcs_seq desc limit 6").catch(() => [])
    : [];
  const [spend] = pool
    ? await q<{ results: string | null; routes: string | null }>(
        `select sum(amount_minor) filter (where url like '%/results/%')::text as results, sum(amount_minor) filter (where url like '%/route%')::text as routes
           from reads where created_at >= $1`,
        [watDayStart(new Date())],
      ).catch(() => [{ results: null, routes: null }])
    : [{ results: null, routes: null }];
  return c.json(
    serialize({
      identity: mine,
      runs,
      trail,
      spend: { resultsMinor: spend?.results ?? "0", routesMinor: spend?.routes ?? "0", budgetMinor: L.readsPerDayMinor },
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
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  // The browser names a gig and nothing else (PRD 8). Anything more is refused before a cent is read or paid.
  const extra = Object.keys(body).filter((k) => k !== "gig");
  if (extra.length) {
    const amount = extra.some((k) => /amount|value|sum|minor|usdc/i.test(k));
    const who = extra.some((k) => /to|recipient|account|address|creator|ens/i.test(k));
    const message = amount
      ? "The amount comes from the signed result. This request named one, so it was refused. Nothing was read or spent."
      : who
        ? "Who is paid comes from the creator's own ENS name. This request named someone, so it was refused. Nothing was read or spent."
        : `Only a gig can be named. This request also sent ${extra.slice(0, 3).join(", ")}, so it was refused. Nothing was spent.`;
    return c.json({ error: message, code: "INVALID_INPUT", field: amount ? "amount" : who ? "recipient" : extra[0] }, 400);
  }
  if (!runLimit(visitor(c))) return c.json({ error: "Too many runs from here. Try again in a few minutes." }, 429);
  const gig = typeof body.gig === "string" && /^gig_[a-z0-9_]{1,40}$/.test(body.gig) ? body.gig : "";
  if (!gig) return c.json({ error: "Unknown gig." }, 400);
  try {
    return c.json({ id: await startRun(gig) });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Could not start." }, 503);
  }
});

// PRD 5.4: the one record a creator delegated to the settler, as their resolver reports it.
const delegations = new Map<string, { at: number; value: Promise<unknown> }>();
agent.get("/delegation", async (c) => {
  const name = (c.req.query("ens") ?? "").toLowerCase();
  if (!ENS_NAME.test(name)) return c.json({ error: "Not an ENS name." }, 400);
  let hit = delegations.get(name);
  if (!hit || Date.now() - hit.at > 30_000) {
    hit = { at: Date.now(), value: delegation(name) };
    hit.value.catch(() => delegations.delete(name));
    if (delegations.size > 200) delegations.clear();
    delegations.set(name, hit);
  }
  try {
    return c.json(serialize(await hit.value));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Could not read the delegation." }, 502);
  }
});

// Try to break it: ask the creator's resolver to let the settler write a record it was not given.
agent.post("/try/record", async (c) => {
  if (!tryLimit(visitor(c))) return c.json({ error: "Too many tries from here. Try again in a few minutes." }, 429);
  const body = (await c.req.json().catch(() => ({}))) as { ens?: unknown };
  const name = typeof body.ens === "string" ? body.ens.toLowerCase() : "";
  if (!ENS_NAME.test(name)) return c.json({ error: "Not an ENS name." }, 400);
  try {
    return c.json(await tryOtherRecord(name));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Could not ask the resolver." }, 502);
  }
});

// Try to break it, "Go over the ceiling": settles the first hidden over-ceiling gig nobody has pressed yet.
agent.post("/try/ceiling", async (c) => {
  if (!runLimit(visitor(c))) return c.json({ error: "Too many runs from here. Try again in a few minutes." }, 429);
  const [g] = await q<{ id: string }>(
    `select g.id from gigs g where g.id like 'gig_try_ceiling%'
      order by (exists (select 1 from payouts p where p.campaign_id = g.campaign_id)), g.id desc limit 1`,
  ).catch(() => []);
  if (!g) return c.json({ error: "The over-ceiling gigs are not seeded." }, 503);
  try {
    return c.json({ id: await startRun(g.id) });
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
  const decisions = await q("select kind, summary, hcs_seq, created_at, case when kind='status' then detail->>'tx' end as tx, case when kind='status' then detail->>'name' end as name from decisions where run_id=$1 order by id", [c.req.param("id")]).catch(() => []);
  return c.json(serialize({ run: r, decisions, topic: env.RECEIPTS_TOPIC_ID ?? null, network: env.HEDERA_NETWORK }));
});

// The app's screens are real paths. /agent is a screen; /agent/* is the API under it.
const SCREENS = ["/payouts", "/wallets", "/agent", "/rules"] as const;
// The page says who is signed in, so the dashboard draws straight away and never guesses an identity.
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const page = (c: Context) => {
  c.header("Cache-Control", "no-store");
  const who = readSession(c);
  const doc = html();
  return c.html(who ? doc.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta name="veyra-who" content="${attr(JSON.stringify(who))}">`) : doc);
};
for (const path of SCREENS) app.get(path, page);
/* Guest names: a ready subname of veyra.eth for each visitor, or one minted while they watch. */
const onlyKey = (body: unknown, key: string) =>
  body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 && typeof (body as Record<string, unknown>)[key] === "string"
    ? ((body as Record<string, string>)[key] as string)
    : null;
const titleCase = (label: string) => label.replace(/\d+$/, "").replace(/^./, (ch) => ch.toUpperCase());

// Sessions. A guest's starts when they take a name (above and below); a wallet's when it signs the message.
agent.get("/session", (c) => c.json({ who: readSession(c) }));
agent.get("/session/message", (c) => {
  const address = c.req.query("address") ?? "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return c.json({ error: "Not a wallet address." }, 400);
  return c.json({ message: walletMessage(address) });
});
agent.post("/session/wallet", async (c) => {
  if (!guestLimit(visitor(c))) return c.json({ error: "Too many tries from here. Try again in a few minutes." }, 429);
  const body = (await c.req.json().catch(() => null)) as { address?: unknown; message?: unknown; signature?: unknown } | null;
  const { address, message, signature } = body ?? {};
  if (typeof address !== "string" || typeof message !== "string" || typeof signature !== "string") return c.json({ error: "The wallet did not sign in." }, 400);
  const a = await checkWallet(address, message, signature);
  if (!a) return c.json({ error: "That signature did not check out. Try again." }, 401);
  // A wallet that already took a veyra.eth name signs back in as that name.
  const held = await guests.nameForWallet(a).catch(() => null);
  const who = held
    ? { kind: "wallet" as const, label: held.name, name: titleCase(held.label), address: a }
    : { kind: "wallet" as const, label: `${a.slice(0, 8)}…${a.slice(-6)}`, name: "Your wallet", address: a };
  startSession(c, who);
  return c.json({ who });
});
// A signed-in wallet with no name takes one from the pool; its addr records are set to the wallet.
agent.post("/session/name", async (c) => {
  const who = readSession(c);
  if (who?.kind !== "wallet") return c.json({ error: "Sign in with a wallet first." }, 403);
  if (ENS_NAME.test(who.label)) return c.json({ error: "This wallet already has a name." }, 409);
  if (!guestLimit(visitor(c))) return c.json({ error: "Too many tries from here. Try again in a few minutes." }, 429);
  const first = onlyKey(await c.req.json().catch(() => null), "first");
  try {
    const got = await guests.claimForWallet(first ?? "", who.address as `0x${string}`);
    const next = { kind: "wallet" as const, label: got.name, name: titleCase(got.label), address: who.address };
    startSession(c, next);
    return c.json({ who: next, tx: got.tx });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "The name could not be set." }, 502);
  }
});
agent.post("/session/end", (c) => { endSession(c); return c.json({ ok: true }); });

agent.get("/guest/pool", async (c) => {
  if (!guests.guestsReady()) return c.json({ names: [], ready: false });
  return c.json({ names: await guests.readyNames(24), ready: true });
});

// The first name a visitor typed: the ready name that matches it, taken for them, or the pool to pick from.
agent.post("/guest/start", async (c) => {
  if (!guestLimit(visitor(c))) return c.json({ error: "Too many tries from here. Try again in a few minutes." }, 429);
  const first = onlyKey(await c.req.json().catch(() => null), "first");
  const label = first ? guests.cleanLabel(first) : null;
  if (!label) return c.json({ error: "Type a first name, letters only.", code: "INVALID_INPUT" }, 400);
  const match = await guests.findReady(label);
  const taken = match ? await guests.claim(match) : null;
  if (taken) { startSession(c, { kind: "guest", label: taken.name, name: titleCase(taken.label) }); return c.json({ claimed: { ...taken, first: titleCase(taken.label) } }); }
  return c.json({ label, names: await guests.readyNames(24) });
});

agent.post("/guest/claim", async (c) => {
  if (!guestLimit(visitor(c))) return c.json({ error: "Too many tries from here. Try again in a few minutes." }, 429);
  const name = (onlyKey(await c.req.json().catch(() => null), "name") ?? "").toLowerCase();
  if (!ENS_NAME.test(name) || !name.endsWith(`.${env.ENS_ROOT}`)) return c.json({ error: "Not a guest name.", code: "INVALID_INPUT" }, 400);
  const taken = await guests.claim(name);
  if (!taken) return c.json({ error: "Someone just took that name. Pick another one.", code: "TAKEN" }, 409);
  startSession(c, { kind: "guest", label: taken.name, name: titleCase(taken.label) });
  return c.json({ claimed: { ...taken, first: titleCase(taken.label) } });
});

agent.post("/guest/mint", async (c) => {
  if (!guests.guestsReady()) return c.json({ error: "Minting is not set up on this server." }, 503);
  const first = onlyKey(await c.req.json().catch(() => null), "first");
  const label = first ? guests.cleanLabel(first) : null;
  if (!label) return c.json({ error: "Type a first name, letters only.", code: "INVALID_INPUT" }, 400);
  if (!mintLimit(visitor(c)) || !mintAll("all")) return c.json({ error: "A lot of names are being minted right now. Pick a ready one, or try again later." }, 429);
  const name = await guests.mintForVisitor(label);
  if (!name) return c.json({ error: "No free name near that one. Pick a ready name." }, 409);
  return c.json({ name });
});

agent.get("/guest/mint/:name", async (c) => {
  const name = c.req.param("name").toLowerCase();
  if (!ENS_NAME.test(name)) return c.json({ error: "Not a name." }, 400);
  const row = await guests.mintStatus(name);
  return row ? c.json(row) : c.json({ error: "No such mint." }, 404);
});

// The avatar on its square tile: same seed and colours as the dashboard's, without the round crop.
const PEEP_PALETTE = ["FF8A1F", "CC5500", "00C46A", "8B3DFF"];
const PEEP_FACES = ["awe", "calm", "cheeky", "cute", "driven", "eatingHappy", "explaining", "lovingGrin1", "lovingGrin2", "smile", "smileBig", "smileLOL", "smileTeethGap"];
const PEEP_ACCESSORIES = ["glasses", "glasses2", "glasses3", "glasses4", "glasses5", "sunglasses", "sunglasses2"];
agent.get("/avatar/:file", (c) => {
  const seed = c.req.param("file").replace(/\.svg$/, "");
  if (!/^[a-z0-9]{16,64}$/.test(seed)) return c.body(null, 404);
  const svg = createAvatar(openPeeps, { seed, backgroundColor: PEEP_PALETTE, radius: 0, face: PEEP_FACES as never, accessories: PEEP_ACCESSORIES as never, accessoriesProbability: 25, maskProbability: 0 }).toString();
  return c.body(svg, 200, { "content-type": "image/svg+xml", "cache-control": "public, max-age=31536000, immutable" });
});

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
// Icons: the favicon at the root where browsers look first, and the manifest for installs and pinned tabs.
app.get("/favicon.ico", (c) => {
  const f = join(PUBLIC, "assets/brand/favicon.ico");
  if (!existsSync(f)) return c.body(null, 204);
  c.header("Cache-Control", "public, max-age=86400");
  return c.body(readFileSync(f), 200, { "content-type": "image/x-icon" });
});
const manifest = JSON.stringify({
  name: "Veyra",
  short_name: "Veyra",
  start_url: "/",
  display: "standalone",
  background_color: "#0B0A10",
  theme_color: "#0B0A10",
  icons: [
    { src: "/assets/brand/veyra-icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/assets/brand/veyra-icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/assets/brand/veyra-icon.svg", sizes: "any", type: "image/svg+xml" },
  ],
});
app.get("/manifest.webmanifest", (c) => {
  c.header("Cache-Control", "public, max-age=3600");
  return c.body(manifest, 200, { "content-type": "application/manifest+json" });
});
app.get("/robots.txt", (c) => c.text("User-agent: *\nAllow: /\n"));
app.get("/", page);
app.get("/whitepaper", (c) => {
  const f = join(PUBLIC, "whitepaper.html");
  c.header("Cache-Control", "no-store");
  return existsSync(f) ? c.html(readFileSync(f, "utf8")) : c.redirect("/", 302);
});
app.notFound((c) => (c.req.path.startsWith("/agent") ? c.json({ error: "not found" }, 404) : c.redirect("/", 302)));

setInterval(() => void releaseDue().catch(() => null), 15_000).unref();
setInterval(() => guests.topUpSoon(), 3 * 60_000).unref();

const port = env.PORT;
serve({ fetch: app.fetch, port }, () => console.log(`veyra listening on ${port}`));
