/* =============================================================================
   discovery.js — discovery questions, answers and notes on the diagram

   Every box gets a small badge (top-right): a count of open questions, a tick
   when answered or noted, or a faint "+" on hover. Clicking it opens a popover
   with that box's questions, a notes field and quick-add. A side panel (the
   DISCOVERY tab, or press D) lists everything with filters, takes ad-hoc
   questions, and exports Markdown / JSON (JSON imports back).

   Saved in this browser (localStorage) under ARCH_DISCOVERY.key — export after
   each session. Hidden in print.

   Config (optional): window.ARCH_DISCOVERY = {
     key: "acme-discovery-v1",
     title: "Acme — Discovery answers",            // Markdown export heading
     regionNames: { "*": "Program", us: "US hub" },
     categories: ["Sizing", "Architecture", "Workflow", "Compliance"],
     seeds: [ { id, r: region | "*", s: stage | null, n: nodeId | null,
                cat, q, why, who } ]
   }
   Single-diagram pages use region "main".
   See references/discovery.md.
   ========================================================================== */
(function () {
  "use strict";
  if (/[?&]print=1/.test(location.search)) return;

  var CFG = window.ARCH_DISCOVERY || {};
  var KEY = CFG.key || ("arch-discovery:" + location.pathname);
  var CATS = CFG.categories || ["Sizing", "Architecture", "Workflow", "Compliance"];
  var MULTI = !!window.ARCH_REGIONS;            // multi-region page (region-nav.js) vs single diagram
  var RNAME = Object.assign({ map: "Deployment map", main: "Diagram", "*": "Program" }, CFG.regionNames || {});
  var SEEDS = (CFG.seeds || []).map(function (q) {
    return { id: String(q.id), r: q.r || (MULTI ? "*" : "main"), s: q.s == null ? null : +q.s, n: q.n || null,
             cat: CATS.indexOf(q.cat) >= 0 ? q.cat : CATS[0], who: q.who || "", q: String(q.q), why: q.why || "" };
  });

  /* ------------------------------------------------------------- state */
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  var st = load(); st.ans = st.ans || {}; st.adhoc = st.adhoc || []; st.notes = st.notes || {};
  function save() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} paintBadge(); dotsDirty = true; }
  function boxQs(r, id) { return allQs().filter(function (q) { return q.r === r && q.n === id; }); }
  function noteOf(r, id) { var n = st.notes[r + ":" + id]; return n && n.text && n.text.trim() ? n : null; }
  function allQs() { return SEEDS.concat(st.adhoc); }
  function answered(q) { var a = st.ans[q.id]; return !!(a && a.text && a.text.trim()); }

  function ctx() {
    if (!MULTI) { var sm = location.hash.match(/(\d+)/); return { r: "main", s: sm ? +sm[1] : null }; }
    var h = location.hash.replace(/^#/, ""), m = h.match(/^([a-z]+)(?:\/(\d+))?/);
    if (!m || m[1] === "map" || m[1] === "") return { r: "map", s: null };
    return { r: m[1] === "china" ? "cn" : m[1], s: m[2] ? +m[2] : null };
  }
  function inView(q, c) {
    if (q.r === "*") return c.r === "map" || !MULTI;
    if (c.r === "map") return false;
    if (q.r !== c.r) return false;
    if (q.s == null || c.s == null) return true;
    var max = 0; allQs().forEach(function (x) { if (x.r === c.r && x.s > max) max = x.s; });
    return q.s === c.s || c.s > max;            // the final stage shows everything
  }

  /* ------------------------------------------------------------- styles */
  var css = [
    ".dq,.dq *,.dq-tab{font-family:inherit}",
    ".dq-tab{position:fixed;right:0;top:45%;z-index:60;writing-mode:vertical-rl;transform:rotate(180deg);background:#11567F;color:#fff;border:0;border-radius:0 6px 6px 0;padding:14px 7px;font:700 10px/1 system-ui,sans-serif;letter-spacing:.14em;cursor:pointer}",
    ".dq-tab b{display:inline-block;margin-top:8px;background:#29B5E8;border-radius:9px;padding:4px 2px;font-size:10px}",
    ".dq{position:fixed;top:0;right:0;bottom:0;width:440px;max-width:94vw;z-index:70;background:#fff;border-left:1px solid #E3E8ED;box-shadow:-12px 0 32px rgba(15,26,36,.10);display:flex;flex-direction:column;transform:translateX(100%);transition:transform .22s ease;font-size:13px;color:#0F1A24}",
    ".dq.on{transform:none}",
    ".dq-h{padding:16px 18px 10px;border-bottom:1px solid #E3E8ED}",
    ".dq-h .k{font-size:10px;font-weight:700;letter-spacing:.14em;color:#11567F;text-transform:uppercase}",
    ".dq-h h3{margin:4px 0 8px;font-size:18px;letter-spacing:-.01em}",
    ".dq-x{position:absolute;top:12px;right:14px;border:0;background:none;font-size:20px;color:#6B7785;cursor:pointer}",
    ".dq-f{display:flex;flex-wrap:wrap;gap:6px}",
    ".dq-f button{border:1px solid #E3E8ED;background:#fff;border-radius:12px;padding:3px 10px;font:600 11px system-ui,sans-serif;color:#334;cursor:pointer}",
    ".dq-f button.on{background:#11567F;border-color:#11567F;color:#fff}",
    ".dq-l{flex:1;overflow:auto;padding:8px 18px 18px}",
    ".dq-g{margin:14px 0 4px;font-size:10px;font-weight:700;letter-spacing:.14em;color:#6B7785;text-transform:uppercase}",
    ".dq-q{border:1px solid #E3E8ED;border-left:3px solid #29B5E8;border-radius:3px;padding:10px 12px;margin:8px 0}",
    ".dq-q.done{border-left-color:#00A88B}",
    ".dq-q.adhoc{border-left-color:#D9A400}",
    ".dq-q .m{display:flex;gap:8px;font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#11567F}",
    ".dq-q .m .who{color:#6B7785;letter-spacing:.04em;text-transform:none;font-weight:600}",
    ".dq-q .m .del{margin-left:auto;border:0;background:none;color:#B23E73;cursor:pointer;font:600 11px system-ui,sans-serif}",
    ".dq-q p{margin:5px 0 2px;font-weight:600;line-height:1.35}",
    ".dq-q .why{font-size:11.5px;color:#6B7785;margin-bottom:6px}",
    ".dq textarea,.dq input,.dq select{width:100%;box-sizing:border-box;border:1px solid #D4DCE3;border-radius:3px;padding:6px 8px;font:13px/1.4 system-ui,sans-serif;color:#0F1A24;background:#FBFCFD}",
    ".dq textarea{min-height:44px;resize:vertical}",
    ".dq-q .ts{font-size:10.5px;color:#8A96A3;margin-top:3px}",
    ".dq-add{border-top:1px solid #E3E8ED;padding:12px 18px;display:none;grid-template-columns:1fr 1fr;gap:6px}",
    ".dq-add.on{display:grid}",
    ".dq-add textarea{grid-column:1/3;min-height:38px}",
    ".dq-add .row{grid-column:1/3;display:flex;gap:6px}",
    ".dq-b{border:1px solid #11567F;background:#11567F;color:#fff;border-radius:3px;padding:6px 10px;font:700 10.5px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;white-space:nowrap}",
    ".dq-b.ghost{background:#fff;color:#11567F}",
    ".dq-e{padding:10px 18px 14px;display:flex;gap:6px;flex-wrap:wrap;border-top:1px solid #E3E8ED;background:#F7F9FB}",
    ".dq-e .n{margin-left:auto;align-self:center;font-size:11px;color:#6B7785}",
    ".dqp{position:fixed;z-index:80;width:380px;max-width:92vw;max-height:78vh;display:none;flex-direction:column;background:#fff;border:1px solid #D4DCE3;border-radius:6px;box-shadow:0 16px 40px rgba(15,26,36,.18);font:13px/1.4 system-ui,sans-serif;color:#0F1A24}",
    ".dqp.on{display:flex}",
    ".dqp .dq-h{padding:12px 14px 8px}",
    ".dqp .dq-h h3{margin:3px 0 0;font-size:16px}",
    ".dqp .dq-l{padding:4px 14px 10px;flex:1;min-height:0;overflow:auto}",
    ".dqp textarea,.dqp input,.dqp select{width:100%;box-sizing:border-box;border:1px solid #D4DCE3;border-radius:3px;padding:6px 8px;font:13px/1.4 system-ui,sans-serif;color:#0F1A24;background:#FBFCFD}",
    ".dqp textarea{min-height:40px;resize:vertical}",
    ".dqp .nt{min-height:64px;background:#FFFBEB;border-color:#F0DB9A}",
    ".dqp .addq{display:grid;grid-template-columns:1fr 112px auto;gap:6px;padding:10px 14px;border-top:1px solid #E3E8ED;background:#F7F9FB}",
    ".dqp .ft{display:flex;justify-content:space-between;padding:0 14px 10px;background:#F7F9FB;font-size:11px;color:#6B7785}",
    ".dqp .ft a{color:#11567F;font-weight:650;cursor:pointer}",
    "g.dq-dot{cursor:pointer}",
    "g.dq-dot.empty{opacity:0;transition:opacity .15s}",
    "g.node:hover g.dq-dot.empty,g.dq-dot.empty:focus{opacity:1}",
    "@media (hover:none){g.dq-dot.empty{opacity:.8}}",
    "@media print{.dq,.dq-tab,.dqp,g.dq-dot{display:none!important}}"
  ].join("");
  var sEl = document.createElement("style"); sEl.textContent = css; document.head.appendChild(sEl);

  /* ------------------------------------------------------------- DOM */
  function h(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  var tab = h("button", "dq-tab"); tab.setAttribute("aria-label", "Open discovery questions (D)");
  tab.appendChild(document.createTextNode("DISCOVERY ")); var badge = h("b"); tab.appendChild(badge);
  var panel = h("aside", "dq"); panel.setAttribute("aria-label", "Discovery questions");
  document.body.appendChild(tab); document.body.appendChild(panel);

  var head = h("div", "dq-h"), kick = h("div", "k"), ttl = h("h3"), filt = h("div", "dq-f");
  var close = h("button", "dq-x", "\u00d7"); close.setAttribute("aria-label", "Close");
  head.appendChild(close); head.appendChild(kick); head.appendChild(ttl); head.appendChild(filt);
  var list = h("div", "dq-l");

  // ad-hoc question form
  var add = h("div", "dq-add");
  var aq = h("textarea"); aq.placeholder = "Add a question raised in the room\u2026";
  var acat = h("select"); CATS.forEach(function (c) { var o = h("option", null, c); acat.appendChild(o); });
  var awho = h("input"); awho.placeholder = "Who answers (optional)";
  var aans = h("textarea"); aans.placeholder = "Answer, if you already have it (optional)";
  var arow = h("div", "row"); var abtn = h("button", "dq-b", "Add question");
  arow.appendChild(abtn);
  [aq, acat, awho, aans, arow].forEach(function (e) { add.appendChild(e); });

  // export / import
  var ex = h("div", "dq-e");
  var bAdd = h("button", "dq-b", "+ Question"), bMd = h("button", "dq-b ghost", "Export Markdown"), bJs = h("button", "dq-b ghost", "Export JSON"), bIn = h("button", "dq-b ghost", "Import");
  var file = h("input"); file.type = "file"; file.accept = "application/json"; file.style.display = "none";
  var count = h("span", "n");
  [bAdd, bMd, bJs, bIn, file, count].forEach(function (e) { ex.appendChild(e); });

  [head, list, add, ex].forEach(function (e) { panel.appendChild(e); });

  /* ------------------------------------------------------------- render */
  var scope = "view", cat = "All";
  function paintFilters() {
    filt.innerHTML = "";
    [["view", "This view"], ["all", "All questions"], ["open", "Open only"]].forEach(function (p) {
      var b = h("button", scope === p[0] ? "on" : "", p[1]); b.onclick = function () { scope = p[0]; render(); }; filt.appendChild(b);
    });
    ["All"].concat(CATS).forEach(function (c) {
      var b = h("button", cat === c ? "on" : "", c); b.onclick = function () { cat = c; render(); }; filt.appendChild(b);
    });
  }
  var inPop = false, LABELS = {};
  function labelOf(r, id) { return LABELS[r + ":" + id] || (st.notes[r + ":" + id] || {}).label || ""; }
  function card(q) {
    var a = st.ans[q.id] || {};
    var el = h("div", "dq-q" + (answered(q) ? " done" : "") + (q.adhoc ? " adhoc" : ""));
    var m = h("div", "m"); m.appendChild(h("span", null, q.cat + (q.adhoc ? " \u00b7 Added" : "")));
    if (q.adhoc) {
      var del = h("button", "del", "Remove"); m.appendChild(del);
      del.onclick = function () {
        if (!confirm("Remove this question and its answer?")) return;
        st.adhoc = st.adhoc.filter(function (x) { return x.id !== q.id; }); delete st.ans[q.id]; save(); render(); if (popAt) paintPop();
      };
    }
    if (q.n && !inPop) { var lb = labelOf(q.r, q.n); if (lb) m.appendChild(h("span", "who", "\u2192 " + lb)); }
    el.appendChild(m); el.appendChild(h("p", null, q.q));
    if (q.why) el.appendChild(h("div", "why", q.why));
    var ta = h("textarea"); ta.placeholder = "Answer\u2026"; ta.value = a.text || "";
    var ts = h("div", "ts", a.at ? "Saved " + new Date(a.at).toLocaleString() : "");
    ta.oninput = function () {
      st.ans[q.id] = { text: ta.value, at: Date.now(), where: ctxLabel(ctx()) }; save();
      el.classList.toggle("done", !!ta.value.trim()); ts.textContent = "Saved " + new Date().toLocaleString();
    };
    el.appendChild(ta); el.appendChild(ts);
    return el;
  }
  function rname(r) { return RNAME[r] || (window.ARCH_REGIONS && ARCH_REGIONS[r] && ARCH_REGIONS[r].name) || r; }
  function ctxLabel(c) { return rname(c.r) + (c.s ? " \u00b7 stage " + c.s : ""); }
  function pick() {
    var c = ctx();
    return allQs().filter(function (q) {
      if (cat !== "All" && q.cat !== cat) return false;
      if (scope === "view") return inView(q, c);
      if (scope === "open") return !answered(q);
      return true;
    });
  }
  function render() {
    var c = ctx(); paintFilters();
    kick.textContent = "Discovery \u00b7 " + ctxLabel(c);
    ttl.textContent = scope === "view" ? "Questions for this view" : scope === "open" ? "Open questions" : "All questions";
    list.innerHTML = "";
    var qs = pick(), groups = {};
    qs.forEach(function (q) { var g = rname(q.r); (groups[g] = groups[g] || []).push(q); });
    Object.keys(groups).forEach(function (g) {
      if (scope !== "view" || Object.keys(groups).length > 1) list.appendChild(h("div", "dq-g", g));
      groups[g].forEach(function (q) { list.appendChild(card(q)); });
    });
    if (!qs.length) list.appendChild(h("div", "dq-g", "No questions here yet \u2014 add one below."));
    paintBadge();
  }
  function paintBadge() {
    var c = ctx(), open = allQs().filter(function (q) { return inView(q, c) && !answered(q); }).length;
    badge.textContent = open; badge.style.display = open ? "" : "none";
    var all = allQs(), done = all.filter(answered).length;
    count.textContent = done + " of " + all.length + " answered";
  }

  /* ------------------------------------------------------------- actions */
  bAdd.onclick = function () { var on = !add.classList.contains("on"); add.classList.toggle("on", on); bAdd.textContent = on ? "Cancel" : "+ Question"; if (on) aq.focus(); };
  abtn.onclick = function () {
    var txt = aq.value.trim(); if (!txt) { aq.focus(); return; }
    var c = ctx(), id = "a" + Date.now().toString(36);
    st.adhoc.push({ id: id, r: c.r === "map" ? "*" : c.r, s: c.s, cat: acat.value, who: awho.value.trim(), q: txt, adhoc: true, at: Date.now() });
    if (aans.value.trim()) st.ans[id] = { text: aans.value.trim(), at: Date.now(), where: ctxLabel(c) };
    aq.value = awho.value = aans.value = ""; add.classList.remove("on"); bAdd.textContent = "+ Question"; save(); scope = "view"; cat = "All"; render();
  };

  function download(name, text, type) {
    var a = document.createElement("a"), url = URL.createObjectURL(new Blob([text], { type: type }));
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function stamp() { return new Date().toISOString().slice(0, 10); }
  bMd.onclick = function () {
    var out = ["# " + (CFG.title || (document.title + " \u2014 Discovery answers")), "", "_Exported " + new Date().toLocaleString() + "_", ""];
    var order = ["*", "main"].concat(Object.keys(window.ARCH_REGIONS || {}));
    allQs().forEach(function (q) { if (order.indexOf(q.r) < 0) order.push(q.r); });
    order.forEach(function (r) {
      var qs = allQs().filter(function (q) { return q.r === r; });
      var hasNotes = Object.keys(st.notes).some(function (k) { return k.split(":")[0] === r; });
      if (!qs.length && !hasNotes) return;
      out.push("## " + (RNAME[r] || (window.ARCH_REGIONS && ARCH_REGIONS[r] && ARCH_REGIONS[r].name) || r), "");
      CATS.forEach(function (c) {
        var cq = qs.filter(function (q) { return q.cat === c; }); if (!cq.length) return;
        out.push("### " + c, "");
        cq.forEach(function (q) {
          var a = st.ans[q.id], lb = q.n ? labelOf(q.r, q.n) : "";
          out.push("- **" + q.q + "**" + (lb ? " \u2014 " + lb : "") + (q.who ? " _(" + q.who + ")_" : "") + (q.adhoc ? " `added`" : ""));
          out.push("  - " + (a && a.text && a.text.trim() ? a.text.trim().replace(/\n/g, "\n    ") : "_Open_"));
        });
        out.push("");
      });
      var notes = Object.keys(st.notes).filter(function (k) { return k.split(":")[0] === r && noteOf(r, k.slice(r.length + 1)); });
      if (notes.length) {
        out.push("### Notes", "");
        notes.forEach(function (k) { var n = st.notes[k]; out.push("- **" + (n.label || k) + ":** " + n.text.trim().replace(/\n/g, "\n  ")); });
        out.push("");
      }
    });
    download(KEY.replace(/[^a-z0-9]+/gi, "-") + "-" + stamp() + ".md", out.join("\n"), "text/markdown");
  };
  bJs.onclick = function () {
    download(KEY.replace(/[^a-z0-9]+/gi, "-") + "-" + stamp() + ".json", JSON.stringify({ exported: new Date().toISOString(), adhoc: st.adhoc, answers: st.ans, notes: st.notes }, null, 2), "application/json");
  };
  bIn.onclick = function () { file.click(); };
  file.onchange = function () {
    var f = file.files && file.files[0]; if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var d = JSON.parse(rd.result);
        if (!d || typeof d !== "object" || !d.answers) throw new Error("not a discovery export");
        // merge: imported answers win only when they are newer
        Object.keys(d.answers).forEach(function (k) {
          var inc = d.answers[k], cur = st.ans[k];
          if (inc && typeof inc.text === "string" && (!cur || (inc.at || 0) > (cur.at || 0))) st.ans[k] = { text: inc.text, at: inc.at || Date.now(), where: String(inc.where || "") };
        });
        (d.adhoc || []).forEach(function (q) {
          if (!q || typeof q.q !== "string" || st.adhoc.some(function (x) { return x.id === q.id; })) return;
          st.adhoc.push({ id: String(q.id), r: String(q.r || "*"), s: q.s == null ? null : +q.s, n: q.n ? String(q.n) : null, cat: CATS.indexOf(q.cat) >= 0 ? q.cat : "Workflow", who: String(q.who || ""), q: q.q, adhoc: true, at: q.at || Date.now() });
        });
        Object.keys(d.notes || {}).forEach(function (k) {
          var inc = d.notes[k], cur = st.notes[k];
          if (inc && typeof inc.text === "string" && (!cur || (inc.at || 0) > (cur.at || 0))) st.notes[k] = { text: inc.text, at: inc.at || Date.now(), label: String(inc.label || "") };
        });
        save(); render();
      } catch (e) { alert("Couldn't import that file: " + e.message); }
      file.value = "";
    };
    rd.readAsText(f);
  };

  /* ------------------------------------------------------------- open / close */
  function toggle(on) {
    on = on == null ? !panel.classList.contains("on") : on;
    panel.classList.toggle("on", on); tab.style.display = on ? "none" : "";
    if (on) render();
  }
  tab.onclick = function () { toggle(true); };
  close.onclick = function () { toggle(false); };
  // typing in the panel must not drive the tour (arrows, Esc, E)
  panel.addEventListener("keydown", function (e) { if (e.key === "Escape") toggle(false); e.stopPropagation(); });
  document.addEventListener("keydown", function (e) {
    var t = e.target && e.target.tagName;
    if ((e.key === "d" || e.key === "D") && !e.metaKey && !e.ctrlKey && t !== "INPUT" && t !== "TEXTAREA") toggle();
  });

  /* ------------------------------------------------------------- per-box popover */
  var SVGNS = "http://www.w3.org/2000/svg";
  var pop = h("div", "dqp"); pop.setAttribute("role", "dialog"); document.body.appendChild(pop);
  var popAt = null;                                  // { r, id, label }
  pop.addEventListener("keydown", function (e) { if (e.key === "Escape") closePop(); e.stopPropagation(); });
  pop.addEventListener("mousedown", function (e) { e.stopPropagation(); });
  document.addEventListener("mousedown", function () { if (popAt) closePop(); });
  function closePop() { pop.classList.remove("on"); popAt = null; }

  function boxLabel(g) {
    var t = g.querySelectorAll("text");
    return (t[1] && t[1].textContent) || (t[0] && t[0].textContent) || g.getAttribute("data-id");
  }
  function openPop(g, anchor) {
    var id = g.getAttribute("data-id"), r = ctx().r, label = boxLabel(g);
    LABELS[r + ":" + id] = label;
    popAt = { r: r, id: id, label: label, g: g, anchor: anchor };
    pop.classList.add("on");
    paintPop();
  }
  // sit beside the box, flipping left when there is no room on the right; re-run as content grows
  function place() {
    if (!popAt) return;
    var b = popAt.anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
    var x = b.right + 10; if (x + pw > innerWidth - 8) x = Math.max(8, b.left - pw - 10);
    var y = Math.max(8, Math.min(b.top - 12, innerHeight - ph - 8));
    pop.style.left = x + "px"; pop.style.top = y + "px";
  }
  function paintPop() {
    var a = popAt; if (!a) return;
    pop.innerHTML = "";
    var hd = h("div", "dq-h"), x = h("button", "dq-x", "\u00d7"); x.setAttribute("aria-label", "Close"); x.onclick = closePop;
    hd.appendChild(x); hd.appendChild(h("div", "k", "Discovery \u00b7 " + rname(a.r))); hd.appendChild(h("h3", null, a.label));
    pop.appendChild(hd);
    var body = h("div", "dq-l");
    inPop = true; boxQs(a.r, a.id).forEach(function (q) { body.appendChild(card(q)); }); inPop = false;
    body.appendChild(h("div", "dq-g", "Notes"));
    var nt = h("textarea", "nt"), cur = st.notes[a.r + ":" + a.id] || {};
    nt.placeholder = "Free notes on " + a.label + "\u2026"; nt.value = cur.text || "";
    nt.oninput = function () { st.notes[a.r + ":" + a.id] = { text: nt.value, at: Date.now(), label: a.label }; save(); };
    body.appendChild(nt);
    pop.appendChild(body);
    // quick add: a question tied to this box
    var add = h("div", "addq"), qi = h("input"), cs = h("select"), ab = h("button", "dq-b", "Add");
    qi.placeholder = "Add a question for this box\u2026";
    CATS.forEach(function (c) { cs.appendChild(h("option", null, c)); });
    function doAdd() {
      var t = qi.value.trim(); if (!t) { qi.focus(); return; }
      st.adhoc.push({ id: "a" + Date.now().toString(36), r: a.r, s: ctx().s, n: a.id, cat: cs.value, who: "", q: t, adhoc: true, at: Date.now() });
      save(); paintPop(); var f = pop.querySelector(".addq input"); if (f) f.focus();
    }
    ab.onclick = doAdd; qi.addEventListener("keydown", function (e) { if (e.key === "Enter") doAdd(); });
    [qi, cs, ab].forEach(function (e) { add.appendChild(e); });
    pop.appendChild(add);
    var ft = h("div", "ft"), all = h("a", null, "All questions \u203a");
    all.onclick = function () { closePop(); scope = "view"; toggle(true); };
    ft.appendChild(h("span", null, "Saved in this browser \u00b7 export from the panel")); ft.appendChild(all);
    pop.appendChild(ft);
    place();
  }

  // a small badge in each box's top-right corner: count of open questions,
  // a tick when everything is answered or noted, or a faint + on hover
  var dotsDirty = true;
  function drawDots() {
    var r = ctx().r;
    document.querySelectorAll("g.node[data-id]").forEach(function (g) {
      var old = g.querySelector("g.dq-dot"); if (old) old.remove();
      var id = g.getAttribute("data-id"), rect = g.querySelector("rect"); if (!rect) return;
      var w = +rect.getAttribute("width"), qs = boxQs(r, id);
      var open = qs.filter(function (q) { return !answered(q); }).length, note = noteOf(r, id);
      var state = open ? "open" : (qs.length || note) ? "done" : "empty";
      var d = document.createElementNS(SVGNS, "g");
      d.setAttribute("class", "dq-dot " + state); d.setAttribute("transform", "translate(" + (w - 13) + ",13)");
      d.setAttribute("tabindex", "0"); d.setAttribute("role", "button");
      d.setAttribute("aria-label", "Discovery notes for " + boxLabel(g));
      var c = document.createElementNS(SVGNS, "circle");
      c.setAttribute("r", 8);
      c.setAttribute("fill", state === "open" ? "#29B5E8" : state === "done" ? "#00A88B" : "#fff");
      c.setAttribute("stroke", state === "empty" ? "#B8C4CF" : "none");
      d.appendChild(c);
      var t = document.createElementNS(SVGNS, "text");
      t.setAttribute("text-anchor", "middle"); t.setAttribute("y", 3.5);
      t.setAttribute("font-size", state === "open" ? 9.5 : 11); t.setAttribute("font-weight", 700);
      t.setAttribute("fill", state === "empty" ? "#8A96A3" : "#fff");
      t.textContent = state === "open" ? open : state === "done" ? "\u2713" : "+";
      d.appendChild(t);
      // the box itself opens its detail panel or jumps region; the badge must not
      d.addEventListener("click", function (e) { e.stopPropagation(); e.preventDefault(); openPop(g, d); });
      d.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openPop(g, d); } });
      d.addEventListener("mousedown", function (e) { e.stopPropagation(); });
      g.appendChild(d);
    });
    dotsDirty = false;
  }
  // the engine redraws whole regions; redraw badges whenever new boxes appear
  new MutationObserver(function (ms) {
    for (var i = 0; i < ms.length; i++) for (var j = 0; j < ms[i].addedNodes.length; j++) {
      var nd = ms[i].addedNodes[j];
      if (nd.nodeType === 1 && !(nd.classList && nd.classList.contains("dq-dot")) && (nd.matches && (nd.matches("g.node") || nd.querySelector("g.node")))) { dotsDirty = true; return; }
    }
  }).observe(document.body, { childList: true, subtree: true });

  // follow the diagram as it moves
  var last = location.hash;
  function onMove() {
    if (dotsDirty) drawDots();
    if (location.hash === last) return;
    var prevR = (last.match(/^#([a-z]+)/) || [])[1]; last = location.hash;
    if (popAt && prevR !== ctx().r) closePop();
    dotsDirty = true;
    if (panel.classList.contains("on") && scope === "view") render(); else paintBadge();
  }
  window.addEventListener("hashchange", onMove);
  setInterval(onMove, 400);
  paintBadge();
})();
