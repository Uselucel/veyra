import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { execSync } from "node:child_process";
import { hederaWeb } from "../../scripts/hedera-web.mjs";

const require = createRequire(import.meta.url);
const root = new URL("../..", import.meta.url).pathname;
const out = join(root, "dist");
const plugins = [hederaWeb(join(root, "packages/hedera"))];

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "public/assets/fonts"), { recursive: true });

await build({
  entryPoints: [join(root, "apps/server/src/main.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  outfile: join(out, "app.cjs"),
  // pg probes for an optional native binding it never needs here.
  external: ["pg-native"],
  plugins,
  legalComments: "none",
  logLevel: "warning",
});

await build({
  entryPoints: [join(root, "apps/server/src/seed-runs.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile: join(out, "seed-runs.mjs"),
  external: ["pg-native"],
  plugins,
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  legalComments: "none",
  logLevel: "warning",
});

await build({
  entryPoints: [join(root, "apps/server/src/seed-pool.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile: join(out, "seed-pool.mjs"),
  external: ["pg-native"],
  plugins,
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  legalComments: "none",
  logLevel: "warning",
});

const web = join(root, "apps/web");
// Lucel's dashboard uses lucide-react; this page has no React, so the same icons are inlined from lucide-static at the same version.
const lucideDir = join(dirname(require.resolve("lucide-static/package.json")), "icons");
const lucide = (name, cls) => readFileSync(join(lucideDir, `${name}.svg`), "utf8")
  .replace(/<!--.*?-->\s*/s, "")
  .replace(/class="lucide [^"]*"/, `class="lucide${cls ? " " + cls : ""}" aria-hidden="true"`)
  .replace(/\s*\n\s*/g, " ")
  .trim();
// Screens drawn in app.js use the same icons through a sprite: <!-- lucide-sprite a b c --> becomes symbols #l-a, #l-b, #l-c.
const symbol = (name) => {
  const svg = readFileSync(join(lucideDir, `${name}.svg`), "utf8").replace(/<!--.*?-->\s*/s, "");
  const inner = svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>")).replace(/\s*\n\s*/g, " ").trim();
  return `<symbol id="l-${name}" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</g></symbol>`;
};
const sprite = (names) => `<svg width="0" height="0" class="sr" aria-hidden="true">${names.trim().split(/\s+/).map(symbol).join("")}</svg>`;
const pages = ["index.html", "whitepaper.html"];
for (const name of pages) {
  const html = readFileSync(join(web, name), "utf8")
    .replace(/<!-- lucide-sprite ([a-z0-9 -]+) -->/, (_m, names) => sprite(names))
    .replace(/<i data-lucide="([a-z0-9-]+)"(?: class="([^"]+)")?><\/i>/g, (_m, n, cls) => lucide(n, cls));
  writeFileSync(join(out, "public", name), html);
}
cpSync(join(web, "assets"), join(out, "public/assets"), { recursive: true });
cpSync(join(web, "brand"), join(out, "public/assets/brand"), { recursive: true });

const fonts = {
  "@fontsource-variable/archivo": ["archivo-latin-wdth-normal.woff2"],
  "@fontsource/hanken-grotesk": [400, 500, 600, 700].map((w) => `hanken-grotesk-latin-${w}-normal.woff2`),
  "@fontsource-variable/space-grotesk": ["space-grotesk-latin-wght-normal.woff2"],
  "@fontsource/ibm-plex-mono": [400, 500, 600].map((w) => `ibm-plex-mono-latin-${w}-normal.woff2`),
};
for (const [pkg, files] of Object.entries(fonts)) {
  const dir = join(dirname(require.resolve(`${pkg}/package.json`)), "files");
  for (const f of files) cpSync(join(dir, f), join(out, "public/assets/fonts", f));
}

cpSync(join(root, "migrations"), join(out, "migrations"), { recursive: true });
cpSync(join(root, "scripts/migrate.mjs"), join(out, "migrate.mjs"));

const rev = (() => { try { return execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim(); } catch { return "dev"; } })();
writeFileSync(join(out, "REVISION"), rev + "\n");
// Stamp the revision on asset links so the CDN never serves last deploy's script or styles.
for (const name of pages) {
  const page = readFileSync(join(out, "public", name), "utf8").replace(/(\/assets\/[\w.-]+\.(?:css|js))"/g, `$1?v=${rev}"`);
  writeFileSync(join(out, "public", name), page);
}
writeFileSync(join(out, "package.json"), JSON.stringify({ name: "veyra-app", private: true, main: "app.cjs", dependencies: { pg: "^8.23.1" } }, null, 2) + "\n");
console.log(`dist ready (${rev}): ${readdirSync(out).join(", ")}`);
