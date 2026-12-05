import { VeyraError, watDayStart, computeShare, formatMinor, type VerifiedResult, DEFAULT_LIMITS } from "@veyra/core";
import { makeEnsClient, readPayoutProfile, resolveVerifier, getText, getAddr, getData, agentRegistrationKey, parse7930List, readOwnedAccounts, verifyRegistryEntry, evmCoinType } from "@veyra/ens";
import {
  makeClient, accountForEvm, isAssociated, htsTransfer, hcsWrite, entityToEvm, HEDERA_CHAIN_ID, tokenBalance, evmForAccount,
  quoteSwap, swapExactIn, approveRouter, MIRROR, type SaucerConfig, type SwapQuote,
} from "@veyra/hedera";
import { createReader, createRouteAsker } from "@veyra/x402";
import type { RouteOption, AskRoute } from "@veyra/agent";
import { env, names } from "./env";
import { quoteUniswap, uniswapReady, uniswapPayable, payUniswap } from "./uniswap";
export { payUniswap };
import { zeroAddress } from "viem";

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

export const UNICHAIN_SEPOLIA = 1301;

export async function resolveCreator(result: VerifiedResult) {
  const profile = await readPayoutProfile(ens, result.creator.ens, chainId);
  // A creator who asks only for Unichain is paid there, at the address their own name gives for that chain
  // (ENSIP-11), falling back to their Ethereum address. They need no Hedera account.
  const prefs0 = profile.preferences;
  if (prefs0.length && prefs0.every((p) => p.chainId === BigInt(UNICHAIN_SEPOLIA))) {
    const onChain = await getAddr(ens, profile.name, evmCoinType(UNICHAIN_SEPOLIA)).catch(() => null);
    const evm = (onChain ?? profile.evm) as string | null;
    if (!evm) throw new VeyraError("ENS_UNRESOLVED", `${profile.name} asks to be paid on Unichain but names no address there.`);
    return { account: evm, options: [await uniswapOption(prefs0[0]!, computeShare(result))], notes: profile.notes, profile };
  }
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
    options.push(await swapOption(hederaPref.address, computeShare(result)));
  } else if (prefs.some((p) => p.chainId !== BigInt(chainId))) {
    options.push(await uniswapOption(prefs.find((p) => p.chainId !== BigInt(chainId))!, computeShare(result)));
  }
  if (!options.length) options.push({ route: "direct", summary: "No usable preference; pay USDC on Hedera." });
  return { account, options, notes: profile.notes, profile };
}

export const saucer: SaucerConfig = { network: net, router: env.SAUCERSWAP_ROUTER, factory: env.SAUCERSWAP_FACTORY };
let treasuryEvmCache: string | null = null;
async function treasuryEvm(): Promise<string> {
  if (!env.TREASURY_ACCOUNT_ID) throw new VeyraError("PAY_FAILED", "The treasury account is not set up yet.");
  treasuryEvmCache ??= (await evmForAccount(net, env.TREASURY_ACCOUNT_ID)) ?? entityToEvm(env.TREASURY_ACCOUNT_ID);
  return treasuryEvmCache;
}

// A Hedera preference is only swappable when it names an HTS token (a long-zero address); anything else is refused.
export function htsTokenFrom(address: string | null): string | null {
  if (!address || !/^0x0{24}[0-9a-f]{16}$/i.test(address)) return null;
  return `0.0.${BigInt(`0x${address.slice(26)}`)}`;
}

export async function quote(tokenOut: string, amountIn: bigint): Promise<SwapQuote> {
  return quoteSwap(saucer, { tokenIn: env.PAYOUT_TOKEN_ID, tokenOut, amountIn, payerEvm: await treasuryEvm() });
}

