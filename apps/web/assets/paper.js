"use strict";
(() => {
  const links = [...document.querySelectorAll("aside.nav a, .toc a")];
  const heads = [...document.querySelectorAll("main h2[id]")];
  const sync = () => {
    const y = window.scrollY + 120;
    let cur = heads[0];
    for (const h of heads) if (h.offsetTop <= y) cur = h;
    if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 2) cur = heads[heads.length - 1];
    for (const a of links) {
      const on = a.getAttribute("href") === "#" + cur.id;
      a.classList.toggle("on", on);
      if (on) a.setAttribute("aria-current", "location"); else a.removeAttribute("aria-current");
    }
  };
  // Section links scroll without writing a hash, so the address stays /whitepaper. An old link that
  // carried one still lands on its section, then the hash is dropped.
  const to = (id, smooth) => { const h = document.getElementById(id); if (h) h.scrollIntoView({ behavior: smooth ? "smooth" : "auto" }); };
  document.addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href^="#"]') : null;
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    to(a.getAttribute("href").slice(1), true);
  });
  if (location.hash) { const id = decodeURIComponent(location.hash.slice(1)); history.replaceState(null, "", location.pathname + location.search); to(id, false); }
  window.addEventListener("scroll", sync, { passive: true });
  sync();
})();
