// Lucel's side of the seam (PRD 4): two endpoints the agent pays for over x402, a cent each.
// - GET /v1/results/:campaign  one verified result, signed by the key published at verifier.veyra.eth.
//   During the event the counts come from fixtures/.
// - POST /v1/route             one route decision for a settle run. Lucel's reasoning answers it at
//   MODEL_ENDPOINT; this app holds no credential for the reasoning itself.
// Both answer an unpaid request with 402 and a price in USDC on Hedera, and this app settles the
// payment itself (it is its own facilitator and pays the network fee).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { z } from "zod";
import { AccountId, Client, PrivateKey } from "@hiero-ledger/sdk";
import { x402ResourceServer, x402HTTPResourceServer, type FacilitatorClient } from "@x402/core/server";
import { x402Facilitator } from "@x402/core/facilitator";
import type { Network } from "@x402/core/types";
import {
  createHederaSignAndSubmitTransaction, createHederaVerifyPayerSignature, createHederaPreflightTransfer,
} from "@x402/hedera";
import { ExactHederaScheme as ServerScheme } from "@x402/hedera/exact/server";
import { ExactHederaScheme as FacilitatorScheme } from "@x402/hedera/exact/facilitator";
import { signResult, RESULT_SCHEMA_ID, type UnsignedResult } from "@veyra/core";
import demo001 from "../../../fixtures/cmp_demo_001.json";
import demo002 from "../../../fixtures/cmp_demo_002.json";
import demo004 from "../../../fixtures/cmp_demo_004.json";
import demo005 from "../../../fixtures/cmp_demo_005.json";

const opt = z.string().trim().min(1).optional().catch(undefined);
const env = z.object({
  PORT: z.coerce.number().default(3000),
  HEDERA_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  PAYOUT_TOKEN_ID: z.string().default("0.0.429274"),
  // 0.01 USDC: the agent's own per-read ceiling, so a read never costs more than it allows.
  READ_PRICE_MINOR: z.coerce.number().int().positive().default(10_000),
  ISSUER_ACCOUNT_ID: opt,
  ISSUER_PRIVATE_KEY: opt,
  VERIFIER_PRIVATE_KEY: opt,
  VERIFIER_NAME: z.string().default("verifier.veyra.eth"),
  ROUTE_PRICE_MINOR: z.coerce.number().int().positive().default(10_000),
  // Lucel's own reasoning service and the bearer token it accepts from this app.
  MODEL_ENDPOINT: z.string().url().optional().catch(undefined),
  MODEL_ENDPOINT_TOKEN: opt,
  MODEL_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  // Demo results added after deploy (the seed pool). Read per request, so a top-up needs no redeploy.
  FIXTURES_DIR: opt,
}).parse(process.env);

type Fixture = Omit<UnsignedResult, "schema" | "verifiedAt" | "verifier">;
const BUNDLED: Record<string, Fixture> = Object.fromEntries([demo001, demo002, demo004, demo005].map((f) => [f.campaignId, f as Fixture]));
const FixtureFile = z.strictObject({
  campaignId: z.string().regex(/^cmp_[a-z0-9_]{3,40}$/),
  creator: z.strictObject({ ens: z.string().regex(/^([a-z0-9-]{1,40}\.)?[a-z0-9-]{1,40}\.eth$/) }),
  post: z.strictObject({ platform: z.enum(["x", "instagram", "youtube", "tiktok"]), url: z.string().url() }),
  verifiedViews: z.number().int().nonnegative().max(100_000_000),
  rate: z.strictObject({ type: z.literal("cpm"), amountMinor: z.number().int().positive(), currency: z.literal("USD"), decimals: z.literal(6) }),
  creatorShareBps: z.number().int().min(0).max(10_000),
});
let pool: { at: number; map: Record<string, Fixture> } = { at: 0, map: {} };
function fixtureFor(campaignId: string): Fixture | undefined {
  if (BUNDLED[campaignId]) return BUNDLED[campaignId];
  if (!env.FIXTURES_DIR) return undefined;
  // Reload every 15 seconds, or sooner on a miss: a guest's gig file can appear a second before its first read.
  const age = Date.now() - pool.at;
  if (age > 15_000 || (!pool.map[campaignId] && age > 2_000)) {
    const map: Record<string, Fixture> = {};
    try {
      for (const f of readdirSync(env.FIXTURES_DIR).filter((n) => n.endsWith(".json"))) {
        const parsed = FixtureFile.safeParse(JSON.parse(readFileSync(join(env.FIXTURES_DIR, f), "utf8")));
        if (parsed.success) map[parsed.data.campaignId] = parsed.data as Fixture;
      }
    } catch {
      // A missing folder means no pool yet.
    }
    pool = { at: Date.now(), map };
  }
  return pool.map[campaignId];
}

