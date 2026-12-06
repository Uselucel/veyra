// Guest names: subnames of veyra.eth minted ahead into a pool, so a visitor gets a name with nothing on
// chain during the visit. Each one has a Hedera account declared per ENSIP-28 and the ENSIP-31 preference
// for USDC on Hedera, both written at mint time. Minting a name on demand uses the same steps.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  encodeFunctionData,
  encodeAbiParameters,
  decodeFunctionResult,
  namehash,
  labelhash,
  nonceManager,
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { createAccountFor, makeClient, accountForEvm, isAssociated, entityToEvm, HEDERA_CHAIN_ID, MIRROR } from "@veyra/hedera";
import { dnsEncode } from "@veyra/ens";
import { env, names } from "./env";
import { q, pool } from "./db";
import { guestSet, guestBatch, poolFixture, type GuestGig } from "./demo-pool";
import { startRun, waitSettled } from "./runs";
import { settlerAddress, STATUS_KEY } from "./ens-status";

export type Step = { key: string; label: string; state: "on" | "done" | "fail"; detail?: string; at: string };
type Row = {
  name: string;
  label: string;
  status: "minting" | "ready" | "claimed" | "failed";
  minted_for: "pool" | "visitor";
  seed: string;
  hedera_account: string | null;
  evm: string | null;
  consent_expires: string | null;
  consent_sig: string | null;
  steps: Step[];
};

const net = env.HEDERA_NETWORK;
const hederaChainId = BigInt(HEDERA_CHAIN_ID[net]);
const ONE_YEAR = 365 * 24 * 3600;
const ROLE_RENEW = 1n << 16n;
const ROLE_SET_RESOLVER = 1n << 24n;
const OWNER_ROLES = ROLE_RENEW | ROLE_SET_RESOLVER | (ROLE_SET_RESOLVER << 128n);

// First names for the pool. None of them is a demo creator's name, so the picker never shows enzo or amaka.
const FIRST_NAMES = [
  "ada", "kofi", "zara", "femi", "lena", "yusuf", "nia", "chidi", "maya", "tunde", "imani", "bayo", "sade", "omar",
  "ife", "ngozi", "kwame", "lola", "emeka", "asha", "jide", "rami", "tola", "uche", "efe", "noor", "seun", "ama",
  "dele", "zuri", "obi", "kayo", "leo", "ines", "musa", "eni", "ola", "temi", "joy", "sam",
];

const REGISTRY = parseAbi([
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function getOwner(uint256 anyId) view returns (address)",
  "function getResolver(string label) view returns (address)",
]);
const RESOLVER = parseAbi([
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
  "function multicall(bytes[] calls) returns (bytes[])",
]);
const UR = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes result, address resolver)"]);
const PROFILE = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);

export const guestsReady = () => Boolean(env.MINTER_PRIVATE_KEY && env.GUEST_REGISTRY && env.GUEST_RESOLVER && env.TREASURY_ACCOUNT_ID && env.TREASURY_PRIVATE_KEY && pool);

// The same seed the dashboard uses for this name's avatar, so the card and the header show one character.
export const avatarSeed = (name: string) => createHash("sha256").update("lucel:" + name.toLowerCase()).digest("hex").slice(0, 32);

