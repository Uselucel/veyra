import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// PRD A17: every address comes from ENS or env at runtime, never from source.
const files = execFileSync("git", ["ls-files", "packages/*/src/**", "apps/**"], { encoding: "utf8" })
  .split("\n").filter((f) => /\.(ts|js|mjs|html)$/.test(f));
const hits = [];
for (const f of files) {
  readFileSync(f, "utf8").split("\n").forEach((line, i) => {
    if (/\b0x[0-9a-fA-F]{40}\b/.test(line)) hits.push(`${f}:${i + 1}`);
  });
}
if (hits.length) {
  console.error("Hard-coded addresses:\n" + hits.join("\n"));
  process.exit(1);
}
console.log(`addresses: clean (${files.length} files)`);
