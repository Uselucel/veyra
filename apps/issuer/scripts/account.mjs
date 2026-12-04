// Creates the issuer's own Hedera testnet account (Lucel's side of the x402 read), funded from the
// treasury, and associates it with the payout token so it can be paid. Safe to rerun: it stops if the
// account already exists in ~/.veyra-keys/keys.json.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TokenAssociateTransaction } from "@hiero-ledger/sdk";
import { generatePrivateKey } from "viem/accounts";

const file = join(process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys"), "keys.json");
const keys = JSON.parse(readFileSync(file, "utf8"));
const treasury = process.env.TREASURY_ACCOUNT_ID;
const token = process.env.PAYOUT_TOKEN_ID ?? "0.0.429274";
const hbar = Number(process.env.FUND_HBAR ?? "1.5");
if (!treasury) throw new Error("Set TREASURY_ACCOUNT_ID.");
if (keys.lucelAccount) {
  console.log(`issuer account already exists: ${keys.lucelAccount}`);
  process.exit(0);
}

keys.lucel ??= generatePrivateKey();
writeFileSync(file, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
const key = PrivateKey.fromStringECDSA(keys.lucel.slice(2));

const client = Client.forTestnet().setOperator(treasury, PrivateKey.fromStringECDSA(keys.treasury.slice(2)));
const created = await new AccountCreateTransaction()
  .setECDSAKeyWithAlias(key)
  .setInitialBalance(new Hbar(hbar))
  .execute(client);
const accountId = (await created.getReceipt(client)).accountId.toString();
keys.lucelAccount = accountId;
writeFileSync(file, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
console.log(`created ${accountId} with ${hbar} HBAR`);

const own = Client.forTestnet().setOperator(accountId, key);
const assoc = await new TokenAssociateTransaction().setAccountId(accountId).setTokenIds([token]).freezeWith(own).sign(key);
const r = await (await assoc.execute(own)).getReceipt(own);
console.log(`associated ${token}: ${r.status}`);
client.close();
own.close();