const pub = createPublicClient({ chain: sepolia, transport: http(env.SEPOLIA_RPC_URL, { timeout: 20_000, retryCount: 2 }), pollingInterval: 1_000 });
let minterAccount: ReturnType<typeof privateKeyToAccount> | null = null;
const minter = () => (minterAccount ??= privateKeyToAccount(env.MINTER_PRIVATE_KEY as Hex, { nonceManager }));
let payerClient: ReturnType<typeof makeClient> | null = null;
const payer = () => (payerClient ??= makeClient(net, env.TREASURY_ACCOUNT_ID!, env.TREASURY_PRIVATE_KEY!));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-4)}`;
const e7930 = (chainId: bigint, address: string) => {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const a = address.slice(2).toLowerCase();
  return `0x00010000${(ref.length / 2).toString(16).padStart(2, "0")}${ref}${(a.length / 2).toString(16).padStart(2, "0")}${a}` as Hex;
};
const usdcPreference = () => e7930(hederaChainId, entityToEvm(env.PAYOUT_TOKEN_ID));

// A label a visitor typed, made safe for a name: lower-case letters only, 2 to 16 of them.
export function cleanLabel(first: string): string | null {
  const l = first.trim().toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "").slice(0, 16);
  if (l.length < 2) return null;
  try {
    return normalize(l) === l ? l : null;
  } catch {
    return null;
  }
}

async function onChain(label: string) {
  const id = BigInt(labelhash(label));
  const owner = await pub.readContract({ address: env.GUEST_REGISTRY as Address, abi: REGISTRY, functionName: "getOwner", args: [id] }).catch(() => zeroAddress);
  const resolver = owner === zeroAddress ? zeroAddress : await pub.readContract({ address: env.GUEST_REGISTRY as Address, abi: REGISTRY, functionName: "getResolver", args: [label] }).catch(() => zeroAddress);
  return { owner, resolver };
}

// One write, simulated first, read back from its own receipt. Retried a few times on a node that lags.
async function send(what: string, address: Address, abi: typeof REGISTRY | typeof RESOLVER, functionName: string, args: readonly unknown[], done?: () => Promise<boolean>): Promise<Hex | null> {
  const account = minter();
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL, { timeout: 20_000 }) });
  let last = "";
  for (let attempt = 1; attempt <= 4; attempt++) {
    if (done && attempt > 1 && (await done())) return null;
    try {
      const { request } = await pub.simulateContract({ account, address, abi, functionName, args } as never);
      const hash = await wallet.writeContract(request as never);
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (r.status !== "success") throw new Error(`reverted (${hash})`);
      return hash;
    } catch (e) {
      const err = e as { cause?: { data?: { errorName?: string } }; shortMessage?: string; message?: string };
      last = err.cause?.data?.errorName ?? err.shortMessage ?? String(err.message ?? e).split("\n")[0]!;
      await sleep(3_000 * attempt);
    }
  }
  throw new Error(`${what} failed after 4 tries: ${last}`);
}

async function readPreference(name: string): Promise<Hex | null> {
  const call = encodeFunctionData({ abi: PROFILE, functionName: "data", args: [namehash(name), "payment-preference"] });
  try {
    const [result] = await pub.readContract({ address: sepolia.contracts.ensUniversalResolver.address as Address, abi: UR, functionName: "resolve", args: [dnsEncode(name), call] });
    const v = decodeFunctionResult({ abi: PROFILE, functionName: "data", data: result });
    return v && v !== "0x" ? v : null;
  } catch {
    return null;
  }
}

function writeFixtures(name: string, gigs: GuestGig[] = guestSet(name)) {
  if (!env.FIXTURES_DIR) return;
  mkdirSync(env.FIXTURES_DIR, { recursive: true });
  for (const g of gigs) {
    const file = join(env.FIXTURES_DIR, `${g.campaignId}.json`);
    if (!existsSync(file)) writeFileSync(file, JSON.stringify(poolFixture(g), null, 2) + "\n");
  }
}

async function saveSteps(name: string, steps: Step[]) {
  await q("update guest_names set steps = $2 where name = $1", [name, JSON.stringify(steps)]);
}

// Mints one row to ready: Hedera account, name with the guest resolver, records, then reads it back.
export async function mintOne(name: string): Promise<void> {
  const [row] = await q<Row>("update guest_names set status = 'minting', error = null, attempts = attempts + 1 where name = $1 returning *", [name]);
  if (!row) return;
  const steps: Step[] = [];
  const put = async (key: string, label: string, state: Step["state"], detail?: string) => {
    const s = { key, label, state, detail, at: new Date().toISOString() };
    const i = steps.findIndex((x) => x.key === key);
    if (i >= 0) steps[i] = s;
    else steps.push(s);
    await saveSteps(name, steps);
  };
  let current = "account";
  try {
    writeFixtures(name);

    let { hedera_account: account, evm } = row;
    let sig = row.consent_sig as Hex | null;
    let expires = row.consent_expires ? BigInt(row.consent_expires) : null;
    if (!account || !evm || !sig || !expires) {
      await put("account", "Hedera account", "on", "Making an account that takes USDC");
      // Each account costs the treasury about 1.1 HBAR on testnet. Keep enough for payouts and swaps.
      const hbar = await hbarOf(env.TREASURY_ACCOUNT_ID!);
      if (hbar !== null && hbar < env.GUEST_HBAR_FLOOR) throw new Error(`The treasury is down to ${hbar.toFixed(2)} HBAR, below the ${env.GUEST_HBAR_FLOOR} HBAR kept for payouts.`);
      const a = await createAccountFor(payer());
      expires = BigInt(Math.floor(Date.now() / 1000) + ONE_YEAR);
      sig = await privateKeyToAccount(a.key).signTypedData({
        domain: { name: "ENS Name Owned Accounts", version: "1", chainId: sepolia.id },
        types: { Consent: [{ name: "node", type: "bytes32" }, { name: "accountChainId", type: "uint256" }, { name: "account", type: "address" }, { name: "expiresAt", type: "uint256" }] },
        primaryType: "Consent",
        message: { node: namehash(name), accountChainId: hederaChainId, account: a.evm, expiresAt: expires },
      });
      account = a.accountId;
      evm = a.evm;
      await q("update guest_names set hedera_account = $2, evm = $3, consent_expires = $4, consent_sig = $5 where name = $1", [name, account, evm, expires.toString(), sig]);
    }
    await put("account", "Hedera account", "done", `${account}, takes USDC on arrival`);

    current = "name";
    await put("name", `Register ${name}`, "on", "On Sepolia");
    const resolver = getAddress(env.GUEST_RESOLVER!);
    const there = await onChain(row.label);
    let regTx: Hex | null = null;
    if (there.owner === zeroAddress) {
      const expiry = BigInt(Math.floor(Date.now() / 1000) + ONE_YEAR);
      regTx = await send("register", env.GUEST_REGISTRY as Address, REGISTRY, "register", [row.label, minter().address, zeroAddress, resolver, OWNER_ROLES, expiry], async () => (await onChain(row.label)).owner !== zeroAddress);
      if (regTx) await q("update guest_names set register_tx = $2 where name = $1", [name, regTx]);
    } else if (getAddress(there.resolver) !== resolver) {
      throw new Error(`${name} is already registered to someone else.`);
    }
    await put("name", `Register ${name}`, "done", regTx ? `Sepolia ${short(regTx)}` : "Already registered");
    await put("resolver", "Resolver set", "done", regTx ? "In the same transaction" : "Guest resolver");

    current = "preference";
    await put("preference", "Payout preference", "on", "USDC on Hedera, ENSIP-31");
    const dns = dnsEncode(name);
    const call = (functionName: string, args: readonly unknown[]) => encodeFunctionData({ abi: RESOLVER, functionName, args } as never);
    const calls: Hex[] = [
      call("setAddress", [dns, 60n, evm]),
      call("setData", [dns, `accounts[${hederaChainId}]`, encodeAbiParameters([{ type: "address" }], [evm as Address])]),
      call("setData", [dns, `accounts[${hederaChainId}][${evm.toLowerCase()}]`, encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expires, sig])]),
      call("setText", [dns, "description", "Guest on the Veyra demo. Paid in USDC on Hedera."]),
      call("setData", [dns, "payment-preference", usdcPreference()]),
    ];
    const settler = settlerAddress();
    if (settler) calls.push(call("grantSetterRoles", [call("setText", [dns, STATUS_KEY, ""]), settler]));
    const recTx = await send("records", resolver, RESOLVER, "multicall", [calls]);
    await q("update guest_names set records_tx = $2 where name = $1", [name, recTx]);
    await put("preference", "Payout preference", "done", `USDC on Hedera, Sepolia ${short(recTx!)}`);

    // Read it back the way the agent will, and wait for the mirror to know the account. The node asked
    // next may not have the block yet, so this retries against what was written rather than trusting one read.
    current = "resolves";
    await put("resolves", "Resolves through the Universal Resolver", "on");
    const want = usdcPreference().toLowerCase();
    for (let i = 0; ; i++) {
      const [pref, acct] = await Promise.all([readPreference(name), accountForEvm(net, evm).catch(() => null)]);
      if (pref?.toLowerCase() === want && acct === account && (await isAssociated(net, account, env.PAYOUT_TOKEN_ID).catch(() => false))) break;
      if (i >= 40) throw new Error("It did not read back in time.");
      await sleep(1_500);
    }
    await put("resolves", "Resolves through the Universal Resolver", "done", "Payable now");
    await q("update guest_names set status = 'ready', ready_at = now() where name = $1 and status = 'minting'", [name]);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
    await put(current, steps.find((s) => s.key === current)?.label ?? current, "fail", msg).catch(() => {});
    await q("update guest_names set status = 'failed', error = $2 where name = $1", [name, msg]);
  }
}

async function hbarOf(account: string): Promise<number | null> {
  try {
    const r = await fetch(`${MIRROR[net]}/api/v1/accounts/${account}`, { signal: AbortSignal.timeout(8_000) });
    const d = (await r.json()) as { balance?: { balance?: number } };
    return typeof d.balance?.balance === "number" ? d.balance.balance / 1e8 : null;
  } catch {
    return null;
  }
}

const readyCount = async () => Number((await q<{ n: string }>("select count(*)::text as n from guest_names where status = 'ready'"))[0]!.n);

// Labels nobody holds, in the database or on chain.
async function freshLabels(want: number, base?: string): Promise<string[]> {
  const out: string[] = [];
  const candidates = base ? [base, ...Array.from({ length: 98 }, (_, i) => `${base}${i + 2}`)] : [...FIRST_NAMES, ...FIRST_NAMES.flatMap((f) => [2, 3, 4].map((n) => `${f}${n}`))];
  for (const label of candidates) {
    if (out.length >= want) break;
    const name = `${label}.${names.root}`;
    if ((await q("select 1 from guest_names where name = $1", [name])).length) continue;
    if ((await onChain(label)).owner !== zeroAddress) continue;
    out.push(label);
  }
  return out;
}

async function addRow(label: string, mintedFor: "pool" | "visitor") {
  const name = `${label}.${names.root}`;
  await q("insert into guest_names (name, label, status, minted_for, seed) values ($1, $2, 'minting', $3, $4) on conflict (name) do nothing", [name, label, mintedFor, avatarSeed(name)]);
  return name;
}

// Refills the pool to `target` ready names. One at a time across processes (an advisory lock), a few in
// parallel inside. Failed and abandoned rows are finished first.
export async function topUp(target = env.GUEST_POOL, log: (s: string) => void = () => {}): Promise<{ ready: number; minted: string[]; failed: string[] }> {
  if (!guestsReady() || !pool) return { ready: 0, minted: [], failed: [] };
  const lock = await pool.connect();
  try {
    const [{ ok }] = (await lock.query<{ ok: boolean }>("select pg_try_advisory_lock(73010) as ok")).rows as [{ ok: boolean }];
    if (!ok) return { ready: await readyCount(), minted: [], failed: [] };
    const minted: string[] = [];
    const failed: string[] = [];
    for (let round = 0; round < 3; round++) {
      const ready = await readyCount();
      const need = target - ready;
      if (need <= 0) break;
      const resume = (await q<{ name: string }>(
        "select name from guest_names where attempts < 5 and (status = 'failed' or (status = 'minting' and created_at < now() - interval '20 minutes')) order by created_at limit $1",
        [need],
      )).map((r) => r.name);
      const fresh = await freshLabels(need - resume.length);
      const todo = [...resume, ...(await Promise.all(fresh.map((l) => addRow(l, "pool"))))];
      if (!todo.length) break;
      log(`minting ${todo.length}: ${todo.join(", ")}`);
      for (let i = 0; i < todo.length; i += 5) {
        await Promise.all(todo.slice(i, i + 5).map(mintOne));
      }
      for (const n of todo) {
        const [r] = await q<{ status: string; error: string | null }>("select status, error from guest_names where name = $1", [n]);
        if (r?.status === "ready") minted.push(n);
        else failed.push(`${n}: ${r?.error ?? r?.status}`);
      }
      // Each new name gets its set and its two settled gigs, one name at a time.
      if (todo.some((n) => minted.includes(n))) await sleep(45_000);
      for (const n of todo) if (minted.includes(n)) await seedGuest(n, (s) => log(`${n} ${s}`)).catch(() => {});
    }
    return { ready: await readyCount(), minted, failed };
  } finally {
    await lock.query("select pg_advisory_unlock(73010)").catch(() => {});
    lock.release();
  }
}

let topping: Promise<unknown> | null = null;
export function topUpSoon() {
  if (topping || !guestsReady()) return;
  topping = readyCount()
    .then((n) => (n < Math.ceil(env.GUEST_POOL * 0.6) ? topUp() : null))
    .catch(() => null)
    .finally(() => (topping = null));
}

export async function readyNames(limit = 24) {
  return q<{ name: string; label: string; seed: string }>("select name, label, seed from guest_names where status = 'ready' order by (label ~ '[0-9]'), ready_at, name limit $1", [limit]);
}

const insertGig = (g: GuestGig) =>
  q(
    `insert into gigs (id, campaign_id, creator_ens, brand, title, state, stage, verified_views, rate_minor, share_bps, closes, platform, post, sort)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict (id) do nothing`,
    [g.id, g.campaignId, g.creator, g.brand, g.title, g.state, g.stage, g.views, g.rateMinor, g.shareBps, g.closes, g.platform, g.post ? JSON.stringify(g.post) : null, g.sort],
  );

// Runs each of these gigs through the agent in turn, one at a time, so the settler's status writes on
// Sepolia never race. A gig already settled is skipped, so calling this twice settles nothing twice.
async function settleInTurn(gigs: GuestGig[], log: (s: string) => void) {
  for (const g of gigs) {
    const [row] = await q<{ state: string }>("select state from gigs where id = $1", [g.id]);
    if (!row || row.state === "completed") continue;
    try {
      // A name minted a moment ago can still read as unset on the node the agent asks; wait and ask again.
      let out = await waitSettled(await startRun(g.id));
      for (let i = 0; i < 3 && out.status === "refused" && out.code === "ENS_UNRESOLVED"; i++) {
        await sleep(20_000);
        out = await waitSettled(await startRun(g.id));
      }
      log(`${g.id}: ${out.status}`);
    } catch (e) {
      log(`${g.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

// Writes a name's full set and settles its two completed gigs for real. Safe to rerun.
export async function seedGuest(name: string, log: (s: string) => void = () => {}) {
  writeFixtures(name);
  const set = guestSet(name);
  for (const g of set) await insertGig(g);
  await settleInTurn(set.filter((g) => g.role === "completed"), log);
}

// Every ready name that does not have its set yet, one after another.
export async function seedReady(log: (s: string) => void = () => {}) {
  const rows = await q<{ name: string }>("select name from guest_names where status = 'ready' order by ready_at, name");
  for (const r of rows) await seedGuest(r.name, (s) => log(`${r.name} ${s}`));
}

// Brings a claimed name up to the full set, whatever it already has: names claimed before the full set
// existed get the missing gigs, and a guest who has settled everything gets a fresh batch with their history
// kept. Gigs are written before this returns; settling the review and completed ones runs behind it, one
// name at a time, so a reload every few seconds starts nothing twice.
const ensuring = new Set<string>();
export async function ensureGuest(name: string): Promise<void> {
  if (!pool || ensuring.has(name)) return;
  const [row] = await q<{ status: string }>("select status from guest_names where name = $1", [name]);
  if (row?.status !== "claimed") return;
  ensuring.add(name);
  try {
    // Gigs paid before guest gigs moved to Completed on their own.
    await q(
      "update gigs g set state = 'completed', stage = null, run_id = p.run_id from payouts p where g.creator_ens = $1 and g.state <> 'completed' and p.campaign_id = g.campaign_id and p.status in ('paid','queued')",
      [name],
    );
    const set = guestSet(name);
    writeFixtures(name, set);
    for (const g of set) await insertGig(g);
    let run = [...set.filter((g) => g.role === "pending"), ...set.filter((g) => g.role === "completed")];
    const [left] = await q<{ n: number }>("select count(*)::int as n from gigs where creator_ens = $1 and state in ('active','open')", [name]);
    if (!left?.n) {
      const label = name.split(".")[0]!;
      const [have] = await q<{ n: number }>("select count(*)::int as n from gigs where creator_ens = $1 and id like $2", [name, `gig_g_${label}_b%_a`]);
      const batch = guestBatch(name, (have?.n ?? 0) + 1);
      writeFixtures(name, batch);
      for (const g of batch) await insertGig(g);
      run = batch.filter((g) => g.role === "pending");
    }
    const todo: GuestGig[] = [];
    for (const g of run) {
      const [s] = await q<{ state: string }>("select state from gigs where id = $1", [g.id]);
      if (s && s.state !== "completed") todo.push(g);
    }
    if (!todo.length) { ensuring.delete(name); return; }
    void settleInTurn(todo, () => {}).finally(() => ensuring.delete(name));
  } catch (e) {
    ensuring.delete(name);
    throw e;
  }
}

// Takes a ready name for one visitor and gives it its gigs. Null if someone else took it first. The gigs are
// written before this returns; the over-ceiling one is settled now so its review window is open while they
// look, and the completed pair is settled here too if minting did not get to it.
export async function claim(name: string): Promise<{ name: string; label: string; seed: string } | null> {
  const [row] = await q<{ name: string; label: string; seed: string }>("update guest_names set status = 'claimed', claimed_at = now() where name = $1 and status = 'ready' returning name, label, seed", [name]);
  if (!row) return null;
  await seedClaimed(row);
  return row;
}

// A signed-in wallet takes a ready pool name: the name's addr records (ENSIP-9 coin 60 and the ENSIP-11 coin
// type for Sepolia) are set to the wallet in one transaction. Nothing is minted. If the write fails the name
// goes back to the pool and the wallet stays on its address.
const SEPOLIA_COIN = 0x80000000n | 11155111n;
export async function claimForWallet(first: string, address: Address): Promise<{ name: string; label: string; tx: Hex }> {
  if (!guestsReady()) throw new Error("Names are not set up on this server.");
  const label = cleanLabel(first);
  if (!label) throw new Error("Type a first name, letters only.");
  const pick = (await findReady(label)) ?? (await readyNames(1))[0]?.name;
  if (!pick) throw new Error("No names are ready right now. Try again in a few minutes.");
  const [row] = await q<{ name: string; label: string; seed: string }>("update guest_names set status = 'claimed', claimed_at = now(), wallet = $2 where name = $1 and status = 'ready' returning name, label, seed", [pick, address]);
  if (!row) throw new Error("Someone just took that name. Try again.");
  try {
    const dns = dnsEncode(row.name);
    const call = (functionName: string, args: readonly unknown[]) => encodeFunctionData({ abi: RESOLVER, functionName, args } as never);
    const account = minter();
    const wallet = createWalletClient({ account, chain: sepolia, transport: http(env.SEPOLIA_RPC_URL, { timeout: 20_000 }) });
    const { request } = await pub.simulateContract({ account, address: env.GUEST_RESOLVER as Address, abi: RESOLVER, functionName: "multicall", args: [[call("setAddress", [dns, 60n, address]), call("setAddress", [dns, SEPOLIA_COIN, address])]] } as never);
    const tx = await wallet.writeContract(request as never);
    const r = await pub.waitForTransactionReceipt({ hash: tx, timeout: 75_000 });
    if (r.status !== "success") throw new Error("The record write was reverted on chain.");
    await seedClaimed(row).catch(() => null);
    return { name: row.name, label: row.label, tx };
  } catch (e) {
    await q("update guest_names set status = 'ready', claimed_at = null, wallet = null where name = $1", [row.name]).catch(() => null);
    const err = e as { shortMessage?: string; message?: string };
    throw new Error(`The name could not be pointed at your wallet: ${err.shortMessage ?? String(err.message ?? e).split("\n")[0]}`, { cause: e });
  }
}

export async function nameForWallet(address: string): Promise<{ name: string; label: string } | null> {
  const [row] = await q<{ name: string; label: string }>("select name, label from guest_names where wallet = $1 and status = 'claimed'", [address]);
  return row ?? null;
}

async function seedClaimed(row: { name: string }) {
  writeFixtures(row.name);
  const set = guestSet(row.name);
  for (const g of set) await insertGig(g);
  ensuring.add(row.name);
  void settleInTurn([...set.filter((g) => g.role === "pending"), ...set.filter((g) => g.role === "completed")], () => {}).finally(() => ensuring.delete(row.name));
  topUpSoon();
}

export async function findReady(label: string) {
  const [row] = await q<{ name: string }>("select name from guest_names where label = $1 and status = 'ready'", [label]);
  return row?.name ?? null;
}

// A visitor's own name, minted while they watch. The label they typed, or the first free one after it.
export async function mintForVisitor(label: string): Promise<string | null> {
  const [free] = await freshLabels(1, label);
  if (!free) return null;
  const name = await addRow(free, "visitor");
  void mintOne(name);
  return name;
}

export async function mintStatus(name: string) {
  const [row] = await q<{ name: string; status: string; seed: string; steps: Step[]; error: string | null }>("select name, status, seed, steps, error from guest_names where name = $1", [name]);
  return row ?? null;
}