const network = `hedera:${env.HEDERA_NETWORK}` as Network;
const hex = (k: string) => k.replace(/^0x/, "");
const ready = Boolean(env.ISSUER_ACCOUNT_ID && env.ISSUER_PRIVATE_KEY && env.VERIFIER_PRIVATE_KEY);

function makePaywall() {
  const payee = env.ISSUER_ACCOUNT_ID!;
  const key = PrivateKey.fromStringECDSA(hex(env.ISSUER_PRIVATE_KEY!));
  const buildClient = (n: string) =>
    (n === "hedera:mainnet" ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(payee), key);
  const facilitator = new x402Facilitator().register(
    [network],
    new FacilitatorScheme(
      {
        getAddresses: () => [payee],
        signAndSubmitTransaction: createHederaSignAndSubmitTransaction(buildClient, key),
        verifyPayerSignature: createHederaVerifyPayerSignature(),
        preflightTransfer: createHederaPreflightTransfer(),
      },
      { aliasPolicy: "reject" },
    ),
  );
  const local: FacilitatorClient = {
    verify: (p, r) => facilitator.verify(p, r),
    settle: (p, r) => facilitator.settle(p, r),
    getSupported: async () => facilitator.getSupported() as Awaited<ReturnType<FacilitatorClient["getSupported"]>>,
  };
  const server = new x402ResourceServer(local).register(network, new ServerScheme());
  return new x402HTTPResourceServer(server, {
    "GET /v1/results/*": {
      accepts: {
        scheme: "exact",
        network,
        payTo: payee,
        price: { asset: env.PAYOUT_TOKEN_ID, amount: String(env.READ_PRICE_MINOR) },
        maxTimeoutSeconds: 120,
        // Settle before the result goes out, so an unpaid read never gets the signed object.
        extra: { paymentFlow: "upfront" },
      },
      description: "One signed veyra.verified-result/v1 object.",
      mimeType: "application/json",
    },
    "POST /v1/route": {
      accepts: {
        scheme: "exact",
        network,
        payTo: payee,
        price: { asset: env.PAYOUT_TOKEN_ID, amount: String(env.ROUTE_PRICE_MINOR) },
        maxTimeoutSeconds: 120,
        // Verify first, settle only once there is an answer: a failed decision costs the agent nothing.
      },
      description: "One route decision for a settle run.",
      mimeType: "application/json",
    },
  });
}

const paywall = ready ? makePaywall() : null;
let initialised: Promise<void> | null = null;
const init = () => (initialised ??= paywall!.initialize());

async function sign(f: Fixture) {
  const now = new Date();
  now.setMilliseconds(0);
  const unsigned: UnsignedResult = { schema: RESULT_SCHEMA_ID, ...f, verifiedAt: now.toISOString().replace(".000Z", "Z"), verifier: env.VERIFIER_NAME };
  return signResult(`0x${hex(env.VERIFIER_PRIVATE_KEY!)}`, unsigned);
}

const reply = (r: { status: number; body?: unknown }, extra: Record<string, string>) => {
  const headers = new Headers(extra);
  headers.set("content-type", "application/json");
  headers.set("cache-control", "no-store");
  return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers });
};

const app = new Hono();
app.use("*", async (c, next) => {
  await next();
  c.header("cache-control", "no-store");
  c.header("x-content-type-options", "nosniff");
});

async function gateFor(c: Context, path: string, method: "GET" | "POST") {
  const paymentHeader = c.req.header("payment-signature") ?? c.req.header("x-payment");
  const ctx = {
    path,
    method,
    ...(paymentHeader ? { paymentHeader } : {}),
    adapter: {
      getHeader: (n: string) => c.req.header(n),
      getMethod: () => method,
      getPath: () => path,
      getUrl: () => c.req.url,
      getAcceptHeader: () => c.req.header("accept") ?? "application/json",
      getUserAgent: () => c.req.header("user-agent") ?? "",
      getQueryParams: () => c.req.query(),
      getQueryParam: (n: string) => c.req.query(n),
    },
  };
  return { ctx, paymentHeader, gate: await paywall!.processHTTPRequest(ctx) };
}

const Question = z.strictObject({
  creator: z.string().min(3).max(255),
  amount: z.string().max(40),
  options: z.array(z.strictObject({
    route: z.enum(["direct", "saucerswap", "uniswap"]),
    summary: z.string().max(300),
    slippage_percent: z.string().max(10).optional(),
  })).min(1).max(5),
  notes: z.array(z.string().max(1200)).max(10),
});
const Answer = z.object({ route: z.enum(["direct", "saucerswap", "uniswap"]), reason: z.string().min(1).max(300) });

