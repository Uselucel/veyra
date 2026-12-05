// Measures minting one subname under veyra.eth on Sepolia, step by step.
//   node scripts/ens-mint-timing.mjs setup     one-time: a UserRegistry for veyra.eth, set as its subregistry
//   node scripts/ens-mint-timing.mjs attempt   one cold mint: register, set resolver, ENSIP-31 record, resolve
// Each attempt is meant to run in a fresh process so nothing is warm.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, decodeFunctionResult, namehash, labelhash, toHex, zeroAddress } from "viem";
import { packetToBytes } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const t0 = performance.now();
const mode = process.argv[2] ?? "attempt";
const dep = JSON.parse(readFileSync(new URL("../deployments/sepolia.json", import.meta.url), "utf8")).ens;
const keysDir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const keys = JSON.parse(readFileSync(join(keysDir, "keys.json"), "utf8"));
const rootState = JSON.parse(readFileSync(join(keysDir, "ens-veyra.json"), "utf8"));
const subFile = join(keysDir, "ens-veyra-subregistry.json");
const USER_REGISTRY_IMPL = process.env.USER_REGISTRY_IMPL; // from ensjs's Sepolia map, passed in, never in source
const UR = dep.universalResolver;

const account = privateKeyToAccount(keys.owner);
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com", { timeout: 20_000 });
const pub = createPublicClient({ chain: sepolia, transport, pollingInterval: 1_000 });
const wallet = createWalletClient({ chain: sepolia, transport, account });

const ONES = BigInt("0x" + "1".repeat(32));
const ALL_ROLES = ONES | (ONES << 128n);
const dns = (n) => toHex(packetToBytes(n));
const s = (ms) => Math.round(ms / 100) / 10;

const factoryAbi = parseAbi(["function deployProxy(address,uint256,bytes) returns (address)", "function predictProxyAddress(address,uint256) view returns (address)"]);
const regAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants)",
  "function setSubregistry(uint256 anyId, address registry)",
  "function getSubregistry(string label) view returns (address)",
  "function getResolver(string label) view returns (address)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function setResolver(uint256 tokenId, address resolver)",
]);
const resolverAbi = parseAbi(["function setData(bytes name, string key, bytes value)"]);
const urAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes result, address resolver)"]);
const profileAbi = parseAbi(["function data(bytes32 node, string key) view returns (bytes)", "function addr(bytes32 node, uint256 coinType) view returns (bytes)"]);

let gasWei = 0n;
let retries = 0;
const notes = [];

async function tx(label, address, abi, functionName, args) {
  for (let attempt = 1; ; attempt++) {
    try {
      const { request, result } = await pub.simulateContract({ account, address, abi, functionName, args });
      const hash = await wallet.writeContract(request);
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (r.status !== "success") throw new Error(`${label} reverted ${hash}`);
      gasWei += r.gasUsed * r.effectiveGasPrice;
      return { hash, result, gasUsed: r.gasUsed, gasWei: r.gasUsed * r.effectiveGasPrice, block: r.blockNumber };
    } catch (e) {
      const msg = (e.cause?.data?.errorName ?? e.shortMessage ?? String(e)).split("\n")[0];
      if (attempt >= 3) throw new Error(`${label} failed after ${attempt} tries: ${msg}`, { cause: e });
      retries++;
      notes.push(`${label} retry ${attempt}: ${msg}`);
      await new Promise((r) => setTimeout(r, 2_000));
    }
  }
}

async function timed(label, fn) {
  const a = performance.now();
  const out = await fn();
  return { ...out, seconds: s(performance.now() - a), label };
}

async function resolveData(name, key) {
  const call = encodeFunctionData({ abi: profileAbi, functionName: "data", args: [namehash(name), key] });
  try {
    const [result] = await pub.readContract({ address: UR, abi: urAbi, functionName: "resolve", args: [dns(name), call] });
    const v = decodeFunctionResult({ abi: profileAbi, functionName: "data", data: result });
    return v && v !== "0x" ? v : null;
  } catch {
    return null;
  }
}