async function swapOption(address: string | null, amountIn: bigint): Promise<RouteOption> {
  const tokenOut = htsTokenFrom(address);
  if (!tokenOut) return { route: "saucerswap", summary: "Creator wants a Hedera asset that is not an HTS token; there is nothing to swap into." };
  // The live quote, read before deciding (PRD 2.1). If there is none, the option carries no quote and the run refuses it.
  const qt = await quote(tokenOut, amountIn).catch(() => null);
  if (!qt) return { route: "saucerswap", summary: `Creator wants token ${tokenOut} on Hedera, but SaucerSwap has no quote for it.` };
  return {
    route: "saucerswap",
    summary: `Creator wants token ${tokenOut} on Hedera. SaucerSwap quotes ${formatMinor(qt.amountOut)} for ${formatMinor(amountIn)} USDC, ${(qt.slippageBps / 100).toFixed(2)}% from the pool price; swap, then transfer.`,
    quote: { slippageBps: qt.slippageBps, tokenOut, amountOut: qt.amountOut, expectedOut: qt.expectedOut },
  };
}

// The live Uniswap v4 quote for a creator who asked to be paid on Unichain, on the deepest pool.
async function uniswapOption(pref: { chainId: bigint; address: string | null }, amountIn: bigint): Promise<RouteOption> {
  if (pref.chainId !== BigInt(UNICHAIN_SEPOLIA) || !uniswapReady()) return { route: "uniswap", summary: `Creator wants to be paid on chain ${pref.chainId}; Uniswap v4 there is not set up.` };
  const qt = await quoteUniswap(amountIn, (pref.address ?? zeroAddress) as `0x${string}`).catch(() => null);
  if (!qt) return { route: "uniswap", summary: "Creator wants to be paid on Unichain, but Uniswap v4 has no quote for it." };
  const what = qt.tokenOut === zeroAddress ? "ETH" : `token ${qt.tokenOut}`;
  return {
    route: "uniswap",
    summary: `Creator wants ${what} on Unichain. Uniswap v4 quotes ${qt.amountOut} base units for ${formatMinor(amountIn)} USDC on its deepest pool, ${(qt.slippageBps / 100).toFixed(2)}% from the pool price; swap, then transfer.${uniswapPayable() ? "" : " Paying there is not set up on this server."}`,
    quote: { slippageBps: qt.slippageBps, tokenOut: qt.tokenOut, amountOut: qt.amountOut, expectedOut: qt.expectedOut },
  };
}

// Re-quotes after the ceilings are re-checked, refuses above the slippage ceiling, swaps with a minimum out,
// then transfers what arrived. Both transaction ids come back for the receipt.
export async function paySwap(a: { to: string; tokenOut: string; amountMinor: bigint; memo: string; maxSlippageBps: number; recheck: () => Promise<void> }) {
  if (!treasuryClient || !env.TREASURY_ACCOUNT_ID || !env.TREASURY_PRIVATE_KEY) throw new VeyraError("PAY_FAILED", "The treasury account is not set up yet.");
  const payer = await treasuryEvm();
  const allowanceOk = await routerAllowance().then((x) => x >= a.amountMinor).catch(() => false);
  if (!allowanceOk) await approveRouter(treasuryClient, saucer, { owner: env.TREASURY_ACCOUNT_ID, ownerKey: env.TREASURY_PRIVATE_KEY, tokenId: env.PAYOUT_TOKEN_ID, amount: a.amountMinor * 20n });
  const qt = await quote(a.tokenOut, a.amountMinor);
  if (qt.slippageBps > a.maxSlippageBps) {
    throw new VeyraError("SLIPPAGE_EXCEEDED", `The quote moved to ${(qt.slippageBps / 100).toFixed(2)}% under the pool price between deciding and swapping, above the ${(a.maxSlippageBps / 100).toFixed(2)}% ceiling. Nothing was spent.`, { slippageBps: qt.slippageBps });
  }
  // Ceilings again, between the quote and the swap: another run may have paid in the meantime.
  await a.recheck();
  // The chain refuses the swap if less than the ceiling allows arrives, whatever happens after this quote.
  const minOut = (qt.expectedOut * BigInt(10_000 - a.maxSlippageBps)) / 10_000n;
  const swap = await swapExactIn(treasuryClient, saucer, { quote: qt, minOut, payerEvm: payer, payerKey: env.TREASURY_PRIVATE_KEY });
  const sent = await htsTransfer({ client: treasuryClient, tokenId: a.tokenOut, from: env.TREASURY_ACCOUNT_ID, fromKey: env.TREASURY_PRIVATE_KEY, to: a.to, amountMinor: swap.amountOut, memo: a.memo })
    .catch((e) => { throw new VeyraError("PAY_FAILED", `Swapped (${swap.swapTx}) but the transfer failed: ${e instanceof Error ? e.message : String(e)}. The swapped tokens are still in the treasury.`, { swapTx: swap.swapTx }); });
  return { transferTx: sent.transactionId, swapTx: swap.swapTx, tokenOut: a.tokenOut, amountOut: swap.amountOut };
}

