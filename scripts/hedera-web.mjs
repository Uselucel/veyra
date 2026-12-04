import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// The cPanel host blocks outbound 50211/50212, so server bundles talk to the
// consensus nodes through the gRPC-web proxies on 443 instead.
export function hederaWeb(fromDir) {
  const require = createRequire(join(fromDir, "package.json"));
  const browser = join(dirname(require.resolve("@hiero-ledger/sdk/package.json")), "lib/browser.cjs");
  return {
    name: "hedera-web",
    setup(b) {
      b.onResolve({ filter: /^@hiero-ledger\/sdk$/ }, () => ({ path: browser }));
    },
  };
}
