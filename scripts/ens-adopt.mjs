// Points a subname the owner registered (vazmku8, from the timing runs) at the guest resolver, so the pool
// can finish it like any other guest name.  node scripts/ens-adopt.mjs <label>
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, labelhash } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const label = process.argv[2];
if (!label) throw new Error("usage: node scripts/ens-adopt.mjs <label>");
const keysDir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const keys = JSON.parse(readFileSync(join(keysDir, "keys.json"), "utf8"));
const { registry, guestResolver } = JSON.parse(readFileSync(join(keysDir, "ens-veyra-subregistry.json"), "utf8"));
const account = privateKeyToAccount(keys.owner);
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport, pollingInterval: 1_000 });
const wallet = createWalletClient({ chain: sepolia, transport, account });
const abi = parseAbi(["function getTokenId(uint256) view returns (uint256)", "function setResolver(uint256 tokenId, address resolver)", "function getResolver(string) view returns (address)"]);

const tokenId = await pub.readContract({ address: registry, abi, functionName: "getTokenId", args: [BigInt(labelhash(label))] });
const { request } = await pub.simulateContract({ account, address: registry, abi, functionName: "setResolver", args: [tokenId, guestResolver] });
const hash = await wallet.writeContract(request);
const r = await pub.waitForTransactionReceipt({ hash });
console.log(`${label}.veyra.eth resolver -> guest resolver: ${r.status} ${hash}`);
