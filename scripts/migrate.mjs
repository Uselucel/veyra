// Applies migrations/*.sql in order, records each with its sha256, refuses an edited one.
// Usage: DATABASE_URL=... node scripts/migrate.mjs [dir]
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const dir = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query(`create table if not exists schema_migrations (name text primary key, sha256 text not null, applied_at timestamptz not null default now())`);
const done = new Map((await client.query("select name, sha256 from schema_migrations")).rows.map((r) => [r.name, r.sha256]));
for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  const sql = readFileSync(join(dir, f), "utf8");
  const sha = createHash("sha256").update(sql).digest("hex");
  if (done.has(f)) {
    if (done.get(f) !== sha) throw new Error(`${f} changed after it was applied. Add a new migration instead.`);
    continue;
  }
  await client.query("begin");
  try {
    await client.query(sql);
    await client.query("insert into schema_migrations (name, sha256) values ($1, $2)", [f, sha]);
    await client.query("commit");
    console.log(`applied ${f}`);
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
}
await client.end();
console.log("migrations up to date");
