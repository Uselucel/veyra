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
  window.addEventListener("scroll", sync, { passive: true });
  sync();
})();
