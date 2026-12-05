// A command run by hand on the host (the seeder) reads the app's own settings from cPanel's Node selector
// file, so it uses the same keys as the running server without copying them anywhere.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const file = join(homedir(), ".cl.selector", "node-selector.json");
if (existsSync(file)) {
  try {
    const vars = (JSON.parse(readFileSync(file, "utf8")) as Record<string, { env_vars?: Record<string, string> }>)["veyra-app"]?.env_vars ?? {};
    for (const [k, v] of Object.entries(vars)) if (process.env[k] === undefined) process.env[k] = String(v);
  } catch {
    // Not on the host, or the file is unreadable: use the environment as given.
  }
}
