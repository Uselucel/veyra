import pg from "pg";
import { env } from "./env";

export const pool = env.DATABASE_URL ? new pg.Pool({ connectionString: env.DATABASE_URL, max: 5 }) : null;

export async function q<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  if (!pool) throw new Error("DATABASE_URL is not set");
  const r = await pool.query<T>(text, values);
  return r.rows;
}

export async function dbOk(): Promise<boolean> {
  if (!pool) return false;
  try {
    await pool.query("select 1");
    return true;
  } catch {
    return false;
  }
}
