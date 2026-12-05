// A17 and A18 (PRD 4): the reasoning endpoint is load bearing, so the fallback must actually run.
// These drive the real pay_and_ask_route x402 client and the real fallback through a full settle,
// against a local endpoint that is down, never answers, or asks more than the read ceiling allows.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { generatePrivateKey } from "viem/accounts";
import { DEFAULT_LIMITS } from "@veyra/core";
import { settle, makeRemoteDecider, withFallback, type AskRoute } from "@veyra/agent";
import { createRouteAsker } from "@veyra/x402";
import { makeDeps, memoryStore } from "../../../packages/agent/test/fakes";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(() => r(null)); })));
});

type Hit = { method: string; paid: boolean };
async function endpoint(handler: (hits: Hit[], res: import("node:http").ServerResponse) => void) {
  const hits: Hit[] = [];
  const server = createServer((req, res) => {
    hits.push({ method: req.method ?? "", paid: Boolean(req.headers["payment-signature"] ?? req.headers["x-payment"]) });
    req.resume();
    handler(hits, res);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/route`, hits };
}

// A 402 quoting `amount` USDC minor units on Hedera testnet, in the x402 v2 header format.
function quote(amount: number) {
  return Buffer.from(JSON.stringify({
    x402Version: 2,
    error: "Payment required",
    resource: { url: "http://127.0.0.1/v1/route", description: "One route decision.", mimeType: "application/json" },
    accepts: [{ scheme: "exact", network: "hedera:testnet", amount: String(amount), asset: "0.0.429274", payTo: "0.0.1001", maxTimeoutSeconds: 60, extra: { feePayer: "0.0.1001" } }],
  })).toString("base64");
}

// The same wiring as the server: the real x402 client, a budget from the store, the real fallback.
function decider(url: string, opts: { remainingToday?: bigint; timeoutMs?: number } = {}) {
  const asker = createRouteAsker({ accountId: "0.0.2002", privateKey: generatePrivateKey().slice(2), network: "hedera:testnet", asset: "0.0.429274" });
  const ask: AskRoute = async (q) => {
    const a = await asker(url, q, { perReadMinor: DEFAULT_LIMITS.perReadMinor, remainingTodayMinor: opts.remainingToday ?? DEFAULT_LIMITS.readsPerDayMinor });
    return { ...a, url };
  };
  return withFallback(makeRemoteDecider(ask, { timeoutMs: opts.timeoutMs ?? 2_000 }));
}

async function run(decide: ReturnType<typeof decider>) {
  const store = memoryStore();
  const reads: bigint[] = [];
  store.read = async (_run, _url, amount) => {
    reads.push(amount);
  };
  const { deps, transfers, hcs } = await makeDeps({ store });
  deps.decide = decide;
  const out = await settle("run_test", deps);
  const route = hcs.find((m) => m.kind === "route");
  return { out, transfers, route, reads };
}

describe("A17 reasoning endpoint down", () => {
  it("completes on the rules when nothing is listening, and the trail says the rules decided", async () => {
    const { url } = await endpoint(() => undefined);
    servers.pop()!.close();
    const { out, transfers, route, reads } = await run(decider(url));
    expect(out.status).toBe("paid");
    expect(transfers).toHaveLength(1);
    expect(route).toMatchObject({ by: "rules", fallback: "unreachable", route: "direct" });
    expect(reads).toEqual([10_000n]); // only the result read; the reasoning cost nothing
  });

  it("completes on the rules when the endpoint answers 503", async () => {
    const { url, hits } = await endpoint((_h, res) => res.writeHead(503, { "content-type": "application/json" }).end('{"error":"down"}'));
    const { out, route } = await run(decider(url));
    expect(out.status).toBe("paid");
    expect(route).toMatchObject({ by: "rules", fallback: "unreachable" });
    expect(hits.every((h) => !h.paid)).toBe(true);
  });

  it("completes on the rules when the endpoint is slow, without waiting for it", async () => {
    const { url } = await endpoint(() => undefined); // accepts and never answers
    const started = Date.now();
    const { out, route } = await run(decider(url, { timeoutMs: 300 }));
    expect(out.status).toBe("paid");
    expect(route).toMatchObject({ by: "rules", fallback: "timed out" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("A18 reasoning endpoint over ceiling", () => {
  it("completes on the rules and pays nothing when the price is above the per read ceiling", async () => {
    const price = Number(DEFAULT_LIMITS.perReadMinor) * 2;
    const { url, hits } = await endpoint((_h, res) => res.writeHead(402, { "payment-required": quote(price), "content-type": "application/json" }).end("{}"));
    const { out, route, reads } = await run(decider(url));
    expect(out.status).toBe("paid");
    expect(route).toMatchObject({ by: "rules", fallback: "over the read ceiling" });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.paid).toBe(false); // the client never signed a payment
    expect(reads).toEqual([10_000n]);
  });

  it("does not even ask when today's read budget is used up", async () => {
    const { url, hits } = await endpoint((_h, res) => res.writeHead(402, { "payment-required": quote(10_000) }).end("{}"));
    const { out, route } = await run(decider(url, { remainingToday: 0n }));
    expect(out.status).toBe("paid");
    expect(route).toMatchObject({ by: "rules", fallback: "over the read ceiling" });
    expect(hits).toHaveLength(0);
  });

  it("asks within budget but refuses a quote above what is left today", async () => {
    const { url, hits } = await endpoint((_h, res) => res.writeHead(402, { "payment-required": quote(10_000) }).end("{}"));
    const { out, route } = await run(decider(url, { remainingToday: 5_000n }));
    expect(out.status).toBe("paid");
    expect(route).toMatchObject({ by: "rules", fallback: "over the read ceiling" });
    expect(hits.every((h) => !h.paid)).toBe(true);
  });
});

describe("reasoning endpoint answers", () => {
  it("uses Lucel's route and reason, and the trail says the reasoning decided", async () => {
    const { url } = await endpoint((_h, res) =>
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ route: "direct", reason: "You asked for USDC on Hedera, so it pays you directly." })),
    );
    const { out, route } = await run(decider(url));
    expect(out.status).toBe("paid");
    expect(route).toMatchObject({ by: "reasoning", route: "direct", summary: "You asked for USDC on Hedera, so it pays you directly." });
  });

  it("falls back when the answer names a route that was not offered", async () => {
    const { url } = await endpoint((_h, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ route: "uniswap", reason: "x" })));
    const { out, route } = await run(decider(url));
    expect(out.status).toBe("refused");
    expect(route).toBeUndefined();
  });
});
