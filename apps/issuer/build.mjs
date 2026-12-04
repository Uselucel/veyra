import { build } from "esbuild";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { hederaWeb } from "../../scripts/hedera-web.mjs";

const root = new URL("../..", import.meta.url).pathname;
const out = join(root, "dist-issuer");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [join(root, "apps/issuer/src/main.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  outfile: join(out, "app.cjs"),
  plugins: [hederaWeb(join(root, "apps/issuer"))],
  legalComments: "none",
  logLevel: "warning",
});
const rev = (() => { try { return execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim(); } catch { return "dev"; } })();
writeFileSync(join(out, "REVISION"), rev + "\n");
writeFileSync(join(out, "package.json"), JSON.stringify({ name: "veyra-issuer", private: true, main: "app.cjs" }, null, 2) + "\n");
console.log(`dist-issuer ready (${rev})`);
