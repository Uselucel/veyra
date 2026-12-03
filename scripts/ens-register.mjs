import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, zeroAddress, zeroHash, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const label = process.argv[2] ?? "veyra";
const dep = JSON.parse(readFileSync(new URL("../deployments/sepolia.json", import.meta.url), "utf8")).ens;
const keysDir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const keys = JSON.parse(readFileSync(join(keysDir, "keys.json"), "utf8"));
const stateFile = join(keysDir, `ens-${label}.json`);
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });

const account = privateKeyToAccount(keys.owner);
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });

const erc20 = parseAbi(["function mint(address,uint256)", "function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)"]);
const registrar = parseAbi([
  "function isAvailable(string) view returns (bool)",
  "function getRegisterPrice(string,uint64,address) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string,address,bytes32,address,address,uint64,bytes32) pure returns (bytes32)",
  "function commitmentAt(bytes32) view returns (uint256)",
  "function commit(bytes32)",
  "function register(string,address,bytes32,address,address,uint64,address,bytes32) returns (uint256)",
  "error CommitmentTooNew(bytes32,uint64,uint64)",
  "error CommitmentTooOld(bytes32,uint64,uint64)",
  "error NameNotAvailable(string)",
  "error SafeERC20FailedOperation(address)",
  "error InvalidOwner()",
]);
const factory = parseAbi(["function deployProxy(address,uint256,bytes) returns (address)", "function predictProxyAddress(address,uint256) view returns (address)"]);
const resolverAbi = parseAbi(["function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)"]);
const { encodeFunctionData } = await import("viem");

async function send(address, abi, functionName, args) {
  const { request } = await pub.simulateContract({ account, address, abi, functionName, args }).catch((e) => {
    console.error(`${functionName} would revert: ${e.cause?.data?.errorName ?? e.shortMessage} ${JSON.stringify(e.cause?.data?.args ?? [], (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    process.exit(1);
  });
  const hash = await wallet.writeContract(request);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(`${functionName}: ${r.status} ${hash}`);
  if (r.status !== "success") process.exit(1);
  return r;
}

const DURATION = 365n * 24n * 3600n;
// EAC packs one role per 4-bit slot in the low 128 bits; each role's admin bit sits 128 bits higher.
const ONES = BigInt("0x" + "1".repeat(32));
const ALL_ROLES = ONES | (ONES << 128n);

if (!(await pub.readContract({ address: dep.ethRegistrar, abi: registrar, functionName: "isAvailable", args: [label] }))) {
  console.log(`${label}.eth is not available`);
  process.exit(state.registered ? 0 : 1);
}

state.salt ??= BigInt(Date.now()).toString();
save();
const resolver = await pub.readContract({ address: dep.verifiableFactory, abi: factory, functionName: "predictProxyAddress", args: [account.address, BigInt(state.salt)] });
if ((await pub.getCode({ address: resolver }))?.length > 2) {
  console.log(`resolver already at ${resolver}`);
} else {
  const init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: account.address, roleBitmap: ALL_ROLES }], []] });
  await send(dep.verifiableFactory, factory, "deployProxy", [dep.permissionedResolverImpl, BigInt(state.salt), init]);
}
state.resolver = resolver;
save();

const [base, premium] = await pub.readContract({ address: dep.ethRegistrar, abi: registrar, functionName: "getRegisterPrice", args: [label, DURATION, dep.paymentToken] });
const price = base + premium;
console.log(`price ${price} (6 decimals)`);
if ((await pub.readContract({ address: dep.paymentToken, abi: erc20, functionName: "balanceOf", args: [account.address] })) < price) {
  await send(dep.paymentToken, erc20, "mint", [account.address, price * 2n]);
}
if ((await pub.readContract({ address: dep.paymentToken, abi: erc20, functionName: "allowance", args: [account.address, dep.ethRegistrar] })) < price) {
  await send(dep.paymentToken, erc20, "approve", [dep.ethRegistrar, price]);
}

state.secret ??= toHex(crypto.getRandomValues(new Uint8Array(32)));
save();
const args = [label, account.address, state.secret, zeroAddress, resolver, DURATION, zeroHash];
const commitment = await pub.readContract({ address: dep.ethRegistrar, abi: registrar, functionName: "makeCommitment", args });
const at = await pub.readContract({ address: dep.ethRegistrar, abi: registrar, functionName: "commitmentAt", args: [commitment] });
if (at === 0n) await send(dep.ethRegistrar, registrar, "commit", [commitment]);
const committed = Number(at || (await pub.readContract({ address: dep.ethRegistrar, abi: registrar, functionName: "commitmentAt", args: [commitment] })));
// The registrar checks MIN_COMMITMENT_AGE against block time, not the local clock.
for (;;) {
  const now = Number((await pub.getBlock()).timestamp);
  if (now >= committed + 61) break;
  console.log(`waiting ${committed + 61 - now}s for the commitment to mature`);
  await new Promise((r) => setTimeout(r, 12_000));
}

await send(dep.ethRegistrar, registrar, "register", [label, account.address, state.secret, zeroAddress, resolver, DURATION, dep.paymentToken, zeroHash]);
state.registered = true;
save();
console.log(`${label}.eth registered to ${account.address}, resolver ${resolver}`);
