import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { PrivateKey } from "@hiero-ledger/sdk";
import { VeyraError } from "@veyra/core";

/**
 * pay_and_fetch_result (PRD 4.1, 7.1). There is no API key anywhere in Veyra.
 * Request -> 402 with a price -> the agent pays USDC from its own Hedera account
 * inside the retry -> the signed result comes back.
 */
export type ReadBudget = {
  /** Per read ceiling, minor units of the asset. */
  perReadMinor: bigint;
  /** What is left of today's read ceiling. */
  remainingTodayMinor: bigint;
};

export type PaidRead = {
  body: unknown;
  status: number;
  /** null when the endpoint did not ask for payment. */
  payment: { amountMinor: bigint; transaction: string; network: string; payer?: string } | null;
};

export type X402Config = {
  accountId: string;
  privateKey: string;
  network: "hedera:testnet" | "hedera:mainnet";
  /** The only asset the agent will pay reads in (testnet USDC is 0.0.429274). */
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
    const client = new x402Client()
      .register(cfg.network, new ExactHederaScheme(signer))
      .registerPolicy((_v, reqs) => {
        offered = reqs.map((r) => `${r.network}:${r.asset}:${r.amount}`).join(", ");
        return reqs.filter((r) => r.network === cfg.network && r.asset === cfg.asset && BigInt(r.amount) <= cap);
      });
    const paidFetch = wrapFetchWithPayment(cfg.fetchImpl ?? fetch, client);
    let res: Response;
    try {
      res = await paidFetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (offered !== undefined) {
        throw new VeyraError("OVER_LIMIT", "The read price is above the agent's read ceiling. Nothing was paid.", {
          offered,
          capMinor: cap.toString(),
        });
      }
      throw new VeyraError("INVALID_INPUT", `Could not fetch the verified result: ${msg}`);
    }
    if (res.status === 402) {
      throw new VeyraError("OVER_LIMIT", "The result endpoint still asks for payment. Nothing more was paid.", { offered });
    }
    if (!res.ok) throw new VeyraError("INVALID_INPUT", `The result endpoint answered ${res.status}.`);
    const header = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
    let payment: PaidRead["payment"] = null;
    if (header) {
      const settle = decodePaymentResponseHeader(header);
      payment = {
        amountMinor: BigInt(settle.amount ?? "0"),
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
