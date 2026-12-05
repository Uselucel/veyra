import {
  createPublicClient,
  http,
  namehash,
  encodeFunctionData,
  decodeFunctionResult,
  parseAbi,
  toHex,
  getAddress,
  encodeAbiParameters,
  decodeAbiParameters,
  verifyTypedData,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { normalize, packetToBytes } from "viem/ens";
import { sepolia } from "viem/chains";
import { VeyraError, looksLikeInjection } from "@veyra/core";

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

export type InteropEntry = { chainType: number; chainId: bigint; address: Hex | null };

export function encode7930(chainId: number | bigint, address?: Hex): Hex {
  let ref = BigInt(chainId).toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const refLen = (ref.length / 2).toString(16).padStart(2, "0");
  const addr = address ? address.slice(2).toLowerCase() : "";
  const addrLen = (addr.length / 2).toString(16).padStart(2, "0");
  return `0x00010000${refLen}${ref}${addrLen}${addr}` as Hex;
}

// ENSIP-31: one malformed entry voids the whole record.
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

export type PayoutProfile = {
  name: string;
  preferences: InteropEntry[];
  hederaEvm: Address | null;
  // Where hederaEvm came from: a consented ENSIP-28 declaration, or the older coin type record.
  hederaSource: "ensip-28" | "coin-type" | null;
  evm: Address | null;
  notes: { key: string; value: string; suspicious: boolean }[];
};

export async function readPayoutProfile(client: PublicClient, name: string, hederaChainId: number, ur?: Address): Promise<PayoutProfile> {
  let norm: string;
  try {
    norm = normalize(name);
  } catch {
    throw new VeyraError("ENS_UNRESOLVED", `${name} is not a valid name.`);
  }
  const [pref, owned, coinHedera, evm, description] = await Promise.all([
    getData(client, norm, "payment-preference", ur),
    readOwnedAccounts(client, norm, hederaChainId, ur).catch(() => [] as OwnedAccount[]),
    getAddr(client, norm, evmCoinType(hederaChainId), ur),
    getAddr(client, norm, 60n, ur),
    getText(client, norm, "description", ur),
  ]);
  const declared = owned.find((a) => a.verified)?.account ?? null;
  const hederaEvm = declared ?? coinHedera;
  const hederaSource = declared ? "ensip-28" : coinHedera ? "coin-type" : null;
  if (!hederaEvm && !evm) throw new VeyraError("ENS_UNRESOLVED", `${norm} has no payout address.`);
  const preferences = pref ? parse7930List(pref) ?? [] : [];
  const notes = description ? [{ key: "description", value: description.slice(0, 300), suspicious: looksLikeInjection(description) }] : [];
  return { name: norm, preferences, hederaEvm, hederaSource, evm, notes };
}

// The verifier key is published as the name's coin type 60 address.
export async function resolveVerifier(client: PublicClient, name: string, ur?: Address): Promise<Address> {
  const a = await getAddr(client, name, 60n, ur);
  if (!a) throw new VeyraError("ENS_UNRESOLVED", `${name} publishes no verifier key.`);
  return a;
}

export function agentRegistrationKey(registryChainId: number, registry: Address, agentId: string | bigint): string {
  return `agent-registration[${encode7930(registryChainId, registry)}][${agentId.toString()}]`;
}

// ENSIP-28: a name declares the accounts it operates; each account signs its consent.
export const CONSENT_DOMAIN_NAME = "ENS Name Owned Accounts";
export const ownedAccountsKey = (accountChainId: number | bigint) => `accounts[${BigInt(accountChainId).toString()}]`;
export const ownedAccountProofKey = (accountChainId: number | bigint, account: Address) =>
  `accounts[${BigInt(accountChainId).toString()}][${account.toLowerCase()}]`;

export function consentTypedData(recordsChainId: number, name: string, accountChainId: number | bigint, account: Address, expiresAt: bigint) {
  return {
    domain: { name: CONSENT_DOMAIN_NAME, version: "1", chainId: recordsChainId },
    types: {
      Consent: [
        { name: "node", type: "bytes32" },
        { name: "accountChainId", type: "uint256" },
        { name: "account", type: "address" },
        { name: "expiresAt", type: "uint256" },
      ],
    },
    primaryType: "Consent" as const,
    message: { node: namehash(name), accountChainId: BigInt(accountChainId), account, expiresAt },
  };
}

export const encodeOwnedAccounts = (accounts: Address[]): Hex => encodeAbiParameters(accounts.map(() => ({ type: "address" })), accounts);
export const encodeConsentProof = (expiresAt: bigint, signature: Hex): Hex =>
  encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);

// The listing is consecutive 32-byte words, each a left-padded address. Anything else voids it.
export function decodeOwnedAccounts(hex: Hex): Address[] | null {
  const body = hex.slice(2);
  if (!body.length || body.length % 64) return null;
  const out: Address[] = [];
  for (let i = 0; i < body.length; i += 64) {
    const word = body.slice(i, i + 64);
    if (!/^0{24}[0-9a-f]{40}$/i.test(word)) return null;
    out.push(getAddress(`0x${word.slice(24)}`));
  }
  return out;
}

