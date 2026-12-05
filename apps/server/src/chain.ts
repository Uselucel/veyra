import { VeyraError, watDayStart, type VerifiedResult, DEFAULT_LIMITS } from "@veyra/core";
import { makeEnsClient, readPayoutProfile, resolveVerifier, getText, getAddr, agentRegistrationKey } from "@veyra/ens";
import {
  makeClient, accountForEvm, isAssociated, htsTransfer, hcsWrite, entityToEvm, HEDERA_CHAIN_ID, tokenBalance, evmForAccount,
} from "@veyra/hedera";
import { createReader, createRouteAsker } from "@veyra/x402";
import type { RouteOption, AskRoute } from "@veyra/agent";
import { env, names } from "./env";

export const ens = makeEnsClient({ rpcUrl: env.SEPOLIA_RPC_URL });
const net = env.HEDERA_NETWORK;
const chainId = HEDERA_CHAIN_ID[net];

export const hedera =
  env.AGENT_ACCOUNT_ID && env.AGENT_PRIVATE_KEY ? makeClient(net, env.AGENT_ACCOUNT_ID, env.AGENT_PRIVATE_KEY) : null;
const treasuryClient =
  env.TREASURY_ACCOUNT_ID && env.TREASURY_PRIVATE_KEY ? makeClient(net, env.TREASURY_ACCOUNT_ID, env.TREASURY_PRIVATE_KEY) : null;

const x402cfg =
  env.AGENT_ACCOUNT_ID && env.AGENT_PRIVATE_KEY
    ? { accountId: env.AGENT_ACCOUNT_ID, privateKey: env.AGENT_PRIVATE_KEY, network: `hedera:${net}` as const, asset: env.PAYOUT_TOKEN_ID }
    : null;
const reader = x402cfg ? createReader(x402cfg) : null;
const asker = x402cfg ? createRouteAsker(x402cfg) : null;

export const limits = DEFAULT_LIMITS;

export async function fetchResult(campaignId: string, creator: string, readsToday: bigint) {
  if (!reader) throw new VeyraError("INVALID_INPUT", "The agent's Hedera account is not set up yet, so it cannot pay for the result.");
  const url = `${env.RESULT_ENDPOINT}/${encodeURIComponent(campaignId)}?creator=${encodeURIComponent(creator)}`;
  const remaining = limits.readsPerDayMinor - readsToday;
  if (remaining <= 0n) throw new VeyraError("OVER_LIMIT", "Today's read ceiling is used up.");
  const r = await reader(url, { perReadMinor: limits.perReadMinor, remainingTodayMinor: remaining });
  return { body: r.body, url, paidMinor: r.payment?.amountMinor ?? 0n, tx: r.payment?.transaction ?? null };
}

// pay_and_ask_route: the route decision costs a read and counts against the same daily read ceiling.
export const makeAskRoute = (readsToday: () => Promise<bigint>): AskRoute => async (question) => {
  if (!asker) throw new VeyraError("INVALID_INPUT", "The agent's Hedera account is not set up yet, so it cannot pay for reasoning.");
  const remaining = limits.readsPerDayMinor - (await readsToday());
  const a = await asker(env.ROUTE_ENDPOINT, question, { perReadMinor: limits.perReadMinor, remainingTodayMinor: remaining });
  return { route: a.route, reason: a.reason, payment: a.payment, url: env.ROUTE_ENDPOINT };
};

let verifierCache: { at: number; addr: `0x${string}` } | null = null;
export async function verifierAddress() {
  if (verifierCache && Date.now() - verifierCache.at < 60_000) return verifierCache.addr;
  const addr = await resolveVerifier(ens, names.verifier);
  verifierCache = { at: Date.now(), addr };
  return addr;
}

