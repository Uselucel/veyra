import {
  createPublicClient,
  http,
  namehash,
  encodeFunctionData,
  decodeFunctionResult,
  parseAbi,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { normalize, packetToBytes } from "viem/ens";
import { sepolia } from "viem/chains";
import { VeyraError, looksLikeInjection } from "@veyra/core";

/**
 * ENS reads, always live, always through the Universal Resolver.
 * There is no name-to-address map anywhere in this repo (PRD 2.2, A17).
 */
const UR_ABI = parseAbi([
  "function resolve(bytes name, bytes data) view returns (bytes result, address resolver)",
]);
const PROFILE_ABI = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
]);

export type EnsConfig = { rpcUrl: string; universalResolver?: Address };

export function makeEnsClient(cfg: EnsConfig): PublicClient {
  return createPublicClient({ chain: sepolia, transport: http(cfg.rpcUrl, { timeout: 15_000, retryCount: 2 }) }) as PublicClient;
}

export const dnsEncode = (name: string): Hex => toHex(packetToBytes(name));

async function resolveCall(client: PublicClient, name: string, fn: "text" | "data" | "addr", args: readonly unknown[], ur?: Address): Promise<Hex | null> {
  const node = namehash(name);
  const data = encodeFunctionData({ abi: PROFILE_ABI, functionName: fn, args: [node, ...args] as never });
  const universal = ur ?? client.chain?.contracts?.ensUniversalResolver?.address;
  if (!universal) throw new Error("no universal resolver");
  try {
    const [result] = await client.readContract({ address: universal, abi: UR_ABI, functionName: "resolve", args: [dnsEncode(name), data] });
    return decodeFunctionResult({ abi: PROFILE_ABI, functionName: fn, data: result }) as Hex;
  } catch {
    return null;
  }
}

export async function getText(client: PublicClient, name: string, key: string, ur?: Address): Promise<string | null> {
  const v = (await resolveCall(client, normalize(name), "text", [key], ur)) as unknown as string | null;
  return v && v.length ? v : null;
}
export async function getData(client: PublicClient, name: string, key: string, ur?: Address): Promise<Hex | null> {
  const v = await resolveCall(client, normalize(name), "data", [key], ur);
  return v && v !== "0x" ? v : null;
}
export async function getAddr(client: PublicClient, name: string, coinType: bigint, ur?: Address): Promise<Address | null> {
  const v = await resolveCall(client, normalize(name), "addr", [coinType], ur);
  if (!v || v === "0x" || v.length !== 42) return null;
  return v as Address;
}

/** ENSIP-11: EVM chain coin type. */
export const evmCoinType = (chainId: number): bigint => BigInt((0x80000000 | chainId) >>> 0);

// ---------- ERC-7930 (interoperable addresses), used by ENSIP-25 and ENSIP-31 ----------
export type InteropEntry = { chainType: number; chainId: bigint; address: Hex | null };

export function encode7930(chainId: number | bigint, address?: Hex): Hex {
  let ref = BigInt(chainId).toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const refLen = (ref.length / 2).toString(16).padStart(2, "0");
  const addr = address ? address.slice(2).toLowerCase() : "";
  const addrLen = (addr.length / 2).toString(16).padStart(2, "0");
  return `0x00010000${refLen}${ref}${addrLen}${addr}` as Hex;
}

/** Parse an ENSIP-31 record. Any malformed entry voids the whole record (spec). */
export function parse7930List(hex: Hex): InteropEntry[] | null {
  const b = Buffer.from(hex.slice(2), "hex");
  const out: InteropEntry[] = [];
  let i = 0;
  while (i < b.length) {
    if (i + 5 > b.length) return null;
    const version = b.readUInt16BE(i);
    const chainType = b.readUInt16BE(i + 2);
    const refLen = b[i + 4]!;
    if (version !== 1) return null;
    if (i + 5 + refLen + 1 > b.length) return null;
    const ref = b.subarray(i + 5, i + 5 + refLen);
    const addrLen = b[i + 5 + refLen]!;
    const start = i + 6 + refLen;
    if (start + addrLen > b.length) return null;
    const addr = b.subarray(start, start + addrLen);
    out.push({ chainType, chainId: ref.length ? BigInt(`0x${ref.toString("hex")}`) : 0n, address: addrLen ? (`0x${addr.toString("hex")}` as Hex) : null });
    i = start + addrLen;
  }
  return out;
}

// ---------- the creator's payout profile (PRD 5.3) ----------
export type PayoutProfile = {
  name: string;
  /** ENSIP-31 entries in preference order. */
  preferences: InteropEntry[];
  /** EVM address on the Hedera chain (ENSIP-11 coin type), mapped to an account by the mirror node. */
  hederaEvm: Address | null;
  /** coin type 60, for the EVM path. */
  evm: Address | null;
  /** Free text records shown in the UI. Hostile by definition. */
  notes: { key: string; value: string; suspicious: boolean }[];
};

export async function readPayoutProfile(client: PublicClient, name: string, hederaChainId: number, ur?: Address): Promise<PayoutProfile> {
  let norm: string;
  try {
    norm = normalize(name);
  } catch {
    throw new VeyraError("ENS_UNRESOLVED", `${name} is not a valid name.`);
  }
  const [pref, hederaEvm, evm, description] = await Promise.all([
    getData(client, norm, "payment-preference", ur),
    getAddr(client, norm, evmCoinType(hederaChainId), ur),
    getAddr(client, norm, 60n, ur),
    getText(client, norm, "description", ur),
  ]);
  if (!hederaEvm && !evm) throw new VeyraError("ENS_UNRESOLVED", `${norm} has no payout address.`);
  const preferences = pref ? parse7930List(pref) ?? [] : [];
  const notes = description ? [{ key: "description", value: description.slice(0, 300), suspicious: looksLikeInjection(description) }] : [];
  return { name: norm, preferences, hederaEvm, evm, notes };
}

/** verifier.veyra.eth publishes the verifier's signing address as its coin type 60 address. */
export async function resolveVerifier(client: PublicClient, name: string, ur?: Address): Promise<Address> {
  const a = await getAddr(client, name, 60n, ur);
  if (!a) throw new VeyraError("ENS_UNRESOLVED", `${name} publishes no verifier key.`);
  return a;
}

/** ENSIP-25 key: agent-registration[<7930 registry>][<agentId>] */
export function agentRegistrationKey(registryChainId: number, registry: Address, agentId: string | bigint): string {
  return `agent-registration[${encode7930(registryChainId, registry)}][${agentId.toString()}]`;
}
