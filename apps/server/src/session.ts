// Sessions: a signed cookie that names who is signed in. The server sets it only when a guest takes a name or a
// wallet signs the sign-in message, and every app route and every API route that returns someone's data reads it.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { verifyMessage, getAddress } from "viem";
import { env } from "./env";

export type Who = { kind: "guest"; label: string; name: string } | { kind: "wallet"; label: string; name: string; address: string };

const COOKIE = "veyra_s";
const DAYS = 7;
// A secret of its own if set; otherwise one derived from a key the server already holds, never stored anywhere.
const secret = process.env.SESSION_SECRET
  ?? (env.AGENT_PRIVATE_KEY ? createHash("sha256").update(`veyra-session:${env.AGENT_PRIVATE_KEY}`).digest("hex") : randomBytes(32).toString("hex"));
const sign = (s: string) => createHmac("sha256", secret).update(s).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function readSession(c: Context): Who | null {
  const raw = getCookie(c, COOKIE);
  if (!raw) return null;
  const [body, mac] = raw.split(".");
  if (!body || !mac || !same(sign(body), mac)) return null;
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Who & { exp: number };
    if (typeof v.exp !== "number" || v.exp < Date.now()) return null;
    if (v.kind === "guest" && typeof v.label === "string" && typeof v.name === "string") return { kind: "guest", label: v.label, name: v.name };
    if (v.kind === "wallet" && typeof v.address === "string" && typeof v.label === "string") return { kind: "wallet", label: v.label, name: v.name, address: v.address };
  } catch { /* a bad cookie is no session */ }
  return null;
}

export function startSession(c: Context, who: Who) {
  const body = Buffer.from(JSON.stringify({ ...who, exp: Date.now() + DAYS * 86_400_000 })).toString("base64url");
  setCookie(c, COOKIE, `${body}.${sign(body)}`, {
    path: "/", httpOnly: true, sameSite: "Lax", secure: env.NODE_ENV === "production", maxAge: DAYS * 86_400,
  });
}

export function endSession(c: Context) {
  deleteCookie(c, COOKIE, { path: "/", secure: env.NODE_ENV === "production" });
}

// Wallet sign-in: the server writes the message, the wallet signs it, the server checks the signature and that the
// message is one it wrote for that address in the last five minutes. No nonce is stored.
const FRESH_MS = 5 * 60_000;
export function walletMessage(address: string, at = Date.now()): string {
  const a = getAddress(address);
  const nonce = `${at}.${sign(`nonce:${a}:${at}`).slice(0, 22)}`;
  return `Sign in to Veyra\n\nThis only proves you hold this wallet. It costs nothing and moves nothing.\n\nAddress: ${a}\nNonce: ${nonce}`;
}
export async function checkWallet(address: string, message: string, signature: string): Promise<string | null> {
  let a: `0x${string}`;
  try { a = getAddress(address); } catch { return null; }
  const at = Number(/Nonce: (\d+)\./.exec(message)?.[1]);
  if (!Number.isFinite(at) || Date.now() - at > FRESH_MS || at > Date.now() + 60_000) return null;
  if (message !== walletMessage(a, at)) return null;
  if (!/^0x[0-9a-fA-F]+$/.test(signature)) return null;
  const ok = await verifyMessage({ address: a, message, signature: signature as `0x${string}` }).catch(() => false);
  return ok ? a : null;
}

// The one gate. Everything is behind it except the sign-in page, the whitepaper, static files, and the API routes a
// visitor needs before they have a session. A route added later is gated unless it is added to this list.
const OPEN_PAGES = new Set(["/", "/whitepaper", "/favicon.ico", "/manifest.webmanifest", "/robots.txt"]);
const OPEN_PREFIXES = ["/assets/", "/schema/", "/.well-known/"];
const OPEN_API = /^\/agent\/(health|session(\/[a-z]+)?|guest\/(pool|start|claim|mint(\/[a-z0-9.-]+)?)|avatar\/[^/]+|mark\/[^/]+)$/;
export const gate: MiddlewareHandler = async (c, next) => {
  const path = c.req.path.replace(/\/+$/, "") || "/";
  if (OPEN_PAGES.has(path) || OPEN_PREFIXES.some((p) => path.startsWith(p)) || OPEN_API.test(path)) return next();
  if (readSession(c)) return next();
  if (path.startsWith("/agent/")) return c.json({ error: "Sign in first.", code: "NO_SESSION" }, 401);
  c.header("Cache-Control", "no-store");
  return c.redirect("/", 302);
};
