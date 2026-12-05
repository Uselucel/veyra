import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { PrivateKey } from "@hiero-ledger/sdk";
import { VeyraError } from "@veyra/core";

export type ReadBudget = {
  perReadMinor: bigint;
  remainingTodayMinor: bigint;
};

export type PaidRead = {
  body: unknown;
  status: number;
  payment: { amountMinor: bigint; transaction: string; network: string; payer?: string } | null;
};

export type X402Config = {
  accountId: string;
  privateKey: string;
  network: "hedera:testnet" | "hedera:mainnet";
  asset: string;
  fetchImpl?: typeof fetch;
};

export type PaidRequest = {
  // What is being bought, for messages: "the verified result", "a route decision".
  what: string;
  method?: "GET" | "POST";
  body?: unknown;
  timeoutMs?: number;
};

function makeSigner(cfg: X402Config) {
  const key = cfg.privateKey.startsWith("302")
    ? PrivateKey.fromStringDer(cfg.privateKey)
    : PrivateKey.fromStringECDSA(cfg.privateKey);
  return createClientHederaSigner(cfg.accountId, key, { network: cfg.network });
}

// One HTTP exchange paid over x402 from the agent's wallet, never above min(per read, left today).
export function createPaidFetch(cfg: X402Config) {
  const signer = makeSigner(cfg);
  return async function paidJson(url: string, budget: ReadBudget, req: PaidRequest): Promise<PaidRead> {
    const cap = budget.perReadMinor < budget.remainingTodayMinor ? budget.perReadMinor : budget.remainingTodayMinor;
    if (cap <= 0n) throw new VeyraError("OVER_LIMIT", "Today's read ceiling is used up. Nothing was paid.", { capMinor: cap.toString() });
    let offered: string | undefined;
    let affordable = 0;
    let chosen: bigint | null = null;
    const client = new x402Client()
      .register(cfg.network, new ExactHederaScheme(signer))
      .registerPolicy((_v, reqs) => {
        offered = reqs.map((r) => `${r.network}:${r.asset}:${r.amount}`).join(", ");
        const ok = reqs.filter((r) => r.network === cfg.network && r.asset === cfg.asset && BigInt(r.amount) <= cap);
        affordable = ok.length;
        chosen = ok[0] ? BigInt(ok[0].amount) : null;
        return ok;
      });
    const paidFetch = wrapFetchWithPayment(cfg.fetchImpl ?? fetch, client);
    const init: RequestInit = {
      method: req.method ?? "GET",
      headers: { accept: "application/json", ...(req.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
      signal: AbortSignal.timeout(req.timeoutMs ?? 30_000),
    };
    let res: Response;
    try {
      res = await paidFetch(url, init);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (offered !== undefined && affordable === 0) {
        throw new VeyraError("OVER_LIMIT", `The price of ${req.what} is above the agent's read ceiling. Nothing was paid.`, {
          offered,
          capMinor: cap.toString(),
        });
      }
      if (offered !== undefined) throw new VeyraError("INVALID_INPUT", `Paying for ${req.what} failed: ${msg}`);
      throw new VeyraError("UPSTREAM_FAILED", `Could not reach the endpoint for ${req.what}: ${msg}`);
    }
    if (res.status === 402) {
      // A refused payment comes back as 402 with the facilitator's reason in PAYMENT-RESPONSE.
      const refused = res.headers.get("payment-response");
      let reason: string | undefined;
      if (refused) {
        try {
          const r = decodePaymentResponseHeader(refused) as { errorReason?: string; errorMessage?: string };
          reason = r.errorMessage ?? r.errorReason;
        } catch {
          reason = undefined;
        }
      }
      if (reason?.startsWith("insufficient_balance")) {
        throw new VeyraError("UPSTREAM_FAILED", `The agent's wallet does not hold enough USDC to pay for ${req.what}. Nothing was paid.`, { offered, reason });
      }
      throw new VeyraError("OVER_LIMIT", reason ? `The endpoint refused the payment for ${req.what}: ${reason}. Nothing was paid.` : `The endpoint for ${req.what} still asks for payment. Nothing more was paid.`, { offered, ...(reason ? { reason } : {}) });
    }
    if (!res.ok) throw new VeyraError("UPSTREAM_FAILED", `The endpoint for ${req.what} answered ${res.status}. Nothing was paid.`);
    const header = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
    let payment: PaidRead["payment"] = null;
    if (header) {
      const settle = decodePaymentResponseHeader(header);
      payment = {
        // The v2 settle response names no amount; the agent paid the requirement it picked.
        amountMinor: settle.amount ? BigInt(settle.amount) : (chosen ?? 0n),
        transaction: settle.transaction,
        network: settle.network,
        ...(settle.payer ? { payer: settle.payer } : {}),
      };
    }
    const text = await res.text();
    if (text.length > 16_384) throw new VeyraError("INVALID_INPUT", `The answer for ${req.what} is too large.`);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new VeyraError("INVALID_INPUT", `The answer for ${req.what} is not JSON.`);
    }
    return { body, status: res.status, payment };
  };
}

// pay_and_fetch_result: one signed result per gig.
export function createReader(cfg: X402Config) {
  const paid = createPaidFetch(cfg);
  return (url: string, budget: ReadBudget) => paid(url, budget, { what: "the verified result" });
}

export type RouteQuestion = {
  creator: string;
  amount: string;
  options: { route: string; summary: string; slippage_percent?: string }[];
  notes: string[];
};
export type RouteAnswer = { route: string; reason: string; payment: PaidRead["payment"] };

// pay_and_ask_route: one route decision per settle run. Lucel holds the reasoning; the agent pays per call.
export function createRouteAsker(cfg: X402Config) {
  const paid = createPaidFetch(cfg);
  return async function payAndAskRoute(url: string, question: RouteQuestion, budget: ReadBudget, timeoutMs = 20_000): Promise<RouteAnswer> {
    const r = await paid(url, budget, { what: "a route decision", method: "POST", body: question, timeoutMs });
    const b = r.body as { route?: unknown; reason?: unknown };
    if (typeof b.route !== "string" || typeof b.reason !== "string") throw new VeyraError("INVALID_INPUT", "The route decision is missing its route or reason.");
    return { route: b.route, reason: b.reason, payment: r.payment };
  };
}

export type PayAndFetchResult = ReturnType<typeof createReader>;
export type PayAndAskRoute = ReturnType<typeof createRouteAsker>;
