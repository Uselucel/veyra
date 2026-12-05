// BATCH_24 Part 2: registers the settler in the ERC-8004 identity registry and writes its records:
// ENSIP-25 (points at that entry), ENSIP-28 (declares the Hedera account, signed by that account),
// ENSIP-31 (settles in USDC on Hedera). The Hedera coin type records go: ENSIP-28 replaces them.
// Also declares the treasury's Hedera account the same way. Safe to rerun; it registers only once.
//   REGISTRY=0x… node scripts/ens-agent-identity.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, encodeAbiParameters, toHex, namehash, parseEventLogs, getAddress,
} from "viem";
import { packetToBytes } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const root = process.env.ENS_ROOT ?? "veyra.eth";
const keysDir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const keys = JSON.parse(readFileSync(join(keysDir, "keys.json"), "utf8"));
const { resolver } = JSON.parse(readFileSync(join(keysDir, `ens-${root.split(".")[0]}.json`), "utf8"));
const deploymentsFile = new URL("../deployments/sepolia.json", import.meta.url);
const deployments = JSON.parse(readFileSync(deploymentsFile, "utf8"));
const publicUrl = process.env.PUBLIC_URL ?? "https://veyra.lucel.co";
const hederaChainId = BigInt(process.env.HEDERA_CHAIN_ID ?? 296);
const payoutTokenNum = BigInt((process.env.PAYOUT_TOKEN_ID ?? "0.0.429274").split(".")[2]);
const registry = getAddress(process.env.REGISTRY ?? deployments.agentRegistry?.address ?? "");
const agentUri = `${publicUrl}/.well-known/agent-registration.json`;

const owner = privateKeyToAccount(keys.owner);
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account: owner });

const send = async (address, abi, functionName, args) => {
  const { request } = await pub.simulateContract({ account: owner, address, abi, functionName, args });
  const hash = await wallet.writeContract(request);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} reverted: ${hash}`);
  return receipt;
};

// 1. ERC-8004: one entry, owned by the owner key, whose file is served by the Veyra server.
const regAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);
let agentId = deployments.agentRegistry?.agentId != null ? BigInt(deployments.agentRegistry.agentId) : null;
if (agentId === null) {
  const receipt = await send(registry, regAbi, "register", [agentUri]);
  const [ev] = parseEventLogs({ abi: regAbi, logs: receipt.logs, eventName: "Registered" });
  agentId = ev.args.agentId;
  console.log(`registered agent ${agentId} in ${registry}: ${receipt.transactionHash}`);
} else if ((await pub.readContract({ address: registry, abi: regAbi, functionName: "tokenURI", args: [agentId] })) !== agentUri) {
  const receipt = await send(registry, regAbi, "setAgentURI", [agentId, agentUri]);
  console.log(`agent ${agentId} file moved to ${agentUri}: ${receipt.transactionHash}`);
}
deployments.agentRegistry = { address: registry, agentId: agentId.toString(), uri: agentUri };
writeFileSync(deploymentsFile, JSON.stringify(deployments, null, 2) + "\n");

// 2. Records.
const abi = parseAbi([
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
  "function multicall(bytes[] calls) returns (bytes[])",
]);
const dns = (name) => toHex(packetToBytes(name));
const call = (functionName, args) => encodeFunctionData({ abi, functionName, args });
const hex = (n, bytes) => n.toString(16).padStart(bytes * 2, "0");
const e7930 = (chainId, address) => {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const a = address ? address.slice(2).toLowerCase() : "";
  return `0x00010000${hex(ref.length / 2, 1)}${ref}${hex(a.length / 2, 1)}${a}`;
};
const hederaCoin = (0x80000000n | hederaChainId);
const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 365 * 24 * 3600);

async function declareHedera(name, key) {
  const acct = privateKeyToAccount(key);
  const signature = await acct.signTypedData({
    domain: { name: "ENS Name Owned Accounts", version: "1", chainId: sepolia.id },
    types: { Consent: [
      { name: "node", type: "bytes32" }, { name: "accountChainId", type: "uint256" },
      { name: "account", type: "address" }, { name: "expiresAt", type: "uint256" },
    ] },
    primaryType: "Consent",
    message: { node: namehash(name), accountChainId: hederaChainId, account: acct.address, expiresAt },
  });
  return [
    call("setData", [dns(name), `accounts[${hederaChainId}]`, encodeAbiParameters([{ type: "address" }], [acct.address])]),
    call("setData", [dns(name), `accounts[${hederaChainId}][${acct.address.toLowerCase()}]`, encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature])]),
    call("setAddress", [dns(name), hederaCoin, "0x"]),
  ];
}

const settler = `settler.${root}`;
const usdcOnHedera = `0x${hex(payoutTokenNum, 20)}`;
const calls = [
  ...(await declareHedera(settler, keys.agent)),
  ...(await declareHedera(`treasury.${root}`, keys.treasury)),
  call("setText", [dns(settler), `agent-registration[${e7930(BigInt(sepolia.id), registry)}][${agentId}]`, "1"]),
  call("setData", [dns(settler), "payment-preference", e7930(hederaChainId, usdcOnHedera)]),
  call("setText", [dns(settler), "agent-endpoint[web]", `${publicUrl}/agent`]),
];
const r = await send(resolver, abi, "multicall", [calls]);
console.log(`records: ${r.status} ${r.transactionHash} (${calls.length} writes on ${resolver}, consent until ${new Date(Number(expiresAt) * 1000).toISOString().slice(0, 10)})`);