if (mode === "setup") {
  const state = existsSync(subFile) ? JSON.parse(readFileSync(subFile, "utf8")) : {};
  if (!USER_REGISTRY_IMPL) throw new Error("USER_REGISTRY_IMPL is required");
  state.salt ??= BigInt(Date.now()).toString();
  writeFileSync(subFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const predicted = await pub.readContract({ address: dep.verifiableFactory, abi: factoryAbi, functionName: "predictProxyAddress", args: [account.address, BigInt(state.salt)] });
  const steps = [];
  if (!((await pub.getCode({ address: predicted }))?.length > 2)) {
    const init = encodeFunctionData({ abi: regAbi, functionName: "initialize", args: [[{ account: account.address, roleBitmap: ALL_ROLES }]] });
    steps.push(await timed("deploy UserRegistry", () => tx("deploy", dep.verifiableFactory, factoryAbi, "deployProxy", [USER_REGISTRY_IMPL, BigInt(state.salt), init])));
  }
  state.registry = predicted;
  writeFileSync(subFile, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  const current = await pub.readContract({ address: dep.ethRegistry, abi: regAbi, functionName: "getSubregistry", args: ["veyra"] });
  if (current.toLowerCase() !== predicted.toLowerCase()) {
    steps.push(await timed("set subregistry on veyra.eth", () => tx("setSubregistry", dep.ethRegistry, regAbi, "setSubregistry", [BigInt(labelhash("veyra")), predicted])));
  }
  console.log(JSON.stringify({ mode, registry: predicted, steps: steps.map((x) => ({ label: x.label, seconds: x.seconds, gasUsed: x.gasUsed.toString(), tx: x.hash })), gasEth: Number(gasWei) / 1e18, retries, notes }));
  process.exit(0);
}

if (mode === "check") {
  for (const n of ["settler.veyra.eth", "treasury.veyra.eth", "verifier.veyra.eth"]) {
    const call = encodeFunctionData({ abi: profileAbi, functionName: "addr", args: [namehash(n), 60n] });
    const out = await pub.readContract({ address: UR, abi: urAbi, functionName: "resolve", args: [dns(n), call] }).then(([r, res]) => `${decodeFunctionResult({ abi: profileAbi, functionName: "addr", data: r })} via ${res}`).catch((e) => `FAILED ${e.shortMessage ?? e}`);
    console.log(n, out);
  }
  console.log("settler payment-preference", await resolveData("settler.veyra.eth", "payment-preference"));
  process.exit(0);
}

// attempt
const { registry } = JSON.parse(readFileSync(subFile, "utf8"));
const label = process.argv[3] ?? `v${Math.random().toString(36).slice(2, 8)}`;
const name = `${label}.veyra.eth`;
const hederaChainId = 296n;
const usdc = `0x${(429274n).toString(16).padStart(40, "0")}`;
const e7930 = (chainId, address) => {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const a = address.slice(2).toLowerCase();
  return `0x00010000${(ref.length / 2).toString(16).padStart(2, "0")}${ref}${(a.length / 2).toString(16).padStart(2, "0")}${a}`;
};
const pref = e7930(hederaChainId, usdc);
const expiry = BigInt(Math.floor(Date.now() / 1000) + 30 * 86400);
const coldReady = s(performance.now() - t0);

const out = { name, coldStartSeconds: coldReady, steps: [], ok: true };
try {
  const reg = await timed("register", () => tx("register", registry, regAbi, "register", [label, account.address, zeroAddress, zeroAddress, ALL_ROLES, expiry]));
  out.steps.push(reg);
  const tokenId = reg.result;
  out.steps.push(await timed("set resolver", () => tx("setResolver", registry, regAbi, "setResolver", [tokenId, rootState.resolver])));
  out.steps.push(await timed("ENSIP-31 record", () => tx("setData", rootState.resolver, resolverAbi, "setData", [dns(name), "payment-preference", pref])));
  out.steps.push(
    await timed("resolves via UR", async () => {
      let polls = 0;
      for (;;) {
        polls++;
        const v = await resolveData(name, "payment-preference");
        if (v && v.toLowerCase() === pref.toLowerCase()) return { polls };
        if (polls > 60) throw new Error("did not resolve in 60 polls");
        await new Promise((r) => setTimeout(r, 500));
      }
    }),
  );
} catch (e) {
  out.ok = false;
  out.error = String(e.message ?? e).split("\n")[0];
}
out.totalSeconds = s(performance.now() - t0);
out.gasEth = Number(gasWei) / 1e18;
out.retries = retries;
out.notes = notes;
out.steps = out.steps.map((x) => ({ label: x.label, seconds: x.seconds, gasUsed: x.gasUsed?.toString(), tx: x.hash, block: x.block?.toString(), polls: x.polls }));
console.log(JSON.stringify(out));
