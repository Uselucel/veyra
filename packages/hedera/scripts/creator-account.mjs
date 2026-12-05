// Creates the Hedera testnet account behind a demo creator's payout key (keys.json `creator:<label>`),
// funded by FUNDER_ACCOUNT_ID with the FUNDER role's key, and associates it with the payout token.
// Safe to rerun: it skips the create when the account exists.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TokenAssociateTransaction } from "@hiero-ledger/sdk";

const label = process.argv[2];
const funder = process.env.FUNDER_ACCOUNT_ID;
const funderRole = process.env.FUNDER_ROLE ?? "agent";
const token = process.env.PAYOUT_TOKEN_ID ?? "0.0.429274";
const hbar = Number(process.env.FUND_HBAR ?? "1.5");
// AUTO_ASSOC=1: unlimited automatic associations, so tokens associate on arrival and no associate transaction is needed.
const autoAssoc = process.env.AUTO_ASSOC === "1";
if (!label || !funder) throw new Error("usage: FUNDER_ACCOUNT_ID=0.0.x node creator-account.mjs <label>");

const file = join(process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys"), "keys.json");
const keys = JSON.parse(readFileSync(file, "utf8"));
const raw = keys[`creator:${label}`];
if (!raw) throw new Error(`no creator:${label} key; run scripts/ens-creator.mjs ${label} first`);
const key = PrivateKey.fromStringECDSA(raw.replace(/^0x/, ""));
const slot = `creatorAccount:${label}`;

if (!keys[slot]) {
  const client = Client.forTestnet().setOperator(funder, PrivateKey.fromStringECDSA(keys[funderRole].replace(/^0x/, "")));
  const create = new AccountCreateTransaction().setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(hbar));
  if (autoAssoc) create.setMaxAutomaticTokenAssociations(-1);
  const tx = await create.execute(client);
  keys[slot] = (await tx.getReceipt(client)).accountId.toString();
  writeFileSync(file, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
  client.close();
  console.log(`created ${keys[slot]} with ${hbar} HBAR from ${funder}`);
} else {
  console.log(`account exists: ${keys[slot]}`);
}

if (autoAssoc) {
  console.log("automatic associations: unlimited");
  process.exit(0);
}
const own = Client.forTestnet().setOperator(keys[slot], key);
try {
  const assoc = await new TokenAssociateTransaction().setAccountId(keys[slot]).setTokenIds([token]).freezeWith(own).sign(key);
  console.log(`associated ${token}: ${(await (await assoc.execute(own)).getReceipt(own)).status}`);
} catch (e) {
  console.log(`associate ${token}: ${e.status?.toString() ?? e.message}`);
}
own.close();
