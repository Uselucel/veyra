import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { privateKeyToAccount } from "viem/accounts";
import { gate, startSession, readSession, walletMessage, checkWallet } from "../src/session";

const app = new Hono();
app.use("*", gate);
app.get("/agent/whoami", (c) => c.json(readSession(c)));
app.all("*", (c) => c.text("in"));

// Sessions are started by routes outside this test app (a guest claiming a name), so a bare app mints one here.
const minter = new Hono().get("/", (c) => { startSession(c, { kind: "guest", label: "kofi.veyra.eth", name: "Kofi" }); return c.text("ok"); });
const cookieOf = async () => (await minter.request("/")).headers.get("set-cookie")!.split(";")[0]!;

describe("the gate", () => {
  it("sends every screen, nested path and unknown route to the sign-in without a session", async () => {
    for (const p of ["/payouts", "/wallets", "/agent", "/rules", "/payouts/x", "/agent/", "/something-new"]) {
      const r = await app.request(p);
      expect([p, r.status, r.headers.get("location")]).toEqual([p, 302, "/"]);
    }
  });
  it("refuses data routes without a session", async () => {
    for (const p of ["/agent/state", "/agent/wallet?ens=a.eth", "/agent/runs/1", "/agent/new-route"]) {
      expect((await app.request(p)).status).toBe(401);
    }
  });
  it("leaves the sign-in, whitepaper, files and the guest and session routes open", async () => {
    for (const p of ["/", "/whitepaper", "/assets/app.js", "/favicon.ico", "/agent/health", "/agent/session", "/agent/guest/pool", "/agent/guest/claim", "/agent/guest/mint/kofi.veyra.eth"]) {
      expect([p, (await app.request(p)).status]).toEqual([p, 200]);
    }
  });
  it("lets a signed-in visitor through as the name they took", async () => {
    const cookie = await cookieOf();
    expect((await app.request("/payouts", { headers: { cookie } })).status).toBe(200);
    expect(await (await app.request("/agent/whoami", { headers: { cookie } })).json()).toEqual({ kind: "guest", label: "kofi.veyra.eth", name: "Kofi" });
  });
  it("ignores a cookie that was changed", async () => {
    const cookie = await cookieOf();
    const [k, v = ""] = cookie.split("=");
    const [body, mac] = v.split(".");
    const forged = Buffer.from(JSON.stringify({ kind: "guest", label: "enzo.eth", name: "Enzo", exp: Date.now() + 1e9 })).toString("base64url");
    expect((await app.request("/payouts", { headers: { cookie: `${k}=${forged}.${mac}` } })).status).toBe(302);
    expect(body).not.toBe(forged);
  });
});

describe("wallet sign-in", () => {
  const acct = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
  it("accepts the server's own message signed by that wallet, and nothing else", async () => {
    const message = walletMessage(acct.address);
    const signature = await acct.signMessage({ message });
    expect(await checkWallet(acct.address, message, signature)).toBe(acct.address);
    expect(await checkWallet(acct.address, message.replace("Veyra", "Veyrа"), signature)).toBeNull();
    expect(await checkWallet("0x0000000000000000000000000000000000000001", message, signature)).toBeNull();
    const old = walletMessage(acct.address, Date.now() - 10 * 60_000);
    expect(await checkWallet(acct.address, old, await acct.signMessage({ message: old }))).toBeNull();
  });
});
