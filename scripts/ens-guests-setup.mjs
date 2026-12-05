// One-time setup for guest names under veyra.eth.
// A minter key that may only register names in veyra.eth's subregistry, and a resolver of its own that
// only guest names use, so the server never holds a key that can touch settler, treasury or verifier.
// Run after `node scripts/ens-mint-timing.mjs setup`. Prints the env lines, never the key.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, parseEther, encodeFunctionData, formatEther } from "viem";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { sepolia } from "viem/chains";

const dep = JSON.parse(readFileSync(new URL("../deployments/sepolia.json", import.meta.url), "utf8")).ens;
const keysDir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const keysFile = join(keysDir, "keys.json");
const keys = JSON.parse(readFileSync(keysFile, "utf8"));
const subFile = join(keysDir, "ens-veyra-subregistry.json");
const sub = JSON.parse(readFileSync(subFile, "utf8"));

keys.minter ??= generatePrivateKey();
writeFileSync(keysFile, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
const minter = privateKeyToAddress(keys.minter);

const owner = privateKeyToAccount(keys.owner);
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com", { timeout: 20_000 });
const pub = createPublicClient({ chain: sepolia, transport, pollingInterval: 1_000 });
const wallet = createWalletClient({ chain: sepolia, transport, account: owner });

const ONES = BigInt("0x" + "1".repeat(32));
const ALL_ROLES = ONES | (ONES << 128n);
const ROLE_REGISTRAR = 1n;

const factory = parseAbi(["function deployProxy(address,uint256,bytes) returns (address)", "function predictProxyAddress(address,uint256) view returns (address)"]);
const resolverInit = parseAbi(["function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)"]);
const eac = parseAbi(["function grantRootRoles(uint256 roleBitmap, address account) returns (bool)", "function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)"]);

async function send(address, abi, functionName, args, value) {
  const { request } = await pub.simulateContract({ account: owner, address, abi, functionName, args, value });
  const hash = await wallet.writeContract(request);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`${functionName} reverted ${hash}`);
  console.error(`${functionName}: ${hash}`);
}

const want = parseEther(process.env.MINTER_GAS ?? "0.005");
const has = await pub.getBalance({ address: minter });
if (has < want / 2n) {
  const hash = await wallet.sendTransaction({ to: minter, value: want - has });
  await pub.waitForTransactionReceipt({ hash });
  console.error(`funded minter: ${hash}`);
}

sub.guestSalt ??= BigInt(Date.now()).toString();
writeFileSync(subFile, JSON.stringify(sub, null, 2) + "\n", { mode: 0o600 });
const guestResolver = await pub.readContract({ address: dep.verifiableFactory, abi: factory, functionName: "predictProxyAddress", args: [owner.address, BigInt(sub.guestSalt)] });
if (!((await pub.getCode({ address: guestResolver }))?.length > 2)) {
  const init = encodeFunctionData({ abi: resolverInit, functionName: "initialize", args: [[{ account: owner.address, roleBitmap: ALL_ROLES }, { account: minter, roleBitmap: ALL_ROLES }], []] });
  await send(dep.verifiableFactory, factory, "deployProxy", [dep.permissionedResolverImpl, BigInt(sub.guestSalt), init]);
}
sub.guestResolver = guestResolver;
writeFileSync(subFile, JSON.stringify(sub, null, 2) + "\n", { mode: 0o600 });

if (!(await pub.readContract({ address: sub.registry, abi: eac, functionName: "hasRootRoles", args: [ROLE_REGISTRAR, minter] }))) {
  await send(sub.registry, eac, "grantRootRoles", [ROLE_REGISTRAR, minter]);
}

console.error(`minter ${minter}, ${formatEther(await pub.getBalance({ address: minter }))} ETH`);
console.log(`GUEST_REGISTRY=${sub.registry}`);
console.log(`GUEST_RESOLVER=${guestResolver}`);