async function routerAllowance(): Promise<bigint> {
  const res = await fetch(`${MIRROR[net]}/api/v1/accounts/${env.TREASURY_ACCOUNT_ID}/allowances/tokens?token.id=${env.PAYOUT_TOKEN_ID}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return 0n;
  const j = (await res.json()) as { allowances: { spender: string; amount: number }[] };
  return BigInt(j.allowances.find((x) => x.spender === env.SAUCERSWAP_ROUTER)?.amount ?? 0);
}

// The Hedera account a creator's own ENS name points at, for display. Payouts resolve it again themselves.
export async function creatorAccount(name: string): Promise<string | null> {
  const profile = await readPayoutProfile(ens, name, chainId);
  return profile.hederaEvm ? ((await accountForEvm(net, profile.hederaEvm)) ?? null) : null;
}

export async function associated(account: string, tokenId?: string) {
  return isAssociated(net, account, tokenId ?? env.PAYOUT_TOKEN_ID);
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

// ERC-8004 entry for the settler, from env (an address never lives in source).
export const registryEntryRef = () =>
  env.AGENT_REGISTRY && env.AGENT_ID ? { chainId: 11155111, address: env.AGENT_REGISTRY as `0x${string}`, agentId: BigInt(env.AGENT_ID) } : null;

// The registration file the entry's agentURI serves (ERC-8004 registration-v1).
export function registrationFile() {
  const ref = registryEntryRef();
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: names.settler,
    description: "Pays a creator their share of a campaign from a signed view count. Code fixes the amount and the recipient; the agent picks the route. Every payout is receipted on Hedera.",
    image: `${env.PUBLIC_URL}/assets/brand/lucel-logo.svg`,
    services: [
      { name: "web", endpoint: `${env.PUBLIC_URL}/` },
      { name: "ENS", endpoint: names.settler, version: "v1" },
    ],
    x402Support: true,
    active: true,
    registrations: ref ? [{ agentId: Number(ref.agentId), agentRegistry: `eip155:${ref.chainId}:${ref.address}` }] : [],
  };
}

const fetchJson = async (url: string) => {
  // Our own file is answered from memory; anything else is fetched, size capped, and parsed as data only.
  if (url === `${env.PUBLIC_URL}/.well-known/agent-registration.json`) return registrationFile();
  if (!/^https:\/\//.test(url)) throw new Error("not https");
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(String(res.status));
  const text = await res.text();
  if (text.length > 65_536) throw new Error("too large");
  return JSON.parse(text) as unknown;
};

export async function identity() {
  const out: Record<string, unknown> = { names, network: net };
  const safe = async <T>(p: Promise<T>) => p.catch(() => null);
  const ref = registryEntryRef();
  const [context, mcp, verifier, settlerAddr, owned, treasuryOwned, pref, entry] = await Promise.all([
    safe(getText(ens, names.settler, "agent-context")),
    safe(getText(ens, names.settler, "agent-endpoint[mcp]")),
    safe(getAddr(ens, names.verifier, 60n)),
    safe(getAddr(ens, names.settler, 60n)),
    safe(readOwnedAccounts(ens, names.settler, chainId)),
    safe(readOwnedAccounts(ens, names.treasury, chainId)),
    safe(getData(ens, names.settler, "payment-preference")),
    ref ? safe(verifyRegistryEntry(ens, names.settler, ref, fetchJson)) : Promise.resolve(null),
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

  // ENSIP-28: the Hedera account the name declares, and whether that account signed its consent.
  const declare = async (list: Awaited<ReturnType<typeof readOwnedAccounts>> | null, expected: string | null) => {
    const a = list?.[0];
    if (!a) return null;
    const account = await safe(accountForEvm(net, a.account));
    return {
      evm: a.account,
      account,
      verified: a.verified,
      matchesEnv: expected ? account === expected : null,
      expiresAt: a.expiresAt?.toString() ?? null,
      ...(a.why ? { why: a.why } : {}),
    };
  };
  out.declaredAccount = await declare(owned, env.AGENT_ACCOUNT_ID ?? null);
  out.declaredTreasury = await declare(treasuryOwned, env.TREASURY_ACCOUNT_ID ?? null);
  // ENSIP-31: what it settles in.
  const prefs = pref ? parse7930List(pref) : null;
  out.paymentPreference = prefs?.map((p) => ({
    chainId: p.chainId.toString(),
    token: p.address && p.chainId === BigInt(chainId) ? `0.0.${BigInt(p.address)}` : p.address,
  })) ?? null;
  out.registry = entry;
  out.registryEntry = entry ? `#${entry.agentId} ${entry.verified ? "verified" : "not verified"}` : null;
  return out;
}

const tokens = new Map<string, { symbol: string; decimals: number }>();
async function tokenInfo(id: string) {
  const hit = tokens.get(id);
  if (hit) return hit;
  const res = await fetch(`${MIRROR[net]}/api/v1/tokens/${id}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`token ${id} answered ${res.status}`);
  const j = (await res.json()) as { symbol?: string; decimals?: string | number };
  const info = { symbol: j.symbol ?? id, decimals: Number(j.decimals ?? 0) };
  tokens.set(id, info);
  return info;
}

// A creator's own wallet, read from their own ENS name: where payouts land, the coin and chain they ask
// for, and what that account holds of it. Nothing here is the treasury's.
export async function creatorWallet(name: string) {
  const profile = await readPayoutProfile(ens, name, chainId);
  const account = profile.hederaEvm ? ((await accountForEvm(net, profile.hederaEvm)) ?? null) : null;
  const prefs = profile.preferences.map((p) => {
    const onHedera = p.chainId === BigInt(chainId);
    return { chainId: p.chainId.toString(), onHedera, token: onHedera ? (p.address ? htsTokenFrom(p.address) ?? `0.0.${BigInt(p.address)}` : null) : p.address };
  });
  // The coin they hold payouts in: the first Hedera token they ask for, else the payout coin.
  const coin = prefs.find((p) => p.onHedera && p.token)?.token ?? env.PAYOUT_TOKEN_ID;
  const [info, balance] = await Promise.all([tokenInfo(coin).catch(() => null), account ? tokenBalance(net, account, coin).catch(() => null) : Promise.resolve(null)]);
  return {
    ens: profile.name,
    account,
    source: profile.hederaSource,
    preferences: prefs,
    coin: { id: coin, symbol: coin === env.PAYOUT_TOKEN_ID ? "USDC" : info?.symbol ?? coin, decimals: info?.decimals ?? 6, isPayoutToken: coin === env.PAYOUT_TOKEN_ID },
    balanceMinor: balance?.toString() ?? null,
  };
}

export { watDayStart, agentRegistrationKey };