export async function resolveCreator(result: VerifiedResult) {
  const profile = await readPayoutProfile(ens, result.creator.ens, chainId);
  if (!profile.hederaEvm) throw new VeyraError("ENS_UNRESOLVED", `${profile.name} has no Hedera address.`);
  const account = await accountForEvm(net, profile.hederaEvm);
  if (!account) throw new VeyraError("ENS_UNRESOLVED", `${profile.name} points at a Hedera address with no account.`);
  const payoutEvm = entityToEvm(env.PAYOUT_TOKEN_ID).toLowerCase();
  const options: RouteOption[] = [];
  const prefs = profile.preferences;
  const hederaPref = prefs.find((p) => p.chainId === BigInt(chainId));
  if (!prefs.length || (hederaPref && (hederaPref.address ?? "").toLowerCase() === payoutEvm)) {
    options.push({ route: "direct", summary: "Treasury holds the coin the creator asked for, on Hedera." });
  } else if (hederaPref) {
    options.push({ route: "saucerswap", summary: "Creator wants another Hedera token; swap on SaucerSwap, then transfer." });
  } else if (prefs.some((p) => p.chainId !== BigInt(chainId))) {
    options.push({ route: "uniswap", summary: "Creator wants to be paid on an EVM chain; swap on Uniswap v4 there." });
  }
  if (!options.length) options.push({ route: "direct", summary: "No usable preference; pay USDC on Hedera." });
  return { account, options, notes: profile.notes, profile };
}

// The Hedera account a creator's own ENS name points at, for display. Payouts resolve it again themselves.
export async function creatorAccount(name: string): Promise<string | null> {
  const profile = await readPayoutProfile(ens, name, chainId);
  return profile.hederaEvm ? ((await accountForEvm(net, profile.hederaEvm)) ?? null) : null;
}

export async function associated(account: string) {
  return isAssociated(net, account, env.PAYOUT_TOKEN_ID);
}

export async function payDirect(to: string, amountMinor: bigint, memo: string) {
  if (!treasuryClient || !env.TREASURY_ACCOUNT_ID || !env.TREASURY_PRIVATE_KEY) {
    throw new VeyraError("PAY_FAILED", "The treasury account is not set up yet.");
  }
  return htsTransfer({ client: treasuryClient, tokenId: env.PAYOUT_TOKEN_ID, from: env.TREASURY_ACCOUNT_ID, fromKey: env.TREASURY_PRIVATE_KEY, to, amountMinor, memo });
}

export async function hcs(message: Record<string, unknown>): Promise<number | null> {
  if (!hedera || !env.RECEIPTS_TOPIC_ID) return null;
  const r = await hcsWrite(hedera, env.RECEIPTS_TOPIC_ID, message);
  return r.sequence;
}

export async function identity() {
  const out: Record<string, unknown> = { names, network: net };
  const safe = async <T>(p: Promise<T>) => p.catch(() => null);
  const [context, mcp, verifier, settlerAddr] = await Promise.all([
    safe(getText(ens, names.settler, "agent-context")),
    safe(getText(ens, names.settler, "agent-endpoint[mcp]")),
    safe(getAddr(ens, names.verifier, 60n)),
    safe(getAddr(ens, names.settler, 60n)),
  ]);
  out.agentContext = context;
  out.mcpEndpoint = mcp;
  out.verifierAddress = verifier;
  out.settlerAddress = settlerAddr;
  out.agentAccount = env.AGENT_ACCOUNT_ID ?? null;
  out.treasuryAccount = env.TREASURY_ACCOUNT_ID ?? null;
  out.topic = env.RECEIPTS_TOPIC_ID ?? null;
  out.token = env.PAYOUT_TOKEN_ID;
  if (env.TREASURY_ACCOUNT_ID) out.treasuryBalance = (await safe(tokenBalance(net, env.TREASURY_ACCOUNT_ID, env.PAYOUT_TOKEN_ID)))?.toString() ?? null;
  if (env.AGENT_ACCOUNT_ID) out.agentEvm = await safe(evmForAccount(net, env.AGENT_ACCOUNT_ID));
  return out;
}

export { watDayStart, agentRegistrationKey };
