// Lucel's side of the seam (PRD 4): the verified-result endpoint the agent pays for over x402.
// It answers an unpaid request with 402 and a price in USDC on Hedera, settles the agent's payment
// itself (it is its own facilitator and pays the network fee), then returns the result signed by the
// key published at verifier.veyra.eth. During the event the counts come from fixtures/ (PRD 4).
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
}).parse(process.env);

type Fixture = Omit<UnsignedResult, "schema" | "verifiedAt" | "verifier">;
const FIXTURES: Record<string, Fixture> = Object.fromEntries([demo001, demo002, demo004, demo005].map((f) => [f.campaignId, f as Fixture]));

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

const results = new Hono();
results.get("/health", (c) => c.json({ ok: true, ready, network, schema: RESULT_SCHEMA_ID }));
results.get("/v1/results/:campaignId", async (c: Context) => {
  const campaignId = c.req.param("campaignId") ?? "";
  const creator = c.req.query("creator") ?? "";
  const fixture = FIXTURES[campaignId];
  // Check the request before any money moves: an unknown campaign or creator is never charged.
  if (!fixture || fixture.creator.ens !== creator) return c.json({ error: "No verified result for that campaign and creator." }, 404);
  if (!paywall) return c.json({ error: "The result endpoint is not set up yet." }, 503);
  await init();

  const path = `/v1/results/${encodeURIComponent(campaignId)}`;
  const paymentHeader = c.req.header("payment-signature") ?? c.req.header("x-payment");
  const ctx = {
    path,
    method: "GET",
    ...(paymentHeader ? { paymentHeader } : {}),
    adapter: {
      getHeader: (n: string) => c.req.header(n),
      getMethod: () => "GET",
      getPath: () => path,
      getUrl: () => c.req.url,
      getAcceptHeader: () => c.req.header("accept") ?? "application/json",
      getUserAgent: () => c.req.header("user-agent") ?? "",
      getQueryParams: () => c.req.query(),
      getQueryParam: (n: string) => c.req.query(n),
    },
  };
  const gate = await paywall.processHTTPRequest(ctx);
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

// Passenger may hand us the full path or the path under its base URI; answer both.
app.route("/api/veyra", results);
app.route("/", results);
app.notFound((c) => c.json({ error: "Not found." }, 404));
app.onError((e, c) => {
  console.error(e);
  return c.json({ error: "The result endpoint failed." }, 500);
});

serve({ fetch: app.fetch, port: env.PORT });
console.log(`issuer on :${env.PORT} (${ready ? "ready" : "not set up"}, ${network})`);
