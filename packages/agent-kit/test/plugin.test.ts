import { describe, expect, it } from "vitest";
import { veyraSettlePlugin, settle, VEYRA_SETTLE_TOOL } from "../src/index";

// A fake Veyra: the run is "running" once, then paid by swap.
function fakeVeyra() {
  const calls: string[] = [];
  let polls = 0;
  const f = (async (url: string, init?: RequestInit) => {
    const path = url.replace("https://v.test", "");
    calls.push(`${init?.method ?? "GET"} ${path}`);
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (path === "/agent/runs") return ok({ id: "run_1" });
    if (path === "/agent/runs/run_1") return ok({ run: { id: "run_1", status: polls++ ? "paid" : "running", route: "saucerswap", amount_minor: "330750", error_code: null, error_message: null, decided_by: "reasoning" }, decisions: [] });
    if (path === "/agent/runs/run_1/payout")
      return ok({ status: "paid", route: "saucerswap", creator_ens: "dayo.eth", recipient: "0.0.11747230", amount_minor: "330750", transfer_tx: "0.0.1@2", swap_tx: "0.0.1@1", out_token_id: "0.0.11720127", out_amount_minor: "327096", receipt_topic: "0.0.11718541", receipt_seq: "14" });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

describe("veyra-settle plugin", () => {
  it("has the Hedera Agent Kit plugin and tool shape", () => {
    const p = veyraSettlePlugin();
    expect(p.name).toBe("veyra-settle");
    const [tool] = p.tools({});
    expect(tool!.method).toBe(VEYRA_SETTLE_TOOL);
    expect(typeof tool!.execute).toBe("function");
    expect(tool!.parameters.safeParse({ gig: "gig_pool_012" }).success).toBe(true);
    expect(tool!.parameters.safeParse({ gig: "../admin" }).success).toBe(false);
  });

  it("starts a run, waits for it, and reports both swap ids", async () => {
    const { f, calls } = fakeVeyra();
    const [tool] = veyraSettlePlugin({ baseUrl: "https://v.test", fetch: f, pollMs: 1 }).tools({});
    const out = await tool!.execute(null, {}, { gig: "gig_pool_012" });
    expect(calls[0]).toBe("POST /agent/runs");
    expect(out.humanMessage).toContain("swap 0.0.1@1");
    expect(out.humanMessage).toContain("Transfer 0.0.1@2");
  });

  it("refuses a gig id that is not one", async () => {
    await expect(settle({ gig: "DROP TABLE" })).rejects.toThrow();
  });
});
