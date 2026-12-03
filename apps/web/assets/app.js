"use strict";
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  };
  const icon = (id, cls) => {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    if (cls) s.setAttribute("class", cls);
    s.setAttribute("aria-hidden", "true");
    const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
    u.setAttribute("href", "#" + id);
    s.append(u);
    return s;
  };
  const link = (href, text, cls) => {
    const a = el("a", cls, text);
    a.href = href;
    a.rel = "noopener";
    a.target = "_blank";
    return a;
  };

  const DEC = 6n;
  const toBig = (v) => { try { return BigInt(v ?? 0); } catch { return 0n; } };
  const usdc = (minor) => {
    const m = toBig(minor), w = m / 10n ** DEC, f = (m % 10n ** DEC).toString().padStart(6, "0").replace(/0+$/, "");
    return w.toLocaleString("en-US") + (f ? "." + f : "");
  };
  const dollars = (minor) => {
    const cents = (toBig(minor) + 5000n) / 10000n;
    return "$" + (cents / 100n).toLocaleString("en-US") + "." + (cents % 100n).toString().padStart(2, "0");
  };
  const wat = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const when = (t) => (t ? wat.format(new Date(t)) + " WAT" : "");
  const short = (s) => (s && s.length > 16 ? s.slice(0, 8) + "…" + s.slice(-6) : s || "");

  let state = null, view = "payouts", tab = "open", unit = "fiat", who = null;
  const net = () => state?.identity?.network ?? "testnet";
  const hashscanTx = (id) => `https://hashscan.io/${net()}/transaction/${encodeURIComponent(id)}`;
  const hashscanTopic = (t, seq) => `https://hashscan.io/${net()}/topic/${encodeURIComponent(t)}` + (seq ? `/message/${seq}` : "");

  const api = async (path, init) => {
    const r = await fetch("/agent" + path, { headers: { "content-type": "application/json" }, ...init });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || "Request failed.");
    return body;
  };

  function enter(w) {
    who = w;
    sessionStorage.setItem("veyra.who", JSON.stringify(w));
    $("#gate").hidden = true;
    $("#app").hidden = false;
    $("#who-av").textContent = w.label.slice(0, 1).toUpperCase();
    $("#who-name").textContent = w.label;
    $("#who-sub").textContent = w.sub;
    go(location.hash.slice(1) || "payouts");
    refresh();
  }

  function leave() {
    sessionStorage.removeItem("veyra.who");
    who = null;
    $("#app").hidden = true;
    $("#gate").hidden = false;
  }

  async function connect() {
    const hint = $("#gate-hint");
    if (!window.ethereum) { hint.textContent = "No wallet found in this browser. You can still look around as enzo.eth."; return; }
    try {
      const [addr] = await window.ethereum.request({ method: "eth_requestAccounts" });
      if (!addr) throw new Error();
      enter({ label: short(addr), sub: "wallet", address: addr });
    } catch {
      hint.textContent = "The wallet did not connect.";
    }
  }

  function go(v) {
    if (!["payouts", "wallets", "agent", "rules"].includes(v)) v = "payouts";
    view = v;
    if (location.hash !== "#" + v) history.replaceState(null, "", "#" + v);
    $$("nav button").forEach((b) => (b.getAttribute("data-view") === v ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
    $$("[data-screen]").forEach((s) => (s.hidden = s.getAttribute("data-screen") !== v));
    render();
  }

  async function refresh() {
    try { state = await api("/state"); } catch { state = state || { payouts: [], refusals: [], fixtures: {}, limits: {}, identity: {} }; }
    render();
  }

  const groups = () => {
    const p = state?.payouts ?? [];
    return {
      active: p.filter((x) => x.status === "paying"),
      pending: p.filter((x) => x.status === "queued"),
      completed: p.filter((x) => ["paid", "stopped", "failed"].includes(x.status)),
      open: Object.entries(state?.fixtures ?? {}).filter(([, f]) => !p.some((x) => x.campaign_id === f.campaignId && x.creator_ens === f.creator && x.status !== "failed")),
    };
  };

  function render() {
    if (!state) return;
    $("#net").textContent = net();
    if (view === "payouts") renderPayouts();
    if (view === "wallets") renderWallets();
    if (view === "agent") renderAgent();
    if (view === "rules") renderRules();
  }

  function row(badge, title, sub, right, onClick) {
    const b = el("button", "row2");
    b.type = "button";
    const t = el("span");
    t.append(el("b", null, title), el("span", "s", sub));
    const r = el("span", "r");
    right.forEach((x) => r.append(x));
    b.append(el("span", "rb", badge), t, r);
    if (onClick) b.addEventListener("click", onClick);
    return b;
  }

  function empty(title, text) {
    const d = el("div", "empty");
    d.append(el("b", null, title), el("span", null, text));
    return d;
  }

  const statusChip = (s) => {
    const map = { paid: ["Paid", "ok"], queued: ["In review", "warn"], stopped: ["Stopped", "bad"], failed: ["Failed", "bad"], paying: ["Paying", "acc"] };
    const [t, c] = map[s] || [s, ""];
    return el("span", "chip " + c, t);
  };

  function renderPayouts() {
    const g = groups();
    for (const k of ["active", "open", "pending", "completed"]) $("#n-" + k).textContent = g[k].length;
    $$(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.getAttribute("data-tab") === tab)));
    $("#agent-model").textContent = state.model ? state.model : "rule-based routing";
    const list = $("#list");
    list.replaceChildren();
    if (tab === "open") {
      if (!g.open.length) list.append(empty("Nothing open", "Every demo campaign has a payout already. Look in Pending or Completed."));
      for (const [name, f] of g.open) {
        const run = el("span", "btn pri sm", "Settle");
        list.append(row(f.creator.slice(0, 1).toUpperCase(), f.creator, `${f.campaignId} · signed result from Lucel`, [run], () => startRun(name)));
      }
    } else {
      const items = g[tab];
      if (!items.length) {
        const msg = { active: ["No payout is moving", "A payout shows here while it is being sent."], pending: ["Nothing in review", "A payout above the per payout ceiling waits here before it is sent. Stop it, or let it go."], completed: ["No payouts yet", "Settle one from the Open tab."] }[tab];
        list.append(empty(msg[0], msg[1]));
      }
      for (const p of items) {
        const right = [el("span", "amt", dollars(p.amount_minor)), statusChip(p.status)];
        if (p.status === "queued") {
          const stop = el("span", "btn stop sm", "Stop");
          stop.addEventListener("click", (e) => { e.stopPropagation(); confirmStop(p); });
          right.push(stop);
        }
        const sub = p.status === "queued" ? `Sends ${when(p.release_at)} unless stopped` : `${p.route} · ${when(p.paid_at || p.created_at)}`;
        list.append(row(p.creator_ens.slice(0, 1).toUpperCase(), p.creator_ens, sub, right, () => receipt(p)));
      }
    }
    const rf = $("#refusals");
    rf.replaceChildren();
    if (!state.refusals?.length) rf.append(el("p", "note", "Nothing refused yet. Bad signatures, stale results, second runs and text in records that tries to give orders show up here."));
    for (const d of state.refusals ?? []) {
      const k = el("div", "kv");
      k.append(el("span", "k", d.summary), el("span", "v", d.kind.replace("_", " ")));
      rf.append(k);
    }
  }

  function kv(parent, k, v) {
    const d = el("div", "kv");
    const val = el("span", "v");
    if (v instanceof Node) val.append(v); else val.textContent = v ?? "not set up yet";
    d.append(el("span", "k", k), val);
    parent.append(d);
  }

  function renderWallets() {
    $$(".wsw button").forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-unit") === unit)));
    const id = state.identity ?? {};
    const bal = id.treasuryBalance;
    $("#bal").textContent = bal == null ? "Not funded" : unit === "fiat" ? dollars(bal) : usdc(bal);
    $("#bal-sub").textContent = bal == null ? "The treasury account is not set up yet." : unit === "fiat" ? "USDC counted one to one as dollars" : `USDC · token ${id.token}`;
    const act = $("#activity");
    act.replaceChildren();
    const paid = (state.payouts ?? []).filter((p) => p.status === "paid");
    if (!paid.length) act.append(el("p", "note", "No payouts have left the treasury yet."));
    for (const p of paid) {
      const d = el("div", "act");
      const t = el("span");
      t.append(el("b", null, p.creator_ens), el("span", "s", when(p.paid_at)));
      const r = el("span", "r", "-" + (unit === "fiat" ? dollars(p.amount_minor) : usdc(p.amount_minor) + " USDC"));
      d.append(t, r);
      act.append(d);
    }
    const acc = $("#accounts");
    acc.replaceChildren();
    kv(acc, "Treasury", id.treasuryAccount ? link(`https://hashscan.io/${net()}/account/${id.treasuryAccount}`, id.treasuryAccount) : null);
    kv(acc, "Agent", id.agentAccount ? link(`https://hashscan.io/${net()}/account/${id.agentAccount}`, id.agentAccount) : null);
    kv(acc, "Receipts topic", id.topic ? link(hashscanTopic(id.topic), id.topic) : null);
    acc.append(el("p", "note", "The agent and the treasury are different accounts. The agent pays for reads; only the treasury pays creators."));
  }

  function renderAgent() {
    const id = state.identity ?? {};
    const n = id.names ?? {};
    const box = $("#identity");
    box.replaceChildren();
    kv(box, "Agent name", n.settler);
    kv(box, "Treasury name", n.treasury);
    kv(box, "Verifier name", n.verifier);
    kv(box, "Verifier key", id.verifierAddress ? short(id.verifierAddress) : null);
    kv(box, "Agent context", id.agentContext);
    kv(box, "MCP endpoint", id.mcpEndpoint);
    kv(box, "Hedera account", id.agentAccount);
    const d = $("#decides");
    d.replaceChildren();
    kv(d, "Route chooser", state.model || "rules only");
    [
      "Code works out the share from the signed result and resolves the recipient from the creator's own ENS name.",
      "The agent picks one route from the options code offers: direct, SaucerSwap or Uniswap.",
      "Text in ENS records is read as data. If it tries to give orders, that is logged and ignored.",
      "Every money step checks the rules again right before it signs.",
    ].forEach((t) => d.append(el("p", "note", t)));
  }

  function renderRules() {
    const L = state.limits ?? {};
    const caps = $("#caps");
    caps.replaceChildren();
    const cap = (k, v, i) => { const c = el("div", "cap"); c.append(el("span", null, k), el("b", "mono", v), el("i", null, i)); caps.append(c); };
    cap("Per payout", dollars(L.perPayoutMinor), "Above this, the payout waits for review");
    cap("Per day", dollars(L.perDayMinor), "Across every payout, WAT day");
    cap("Review window", `${Math.round(Number(L.reviewWindowSec ?? 0) / 60)} min`, "Stop it in Pending, or silence sends it");
    cap("Per read", dollars(L.perReadMinor), `x402 reads, ${dollars(L.readsPerDayMinor)} a day`);
    const al = $("#allowed");
    al.replaceChildren();
    const perm = (p, ok, title, sub) => { const d = el("div", "perm"); const t = el("span"); t.append(el("b", null, title), el("em", null, sub)); d.append(icon(ok ? "i-yes" : "i-no", "ic " + (ok ? "yes" : "no")), t); p.append(d); };
    perm(al, true, "Send USDC from the treasury to a resolved creator", "HTS transfer, amount from the share maths only");
    perm(al, true, "Swap on SaucerSwap", "within the slippage limit, " + (Number(L.maxSlippageBps ?? 0) / 100) + "%");
    perm(al, true, "Swap on Uniswap v4", "Unichain Sepolia, same slippage limit");
    perm(al, true, "Write receipts and decisions", "to the Hedera receipts topic");
    const nv = $("#never");
    nv.replaceChildren();
    perm(nv, false, "Call any other contract", "everything off the allowlist reverts");
    perm(nv, false, "Pick an amount or a recipient", "the agent has no tool for either");
    perm(nv, false, "Pay the same result twice", "one payout per campaign and creator");
    perm(nv, false, "Use a result older than " + Math.round(Number(L.replayWindowSec ?? 0) / 60) + " minutes", "stale results are refused");
    $("#role-line").textContent = state.identity?.settlerAddress ? " holds one role: settle." : " holds one role: settle. The contract is not deployed yet.";
  }

  function openModal(label, badge, badgeCls, body) {
    $("#m-label").textContent = label;
    const b = $("#m-badge");
    b.hidden = !badge;
    b.textContent = badge || "";
    b.className = "mok" + (badgeCls ? " " + badgeCls : "");
    $("#m-body").replaceChildren(...body);
    $("#modal").hidden = false;
    $("#m-close").focus();
  }
  const closeModal = () => { $("#modal").hidden = true; };

  function receipt(p) {
    const amt = el("div", "mamt", dollars(p.amount_minor));
    const to = el("p", "mto", "to ");
    to.append(el("b", null, p.creator_ens));
    const rows = el("dl", "mrows");
    const add = (k, v) => { const d = el("div"); const dd = el("dd"); v instanceof Node ? dd.append(v) : (dd.textContent = v ?? ""); d.append(el("dt", null, k), dd); rows.append(d); };
    add("Exact amount", usdc(p.amount_minor) + " USDC");
    add("Views", Number(p.views ?? 0).toLocaleString("en-US"));
    add("Share", (Number(p.share_bps ?? 0) / 100) + "%");
    add("Route", p.route);
    add("Recipient", p.recipient);
    add("Campaign", p.campaign_id);
    if (p.transfer_tx) add("Transfer", link(hashscanTx(p.transfer_tx), short(p.transfer_tx)));
    if (p.swap_tx) add("Swap", link(hashscanTx(p.swap_tx), short(p.swap_tx)));
    if (p.receipt_topic) add("Receipt", link(hashscanTopic(p.receipt_topic, p.receipt_seq), `${p.receipt_topic} #${p.receipt_seq ?? ""}`));
    const badge = { paid: ["Paid", ""], queued: ["In review", "warn"], stopped: ["Stopped", "bad"], failed: ["Failed", "bad"], paying: ["Paying", "warn"] }[p.status] || [p.status, ""];
    const acts = el("div", "macts");
    const trail = el("button", "btn ghost", "Decision trail");
    trail.type = "button";
    trail.addEventListener("click", () => showRun(p.run_id));
    acts.append(trail);
    openModal("Receipt", badge[0], badge[1], [amt, to, el("div", "tear"), rows, acts]);
  }

  function confirmStop(p) {
    const t = el("p", "mto", `Stop the ${dollars(p.amount_minor)} payout to ${p.creator_ens}? It will not be sent, and a second run cannot pay this result.`);
    const acts = el("div", "macts");
    const keep = el("button", "btn ghost", "Keep it");
    keep.type = "button";
    keep.addEventListener("click", closeModal);
    const stop = el("button", "btn stop", `Stop ${dollars(p.amount_minor)}`);
    stop.type = "button";
    stop.addEventListener("click", async () => {
      stop.disabled = true;
      try { await api(`/payouts/${encodeURIComponent(p.idempotency_key)}/stop`, { method: "POST" }); closeModal(); await refresh(); }
      catch (e) { t.textContent = e.message; stop.disabled = false; }
    });
    acts.append(keep, stop);
    openModal("Stop payout", null, null, [t, acts]);
  }

  function stepsView() {
    const ul = el("ol", "steps");
    const byKey = new Map();
    const put = (s) => {
      let li = byKey.get(s.key);
      if (!li) { li = el("li"); byKey.set(s.key, li); ul.append(li); }
      li.className = s.state;
      li.replaceChildren(el("span", "d"), el("b", null, s.label), el("span", "t", s.detail));
    };
    return { ul, put };
  }

  async function startRun(name) {
    const { ul, put } = stepsView();
    const head = el("p", "mto", "The agent is working. Each step shows as it happens.");
    openModal("Agent run", "Running", "warn", [head, el("div", "tear"), ul]);
    let id;
    try { ({ id } = await api("/runs", { method: "POST", body: JSON.stringify({ fixture: name }) })); }
    catch (e) { head.textContent = e.message; setBadge("Not started", "bad"); return; }
    $("#agent-line").textContent = "Settling " + (state.fixtures[name]?.creator ?? "") + ".";
    const es = new EventSource(`/agent/runs/${id}/events`);
    es.addEventListener("step", (e) => put(JSON.parse(e.data)));
    es.addEventListener("done", (e) => {
      es.close();
      const o = JSON.parse(e.data);
      const m = { paid: ["Paid", "", "Paid. The receipt is on Hedera."], queued: ["In review", "warn", "Above the per payout ceiling. It waits in Pending, where you can stop it."], replayed: ["Already paid", "warn", "This result was paid before. Nothing new was sent."], refused: ["Refused", "bad", o.message || "Refused. No money moved."] }[o.status] || ["Done", "", ""];
      setBadge(m[0], m[1]);
      head.textContent = m[2];
      $("#agent-line").textContent = "Ready.";
      refresh();
    });
    es.onerror = () => { es.close(); };
  }
  const setBadge = (t, c) => { const b = $("#m-badge"); b.hidden = false; b.textContent = t; b.className = "mok" + (c ? " " + c : ""); };

  async function showRun(runId) {
    if (!runId) return;
    try {
      const { run, decisions, topic } = await api(`/runs/${encodeURIComponent(runId)}`);
      const { ul, put } = stepsView();
      (run.steps ?? []).forEach(put);
      const rows = el("dl", "mrows");
      for (const d of decisions) {
        const div = el("div");
        const dd = el("dd");
        dd.append(d.hcs_seq && topic ? link(hashscanTopic(topic, d.hcs_seq), d.summary) : document.createTextNode(d.summary));
        div.append(el("dt", null, d.kind.replace("_", " ")), dd);
        rows.append(div);
      }
      openModal("Decision trail", run.status, "", [ul, el("div", "tear"), rows]);
    } catch (e) {
      openModal("Decision trail", null, null, [el("p", "mto", e.message)]);
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("#connect").addEventListener("click", connect);
    $("#demo").addEventListener("click", () => enter({ label: "enzo.eth", sub: "demo, read only" }));
    $("#leave").addEventListener("click", leave);
    $$("nav button").forEach((b) => b.addEventListener("click", () => go(b.getAttribute("data-view"))));
    $$(".tab").forEach((b) => b.addEventListener("click", () => { tab = b.getAttribute("data-tab"); render(); }));
    $$(".wsw button").forEach((b) => b.addEventListener("click", () => { unit = b.getAttribute("data-unit"); render(); }));
    $("#m-close").addEventListener("click", closeModal);
    $("#modal").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeModal(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
    window.addEventListener("hashchange", () => who && go(location.hash.slice(1)));
    const saved = sessionStorage.getItem("veyra.who");
    if (saved) { try { enter(JSON.parse(saved)); return; } catch { sessionStorage.removeItem("veyra.who"); } }
    $("#gate").hidden = false;
  });
  setInterval(() => { if (who && !document.hidden) refresh(); }, 15000);
})();
