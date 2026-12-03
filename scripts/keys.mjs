import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";

const dir = process.env.VEYRA_KEYS_DIR ?? join(homedir(), ".veyra-keys");
const file = join(dir, "keys.json");
const ROLES = {
  agent: "Hedera: pays x402 reads and operates the settler contract",
  treasury: "Hedera: holds the payout float",
  owner: "Sepolia and Unichain Sepolia: owns veyra.eth, deploys, signs ENSIP-28 consent",
  verifier: "Lucel side: signs verified results",
};

mkdirSync(dir, { recursive: true, mode: 0o700 });
const keys = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
for (const role of Object.keys(ROLES)) keys[role] ??= generatePrivateKey();
writeFileSync(file, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });

console.log(`keys in ${file}\n`);
for (const [role, what] of Object.entries(ROLES)) console.log(`${role.padEnd(9)} ${privateKeyToAddress(keys[role])}  ${what}`);
