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

export function createReader(cfg: X402Config) {
  const key = cfg.privateKey.startsWith("302")
    ? PrivateKey.fromStringDer(cfg.privateKey)
    : PrivateKey.fromStringECDSA(cfg.privateKey);
  const signer = createClientHederaSigner(cfg.accountId, key, { network: cfg.network });

  return async function payAndFetchResult(url: string, budget: ReadBudget): Promise<PaidRead> {
    const cap = budget.perReadMinor < budget.remainingTodayMinor ? budget.perReadMinor : budget.remainingTodayMinor;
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
    let res: Response;
    try {
      res = await paidFetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (offered !== undefined && affordable === 0) {
        throw new VeyraError("OVER_LIMIT", "The read price is above the agent's read ceiling. Nothing was paid.", {
          offered,
          capMinor: cap.toString(),
        });
      }
      if (offered !== undefined) throw new VeyraError("INVALID_INPUT", `Paying for the verified result failed: ${msg}`);
      throw new VeyraError("INVALID_INPUT", `Could not fetch the verified result: ${msg}`);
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
        throw new VeyraError("OVER_LIMIT", "The agent's wallet does not hold enough USDC to pay for the result. Nothing was paid.", { offered, reason });
      }
      throw new VeyraError("OVER_LIMIT", reason ? `The result endpoint refused the payment: ${reason}. Nothing was paid.` : "The result endpoint still asks for payment. Nothing more was paid.", { offered, ...(reason ? { reason } : {}) });
    }
    if (!res.ok) throw new VeyraError("INVALID_INPUT", `The result endpoint answered ${res.status}.`);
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
    if (text.length > 16_384) throw new VeyraError("INVALID_INPUT", "The result is too large.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new VeyraError("INVALID_INPUT", "The result is not JSON.");
    }
    return { body, status: res.status, payment };
  };
}

export type PayAndFetchResult = ReturnType<typeof createReader>;