export type OwnedAccount = { account: Address; expiresAt: bigint | null; verified: boolean; why?: string };

const TWO_YEARS = 2n * 366n * 24n * 3600n;

export async function verifyConsent(client: PublicClient, recordsChainId: number, name: string, accountChainId: number | bigint, account: Address, proof: Hex | null, now = BigInt(Math.floor(Date.now() / 1000))): Promise<OwnedAccount> {
  if (!proof) return { account, expiresAt: null, verified: false, why: "no consent record" };
  let expiresAt: bigint;
  let signature: Hex;
  try {
    [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], proof);
  } catch {
    return { account, expiresAt: null, verified: false, why: "consent record is malformed" };
  }
  if (expiresAt === 0n || expiresAt > now + TWO_YEARS) return { account, expiresAt, verified: false, why: "consent expiry is out of range" };
  if (expiresAt <= now) return { account, expiresAt, verified: false, why: "consent has expired" };
  const td = consentTypedData(recordsChainId, name, accountChainId, account, expiresAt);
  // Plain keys recover by ecrecover; contract accounts answer through ERC-1271.
  let ok = await verifyTypedData({ address: account, signature, ...td }).catch(() => false);
  if (!ok) {
    try {
      ok = await client.verifyTypedData({ address: account, signature, ...td });
    } catch {
      ok = false;
    }
  }
  return ok ? { account, expiresAt, verified: true } : { account, expiresAt, verified: false, why: "consent signature does not match the account" };
}

export async function readOwnedAccounts(client: PublicClient, name: string, accountChainId: number | bigint, ur?: Address): Promise<OwnedAccount[]> {
  const norm = normalize(name);
  const listing = await getData(client, norm, ownedAccountsKey(accountChainId), ur);
  const accounts = listing ? decodeOwnedAccounts(listing) : null;
  if (!accounts) return [];
  const recordsChainId = client.chain?.id ?? 11155111;
  return Promise.all(
    accounts.slice(0, 8).map(async (a) => verifyConsent(client, recordsChainId, norm, accountChainId, a, await getData(client, norm, ownedAccountProofKey(accountChainId, a), ur))),
  );
}

// ERC-8004 identity registry entry, checked from both ends: the name points at the entry, and the entry names the name.
const REGISTRY_ABI = parseAbi([
  "function tokenURI(uint256 agentId) view returns (string)",
  "function ownerOf(uint256 agentId) view returns (address)",
]);

export type RegistryEntry = {
  agentId: string;
  registry: string;
  owner: Address | null;
  uri: string | null;
  nameRecord: boolean;
  entryNamesUs: boolean;
  verified: boolean;
  why?: string;
};

type Registration = {
  type?: unknown;
  services?: { name?: unknown; endpoint?: unknown }[];
  registrations?: { agentId?: unknown; agentRegistry?: unknown }[];
};

export async function verifyRegistryEntry(
  client: PublicClient,
  name: string,
  registry: { chainId: number; address: Address; agentId: bigint },
  fetchJson: (url: string) => Promise<unknown>,
  ur?: Address,
): Promise<RegistryEntry> {
  const norm = normalize(name);
  const caip = `eip155:${registry.chainId}:${registry.address}`;
  const base = { agentId: registry.agentId.toString(), registry: caip };
  const [record, owner, uri] = await Promise.all([
    getText(client, norm, agentRegistrationKey(registry.chainId, registry.address, registry.agentId), ur),
    client.readContract({ address: registry.address, abi: REGISTRY_ABI, functionName: "ownerOf", args: [registry.agentId] }).catch(() => null),
    client.readContract({ address: registry.address, abi: REGISTRY_ABI, functionName: "tokenURI", args: [registry.agentId] }).catch(() => null),
  ]);
  const nameRecord = record !== null && record !== "" && record !== "0";
  const fail = (why: string, entryNamesUs = false): RegistryEntry => ({ ...base, owner, uri, nameRecord, entryNamesUs, verified: false, why });
  if (!owner) return fail("no such entry in the registry");
  if (!uri) return fail("the entry has no registration file");
  let reg: Registration;
  try {
    reg = (await fetchJson(uri)) as Registration;
  } catch {
    return fail("the registration file could not be read");
  }
  const services = Array.isArray(reg?.services) ? reg.services : [];
  const regs = Array.isArray(reg?.registrations) ? reg.registrations : [];
  const namesUs = services.some((s) => s?.name === "ENS" && typeof s.endpoint === "string" && s.endpoint.toLowerCase() === norm);
  const pointsBack = regs.some(
    (r) => String(r?.agentId) === registry.agentId.toString() && typeof r?.agentRegistry === "string" && r.agentRegistry.toLowerCase() === caip.toLowerCase(),
  );
  const entryNamesUs = namesUs && pointsBack;
  if (!entryNamesUs) return fail(namesUs ? "the registration file does not list this entry" : `the registration file does not name ${norm}`);
  if (!nameRecord) return fail(`${norm} has no ENSIP-25 record for this entry`, true);
  return { ...base, owner, uri, nameRecord, entryNamesUs, verified: true };
}
