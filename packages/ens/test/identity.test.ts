import { describe, expect, it } from "vitest";
import { decodeFunctionData, encodeFunctionResult, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  agentRegistrationKey,
  consentTypedData,
  decodeOwnedAccounts,
  encodeConsentProof,
  encodeOwnedAccounts,
  ownedAccountProofKey,
  verifyConsent,
  verifyRegistryEntry,
} from "../src/index";

const SEPOLIA = 11155111;
const HEDERA = 296;
const NAME = "settler.veyra.eth";
const now = BigInt(Math.floor(Date.now() / 1000));
const noClient = {} as PublicClient;

describe("ENSIP-28 owned accounts", () => {
  const acct = privateKeyToAccount(generatePrivateKey());
  const sign = (name: string, expiresAt: bigint, by = acct) => by.signTypedData(consentTypedData(SEPOLIA, name, HEDERA, acct.address, expiresAt));

  it("lists accounts as consecutive address words and reads them back", () => {
    const other = privateKeyToAccount(generatePrivateKey()).address;
    const hex = encodeOwnedAccounts([acct.address, other]);
    expect(hex.length).toBe(2 + 128);
    expect(decodeOwnedAccounts(hex)).toEqual([acct.address, other]);
    expect(decodeOwnedAccounts(`0x${"ff".repeat(32)}`)).toBeNull();
    expect(decodeOwnedAccounts("0x1234")).toBeNull();
  });

  it("keys the proof by chain id and lowercase account", () => {
    expect(ownedAccountProofKey(HEDERA, acct.address)).toBe(`accounts[296][${acct.address.toLowerCase()}]`);
  });

  it("verifies consent the account signed for this name", async () => {
    const exp = now + 86_400n;
    const r = await verifyConsent(noClient, SEPOLIA, NAME, HEDERA, acct.address, encodeConsentProof(exp, await sign(NAME, exp)));
    expect(r).toMatchObject({ verified: true, expiresAt: exp });
  });

  it("refuses consent signed for another name, by another key, expired or too far ahead", async () => {
    const exp = now + 86_400n;
    const otherKey = privateKeyToAccount(generatePrivateKey());
    const fails = [
      encodeConsentProof(exp, await sign("treasury.veyra.eth", exp)),
      encodeConsentProof(exp, await sign(NAME, exp, otherKey)),
      encodeConsentProof(now - 1n, await sign(NAME, now - 1n)),
      encodeConsentProof(now + 3n * 366n * 86_400n, await sign(NAME, now + 3n * 366n * 86_400n)),
      encodeConsentProof(0n, await sign(NAME, 0n)),
      "0xdeadbeef" as Hex,
      null,
    ];
    // The ERC-1271 path is tried after ecrecover fails; a client that cannot call says no.
    const client = { verifyTypedData: async () => false } as unknown as PublicClient;
    for (const p of fails) expect((await verifyConsent(client, SEPOLIA, NAME, HEDERA, acct.address, p)).verified).toBe(false);
  });
});

describe("ERC-8004 registry entry", () => {
  const registry = { chainId: SEPOLIA, address: "0x8004a818bfb912233c491871b3d84c89a494bd9e" as Address, agentId: 42n };
  const owner = privateKeyToAccount(generatePrivateKey()).address;
  const caip = `eip155:${SEPOLIA}:${registry.address}`;
  const PROFILE = parseAbi(["function text(bytes32 node, string key) view returns (string)"]);

  function fakeClient(texts: Record<string, string>, entry: { owner: Address | null; uri: string | null }) {
    return {
      chain: { id: SEPOLIA, contracts: { ensUniversalResolver: { address: "0x000000000000000000000000000000000000beef" } } },
      readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
        if (functionName === "ownerOf") {
          if (!entry.owner) throw new Error("no token");
          return entry.owner;
        }
        if (functionName === "tokenURI") {
          if (!entry.uri) throw new Error("no token");
          return entry.uri;
        }
        const { args: inner } = decodeFunctionData({ abi: PROFILE, data: args[1] as Hex });
        const v = texts[inner[1] as string] ?? "";
        return [encodeFunctionResult({ abi: PROFILE, functionName: "text", result: v }), owner];
      },
    } as unknown as PublicClient;
  }

  const key = agentRegistrationKey(SEPOLIA, registry.address, registry.agentId);
  const good = { services: [{ name: "ENS", endpoint: NAME, version: "v1" }], registrations: [{ agentId: 42, agentRegistry: caip }] };

  it("verifies when the name points at the entry and the entry names the name", async () => {
    const r = await verifyRegistryEntry(fakeClient({ [key]: "1" }, { owner, uri: "https://x/reg.json" }), NAME, registry, async () => good);
    expect(r).toMatchObject({ verified: true, nameRecord: true, entryNamesUs: true, agentId: "42", owner });
  });

  it("fails when either side is missing", async () => {
    const fetchGood = async () => good;
    const cases: [ReturnType<typeof fakeClient>, (u: string) => Promise<unknown>, RegExp][] = [
      [fakeClient({}, { owner, uri: "u" }), fetchGood, /no ENSIP-25 record/],
      [fakeClient({ [key]: "1" }, { owner: null, uri: null }), fetchGood, /no such entry/],
      [fakeClient({ [key]: "1" }, { owner, uri: "u" }), async () => ({ ...good, services: [{ name: "ENS", endpoint: "evil.eth" }] }), /does not name/],
      [fakeClient({ [key]: "1" }, { owner, uri: "u" }), async () => ({ ...good, registrations: [{ agentId: 7, agentRegistry: caip }] }), /does not list this entry/],
      [fakeClient({ [key]: "1" }, { owner, uri: "u" }), async () => { throw new Error("down"); }, /could not be read/],
    ];
    for (const [c, f, why] of cases) {
      const r = await verifyRegistryEntry(c, NAME, registry, f);
      expect(r.verified).toBe(false);
      expect(r.why).toMatch(why);
    }
  });
});
