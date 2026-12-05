// A16: no keys committed, and no model vendor named anywhere in the repo (PRD 4, A16).
// Vendor names are checked by salted hash so this file names none itself: every word in every tracked
// file, file path and commit message is hashed and compared. Add a word by hashing "veyra-a16:<word>".
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const VENDOR_HASHES = new Set([
  "bb131cd7c41e3d28368d", "1e45d684428f83b7dd2c", "d75075fd74e3ca7a6f66", "7e4e3e66ce651aa3150a", "e57610766ce583caea91",
  "1c2d06f696ebdea35853", "f95fca8b338c75788fc2", "87fa4983714ba5865fca", "fad5f43935a5dcfd6861", "d23da57de97a8216ef1c",
  "db4f05ed7e557bfc4c56", "c3ebe08e6746f04a4f4b", "deaa3eae0512d3d0e8ec", "0c27857d56cea1577725",
]);
const hashWord = (w) => createHash("sha256").update(`veyra-a16:${w}`).digest("hex").slice(0, 20);
// Words, including the parts of camelCase, snake_case, kebab-case and dotted names.
const words = (line) => {
  const out = new Set();
  for (const raw of line.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []) {
    out.add(raw.toLowerCase());
    for (const part of raw.split(/(?<=[a-z0-9])(?=[A-Z])/)) out.add(part.toLowerCase());
    const letters = raw.toLowerCase().match(/[a-z]+/g) ?? [];
    for (const l of letters) out.add(l);
  }
  return out;
};
const vendorIn = (line) => [...words(line)].some((w) => VENDOR_HASHES.has(hashWord(w)));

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
  const files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
  const binary = /\.(woff2?|png|jpe?g|ico|gif|webp|pdf)$/;
  sources = files.filter((f) => !binary.test(f)).map((f) => [f, readFileSync(f, "utf8")]);
  sources.push(["(file paths)", files.join("\n")]);
  sources.push(["(commit messages)", execFileSync("git", ["log", "--all", "--format=%H %B"], { encoding: "utf8" })]);
}

const hits = [];
// Keys are looked for in source; the lockfile's integrity hashes are key-shaped by nature.
const keyScanned = (name) => name !== "scripts/check-secrets.mjs" && !/pnpm-lock\.yaml$|\.svg$|^\(/.test(name);
for (const [name, text] of sources) {
  text.split("\n").forEach((line, i) => {
    if (vendorIn(line)) hits.push(`${name}:${i + 1} names a model vendor`);
    if (!keyScanned(name) || ALLOW.test(line)) return;
    for (const [label, re] of PATTERNS) if (re.test(line)) hits.push(`${name}:${i + 1} ${label}`);
  });
}
if (hits.length) {
  console.error("A16 failed:\n" + hits.join("\n"));
  process.exit(1);
}
console.log(`A16: clean, no keys and no vendor names (${sources.length} ${args[0] === "--diff" ? "diff" : "sources"})`);
