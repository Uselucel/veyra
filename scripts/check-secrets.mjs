import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const PATTERNS = [
  ["hex private key", /\b0x[0-9a-fA-F]{64}\b/],
  ["DER private key", /302e020100300506032b65700422/i],
  ["PEM private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["API key", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["mnemonic assignment", /\b(MNEMONIC|SEED_PHRASE)\s*[=:]\s*["']?\w+( \w+){11,}/],
  ["key assignment", /\b[A-Z_]*(PRIVATE_KEY|SECRET|API_KEY)\s*=\s*["']?[A-Za-z0-9+/_=-]{24,}/],
];

// A tx hash is also 32 bytes of hex; lines that say so are allowed.
const ALLOW = /tx[_ ]?hash|transactionHash|blockHash|keccak|topic0/i;

const args = process.argv.slice(2);
let sources;
if (args[0] === "--diff") {
  const range = args[1] ?? "--cached";
  const diff = execFileSync("git", ["diff", "-U0", range], { encoding: "utf8" });
  sources = [["diff", diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n")]];
} else {
  const files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean)
    .filter((f) => f !== "scripts/check-secrets.mjs" && !/\.(woff2?|png|jpe?g|svg|ico|lock)$|pnpm-lock\.yaml$/.test(f));
  sources = files.map((f) => [f, readFileSync(f, "utf8")]);
}

const hits = [];
for (const [name, text] of sources) {
  text.split("\n").forEach((line, i) => {
    if (ALLOW.test(line)) return;
    for (const [label, re] of PATTERNS) if (re.test(line)) hits.push(`${name}:${i + 1} ${label}`);
  });
}
if (hits.length) {
  console.error("Key-shaped strings found:\n" + hits.join("\n"));
  process.exit(1);
}
console.log(`secrets: clean (${sources.length} ${args[0] === "--diff" ? "diff" : "files"})`);
