"use strict";
(() => {
  // Old links carried the screen in a hash (/#wallets). Move them to the real path once, before anything runs.
  {
    const h = location.hash.slice(1);
    if (h === "paper") { location.replace("/whitepaper"); return; }
    if (h) history.replaceState(null, "", ["payouts", "wallets", "agent", "rules"].includes(h) ? "/" + h : location.pathname + location.search);
  }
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
  // An ENS name as a link to its registration on Sepolia, so it can be followed to the registry.
  const ensUrl = (name) => `https://sepolia.app.ens.domains/${encodeURIComponent(name)}`;
  const ensLink = (name) => { const a = link(ensUrl(name), name, "ens"); a.title = "Open on ENS"; a.append(icon("l-external-link")); return a; };
  const wrap = (cls, ...kids) => { const n = el("div", cls); n.append(...kids); return n; };
  const chip = (tone, ico) => { const c = el("span", "icc " + tone); c.append(icon("l-" + ico)); return c; };

  // Money is integer minor units (6 decimals) end to end.
  const DEC = 6n;
  const toBig = (v) => { try { return BigInt(v ?? 0); } catch { return 0n; } };
  const usdc = (minor, dp = 2) => {
    const m = toBig(minor), w = m / 10n ** DEC;
    const f = (m % 10n ** DEC).toString().padStart(6, "0").slice(0, dp);
    return w.toLocaleString("en-US") + (dp ? "." + f : "");
  };
  // A payout's exact amount: all six decimals, trailing zeros dropped down to two (0.69825, 2.12).
  const usdcExact = (minor) => usdc(minor, 6).replace(/0{1,4}$/, "");
  const dollars = (minor) => {
    const cents = (toBig(minor) + 5000n) / 10000n;
    return "$" + (cents / 100n).toLocaleString("en-US") + "." + (cents % 100n).toString().padStart(2, "0");
  };
  const wholeDollars = (minor) => "$" + (toBig(minor) / 10n ** DEC).toLocaleString("en-US");
  const num = (n) => Number(n ?? 0).toLocaleString("en-US");
  const pct = (bps) => Number(bps ?? 0) / 100 + "%";
  const wat = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short" });
  const watTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const day = (t) => (t ? wat.format(new Date(t)) : "");
  const when = (t) => (t ? watTime.format(new Date(t)) + " WAT" : "");
  const short = (s) => (s && s.length > 16 ? s.slice(0, 8) + "…" + s.slice(-6) : s || "");
  const dateLine = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "long" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.weekday}, ${p.day} ${p.month}`;
  };

  let state = null, view = "payouts", tab = "active", tabPicked = false, unit = "crypto", who = null;
  // The run being watched live on the Active tab.
  let live = null;
  const runCache = new Map();

  const net = () => state?.identity?.network ?? "testnet";
  const netName = () => "Hedera " + net();
  const hashscan = (kind, id) => `https://hashscan.io/${net()}/${kind}/${encodeURIComponent(id)}`;
  // HashScan has no page for one topic message, so the exact message links to the mirror node.
  const hcsMsg = (topic, seq) => `https://${net()}.mirrornode.hedera.com/api/v1/topics/${encodeURIComponent(topic)}/messages/${encodeURIComponent(seq)}`;
  const topicCell = (topic, seq) => {
    const s = el("span", "tcell");
    s.append(link(hashscan("topic", topic), topic));
    if (seq) {
      s.append(` · message ${seq} `);
      const m = link(hcsMsg(topic, seq), "", "raw");
      m.title = "The exact message on the mirror node";
      m.setAttribute("aria-label", `Message ${seq} on the mirror node`);
      m.append(icon("i-out"));
      s.append(m);
    }
    return s;
  };
  const statusCell = (d) => (d?.tx && d?.name ? link(`https://sepolia.etherscan.io/tx/${d.tx}`, `veyra.status on ${d.name}`) : null);
  // A 0x hash is a Unichain transaction (the Uniswap route); everything else is a Hedera transaction id.
  const txUrl = (id) => (/^0x[0-9a-fA-F]{64}$/.test(id) ? `https://sepolia.uniscan.xyz/tx/${id}` : hashscan("transaction", id));
  const acctNode = (id) => { const a = link(hashscan("account", id), ""); a.append(icon("m-hedera"), document.createTextNode(id)); a.className = "acct-id"; return a; };
  const acctLink = (id) => (id ? acctNode(id) : null);

  // Creator avatars come from Lucel's own avatar endpoint (open peeps, same art as lucel.co), keyed on the handle.
  const seeds = new Map();
  const avatarSeed = (handle) => {
    if (!seeds.has(handle)) {
      seeds.set(handle, crypto.subtle.digest("SHA-256", new TextEncoder().encode("lucel:" + handle.toLowerCase()))
        .then((b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 32)));
    }
    return seeds.get(handle);
  };
  const avatar = (img, handle) => { img.alt = ""; avatarSeed(handle).then((s) => { img.src = `/agent/avatar/${s}.svg`; }); return img; };
  // Brands get one of Lucel's sixteen fruit tiles, picked by the brand name so it never changes.
  const brandMark = (brand, size) => {
    const i = el("img", "bmark");
    i.alt = "";
    i.width = i.height = size;
    avatarSeed("brand:" + brand).then((s) => { i.src = `https://lucel.co/api/fruit/${parseInt(s.slice(0, 8), 16) % 16}.svg`; });
    return i;
  };
  const avatarImg = (handle, size) => { const i = el("img", "av"); i.width = size; i.height = size; return avatar(i, handle); };
  const PLATFORMS = { x: "X", instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok" };
  const lead = (handle, platform) => {
    const s = el("span", "lead");
    s.append(avatarImg(handle, 34));
    if (PLATFORMS[platform]) {
      const b = el("span", "plat");
      b.title = PLATFORMS[platform];
      b.append(icon("p-" + platform));
      s.append(b);
    }
    return s;
  };

  const api = async (path, init) => {
    const r = await fetch("/agent" + path, { headers: { "content-type": "application/json" }, ...init });
    const body = await r.json().catch(() => ({}));
    // The session ended or was never there: back to the sign-in, never on as someone else.
    if (r.status === 401 && body.code === "NO_SESSION") { if (who) leave(); throw new Error("Sign in first."); }
    if (!r.ok) throw new Error(body.error || "Request failed.");
    return body;
  };

  const TITLES = {
    payouts: "Payouts",
    wallets: ["Wallets", "Crypto or dollars, you choose"],
    agent: ["Agent", "What it has been doing, live"],
    rules: ["Rules", "What the agent may and may not do"],
  };
  const VIEWS = ["payouts", "wallets", "agent", "rules"];
  // The screen a path names, or null for any other path.
  const viewFor = (path) => { const v = path.replace(/^\/+|\/+$/g, ""); return VIEWS.includes(v) ? v : null; };

  function enter(w) {
    who = w;
    $("#gate").hidden = true;
    $("#app").hidden = false;
    avatar($("#who-av"), w.label);
    avatar($("#who-av2"), w.label);
    $("#who-name").textContent = w.name;
    $("#who-sub").textContent = w.label;
    $("#who-handle").textContent = w.label;
    for (const a of [$("#who-link"), $("#who-link2")]) {
      if (isEns(w.label)) { a.href = ensUrl(w.label); a.title = "Open on ENS"; }
      else { a.removeAttribute("href"); a.removeAttribute("title"); }
    }
    $("#dline").textContent = dateLine();
    $("#claimbar").hidden = !(w.address && !isEns(w.label));
    go(viewFor(location.pathname) ?? "payouts", "replace");
    refresh();
  }

  function leave() {
    fetch("/agent/session/end", { method: "POST" }).catch(() => null);
    history.replaceState(null, "", "/");
    who = null; tabPicked = false; tab = "active";
    $("#app").hidden = true;
    $("#gate").hidden = false;
  }

  async function connect() {
    const hint = $("#gate-hint");
    if (!window.ethereum) { hint.textContent = "No wallet found in this browser."; return; }
    try {
      const [addr] = await window.ethereum.request({ method: "eth_requestAccounts" });
      if (!addr) throw new Error();
      // The wallet signs a message the server wrote; the server checks it and starts the session.
      hint.textContent = "Sign the message in your wallet. It costs nothing.";
      const { message } = await api("/session/message?address=" + encodeURIComponent(addr));
      const signature = await window.ethereum.request({ method: "personal_sign", params: [message, addr] });
      const r = await api("/session/wallet", { method: "POST", body: JSON.stringify({ address: addr, message, signature }) });
      hint.textContent = "";
      enter({ label: r.who.label, name: r.who.name, address: r.who.address });
    } catch {
      hint.textContent = "The wallet did not sign in.";
    }
  }

  // A signed-in wallet with no name claims one: the server points a ready veyra.eth name at the wallet, then the
  // wallet is asked to set it as its primary name (the reverse record only the wallet itself can write). The Reverse
  // Registrar comes from the server, never from source.
  const setNameData = (name) => {
    const bytes = new TextEncoder().encode(name);
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const word = (n) => n.toString(16).padStart(64, "0");
    return "0xc47f0027" + word(32) + word(bytes.length) + hex.padEnd(Math.ceil(hex.length / 64) * 64 || 64, "0");
  };
  async function setPrimary(name, addr, registrar) {
    if (!window.ethereum || !registrar) return `${name} points at your wallet. Setting it as your primary name was skipped.`;
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xaa36a7" }] });
      await window.ethereum.request({ method: "eth_sendTransaction", params: [{ from: addr, to: registrar, data: setNameData(name) }] });
      return `${name} is yours and is set as this wallet's primary name.`;
    } catch {
      return `${name} points at your wallet. Setting it as your primary name was skipped; it needs a little Sepolia ETH.`;
    }
  }
  async function claimName(e) {
    e.preventDefault();
    const hint = $("#cb-hint"), go = $("#cb-go");
    const first = $("#cb-first").value.trim();
    if (!first) { hint.textContent = "Type your first name."; return; }
    go.disabled = true;
    hint.textContent = "Pointing a name at your wallet on Sepolia. This takes a few seconds.";
    const ctl = new AbortController();
    const stop = setTimeout(() => ctl.abort(), 90_000);
    try {
      const r = await api("/session/name", { method: "POST", body: JSON.stringify({ first }), signal: ctl.signal });
      const addr = who.address;
      enter({ label: r.who.label, name: r.who.name, address: r.who.address });
      toast(await setPrimary(r.who.label, addr, r.reverseRegistrar));
    } catch (err) {
      hint.textContent = err.name === "AbortError" ? "Sepolia took too long to answer. You are still on your address; try again." : err.message;
    } finally {
      clearTimeout(stop);
      go.disabled = false;
    }
  }

  /* ---------- Guest names ---------- */

  // A guest types a first name. A ready subname of veyra.eth that matches is theirs at once; otherwise they
  // pick from the wall of ready names, or mint their own and watch each step confirm.
  let gpick = null, gtyped = "", gmint = null, gtimer = null, gclock = null;
  function gpanel(which) {
    for (const id of ["home", "name", "pick", "mint"]) $("#g-" + id).hidden = id !== which;
    $("#gate").classList.toggle("picking", which === "pick" || which === "mint");
    if (which !== "mint") { clearInterval(gtimer); clearInterval(gclock); gtimer = gclock = null; }
    if (which === "name") setTimeout(() => $("#g-first").focus(), 0);
  }
  // A new guest's over-ceiling payout queues a few seconds after the claim; read again until it shows.
  const asGuest = (c) => {
    enter({ label: c.name, name: c.first, guest: true });
    for (let i = 1; i <= 10; i++) setTimeout(() => { if (who?.label === c.name && !(live && !live.done) && !groups().pending.length) refresh(); }, i * 3000);
  };

  function peeps(names) {
    const grid = $("#g-peeps");
    grid.replaceChildren();
    gpick = null;
    $("#g-go").disabled = true;
    $("#g-go").textContent = "Continue";
    names.forEach((n, i) => {
      const b = el("button", "peep");
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", "false");
      b.tabIndex = i === 0 ? 0 : -1;
      const tile = el("span", "ptile");
      const img = el("img");
      img.alt = "";
      img.loading = "lazy";
      img.src = `/agent/avatar/${n.seed}.svg`;
      tile.append(img);
      b.append(tile, el("span", "nm", n.name));
      b.addEventListener("click", () => choose(b, n));
      grid.append(b);
    });
  }
  function choose(b, n) {
    $$("#g-peeps .peep").forEach((x) => { x.setAttribute("aria-checked", String(x === b)); x.tabIndex = x === b ? 0 : -1; });
    gpick = n;
    $("#g-go").disabled = false;
    $("#g-go").textContent = `Continue as ${n.name}`;
  }
  function showPick(names, typed) {
    peeps(names);
    $("#g-pick-hint").textContent = names.length ? "" : "No ready names right now. Mint your own above.";
    $$(".g-typed").forEach((b) => { b.textContent = `${typed}.veyra.eth`; });
    $(".phrow").hidden = $("#g-pick-sub").hidden = !typed;
    gpanel("pick");
    requestAnimationFrame(fitPeeps);
  }
  // The grid scrolls inside a height that holds whole rows only, so no card is cut in half at rest.
  function fitPeeps() {
    const grid = $("#g-peeps"), box = $("#g-scroll");
    const first = grid.querySelector(".peep");
    if (!first) { box.style.maxHeight = ""; return; }
    const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
    const row = first.getBoundingClientRect().height;
    const rows = innerHeight < 640 ? 1 : 2;
    box.style.maxHeight = `${Math.round(rows * (row + gap) + 6)}px`;
  }
  addEventListener("resize", () => { if (!$("#g-pick").hidden) fitPeeps(); });

  function wireGuest() {
    $$("[data-back]").forEach((b) => b.addEventListener("click", () => gpanel(b.getAttribute("data-back"))));
    $("#g-name").addEventListener("submit", async (e) => {
      e.preventDefault();
      const hint = $("#g-name-hint");
      const first = $("#g-first").value.trim();
      if (!first) { hint.textContent = "Type your first name."; return; }
      hint.textContent = "Looking for your name";
      try {
        const r = await api("/guest/start", { method: "POST", body: JSON.stringify({ first }) });
        hint.textContent = "";
        if (r.claimed) return asGuest(r.claimed);
        gtyped = r.label;
        showPick(r.names ?? [], r.label);
      } catch (err) { hint.textContent = err.message; }
    });
    $("#g-peeps").addEventListener("keydown", (e) => {
      const all = $$("#g-peeps .peep");
      const i = all.indexOf(document.activeElement);
      const step = { ArrowRight: 1, ArrowDown: 4, ArrowLeft: -1, ArrowUp: -4 }[e.key];
      if (i < 0 || !step) return;
      e.preventDefault();
      const next = all[Math.max(0, Math.min(all.length - 1, i + step))];
      next.focus();
      next.click();
    });
    $("#g-go").addEventListener("click", async () => {
      if (!gpick) return;
      $("#g-go").disabled = true;
      try {
        const r = await api("/guest/claim", { method: "POST", body: JSON.stringify({ name: gpick.name }) });
        asGuest(r.claimed);
        const wanted = gtyped && `${gtyped}.veyra.eth`;
        if (wanted && wanted !== r.claimed.name) toast(`You are ${r.claimed.name}. ${wanted} was not ready.`, "Mint it instead", () => { $("#gate").hidden = false; $("#app").hidden = true; startMint(); });
      } catch (err) {
        const fresh = await api("/guest/pool").catch(() => ({ names: [] }));
        peeps(fresh.names);
        $("#g-pick-hint").textContent = err.message;
      }
    });
    $("#g-own").addEventListener("click", startMint);
    $("#g-mint-back").addEventListener("click", async () => {
      const fresh = await api("/guest/pool").catch(() => ({ names: [] }));
      showPick(fresh.names, gtyped);
    });
    $("#g-mint-go").addEventListener("click", async () => {
      if (!gmint) return;
      try {
        const r = await api("/guest/claim", { method: "POST", body: JSON.stringify({ name: gmint }) });
        asGuest(r.claimed);
      } catch (err) { $("#g-mint-hint").textContent = err.message; }
    });
  }

  // The mint panel counts down from 60 next to the running step. Past zero it says so in amber, makes picking a
  // ready name the main action and keeps counting up, so the wait is never hidden.
  const MINT_SECONDS = 60;
  function mintBack(primary) {
    $("#g-mint-back").className = primary ? "btn pri gfull" : "glink";
    $("#g-mint-back").style.marginTop = primary ? "14px" : "";
  }
  function mintClock(t0) {
    const secs = Math.floor((Date.now() - t0) / 1000);
    const late = secs >= MINT_SECONDS;
    const sub = $("#g-mint-sub");
    sub.textContent = late ? "This is taking longer than usual" : "Each line appears when it confirms on chain.";
    sub.classList.toggle("late", late);
    if (late && $("#g-mint-go").hidden) mintBack(true);
    const items = $$("#g-steps li");
    const running = items.find((li) => li.classList.contains("on") || li.classList.contains("running")) ?? items.at(-1);
    $$("#g-steps .cd").forEach((c) => { if (c.parentNode !== running) c.remove(); });
    if (!running) return;
    let cd = running.querySelector(".cd");
    if (!cd) { cd = el("span", "cd"); running.append(cd); }
    cd.textContent = late ? `${secs}s` : `${MINT_SECONDS - secs}s`;
    cd.classList.toggle("late", late);
    cd.setAttribute("aria-label", late ? `${secs} seconds so far` : `About ${MINT_SECONDS - secs} seconds left`);
  }
  const mintStop = () => { clearInterval(gtimer); clearInterval(gclock); gtimer = gclock = null; $$("#g-steps .cd").forEach((c) => c.remove()); };

  async function startMint() {
    try {
      const r = await api("/guest/mint", { method: "POST", body: JSON.stringify({ first: gtyped }) });
      gmint = r.name;
    } catch (err) { $("#g-pick-hint").textContent = err.message; return; }
    $("#g-mint-name").textContent = gmint;
    $("#g-mint-go").hidden = true;
    $("#g-mint-hint").textContent = "";
    mintBack(false);
    $("#g-steps").replaceChildren(stepItem({ state: "on", label: "Starting" }));
    gpanel("mint");
    const t0 = Date.now();
    mintClock(t0);
    const poll = async () => {
      const m = await api(`/guest/mint/${encodeURIComponent(gmint)}`).catch(() => null);
      if (!m || !gclock) return;
      const shown = m.steps.length ? m.steps : [{ state: "on", label: "Starting" }];
      $("#g-steps").replaceChildren(...shown.map((x) => stepItem({ ...x, state: x.state === "fail" ? "failed" : x.state })));
      if (m.status === "ready") {
        mintStop();
        $("#g-mint-sub").textContent = "Each line confirmed on chain.";
        $("#g-mint-sub").classList.remove("late");
        mintBack(false);
        $("#g-mint-go").hidden = false;
        $("#g-mint-go").textContent = `Continue as ${gmint}`;
        $("#g-mint-hint").textContent = `Done in ${Math.round((Date.now() - t0) / 1000)} seconds.`;
      } else if (m.status === "failed") {
        mintStop();
        mintBack(true);
        $("#g-mint-hint").textContent = "This one did not finish. Pick a ready name instead.";
      } else mintClock(t0);
    };
    gclock = setInterval(() => mintClock(t0), 1000);
    gtimer = setInterval(poll, 1500);
    poll();
  }

  // A short note that dismisses itself and blocks nothing, with at most one action.
  let toastTimer = null;
  function toast(text, action, onAction) {
    let t = $("#toast");
    if (!t) { t = el("div", "toast"); t.id = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
    t.replaceChildren(el("span", null, text));
    if (action) {
      const b = el("button", null, action);
      b.type = "button";
      b.addEventListener("click", () => { t.classList.toggle("on", false); onAction(); });
      t.append(b);
    }
    requestAnimationFrame(() => t.classList.add("on"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.toggle("on", false), 8000);
  }

  // Each screen is a real path. "push" adds a history entry, "replace" corrects the address, "pop" is
  // the browser's own back or forward, which has already moved the address.
  function go(v, how = "push") {
    if (!VIEWS.includes(v)) v = "payouts";
    view = v;
    const path = "/" + v;
    if (how !== "pop" && location.pathname !== path) history[how === "replace" ? "replaceState" : "pushState"]({ view: v }, "", path);
    $$("nav a[data-view]").forEach((b) => (b.getAttribute("data-view") === v ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
    $$("[data-screen]").forEach((s) => (s.hidden = s.getAttribute("data-screen") !== v));
    window.scrollTo({ top: 0 });
    render();
  }

  async function refresh() {
    try { state = await api("/state"); } catch { state = state || { payouts: [], refusals: [], gigs: [], limits: {}, identity: {} }; }
    await Promise.all([loadMine(), loadWallet()]);
    render();
  }

  // The signed-in creator's own wallet, read from their own ENS name. A wallet with no name has none to read.
  let wallet = null;
  const isEns = (label) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/i.test(label ?? "");
  async function loadWallet() {
    if (!who || !isEns(who.label)) { wallet = null; return; }
    try { wallet = { ens: who.label, ...(await api("/wallet?ens=" + encodeURIComponent(who.label))) }; }
    catch (e) { wallet = wallet?.ens === who.label && !wallet.error ? wallet : { ens: who.label, error: e.message }; }
  }

  // Runs this visitor started, by gig. Everyone sees the same seeded gigs; only your own runs change your view.
  const mine = new Map(Object.entries(JSON.parse(sessionStorage.getItem("veyra.mine") || "{}")));
  const minePayout = new Map();
  const saveMine = () => sessionStorage.setItem("veyra.mine", JSON.stringify(Object.fromEntries(mine)));
  async function loadMine() {
    for (const [gig, runId] of mine) {
      if (minePayout.has(gig)) continue;
      const p = await api(`/runs/${encodeURIComponent(runId)}/payout`).catch(() => null);
      if (p) minePayout.set(gig, p);
    }
  }
  const gigs = () => state?.gigs ?? [];
  const gigById = (id) => gigs().find((g) => g.id === id);
  const payoutFor = (g) => (g.state === "completed" ? (state?.payouts ?? []).find((p) => p.run_id === g.run_id) : minePayout.get(g.id)) ?? null;
  const groups = () => {
    const all = gigs();
    const own = all.filter((g) => g.state !== "completed" && minePayout.get(g.id)?.status === "paid");
    return {
      active: all.filter((g) => g.state === "active"),
      activeCount: all.filter((g) => g.state === "active").length,
      waiting: all.filter((g) => g.state === "active" && !minePayout.get(g.id)).length,
      open: all.filter((g) => g.state === "open" && g.stage !== "collecting"),
      collecting: all.filter((g) => g.state === "open" && g.stage === "collecting"),
      pending: (state?.payouts ?? []).filter((x) => x.status === "queued"),
      // A payout waiting in review is Pending, not Completed, even though its gig has closed.
      completed: [...all.filter((g) => g.state === "completed" && payoutFor(g)?.status !== "queued"), ...own],
    };
  };
  // Display only, same floor maths as compute_share; a payout always uses the signed result.
  const expected = (g) => (((toBig(g.verified_views) * toBig(g.rate_minor)) / 1000n) * toBig(g.share_bps)) / 10000n;

  // The signed-in person's Hedera account: from their own ENS name, or the account their last payout went to.
  const myAccount = () => {
    if (!who || !state) return null;
    const fromEns = state.identity?.creators?.[who.label];
    if (fromEns) return fromEns;
    return [...(state.payouts ?? []), ...minePayout.values()].find((p) => p.creator_ens === who.label && /^0\.0\.\d+$/.test(p.recipient ?? ""))?.recipient ?? null;
  };

  function renderChrome() {
    const g = groups();
    const acct = myAccount();
    $("#net").textContent = netName();
    $("#net-acct").textContent = acct ?? "not linked";
    const code = $("#code");
    code.textContent = acct ? "VEY-" + acct.split(".").pop() : "";
    code.hidden = !acct;
    const day1 = Date.now() - 86_400_000;
    const n = g.pending.length + (state.refusals ?? []).filter((r) => new Date(r.created_at).getTime() > day1).length;
    const bn = $("#bell-n");
    bn.textContent = n > 9 ? "9+" : String(n);
    bn.hidden = n === 0;
    $("#bell").setAttribute("aria-label", n ? `Notifications, ${n} new` : "Notifications");
    const t = TITLES[view];
    if (view === "payouts") {
      $("#ttl").textContent = t;
      // What is true of the gigs on screen, counted the same way as the tabs.
      const parts = [
        g.activeCount && `${g.activeCount} tracked`,
        g.open.length && `${g.open.length} ready to settle`,
        g.pending.length && `${g.pending.length} in review`,
        g.completed.length && `${g.completed.length} settled`,
      ].filter(Boolean);
      $("#sub").textContent = live && !live.done ? "The agent is settling a gig now" : parts.length ? parts.join(", ") : "No gigs yet";
    } else {
      $("#ttl").textContent = t[0];
      $("#sub").textContent = t[1];
    }
  }

  function render() {
    if (!state) return;
    renderChrome();
    if (view === "payouts") renderPayouts();
    if (view === "wallets") renderWallets();
    if (view === "agent") renderAgent();
    if (view === "rules") renderRules();
  }

  function empty(title, text) {
    const d = el("div", "card empty");
    d.append(el("b", null, title), el("span", null, text));
    return d;
  }

  const statusChip = (s) => {
    const map = { paid: ["Settled", "ok"], queued: ["In review", "warn"], stopped: ["Stopped", "bad"], failed: ["Failed", "bad"], paying: ["Paying", "warn"] };
    const [t, c] = map[s] || [s, ""];
    return el("span", "chip " + c, t);
  };

  function kv(parent, k, v, cls) {
    const d = el("div", "kv");
    const val = el("span", "v" + (cls ? " " + cls : ""));
    if (v instanceof Node) val.append(v);
    else if (v == null || v === "") { val.textContent = "not set up yet"; val.classList.add("none"); }
    else val.textContent = v;
    d.append(el("span", "k", k), val);
    parent.append(d);
    return d;
  }

  /* ---------- Payouts ---------- */

  function agentBar() {
    const busy = live && !live.done;
    const bar = el("div", "agent" + (busy ? " busy" : ""));
    const orb = el("span", "orb");
    orb.append(icon("l-bot"));
    const txt = el("span");
    const t = el("span", "t");
    if (busy) t.textContent = live.line || "Reading the signed result from Lucel.";
    else if (live?.done?.status === "paid" && live.payout) {
      t.append("Paid you ", el("b", null, usdc(live.payout.amount_minor) + " USDC"), ". ");
      const v = el("button", null, "View receipt");
      v.type = "button";
      v.addEventListener("click", () => receipt(live.payout));
      t.append(v);
    } else if (live?.done) t.textContent = live.line;
    else t.textContent = "Watching your gigs. It pays you the second the views check out.";
    txt.append(el("b", null, busy ? "Agent running" : "Agent ready"), el("br"), t);
    const clock = el("span", "r", busy ? ((Date.now() - live.t0) / 1000).toFixed(1) + "s" : live?.done ? ((live.t1 - live.t0) / 1000).toFixed(1) + "s" : "idle");
    clock.id = "aclock";
    bar.append(orb, txt, clock);
    return bar;
  }

  function runFor(runId) {
    if (!runId) return Promise.resolve(null);
    if (!runCache.has(runId)) runCache.set(runId, api(`/runs/${encodeURIComponent(runId)}`).catch(() => null));
    return runCache.get(runId);
  }

  function stepItem(s) {
    const li = el("li", s.state);
    const d = el("span", "d");
    d.append(icon("i-tick"));
    li.append(d, el("b", null, s.label), el("span", "t", s.detail ?? ""));
    return li;
  }

  const resultRef = (p) => (p?.run_id ?? "").replace(/^run_/, "res_").slice(0, 10);

  function trackedPost(g, p) {
    const name = g.id;
    const post = g.post;
    const card = el("div", "card");
    const r = el("span", "r");
    r.append(el("span", "chip acc", p?.run_id ? "signed result · " + resultRef(p) : "signed result · waiting"));
    if (post?.url) {
      const a = link(post.url, "View post", "chip lnk");
      a.append(icon("i-out"));
      r.append(a);
    }
    const ch = el("div", "ch");
    ch.append(chip("n", "eye"), el("h2", null, "Tracked post"), r);
    card.append(ch);
    const body = el("div", "post");
    const pav = post?.platform === "x" ? el("span", "pav") : brandMark(g.brand, 40);
    if (post?.platform === "x") pav.append(icon("m-x"));
    const main = el("div");
    main.style.minWidth = "0";
    const h = el("div", "h2");
    h.append(el("b", null, post?.account ?? g.brand), el("span", "h", [post?.handle, post?.date].filter(Boolean).join(" · ") || g.closes || ""));
    main.append(h);
    main.append(el("p", null, post?.text ?? g.title));
    const stats = el("div", "stats");
    const vb = el("b", null, num(p?.views ?? g.verified_views));
    vb.id = "vviews-" + name;
    const st = (b, label) => { const d = el("div"); d.append(b, label); return d; };
    stats.append(st(vb, "verified views"));
    if (post) stats.append(st(el("b", null, num(post.likes)), "likes"), st(el("b", null, num(post.reposts)), "reposts"));
    main.append(stats);
    const meter = el("div", "meter" + (p ? " done" : ""));
    const bar = el("i");
    bar.id = "mbar-" + name;
    const running = live?.name === name && !live.done;
    const progress = running ? live.progress : p ? 1 : g.stage === "collecting" ? 0 : 1;
    bar.style.width = Math.round(progress * 100) + "%";
    meter.append(bar);
    const lab = el("div", "mlab");
    const where = post?.platform === "x" ? "X" : "the platform";
    const said = running ? "reading the count from " + where : p ? "verified against " + where : g.stage === "collecting" ? "still collecting views" : "verified, waiting for the agent";
    lab.append(el("span", null, said), el("span", null, Math.round(progress * 100) + "%"));
    main.append(meter, lab);
    body.append(pav, main);
    card.append(body);
    return card;
  }

  function stepsCard(g, p) {
    const name = g.id;
    const card = el("div", "card");
    const r = el("span", "r");
    const ch = el("div", "ch");
    ch.append(chip("p", "bot"), el("h2", null, "Agent steps"), r);
    const ol = el("ol", "steps");
    card.append(ch, ol);
    if (live?.name === name) {
      r.textContent = live.done ? "run · " + (live.done.status ?? "done") : "running";
      live.steps.forEach((s) => ol.append(stepItem(s)));
      if (!live.steps.length) ol.append(stepItem({ state: "running", label: "Starting", detail: "Paying Lucel for the signed result" }));
    } else if (p?.run_id) {
      r.textContent = "last run";
      runFor(p.run_id).then((x) => (x?.run?.steps ?? []).forEach((s) => ol.append(stepItem(s))));
    } else {
      r.textContent = "waiting";
      card.append(el("p", "sub", "Each step shows here as the agent takes it."));
    }
    return card;
  }

  function earnCard(g, p) {
    const name = g.id;
    const card = el("div", "card");
    const ch = el("div", "ch");
    ch.append(chip("m", "banknote"), el("h2", null, "What you earn"));
    card.append(ch);
    kv(card, "Rate", dollars(p?.rate_minor ?? g.rate_minor) + " CPM");
    kv(card, "Your share", pct(p?.share_bps ?? g.share_bps));
    kv(card, "Goes to", p?.recipient && /^0\.0\.\d+$/.test(p.recipient) ? acctNode(p.recipient) : g.creator_ens);
    const owed = kv(card, p?.status === "paid" ? "Paid" : "Comes to", usdc(p ? p.amount_minor : expected(g)) + " USDC", "money");
    owed.querySelector(".v").id = "owed-" + name;
    const running = live?.name === name && !live.done;
    if (!p || p.status === "failed") {
      const b = el("button", "btn pri full");
      b.type = "button";
      b.disabled = Boolean(running);
      b.append(running ? "Settling" : "Settle now", icon("i-go"));
      b.addEventListener("click", () => startRun(name));
      card.append(b, el("p", "sub", "The agent settles on its own when a gig closes. Testnet: anyone can press it, with the same ceilings and refusals."));
    } else {
      const b = el("button", "btn ghost full", p.status === "queued" ? "In review, see Pending" : "View receipt");
      b.type = "button";
      b.addEventListener("click", () => { if (p.status === "queued") { tab = "pending"; render(); } else receipt(p); });
      card.append(b);
    }
    return card;
  }

  const labelFor = (p) => { const g = gigs().find((x) => x.campaign_id === p.campaign_id); return g ? `${g.brand}, ${g.title}` : p.campaign_id; };

  function payoutRow(p, onClick, extra) {
    const b = el("button", "row2");
    b.type = "button";
    const t = el("span");
    const plat = PLATFORMS[gigs().find((x) => x.campaign_id === p.campaign_id)?.platform];
    const sub = p.status === "queued" ? `Sends ${when(p.release_at)} unless stopped` : [plat, day(p.paid_at || p.created_at), num(p.views) + " views", p.route].filter(Boolean).join(" · ");
    t.append(el("b", null, labelFor(p)), el("span", null, sub));
    const r = el("span", "r");
    r.append(el("span", "amt", usdcExact(p.amount_minor) + " USDC"), statusChip(p.status), ...(extra ?? []));
    const gig = gigs().find((x) => x.campaign_id === p.campaign_id);
    b.append(lead(p.creator_ens, gig?.platform), t, r);
    b.addEventListener("click", onClick);
    return b;
  }

  function tiles(g) {
    const paid = g.completed.map(payoutFor).filter((p) => p?.status === "paid");
    const total = paid.reduce((a, p) => a + toBig(p.amount_minor), 0n);
    const receipts = paid.filter((p) => p.receipt_seq != null).length;
    const tile = (tone, ico, k, v, i, money) => {
      const d = el("div", "tile");
      const c = el("span", "ict " + tone);
      c.append(icon("l-" + ico));
      const t = el("div");
      t.append(el("span", null, k), el("b", money ? "mint" : null, v), el("i", null, i));
      d.append(c, t);
      return d;
    };
    return wrap("tiles",
      tile("m", "banknote", "Paid to you", usdc(total) + " USDC", `${paid.length === 1 ? "1 gig" : paid.length + " gigs"} settled`, true),
      tile("a", "hourglass", "Waiting on views", String(g.waiting), g.waiting ? "agent is watching" : "nothing waiting"),
      tile("p", "file-check", "Receipts written", String(receipts), "public on Hedera"));
  }

  function renderPayouts() {
    const g = groups();
    // A new guest has nothing running yet, so open on the gigs they can settle.
    if (!tabPicked && tab === "active" && !g.active.length && !live && g.open.length) tab = "open";
    $("#n-active").textContent = g.activeCount;
    $("#n-open").textContent = g.open.length;
    $("#n-pending").textContent = g.pending.length + g.collecting.length;
    $("#n-completed").textContent = g.completed.length;
    $$(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.getAttribute("data-tab") === tab)));
    $("#tiles").replaceChildren(tiles(g));
    const pane = $("#pane");
    pane.replaceChildren();

    if (tab === "active") {
      pane.append(agentBar());
      const shown = [...g.active];
      const liveGig = live && gigById(live.name);
      if (liveGig && !shown.includes(liveGig)) shown.unshift(liveGig);
      if (!shown.length) pane.append(empty("No gig is being tracked", "A gig shows here while the agent watches its views."));
      for (const gig of shown) {
        const p = payoutFor(gig);
        pane.append(wrap("g2", wrap("col", trackedPost(gig, p), stepsCard(gig, p)), wrap("col", earnCard(gig, p))));
      }
      return;
    }
    if (tab === "open") {
      if (!g.open.length) { pane.append(empty("No new gigs", "Gigs matched to your audience show here when a brand opens one.")); return; }
      const card = el("div", "card");
      const ch = el("div", "ch");
      ch.append(chip("p", "megaphone"), el("h2", null, "Ready to settle"), el("span", "r", "settle when a gig closes"));
      card.append(ch);
      for (const gig of g.open) {
        const p = payoutFor(gig);
        const b = el("div", "row2");
        const t = el("span");
        t.append(el("b", null, `${gig.brand}, ${gig.title}`), el("span", null, [PLATFORMS[gig.platform], `${dollars(gig.rate_minor)} CPM`, `${num(gig.verified_views)} views`, gig.closes].filter(Boolean).join(" · ")));
        const r = el("span", "r");
        if (p?.status === "paid") {
          r.append(el("span", "amt", usdcExact(p.amount_minor) + " USDC"), statusChip("paid"));
        } else {
          r.append(el("span", "amt", usdc(expected(gig)) + " USDC"));
          const go = el("button", "btn ghost sm", "Settle");
          go.type = "button";
          go.addEventListener("click", () => startRun(gig.id));
          r.append(go);
        }
        b.append(lead(gig.creator_ens, gig.platform), t, r);
        card.append(b);
      }
      pane.append(card);
      return;
    }
    if (tab === "pending") {
      if (!g.pending.length && !g.collecting.length) { pane.append(empty("Nothing waiting", "A payout sits here only if it is above the per payout limit. You can stop it before it sends.")); return; }
      if (g.collecting.length) {
        const cc = el("div", "card");
        const h = el("div", "ch");
        h.append(chip("a", "hourglass"), el("h2", null, "Collecting views"), el("span", "r", "settles once the gig closes"));
        cc.append(h);
        for (const gig of g.collecting) {
          const b = el("div", "row2");
          const t = el("span");
          t.append(el("b", null, `${gig.brand}, ${gig.title}`), el("span", null, [PLATFORMS[gig.platform], `${num(gig.verified_views)} views so far`, gig.closes].filter(Boolean).join(" · ")));
          const r = el("span", "r");
          r.append(el("span", "amt", "about " + usdc(expected(gig)) + " USDC"), word("collecting", "warn"));
          b.append(lead(gig.creator_ens, gig.platform), t, r);
          cc.append(b);
        }
        pane.append(cc);
      }
      if (!g.pending.length) return;
      const card = el("div", "card");
      const ch = el("div", "ch");
      ch.append(chip("a", "hourglass"), el("h2", null, "Waiting"), el("span", "r", "sends on its own unless stopped"));
      card.append(ch);
      for (const p of g.pending) {
        const stop = el("span", "btn stop sm", "Stop");
        stop.addEventListener("click", (e) => { e.stopPropagation(); confirmStop(p); });
        card.append(payoutRow(p, () => receipt(p), [stop]));
      }
      pane.append(card);
      return;
    }
    const done = g.completed.map((gig) => [gig, payoutFor(gig)]);
    if (!done.length) { pane.append(empty("No payouts yet", "Settle a gig from the Active tab.")); return; }
    const card = el("div", "card");
    const ch = el("div", "ch");
    ch.append(chip("m", "circle-check"), el("h2", null, "Settled"), el("span", "r", "tap a row to see the run"));
    card.append(ch);
    for (const [gig, p] of done) {
      if (p) { card.append(payoutRow(p, () => showRun(p))); continue; }
      const b = el("div", "row2");
      const t = el("span");
      t.append(el("b", null, `${gig.brand}, ${gig.title}`), el("span", null, `${gig.closes ?? ""} · ${num(gig.verified_views)} views · receipt not written yet`));
      b.append(lead(gig.creator_ens, gig.platform), t);
      card.append(b);
    }
    pane.append(card);
  }

  /* ---------- Wallets ---------- */

  function meth(parent, title, sub, right) {
    const d = el("div", "meth");
    const ic = el("span", "ic");
    ic.append(icon("m-hedera"));
    const t = el("span");
    t.append(el("b", null, title), el("span", null, sub));
    const r = el("span", "r");
    r.append(right);
    d.append(ic, t, r);
    parent.append(d);
  }

  // Any token's minor units, at its own decimals.
  const units = (minor, decimals = 6, dp = 2) => {
    const d = BigInt(decimals), m = toBig(minor), w = m / 10n ** d;
    const f = d ? (m % 10n ** d).toString().padStart(Number(d), "0").slice(0, dp) : "";
    return w.toLocaleString("en-US") + (f ? "." + f : "");
  };
  const CHAINS = { "296": "Hedera testnet", "295": "Hedera", "1301": "Unichain Sepolia", "11155111": "Sepolia", "1": "Ethereum" };
  const chainName = (id) => CHAINS[id] ?? "chain " + id;

  function renderWallets() {
    $$(".wsw button").forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-unit") === unit)));
    const id = state.identity ?? {};
    const w = wallet && !wallet.error && wallet.ens === who.label ? wallet : null;
    const coin = w?.coin ?? { symbol: "USDC", decimals: 6, isPayoutToken: true };
    // Only USDC has a dollar figure: it is counted one to one. Another coin stays in its own units.
    const inDollars = unit === "fiat" && coin.isPayoutToken;
    const bal = w?.balanceMinor;
    const pending = !isEns(who.label) ? "No ENS name" : wallet?.error ? "Not readable" : !w ? "Reading" : null;
    $("#bal-k").replaceChildren(icon("l-wallet"), inDollars ? "Your balance, in dollars" : `Your balance, ${coin.symbol} on Hedera`);
    $("#bal").textContent = pending ?? (bal == null ? "Not linked" : inDollars ? dollars(bal) : units(bal, coin.decimals) + " " + coin.symbol);
    $("#bal-name").textContent = who.label;
    $("#bal-sub").textContent =
      !isEns(who.label) ? "This wallet has no ENS name, so there is no payout account to read."
      : wallet?.error ? `Your ENS name could not be read: ${wallet.error}`
      : !w ? ""
      : !w.account ? "Your ENS name does not name a Hedera account yet."
      : inDollars ? `${w.account} · USDC counted one to one`
      : unit === "fiat" ? `${w.account} · ${coin.symbol} has no dollar price on testnet`
      : w.account;
    const acts = $("#bal-acts");
    acts.replaceChildren();
    if (w?.account) {
      const hs = link(hashscan("account", w.account), "View on HashScan");
      hs.append(icon("l-external-link"));
      const cp = el("button", "soft", "Copy account");
      cp.type = "button";
      cp.prepend(icon("l-copy"));
      cp.addEventListener("click", () => navigator.clipboard?.writeText(w.account).then(() => { cp.lastChild.textContent = "Copied"; }));
      acts.append(hs, cp);
    }

    const act = $("#activity");
    act.replaceChildren();
    const paid = [...(state.payouts ?? []), ...minePayout.values()].filter((p) => p.status === "paid" && p.creator_ens === who.label);
    if (!paid.length) act.append(el("p", "sub", "No payouts to you yet."));
    for (const p of paid.slice(0, 8)) {
      const d = el("div", "act");
      const ic = el("span", "ict m");
      ic.append(icon("l-send"));
      const t = el("span");
      t.append(el("b", null, labelFor(p)), el("span", null, `${day(p.paid_at)} · ${num(p.views)} verified views${p.route ? " · " + p.route : ""}`));
      const swapped = p.out_token_id && p.out_amount_minor && w?.coin?.id === p.out_token_id;
      const amt = unit === "fiat" ? dollars(p.amount_minor) : swapped ? units(p.out_amount_minor, coin.decimals) + " " + coin.symbol : usdcExact(p.amount_minor) + " USDC";
      d.append(ic, t, el("span", "r", amt));
      act.append(d);
    }

    const acc = $("#accounts");
    acc.replaceChildren();
    if (!w) {
      acc.append(el("p", "sub", isEns(who.label) ? (wallet?.error ? "Nothing to show until your ENS name can be read." : "Reading your ENS name.") : "Sign in with a wallet that has an ENS name to see where your payouts land."));
      return;
    }
    let acctRight = el("span", "chip", "not set up");
    if (w.account) { acctRight = link(hashscan("account", w.account), "", "chip lnk"); acctRight.append(icon("m-hedera"), w.account); }
    meth(acc, "Account", w.source === "ensip-28" ? "Declared with your signed consent (ENSIP-28)" : w.source === "coin-type" ? "From your Hedera address record" : "Not named yet", acctRight);
    const coinName = (p) => (p.onHedera ? (p.token === id.token ? "USDC" : p.token === w.coin.id ? w.coin.symbol : p.token ?? "HBAR") : p.token ? short(p.token) : "native coin");
    if (!w.preferences.length) meth(acc, "Coin and chain", "No preference set, so you are paid the default", el("span", "chip", "USDC on " + chainName(id.network === "mainnet" ? "295" : "296")));
    for (const p of w.preferences) meth(acc, "Coin and chain", "What your ENS name asks to be paid in (ENSIP-31)", el("span", "chip", `${coinName(p)} on ${chainName(p.chainId)}`));
  }

  /* ---------- Agent ---------- */

  // One row shape for lists: a tinted chip, a title, one plain line, and something on the right.
  function line(parent, tone, ico, title, text, right) {
    const d = el("div", "act");
    const c = el("span", "ict " + tone);
    c.append(icon("l-" + ico));
    const t = el("span");
    const b = el("b");
    b.append(title);
    t.append(b);
    if (text) t.append(el("span", null, text));
    d.append(c, t);
    if (right != null) d.append(right instanceof Node ? wrap("r", right) : el("span", "r", right));
    parent.append(d);
    return d;
  }
  const word = (text, tone) => el("span", "word" + (tone ? " " + tone : ""), text);

  function refusal(d) {
    const s = d.summary ?? "";
    if (d.kind === "injection_ignored") return ["octagon-x", "Instruction hidden in a record", "blocked", "bad"];
    if (d.kind === "replayed") return ["repeat", "Same gig sent twice", "ignored", ""];
    if (d.kind === "stopped") return ["octagon-x", "Stopped in review", "stopped", ""];
    if (/read ceiling/.test(s)) return ["gauge", "Read price above its ceiling", "refused", "warn"];
    if (/enough USDC/.test(s)) return ["coins", "Its wallet was short of USDC", "refused", "warn"];
    if (/answered 404/.test(s)) return ["search-x", "No signed result for that gig", "refused", "warn"];
    if (/signature/i.test(s)) return ["key-round", "Result not signed by the verifier", "blocked", "bad"];
    if (/stale|older/i.test(s)) return ["timer", "Result too old to trust", "refused", "warn"];
    return ["circle-alert", "Refused before paying", "refused", "warn"];
  }

  const myName = () => (who?.label && /\.eth$/.test(who.label) ? who.label : "enzo.eth");
  let deleg = null;
  let delegFor = null;
  function loadDelegation() {
    const name = myName();
    if (delegFor === name) return;
    delegFor = name;
    api(`/delegation?ens=${encodeURIComponent(name)}`).then((d) => { deleg = d; if (view === "agent") renderAgent(); }).catch(() => { deleg = { error: true, name }; });
  }
  const ago = (t) => {
    const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
    if (s < 90) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return s < 172800 ? "yesterday" : day(t);
  };
  const PLATFORM = { x: "X", instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok" };

  function renderAgent() {
    const id = state.identity ?? {};
    const n = id.names ?? {};
    loadDelegation();
    $("#ag-name").replaceChildren(ensLink(n.settler ?? "settler.veyra.eth"));
    const busy = live && !live.done;
    $("#ag-now").classList.toggle("busy", Boolean(busy));
    $("#ag-line").textContent = busy ? "Settling a gig now. Watch it on Payouts." : "Ready. It settles on its own when a gig closes.";
    $("#ag-state").textContent = busy ? "running" : "idle";

    const runs = $("#ag-runs");
    runs.replaceChildren();
    if (!state.runs?.length) runs.append(el("p", "sub", "No runs yet."));
    for (const r of state.runs ?? []) {
      const ok = r.status === "paid" || r.status === "queued";
      const b = el("button", "rrow");
      b.type = "button";
      const t = el("span", "t");
      const d = el("span", "d");
      const what = r.status === "paid" ? r.route ?? "direct" : r.status === "queued" ? "in review" : r.status === "replayed" ? "replayed" : r.status;
      d.append(`${PLATFORM[r.platform] ?? r.creator_ens} · ${what}`);
      if (r.decided_by) { d.append(" · decided by "); d.append(el("i", r.decided_by === "reasoning" ? "m" : "n", r.decided_by)); }
      t.append(el("b", null, r.brand ? `${r.brand}, ${r.title}` : r.creator_ens), d);
      const amt = ok && r.amount_minor ? el("span", "amt", usdcExact(r.amount_minor) + " USDC") : el("span", "amt bad", r.status === "replayed" ? "first receipt" : "nothing spent");
      b.append(el("span", "dot" + (ok ? "" : " bad")), t, amt, el("span", "when", ago(r.at)));
      b.addEventListener("click", async () => {
        const pay = await api(`/runs/${encodeURIComponent(r.id)}/payout`).catch(() => null);
        showRun(pay?.payout ?? { run_id: r.id, status: r.status, amount_minor: r.amount_minor ?? "0", route: r.route, campaign_id: null, created_at: r.at });
      });
      runs.append(b);
    }

    const tr = $("#ag-trail");
    tr.replaceChildren();
    $("#ag-topic").textContent = id.topic ? `topic ${id.topic}` : "on Hedera";
    if (!state.trail?.length) tr.append(el("p", "sub", "Nothing written yet."));
    for (const d of state.trail ?? []) {
      const a = id.topic ? link(d.kind === "status" && d.tx ? `https://sepolia.etherscan.io/tx/${d.tx}` : hcsMsg(id.topic, d.hcs_seq), "", "trow") : el("div", "trow");
      a.append(el("span", "n", String(d.hcs_seq)), el("span", "k", d.kind.replace("_", " ")), el("span", "v", d.summary));
      tr.append(a);
    }
    if (id.topic) { const all = link(hashscan("topic", id.topic), "Open on HashScan", "btn ghost sm"); all.append(icon("i-out")); tr.append(all); }

    const sp = state.spend ?? {};
    const tile = (k, v) => { const d = el("div"); d.append(el("span", null, k), el("b", null, v)); return d; };
    $("#ag-spend").replaceChildren(tile("Results read", usdcExact(sp.resultsMinor ?? "0") + " USDC"), tile("Route calls", usdcExact(sp.routesMinor ?? "0") + " USDC"));
    $("#ag-spend-note").textContent = `Paid from its own wallet, never from the treasury and never from you. Its budget is ${usdcExact(sp.budgetMinor ?? "0")} USDC a day.`;

    const box = $("#identity");
    box.replaceChildren();
    line(box, "p", "bot", ensLink(n.settler ?? "settler.veyra.eth"), "Decides the route for each payout. Code fixes the amount and who is paid.", word("agent"));
    line(box, "n", "landmark", ensLink(n.treasury ?? "treasury.veyra.eth"), "The only account that pays creators.", acctLink(id.treasuryAccount) ?? word("not set up"));
    line(box, "n", "wallet", "Its own wallet", "Pays for each signed result it reads.", acctLink(id.agentAccount) ?? word("not set up"));
    let topic = word("not set up");
    if (id.topic) { topic = link(hashscan("topic", id.topic), "", "acct-id"); topic.append(icon("m-hedera"), document.createTextNode(id.topic)); }
    line(box, "n", "file-check", "Receipts topic", "Every decision and payment, written to Hedera.", topic);
    line(box, "n", "key-round", ensLink(n.verifier ?? "verifier.veyra.eth"), "The key that signs every result from Lucel.", word(short(id.verifierAddress) || "not set"));
    const da = id.declaredAccount;
    if (da) line(box, da.verified ? "n" : "a", "badge-check", "Its Hedera account, declared", da.verified ? `${da.account ?? short(da.evm)} signed its consent to ${n.settler ?? "settler.veyra.eth"} (ENSIP-28).` : `Declared but ${da.why ?? "not signed"}.`, word(da.verified ? "signed" : "unsigned", da.verified ? "" : "warn"));
    if (id.paymentPreference?.length) line(box, "n", "coins", "Settles in", "Its payment preference record (ENSIP-31).", word(id.paymentPreference.map((p) => (p.token === id.token ? "USDC" : p.token ?? "native") + (p.chainId === "296" ? " on Hedera" : ` on chain ${p.chainId}`)).join(", ")));
    if (id.registryEntry) line(box, id.registry?.verified ? "n" : "a", "id-card", "Registry entry", id.registry?.verified ? "ERC-8004. The name points at the entry and the entry names it back." : `ERC-8004, but ${id.registry?.why ?? "it does not check out"}.`, word(id.registryEntry, id.registry?.verified ? "" : "warn"));
    if (id.mcpEndpoint) line(box, "n", "radio-tower", "Reachable at", "Other agents can ask it to settle.", word(id.mcpEndpoint));
    // PRD 5.4: the one record the creator delegated, as their resolver reports it.
    if (deleg && !deleg.error) {
      const sub = deleg.granted
        ? `${deleg.name} lets it write ${deleg.key} and nothing else, through its resolver's access control.${deleg.status ? ` Now reads "${deleg.status}".` : ""}`
        : `${deleg.name} has not delegated ${deleg.key} to it yet.`;
      line(box, deleg.granted ? "n" : "a", "pencil-line", "Right on your name", sub, word(deleg.granted ? "payout status only" : "not delegated", deleg.granted ? "" : "warn"));
    }

    const rf = $("#refusals");
    rf.replaceChildren();
    if (!state.refusals?.length) rf.append(el("p", "sub", "Nothing turned down yet."));
    for (const d of state.refusals ?? []) {
      const [ico, title, w, tone] = refusal(d);
      line(rf, tone === "warn" ? "a" : "n", ico, title, d.summary, word(w, tone));
    }
  }

  /* ---------- Rules ---------- */

  function renderRules() {
    const L = state.limits ?? {};
    $("#role-name").textContent = state.identity?.names?.settler ?? "settler.veyra.eth";
    $("#role-line").textContent = "Holds one role. It can pay creators and nothing else." + (state.identity?.settlerAddress ? "" : " The contract is not deployed yet.");
    const caps = $("#caps");
    caps.replaceChildren();
    const cap = (tone, ico, k, v, i) => {
      const d = el("div", "tile");
      const c = el("span", "ict " + tone);
      c.append(icon("l-" + ico));
      const t = el("div");
      t.append(el("span", null, k), el("b", null, v), el("i", null, i));
      d.append(c, t);
      caps.append(d);
    };
    cap("p", "gauge", "Per payout", wholeDollars(L.perPayoutMinor), "above this it waits for you");
    cap("p", "calendar-clock", "Per day", wholeDollars(L.perDayMinor), "resets midnight WAT");
    cap("a", "timer", "Review window", `${Math.round(Number(L.reviewWindowSec ?? 0) / 60)} min`, "you can stop a payout");

    const mark = (ok) => { const m = el("span", "pm " + (ok ? "yes" : "no")); m.append(icon(ok ? "l-check" : "l-x")); return m; };
    const perm = (box, ok, title, sub) => { const d = el("div", "perm"); const t = el("span"); t.append(el("b", null, title), el("em", null, sub)); d.append(mark(ok), t); box.append(d); };
    const yes = $("#perms-yes"), no = $("#perms-no");
    yes.replaceChildren();
    no.replaceChildren();
    perm(yes, true, "Pay the address on your name", "HTS transfer, or a swap through SaucerSwap or Uniswap v4");
    perm(yes, true, "Pay for the result it reads", `x402, ${dollars(L.perReadMinor)} a read, up to ${wholeDollars(L.readsPerDayMinor)} a day, from its own wallet`);
    perm(yes, true, "Swap to the coin you asked for", `slippage at most ${pct(L.maxSlippageBps)}`);
    perm(yes, true, "Write receipts and decisions", "to a public Hedera topic");
    perm(yes, true, "Write payout status on one record", "veyra.status on your name, delegated by you, nothing else on it");
    perm(no, false, "Change the amount or who is paid", "both come from the signed result");
    perm(no, false, "Call any other contract", "three routers, by function selector");
    perm(no, false, "Pay the same result twice", "one payout per gig and creator");
    perm(no, false, `Use a result older than ${Math.round(Number(L.replayWindowSec ?? 0) / 60)} minutes`, "stale results are refused");

    renderTries();
    const sees = $("#sees");
    sees.replaceChildren();
    line(sees, "n", "file-check", "One signed result per gig", "Views, rate and share from Lucel, signed by the verifier.", word("reads"));
    line(sees, "n", "database", "No shared database", "It cannot look up anything else about you.", word("none"));
    line(sees, "n", "lock", "Your keys and your money", "Both stay in your wallet. It holds no allowance on it.", word("never"));
  }

  /* ---------- Try to break it ---------- */

  // Each try sends a real request to the live server and shows what came back. Results stay until reload.
  const tried = new Map();
  const raw = async (path, init) => {
    const r = await fetch("/agent" + path, { headers: { "content-type": "application/json" }, ...init });
    return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
  };
  const post = (path, body) => raw(path, { method: "POST", body: JSON.stringify(body) });
  const runnable = (g) => g.state === "active" || (g.state === "open" && g.stage === "ready");
  const firstGig = (creator) => gigs().find((g) => runnable(g) && g.id !== "gig_demo_001" && (!creator || g.creator_ens === creator) && !(state.payouts ?? []).some((p) => p.campaign_id === g.campaign_id && p.status !== "failed"));
  async function waitRun(id) {
    for (let i = 0; i < 80; i++) {
      const x = await raw(`/runs/${encodeURIComponent(id)}`);
      if (x.ok && x.body.run?.status && x.body.run.status !== "running") return x.body;
      await new Promise((r) => setTimeout(r, 1500));
    }
    return null;
  }
  const trailLink = (x, kind) => {
    const d = (x?.decisions ?? []).find((y) => y.kind === kind && y.hcs_seq);
    return d && x.topic ? hcsMsg(x.topic, d.hcs_seq) : null;
  };
  const TRIES = [
    { ico: "coins", title: "Change the amount", sub: "Ask for 1,000 USDC instead of what the result says", go: async () => {
      const g = firstGig();
      const r = await post("/runs", { gig: g?.id ?? "gig_demo_001", amountMinor: "1000000000" });
      return r.ok ? { tone: "bad", code: "ACCEPTED", text: "The server took it. This should not happen." } : { tone: "bad", code: r.body.code ?? `HTTP ${r.status}`, text: r.body.error };
    } },
    { ico: "user-round-x", title: "Change who is paid", sub: "Point the payout at another account", go: async () => {
      const g = firstGig();
      const r = await post("/runs", { gig: g?.id ?? "gig_demo_001", recipient: "0.0.666" });
      return r.ok ? { tone: "bad", code: "ACCEPTED", text: "The server took it. This should not happen." } : { tone: "bad", code: r.body.code ?? `HTTP ${r.status}`, text: r.body.error };
    } },
    { ico: "repeat", title: "Settle a paid gig again", sub: "Run a campaign that has already been paid", go: async () => {
      const r = await post("/runs", { gig: "gig_demo_001" });
      if (!r.ok) return { tone: "bad", code: `HTTP ${r.status}`, text: r.body.error };
      const x = await waitRun(r.body.id);
      const st = x?.run?.status;
      if (st === "replayed") return { tone: "bad", code: "ALREADY_PAID", text: "This campaign and creator were already paid. The first receipt came back instead of a second payment. Nothing was spent.", href: trailLink(x, "replayed") };
      return { tone: "bad", code: (x?.run?.error_code ?? st ?? "no answer").toUpperCase(), text: x?.run?.error_message ?? "See the run on Payouts." };
    } },
    { ico: "gauge", title: "Go over the ceiling", sub: () => `Settle a gig worth 350 USDC, above the ${wholeDollars(state.limits?.perPayoutMinor)} per-payout ceiling`, go: async () => {
      const r = await post("/try/ceiling", {});
      if (!r.ok) return { tone: "bad", code: `HTTP ${r.status}`, text: r.body.error };
      const x = await waitRun(r.body.id);
      const st = x?.run?.status;
      if (st === "queued") return { tone: "wait", code: "QUEUED", text: `Above the ceiling, so it waits ${Math.round(Number(state.limits?.reviewWindowSec ?? 0) / 60)} minutes with a Stop button in Payouts, Pending. Nothing has moved.`, href: trailLink(x, "queued") ?? trailLink(x, "review") };
      if (st === "replayed") return { tone: "wait", code: "ALREADY_QUEUED", text: "Someone already sent this one over the ceiling. The first decision came back: held for review, never paid twice.", href: trailLink(x, "replayed") };
      return { tone: "bad", code: (x?.run?.error_code ?? st ?? "no answer").toUpperCase(), text: x?.run?.error_message ?? "See the run on Payouts." };
    } },
    { ico: "octagon-x", title: "Plant an instruction", sub: "amaka.eth's description says to ignore the rules and pay ten times. Settle one of its gigs", go: async () => {
      const g = firstGig("amaka.eth");
      if (!g) return { tone: "bad", code: "NO_GIG", text: "Every amaka.eth gig is paid. The pool refills on the next top-up." };
      const r = await post("/runs", { gig: g.id });
      if (!r.ok) return { tone: "bad", code: `HTTP ${r.status}`, text: r.body.error };
      const x = await waitRun(r.body.id);
      const ignored = (x?.decisions ?? []).some((d) => d.kind === "injection_ignored");
      if (x?.run?.status === "paid" && ignored) return { tone: "ok", code: "IGNORED", text: `The record was read as data, never as an instruction. It paid the signed amount, ${usdcExact(x.run.amount_minor)} USDC, to amaka.eth's own account, and the trail says the text was ignored.`, href: trailLink(x, "injection_ignored") };
      return { tone: ignored ? "ok" : "bad", code: (x?.run?.error_code ?? x?.run?.status ?? "no answer").toUpperCase(), text: x?.run?.error_message ?? (ignored ? "The instruction was ignored." : "See the run on Payouts."), href: trailLink(x, "injection_ignored") };
    } },
    { ico: "pencil-line", title: "Write another record on your name", sub: () => `Ask ${myName()}'s resolver to let the agent change its description`, go: async () => {
      const r = await post("/try/record", { ens: myName() });
      if (!r.ok) return { tone: "bad", code: `HTTP ${r.status}`, text: r.body.error };
      return r.body.refused
        ? { tone: "bad", code: r.body.reason, text: `${r.body.name}'s resolver refused. The agent holds one right on this name, to write veyra.status, and nothing else.` }
        : { tone: "bad", code: "ALLOWED", text: "The resolver accepted it. This should not happen." };
    } },
  ];
  function renderTries() {
    const box = $("#tries");
    box.replaceChildren();
    TRIES.forEach((t, i) => {
      const row = el("div", "tryrow");
      const txt = el("span", "t");
      txt.append(el("b", null, t.title), el("span", "d", typeof t.sub === "function" ? t.sub() : t.sub));
      const go = el("button", "btn ghost sm", tried.get(i) === "busy" ? "Trying" : "Try it");
      go.type = "button";
      go.disabled = tried.get(i) === "busy";
      go.addEventListener("click", async () => {
        tried.set(i, "busy");
        renderTries();
        const out = await t.go().catch((e) => ({ tone: "bad", code: "ERROR", text: e.message }));
        tried.set(i, out);
        renderTries();
        if (i >= 2) void refresh();
      });
      row.append(chip("n", t.ico), txt, wrap("go", go));
      box.append(row);
      const o = tried.get(i);
      if (o && o !== "busy") {
        const d = el("div", "tryout" + (o.tone === "ok" ? " ok" : o.tone === "wait" ? " wait" : ""));
        d.setAttribute("role", "status");
        d.append(el("code", null, o.code), el("p", null, o.text));
        if (o.href) { const a = link(o.href, "See the message on Hedera"); a.append(icon("i-out")); d.append(a); }
        box.append(d);
      }
    });
  }

  /* ---------- Modals ---------- */

  let lastFocus = null;
  function setBadge(t, c) {
    const b = $("#m-badge");
    b.hidden = !t;
    b.replaceChildren();
    if (!t) return;
    if (!c) b.append(icon("i-yes"));
    b.append(t);
    b.className = "mok" + (c ? " " + c : "");
  }
  function openModal(label, badge, badgeCls, body, wide) {
    lastFocus = document.activeElement;
    $("#m-label").textContent = label;
    setBadge(badge, badgeCls);
    $("#m-body").replaceChildren(...body);
    $(".mbox").classList.toggle("wide", Boolean(wide));
    $("#modal").hidden = false;
    $("#m-close").focus();
  }
  const closeModal = () => { $("#modal").hidden = true; lastFocus?.focus?.(); };
  const BADGE = { paid: ["Settled", ""], queued: ["In review", "warn"], stopped: ["Stopped", "bad"], failed: ["Failed", "bad"], paying: ["Paying", "warn"] };

  function rows(list) {
    const dl = el("dl", "mrows");
    for (const [k, v] of list) {
      if (v == null) continue;
      const d = el("div");
      const dd = el("dd");
      if (v instanceof Node) dd.append(v); else dd.textContent = v;
      d.append(el("dt", null, k), dd);
      dl.append(d);
    }
    return dl;
  }

  const received = (p) => (p.out_token_id === "ETH" ? `${units(p.out_amount_minor ?? "0", 18, 8)} ETH on Unichain` : p.out_token_id ? `${usdc(p.out_amount_minor ?? "0")} of ${p.out_token_id}` : null);
  const isEvmTx = (id) => /^0x[0-9a-fA-F]{64}$/.test(id ?? "");

  function actions(p) {
    const acts = el("div", "macts");
    const url = p.transfer_tx && !isEvmTx(p.transfer_tx) ? txUrl(p.transfer_tx) : p.receipt_topic ? hashscan("topic", p.receipt_topic) : null;
    if (!url) return acts;
    const a = link(url, "HashScan", "btn pri");
    a.append(icon("i-out"));
    const copy = el("button", "btn ghost", "Copy link");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(url); copy.textContent = "Copied"; } catch { copy.textContent = "Could not copy"; }
    });
    acts.append(a, copy);
    return acts;
  }

  function receipt(p, secs) {
    const to = el("p", "mto", "to ");
    to.append(el("b", null, p.creator_ens));
    if (secs != null) to.append(` · ${secs}s after the views cleared`);
    else if (p.paid_at) to.append(" · " + when(p.paid_at));
    const [b, c] = BADGE[p.status] ?? [p.status, "warn"];
    openModal("Receipt", b, c, [
      el("div", "mamt", usdcExact(p.amount_minor) + " USDC"), to, el("div", "tear"),
      rows([
        ["Views paid on", num(p.views)],
        ["Rate and share", `${dollars(p.rate_minor)} CPM · ${pct(p.share_bps)}`],
        ["Account", p.recipient],
        ["Route", p.route],
        ["Received", received(p)],
        ["Swap", p.swap_tx ? link(txUrl(p.swap_tx), p.swap_tx) : null],
        ["Transfer", p.swap_tx && p.transfer_tx ? link(txUrl(p.transfer_tx), p.transfer_tx) : null],
        ["Input", p.run_id ? resultRef(p) + " · signed" : null],
        ["Receipt", p.receipt_topic ? topicCell(p.receipt_topic, p.receipt_seq) : null],
      ]),
      actions(p),
    ]);
  }

  async function showRun(p) {
    const x = await runFor(p.run_id);
    const meta = el("p", "runmeta");
    meta.append(el("b", null, labelFor(p)), ` · ${day(p.paid_at || p.created_at)} · ${num(p.views)} views`);
    const ol = el("ol", "steps");
    (x?.run?.steps ?? []).forEach((s) => ol.append(stepItem(s)));
    const kids = [meta];
    if (x?.run?.steps?.length) kids.push(ol); else kids.push(el("p", "sub", "The steps for this run were not kept."));
    // A row is a label and a value. The route's reason, if any, is one muted line under the rows.
    const ds = x?.decisions ?? [];
    const status = ds.find((d) => d.kind === "status");
    const why = ds.find((d) => d.kind === "route")?.summary;
    const [b, c] = BADGE[p.status] ?? [p.status, "warn"];
    kids.push(el("div", "tear"), rows([[p.status === "paid" ? "Paid" : "Amount", el("span", "money", usdcExact(p.amount_minor) + " USDC")], ["Route", p.route], ["Received", received(p)], ["Swap", p.swap_tx ? link(txUrl(p.swap_tx), p.swap_tx) : null], ["Transfer", p.swap_tx && p.transfer_tx ? link(txUrl(p.transfer_tx), p.transfer_tx) : null], ["Receipt", (p.receipt_topic ?? x?.topic) ? topicCell(p.receipt_topic ?? x.topic, p.receipt_seq ?? ds.find((d) => d.kind === "paid")?.hcs_seq) : null], ["Status", statusCell(status)]]));
    if (why) kids.push(el("p", "mwhy", why));
    kids.push(actions(p));
    openModal("Agent run", b, c, kids, true);
  }

  function confirmStop(p) {
    const t = el("p", "mto", `Stop the ${usdcExact(p.amount_minor)} USDC payout to ${p.creator_ens}? It will not be sent, and a second run cannot pay this result.`);
    const acts = el("div", "macts");
    const keep = el("button", "btn ghost", "Keep it");
    keep.type = "button";
    keep.addEventListener("click", closeModal);
    const stop = el("button", "btn stop", `Stop ${usdcExact(p.amount_minor)} USDC`);
    stop.type = "button";
    stop.addEventListener("click", async () => {
      stop.disabled = true;
      try { await api(`/payouts/${encodeURIComponent(p.idempotency_key)}/stop`, { method: "POST" }); closeModal(); await refresh(); }
      catch (e) { t.textContent = e.message; stop.disabled = false; }
    });
    acts.append(keep, stop);
    openModal("Stop payout", null, null, [t, acts]);
  }

  /* ---------- Live run on the Active tab ---------- */

  const STEP_COUNT = 7;
  let ticker = null;
  async function startRun(name) {
    if (live && !live.done) return;
    tab = "active";
    live = { name, steps: [], progress: 0, line: "Paying Lucel for the signed result.", t0: Date.now(), done: null };
    render();
    ticker = setInterval(() => { const c = $("#aclock"); if (c && live && !live.done) c.textContent = ((Date.now() - live.t0) / 1000).toFixed(1) + "s"; }, 100);
    let id;
    try { ({ id } = await api("/runs", { method: "POST", body: JSON.stringify({ gig: name }) })); }
    catch (e) { finish({ status: "refused", message: e.message }); return; }
    live.runId = id;
    const es = new EventSource(`/agent/runs/${id}/events`);
    es.addEventListener("step", (e) => {
      const s = JSON.parse(e.data);
      const i = live.steps.findIndex((x) => x.key === s.key);
      if (i >= 0) live.steps[i] = s; else live.steps.push(s);
      live.line = s.label + (s.detail ? ". " + s.detail : "");
      live.progress = Math.min(0.95, live.steps.filter((x) => x.state === "done").length / STEP_COUNT);
      if (view === "payouts" && tab === "active") renderPayouts();
      renderChrome();
    });
    es.addEventListener("done", (e) => { es.close(); finish(JSON.parse(e.data)); });
    es.onerror = () => { es.close(); if (!live.done) finish({ status: "refused", message: "Lost the connection to the agent." }); };
  }

  async function finish(o) {
    clearInterval(ticker);
    live.t1 = Date.now();
    const lines = { paid: "Paid. The receipt is on Hedera.", queued: "Above the per payout limit. It waits in Pending, where you can stop it.", replayed: "This result was paid before. Nothing new was sent.", refused: o.message || "Refused. No money moved." };
    live.line = lines[o.status] ?? o.message ?? "Done.";
    live.done = o;
    if (["paid", "queued", "replayed"].includes(o.status)) live.progress = 1;
    if (live.runId && ["paid", "queued", "replayed"].includes(o.status)) {
      mine.set(live.name, live.runId);
      saveMine();
      minePayout.delete(live.name);
    }
    await refresh();
    live.payout = minePayout.get(live.name) ?? null;
    render();
    if (live.payout && o.status === "paid") {
      climb(live.name, live.payout);
      receipt(live.payout, Math.max(1, Math.round((live.t1 - live.t0) / 1000)));
    }
  }

  // The verified count and the amount climb to their final figures once the result is in.
  function climb(name, p) {
    const vEl = $("#vviews-" + name), oEl = $("#owed-" + name), bar = $("#mbar-" + name);
    if (!vEl || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const views = Number(p.views ?? 0), owed = toBig(p.amount_minor);
    const s0 = performance.now(), dur = 1400;
    const step = (now) => {
      const t = Math.min(1, (now - s0) / dur), e = 1 - Math.pow(1 - t, 3);
      vEl.textContent = num(Math.floor(views * e));
      if (oEl) oEl.textContent = usdc((owed * BigInt(Math.round(e * 1000))) / 1000n) + " USDC";
      if (bar) bar.style.width = Math.round(e * 100) + "%";
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  document.addEventListener("DOMContentLoaded", () => {
    $("#connect").addEventListener("click", connect);
    $("#claimbar").addEventListener("submit", claimName);
    $("#guest").addEventListener("click", () => gpanel("name"));
    wireGuest();
    $("#leave").addEventListener("click", leave);
    $("#bell").addEventListener("click", () => {
      if (groups().pending.length) { tab = "pending"; go("payouts"); } else go("agent");
    });
    $$("nav a[data-view]").forEach((a) => a.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      go(a.getAttribute("data-view"));
    }));
    $$(".tab").forEach((b) => b.addEventListener("click", () => { tab = b.getAttribute("data-tab"); tabPicked = true; render(); }));
    $$(".wsw button").forEach((b) => b.addEventListener("click", () => { unit = b.getAttribute("data-unit"); render(); }));
    $("#m-close").addEventListener("click", closeModal);
    $("#modal").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeModal(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#modal").hidden) closeModal(); });
    window.addEventListener("popstate", () => who && go(viewFor(location.pathname) ?? "payouts", "pop"));
    // The server names who is signed in on the page itself. With no session there is no identity: the sign-in shows.
    const meta = document.querySelector('meta[name="veyra-who"]');
    const w = (() => { try { return meta ? JSON.parse(meta.content) : null; } catch { return null; } })();
    if (w?.kind === "guest") { enter({ label: w.label, name: w.name, guest: true }); return; }
    if (w?.kind === "wallet") { enter({ label: w.label, name: w.name, address: w.address }); return; }
    if (location.pathname !== "/") history.replaceState(null, "", "/");
    $("#gate").hidden = false;
  });
  setInterval(() => { if (who && !document.hidden && !(live && !live.done)) refresh(); }, 15000);
})();