// Lucel's reasoning answers; anything slow, malformed or off the offered list counts as no answer.
// One call to Lucel's reasoning, retried once when it answers 503 and there is still time inside the budget:
// an occasional unreadable answer should not push a judged run onto the rules.
async function reason(q: z.infer<typeof Question>): Promise<z.infer<typeof Answer> | null> {
  const deadline = Date.now() + env.MODEL_TIMEOUT_MS;
  for (let attempt = 0; attempt < 2; attempt++) {
    const left = deadline - Date.now();
    if (left < 2_000) return null;
    try {
      const res = await fetch(env.MODEL_ENDPOINT!, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${env.MODEL_ENDPOINT_TOKEN ?? ""}` },
        body: JSON.stringify(q),
        signal: AbortSignal.timeout(left),
      });
      if (!res.ok) {
        console.warn("reasoning answered", res.status, attempt);
        if (res.status === 503) continue;
        return null;
      }
      const a = Answer.safeParse(await res.json());
      if (!a.success || !q.options.some((o) => o.route === a.data.route)) {
        console.warn("reasoning gave no usable answer");
        return null;
      }
      return a.data;
    } catch (e) {
      console.warn("reasoning unreachable", e instanceof Error ? e.name : "");
      return null;
    }
  }
  return null;
}

const results = new Hono();
results.get("/health", (c) => c.json({ ok: true, ready, reasoning: Boolean(env.MODEL_ENDPOINT), network, schema: RESULT_SCHEMA_ID }));
results.get("/v1/results/:campaignId", async (c: Context) => {
  const campaignId = c.req.param("campaignId") ?? "";
  const creator = c.req.query("creator") ?? "";
  const fixture = fixtureFor(campaignId);
  // Check the request before any money moves: an unknown campaign or creator is never charged.
  if (!fixture || fixture.creator.ens !== creator) return c.json({ error: "No verified result for that campaign and creator." }, 404);
  if (!paywall) return c.json({ error: "The result endpoint is not set up yet." }, 503);
  await init();

  const path = `/v1/results/${encodeURIComponent(campaignId)}`;
  const { ctx, gate, paymentHeader } = await gateFor(c, path, "GET");
  if (gate.type === "payment-error") {
    if (paymentHeader) console.warn("payment refused", gate.response.status, JSON.stringify(gate.response.body ?? {}), JSON.stringify(gate.response.headers));
    return reply(gate.response, gate.response.headers);
  }
  if (gate.type === "no-payment-required") return c.json({ error: "Payment is required." }, 402);

  const settled = await paywall.processSettlement(
    gate.paymentPayload, gate.paymentRequirements, gate.declaredExtensions, { request: ctx }, undefined, gate.beforeHandlerSettlement,
  );
  if (!settled.success) {
    console.warn("settle failed", settled.errorReason, settled.errorMessage ?? "");
    return reply(settled.response, { ...settled.headers, ...settled.response.headers });
  }
  for (const [k, v] of Object.entries(settled.headers)) c.header(k, v);
  return c.json(await sign(fixture));
});

results.post("/v1/route", async (c: Context) => {
  const parsed = Question.safeParse(await c.req.json().catch(() => null));
  // Check the request before any money moves: a malformed question is never charged.
  if (!parsed.success) return c.json({ error: "That is not a route question." }, 400);
  if (!paywall || !env.MODEL_ENDPOINT) return c.json({ error: "The reasoning endpoint is not set up yet." }, 503);
  await init();

  const { ctx, gate, paymentHeader } = await gateFor(c, "/v1/route", "POST");
  if (gate.type === "payment-error") {
    if (paymentHeader) console.warn("payment refused", gate.response.status, JSON.stringify(gate.response.body ?? {}), JSON.stringify(gate.response.headers));
    return reply(gate.response, gate.response.headers);
  }
  if (gate.type === "no-payment-required") return c.json({ error: "Payment is required." }, 402);

  const answer = await reason(parsed.data);
  if (!answer) {
    await gate.cancellationDispatcher.cancel({ reason: "handler_failed", responseStatus: 503 }).catch(() => undefined);
    return c.json({ error: "No route decision right now. Nothing was charged." }, 503);
  }
  const settled = await paywall.processSettlement(
    gate.paymentPayload, gate.paymentRequirements, gate.declaredExtensions, { request: ctx }, undefined, gate.beforeHandlerSettlement,
  );
  if (!settled.success) {
    console.warn("settle failed", settled.errorReason, settled.errorMessage ?? "");
    return reply(settled.response, { ...settled.headers, ...settled.response.headers });
  }
  for (const [k, v] of Object.entries(settled.headers)) c.header(k, v);
  return c.json(answer);
});

// Passenger may hand us the full path or the path under its base URI; answer both.
app.route("/api/veyra", results);
app.route("/", results);
app.notFound((c) => c.json({ error: "Not found." }, 404));
app.onError((e, c) => {
  console.error(e);
  return c.json({ error: "The endpoint failed." }, 500);
});

serve({ fetch: app.fetch, port: env.PORT });
console.log(`issuer on :${env.PORT} (${ready ? "ready" : "not set up"}, ${network})`);
