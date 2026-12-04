/* ============================================================================
   ARCHITECTURE DIAGRAM — rendering engine (shared by every template).

   A template supplies only a content model on `window.ARCH`:
     { TYPE, LAYERS, EDGES, CAPTIONS, DETAIL, CLOUD, OPTS }
   and this engine computes ALL geometry: column placement, the bottom
   governance band, off-spine asides, the account boundary, the per-stage
   camera, anti-sprawl edge routing, reveal staging, and the PDF pages.

   There are no hand-tuned pixel coordinates in a content model. Layer count
   and composition are free: drop a layer and everything renumbers, reframes
   and re-routes. See references/data-model.md.
   ========================================================================== */
(function () {
  "use strict";
  // Each mount() bumps GEN; listeners from an earlier mount check live() and stand down.
  var GEN = 0;
  function mount(MODEL) {
  var myGen = ++GEN;
  function live() { return myGen === GEN; }
  var SVGNS = "http://www.w3.org/2000/svg";

  var ARCH = MODEL || window.ARCH;
  if (!ARCH) { console.error("[arch] window.ARCH is not defined — the template must declare its content model before loading arch-engine.js."); return; }

  var TYPE     = ARCH.TYPE || {};
  var LAYERS   = ARCH.LAYERS || [];
  var EDGES    = ARCH.EDGES || [];
  var CAPTIONS = ARCH.CAPTIONS || [];
  var DETAIL   = ARCH.DETAIL || {};
  var CLOUD    = ARCH.CLOUD || null;

  /* ---- layout knobs (override per diagram via ARCH.OPTS) ---------------- */
  var O = Object.assign({
    nodeW: 236, nodeH: 74,
    gutter: 164,       // horizontal space between adjacent spine columns
    vgap: 30,          // vertical space between nodes stacked in a column
    vgapTight: 16,     // used instead of vgap when a column holds > 5 nodes
    colGap: 16,        // space between sub-columns inside one layer
    zoneGap: 108,      // space between sub-columns that sit in DIFFERENT zones
    rowGap: 130,       // vertical space between parallel spine rows (row: 0,1,…)
    bandGap: 132,      // space between the spine's bottom and the band row
    bandNodeW: 210,
    bandGutter: 22,    // minimum space between band members
    asideGap: 130,     // space between a layer and its aside column
    railOffset: 54,    // governance rail sits this far above the band
    labelGap: 46,      // headroom reserved above a layer for its heading
    stageW: 960, stageH: 700,
    pad: 60,
    trunkMin: 4,       // fan-in / fan-out count that triggers trunk routing
    edgeStyle: "smart",// "smart" = buses/elbows/rail where they help; "curved" = every edge a smooth curve
    number: true,      // auto-prefix spine headings with their stage number
    lint: true
  }, ARCH.OPTS || {});

  /* ======================================================================
     1. LAYER CLASSIFICATION + STAGES
     Spine layers (column + band) each get a reveal stage, in declaration
     order. Asides inherit the stage of the layer they attach to. Nothing
     depends on a literal layer index, so layers can be added or removed.
     ====================================================================== */
  LAYERS.forEach(function (L, idx) {
    L.role = L.role || "column";
    L.key = L.key || (L.label ? String(L.label).replace(/[^A-Za-z0-9]+/g, "_").toUpperCase() : "L" + idx);
    L._idx = idx;
  });
  var byKey = {};
  LAYERS.forEach(function (L) { byKey[L.key] = L; });

  var SPINE = LAYERS.filter(function (L) { return L.role === "column" || L.role === "band"; });
  var COLS  = LAYERS.filter(function (L) { return L.role === "column"; });
  var BANDS = LAYERS.filter(function (L) { return L.role === "band"; });
  var ASIDES = LAYERS.filter(function (L) { return L.role === "aside"; });

  SPINE.forEach(function (L, i) { L.stage = i + 1; });
  ASIDES.forEach(function (L) {
    var t = byKey[L.of];
    L.stage = t ? t.stage : 1;
    L.target = t;
  });
  var TOTAL = SPINE.length + 1; // spine stages + the final overview

  // resolve a node's reveal stage: explicit number, or "with layer key", else its layer's
  function nodeStage(nd, L) {
    if (typeof nd.appear === "number") return nd.appear;
    if (nd.appearWith && byKey[nd.appearWith]) return byKey[nd.appearWith].stage;
    return L.stage;
  }

  /* ======================================================================
     2. LAYOUT PASS
     Everything is laid out around y = 0 (the spine's vertical centre), then
     normalised into a positive canvas at the end — so the canvas size and
     the vertical centre are both derived, never declared.
     ====================================================================== */
  var N = {};            // id -> geometry
  var LGEO = {};         // layer key -> { x1,y1,x2,y2 } of its nodes

  function nw(nd, dflt) { return nd.w || dflt || O.nodeW; }

  // --- 2a. columns: sub-column grouping, widths, stack heights
  COLS.forEach(function (L) {
    var groups = {};
    L.nodes.forEach(function (nd) { var c = nd.col || 0; (groups[c] = groups[c] || []).push(nd); });
    L._sub = Object.keys(groups).sort(function (a, b) { return a - b; }).map(function (k) {
      var arr = groups[k];
      var w = Math.max.apply(null, arr.map(function (nd) { return nw(nd); }));
      var sp = O.nodeH + (arr.length > 5 ? O.vgapTight : (L.vgap != null ? L.vgap : O.vgap));
      return { nodes: arr, w: w, sp: sp, zone: (arr[0].zone || L.zone || null),
               h: arr.length * O.nodeH + (arr.length - 1) * (sp - O.nodeH) };
    });
    // A sub-column in a different zone than its neighbour gets a wider gap, so the
    // account boundary can be drawn between them without clipping either.
    L._gaps = L._sub.map(function (g, i) {
      if (i === 0) return 0;
      return (L._sub[i - 1].zone !== g.zone) ? (L.zoneGap != null ? L.zoneGap : O.zoneGap)
                                             : (L.colGap != null ? L.colGap : O.colGap);
    });
    L._w = L._sub.reduce(function (s, g) { return s + g.w; }, 0) + L._gaps.reduce(function (s, v) { return s + v; }, 0);
    L._h = Math.max.apply(null, L._sub.map(function (g) { return g.h; }));
  });

  // --- 2b. columns: cumulative horizontal placement (no manual cx).
  // Columns are grouped into parallel rows (`row`, default 0). Each row gets its
  // own left-to-right cursor starting at the same origin, so two tracks (e.g.
  // current state vs future state) line up as stacked spines.
  var ROWS = {};
  COLS.forEach(function (L) { L._row = L.row || 0; (ROWS[L._row] = ROWS[L._row] || []).push(L); });
  var rowKeys = Object.keys(ROWS).sort(function (a, b) { return a - b; });
  rowKeys.forEach(function (rk) {
    var cursor = 0;
    ROWS[rk].forEach(function (L, i) {
      if (i > 0) cursor += (L.gutterBefore != null ? L.gutterBefore : O.gutter);
      L._cx = cursor + L._w / 2;
      cursor += L._w;
    });
  });
  // stack the rows vertically, centred on y = 0 as a group
  var rowH = {}, totalRowH = 0;
  rowKeys.forEach(function (rk, i) {
    rowH[rk] = Math.max.apply(null, ROWS[rk].map(function (L) { return L._h; }));
    totalRowH += rowH[rk] + (i > 0 ? O.rowGap : 0);
  });
  var rowCenter = {}, acc = -totalRowH / 2;
  rowKeys.forEach(function (rk, i) {
    if (i > 0) acc += O.rowGap;
    rowCenter[rk] = acc + rowH[rk] / 2;
    acc += rowH[rk];
  });

  // --- 2c. columns: place nodes (each stack vertically centred on its row)
  COLS.forEach(function (L) {
    var x = L._cx - L._w / 2;
    var cy = rowCenter[L._row];
    L._sub.forEach(function (g, gi) {
      x += L._gaps[gi];
      var startY = cy - g.h / 2;
      g.nodes.forEach(function (nd, idx) {
        place(nd, L, x + (g.w - nw(nd)) / 2, startY + idx * g.sp, nw(nd));
      });
      x += g.w;
    });
  });

  function place(nd, L, x, y, w) {
    N[nd.id] = {
      id: nd.id, type: nd.type, tag: nd.tag, title: nd.title, proof: nd.proof,
      icon: nd.icon, iconBg: nd.iconBg, roadmap: !!nd.roadmap, go: nd.go || null,
      layerKey: L.key, role: L.role, zone: nd.zone || L.zone || null,
      stage: nodeStage(nd, L),
      x: x + (nd.dx || 0), y: y + (nd.dy || 0), w: w, h: nd.h || O.nodeH
    };
  }

  function boundsOf(ids) {
    var xs = [], ys = [];
    ids.forEach(function (id) { var n = N[id]; if (!n) return; xs.push(n.x, n.x + n.w); ys.push(n.y, n.y + n.h); });
    if (!xs.length) return null;
    return { x1: Math.min.apply(null, xs), y1: Math.min.apply(null, ys), x2: Math.max.apply(null, xs), y2: Math.max.apply(null, ys) };
  }
  function layerIds(L) { return L.nodes.map(function (nd) { return nd.id; }); }
  function layerBounds(L) { return boundsOf(layerIds(L)); }

  var spineB = boundsOf(COLS.reduce(function (a, L) { return a.concat(layerIds(L)); }, [])) || { x1: 0, y1: 0, x2: 0, y2: 0 };

  // --- 2d. bands: pinned below the spine, members spread across their span
  // A drop runs from the rail down into a band member. With a wrapped band the
  // straight drop can cross a member in the row above, so jog around it.
  function dropD(railY, m) {
    var cx = m.x + m.w / 2;
    if (!verticalBlocked(cx, railY, m.y, m)) return { d: "M" + cx + "," + railY + " V" + m.y, clean: true };
    var lane = m.y - 18;
    var cands = [m.x - 26, m.x + m.w + 26, m.x - 50, m.x + m.w + 50];
    for (var i = 0; i < cands.length; i++) {
      var xx = cands[i];
      if (xx < 8 || xx > CANVAS_W - 8) continue;
      if (!verticalBlocked(xx, railY, lane, m)) {
        return { d: "M" + xx + "," + railY + " V" + lane + " H" + cx + " V" + m.y, clean: true };
      }
    }
    return { d: "M" + cx + "," + railY + " V" + m.y, clean: false };
  }

  BANDS.forEach(function (L) {
    var spanCols = COLS;
    if (L.span && L.span.length) {
      spanCols = COLS.filter(function (C) { return L.span.indexOf(C.key) >= 0; });
    } else if (L.zone) {
      var z = COLS.filter(function (C) { return C.zone === L.zone; });
      if (z.length) spanCols = z;
    }
    // Span bounds come from the zone-matching NODES, not whole columns — so a
    // band never reaches out under an out-of-zone sub-column (e.g. the external
    // consumers beside the in-Snowflake surfaces), which would drag the account
    // boundary around them.
    var spanIds = spanCols.reduce(function (a, C) { return a.concat(layerIds(C)); }, []);
    if (L.zone) {
      var inZone = spanIds.filter(function (id) { return N[id] && N[id].zone === L.zone; });
      if (inZone.length) spanIds = inZone;
    }
    var sb = boundsOf(spanIds) || spineB;
    var y = spineB.y2 + (L.bandGap != null ? L.bandGap : O.bandGap);
    var ws = L.nodes.map(function (nd) { return nw(nd, O.bandNodeW); });
    var wMax = Math.max.apply(null, ws);
    var spanW = sb.x2 - sb.x1;
    // The band must stay within its span (otherwise it drags the account boundary
    // out over another zone). If the members don't fit on one row, wrap them.
    var perRow = Math.max(1, Math.floor((spanW + O.bandGutter) / (wMax + O.bandGutter)));
    var rows = [];
    for (var ri = 0; ri < L.nodes.length; ri += perRow) rows.push(L.nodes.slice(ri, ri + perRow));
    rows.forEach(function (rowNodes, rIdx) {
      var rws = rowNodes.map(function (nd) { return nw(nd, O.bandNodeW); });
      var total = rws.reduce(function (s, v) { return s + v; }, 0);
      var n = rowNodes.length;
      var gap = n > 1 ? Math.max(O.bandGutter, (spanW - total) / (n - 1)) : 0;
      var used = total + gap * (n - 1);
      var x = sb.x1 + (used < spanW ? (spanW - used) / 2 : 0);
      var ry = y + rIdx * (O.nodeH + 30);
      rowNodes.forEach(function (nd, i) { place(nd, L, x, ry, rws[i]); x += rws[i] + gap; });
    });
    L._railY = y - (L.railOffset != null ? L.railOffset : O.railOffset);
    L._spanCols = spanCols;
    if (rows.length > 1) L._wrapped = rows.length;
  });

  // --- 2e. asides: off-spine columns attached to a layer
  ASIDES.forEach(function (L) {
    var t = L.target;
    var tb = t ? layerBounds(t) : spineB;
    if (!tb) tb = spineB;
    var w = Math.max.apply(null, L.nodes.map(function (nd) { return nw(nd); }));
    var g = (L.asideGap != null ? L.asideGap : O.asideGap);
    var cx = (L.side === "right") ? (tb.x2 + g + w / 2) : (tb.x1 - g - w / 2);
    var sp = O.nodeH + (L.vgap != null ? L.vgap : O.vgap + 26);
    var h = L.nodes.length * O.nodeH + (L.nodes.length - 1) * (sp - O.nodeH);
    var startY = (L.align === "top") ? tb.y1 : ((tb.y1 + tb.y2) / 2 - h / 2);
    L.nodes.forEach(function (nd, i) { place(nd, L, cx - nw(nd) / 2, startY + i * sp, nw(nd)); });
  });

  // --- 2f. normalise into a positive canvas; canvas size is derived
  var all = Object.keys(N);
  var ab = boundsOf(all) || { x1: 0, y1: 0, x2: 100, y2: 100 };
  var offX = O.pad - ab.x1;
  var offY = O.pad + O.labelGap - ab.y1;   // reserve headroom for layer headings
  all.forEach(function (id) { N[id].x += offX; N[id].y += offY; });
  BANDS.forEach(function (L) { L._railY += offY; });
  COLS.forEach(function (L) { L._cx += offX; });
  var CANVAS_W = (ab.x2 - ab.x1) + O.pad * 2;
  var CANVAS_H = (ab.y2 - ab.y1) + O.pad * 2 + O.labelGap + 26;
  LAYERS.forEach(function (L) { LGEO[L.key] = layerBounds(L); });

  /* ======================================================================
     3. REVEAL-AWARE BOUNDS
     ====================================================================== */
  var stage = 1;
  var explore = false;   // true = everything visible, clicks zoom (set via ARCH_API)
  var focusIds = null;   // when set, the camera frames these node ids
  var API = window.ARCH_API = {};
  var gated = {};   // aside key -> revealed?
  ASIDES.forEach(function (L) { if (L.reveal === "onNext") gated[L.key] = false; });
  function gatedLayersFor(s) { return ASIDES.filter(function (L) { return L.reveal === "onNext" && L.stage === s; }); }
  function nodeVisible(n) {
    if (n.stage > stage) return false;
    var L = byKey[n.layerKey];
    if (L && L.reveal === "onNext" && !gated[L.key]) return false;
    return true;
  }
  function visBounds(L) {
    var ids = layerIds(L).filter(function (id) { return nodeVisible(N[id]); });
    return boundsOf(ids) || layerBounds(L);
  }

  /* ======================================================================
     4. ACCOUNT BOUNDARY — derived from zone, not a hardcoded id list
     ====================================================================== */
  function boundaryRect() {
    var ids = all.filter(function (id) { return N[id].zone === "snowflake"; });
    if (!ids.length) return null;
    var b = boundsOf(ids);
    var pad = 30, top = 54, left = pad, right = pad;
    // Never let the padding swallow (or clip) a neighbouring out-of-zone box.
    all.forEach(function (id) {
      var n = N[id];
      if (n.zone === "snowflake") return;
      if (n.y + n.h < b.y1 || n.y > b.y2) return;          // not vertically alongside
      if (n.x >= b.x2) right = Math.min(right, Math.max(6, n.x - b.x2 - 6));
      if (n.x + n.w <= b.x1) left = Math.min(left, Math.max(6, b.x1 - (n.x + n.w) - 6));
    });
    return { x: b.x1 - left, y: b.y1 - pad - top, w: (b.x2 - b.x1) + left + right, h: (b.y2 - b.y1) + pad * 2 + top };
  }
  // the boundary appears with the earliest snowflake-zone layer
  var BOUND_STAGE = (function () {
    var s = SPINE.filter(function (L) { return L.zone === "snowflake"; }).map(function (L) { return L.stage; });
    return s.length ? Math.min.apply(null, s) : 2;
  })();

  /* ======================================================================
     5. DOM HELPERS
     ====================================================================== */
  function el(tag, attrs, parent) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function txt(x, y, s, attrs, parent) {
    var t = el("text", Object.assign({ x: x, y: y }, attrs), parent);
    t.textContent = s; return t;
  }
  // condense a text node horizontally if it would overflow maxW (no wrap, no overflow).
  // ctx = { id, field } lets us LINT overflow: horizontal squeezing past a few
  // percent reads as "scrunched", so warn the author with the char budget that fits.
  function fitText(node, maxW, ctx) {
    try {
      var natural = node.getComputedTextLength();
      if (natural > maxW) {
        node.setAttribute("textLength", maxW);
        node.setAttribute("lengthAdjust", "spacingAndGlyphs");
        if (ctx && natural > maxW * 1.06) {
          var s = node.textContent || "";
          var fit = Math.max(1, Math.floor(s.length * maxW / natural));
          var squeeze = Math.round((1 - maxW / natural) * 100);
          lintNotes.push("node '" + ctx.id + "' " + ctx.field + " too long — \"" +
            (s.length > 34 ? s.slice(0, 34) + "\u2026" : s) + "\" (" + s.length +
            " chars) is squeezed " + squeeze + "% to fit its box; shorten to ~" + fit + " chars");
        }
      }
    } catch (e) {}
  }

  var scene = document.getElementById("scene");
  var gEdges = document.getElementById("edges");
  var gBoundary = document.getElementById("boundary");
  var gLabels = document.getElementById("labels");
  var gNodes = document.getElementById("nodes");
  var gExtras = document.getElementById("extras");
  // re-mount: clear whatever the previous model drew
  [gEdges, gBoundary, gLabels, gNodes, gExtras].forEach(function (g) { g.innerHTML = ""; });
  Array.prototype.forEach.call(scene.querySelectorAll(".zone-tint"), function (t) { t.parentNode.removeChild(t); });

  scene.setAttribute("viewBox", "0 0 " + CANVAS_W + " " + CANVAS_H);

  /* ======================================================================
     6. BOUNDARY + LAYER HEADINGS
     ====================================================================== */
  (function () {
    var b = boundaryRect(); if (!b) return;
    var g = el("g", { class: "el", "data-appear": BOUND_STAGE }, gBoundary);
    // the tint sits UNDER the connectors (it would otherwise hide arrowheads); the outline stays on top
    var tint = el("g", { class: "el zone-tint", "data-appear": BOUND_STAGE });
    gEdges.parentNode.insertBefore(tint, gEdges);
    el("rect", { x: b.x, y: b.y, width: b.w, height: b.h, rx: 3, fill: "#F4FAFD" }, tint);
    el("rect", { x: b.x, y: b.y, width: b.w, height: b.h, rx: 3, fill: "none", stroke: "#CFE9F5", "stroke-width": 1 }, g);
    el("rect", { x: b.x, y: b.y, width: b.w, height: 3, fill: "#29B5E8" }, g);
    var chipX = b.x + 16, chipY = b.y - 16, chipW;
    if (CLOUD && CLOUD.logo) {
      var hasLabel = !!(CLOUD.label && String(CLOUD.label).trim());
      var lbl = hasLabel ? String(CLOUD.label).toUpperCase() : "";
      chipW = hasLabel ? 144 + 44 + 14 + Math.ceil(lbl.length * 7.4) + 16 : 250;
      el("rect", { x: chipX, y: chipY, width: chipW, height: 32, rx: 3, fill: "#fff", stroke: "#E3E8ED", "stroke-width": 1 }, g);
      el("image", { href: "snowflake-logo-full.png", x: chipX + 16, y: chipY + 7, width: 104, height: 18, preserveAspectRatio: "xMidYMid meet" }, g);
      el("line", { x1: chipX + 132, y1: chipY + 8, x2: chipX + 132, y2: chipY + 24, stroke: "#E3E8ED", "stroke-width": 1 }, g);
      var cloudW = hasLabel ? 44 : chipW - 160;
      el("image", { href: iconHref(CLOUD.logo), x: chipX + 144, y: chipY + 7, width: cloudW, height: 18, preserveAspectRatio: "xMidYMid meet" }, g);
      if (hasLabel) {
        el("line", { x1: chipX + 144 + cloudW + 7, y1: chipY + 8, x2: chipX + 144 + cloudW + 7, y2: chipY + 24, stroke: "#E3E8ED", "stroke-width": 1 }, g);
        txt(chipX + 144 + cloudW + 16, chipY + 20, lbl, { "font-size": 10, "font-weight": 700, fill: "#11567F", "letter-spacing": ".1em" }, g);
      }
    } else {
      var lb2 = CLOUD && CLOUD.label ? String(CLOUD.label).toUpperCase() : "";
      chipW = lb2 ? 152 + 14 + Math.ceil(lb2.length * 7.4) : 152;
      el("rect", { x: chipX, y: chipY, width: chipW, height: 32, rx: 3, fill: "#fff", stroke: "#E3E8ED", "stroke-width": 1 }, g);
      el("image", { href: "snowflake-logo-full.png", x: chipX + 16, y: chipY + 6, width: 120, height: 20, preserveAspectRatio: "xMidYMid meet" }, g);
      if (lb2) {
        el("line", { x1: chipX + 146, y1: chipY + 8, x2: chipX + 146, y2: chipY + 24, stroke: "#E3E8ED", "stroke-width": 1 }, g);
        txt(chipX + 156, chipY + 20, lb2, { "font-size": 10, "font-weight": 700, fill: "#B23E73", "letter-spacing": ".1em" }, g);
      }
    }
  })();

  // Headings recenter generically for every layer as its nodes reveal.
  // Spine headings are numbered from the computed stage, so deleting a layer
  // renumbers the rest instead of leaving a stale "6 ·" behind.
  function headingText(L) {
    var raw = String(L.label).replace(/^\s*\d+\s*[·.\-–]\s*/, "");
    if (!O.number || L.role === "aside") return raw;
    return L.stage + " · " + raw;
  }
  var HEADS = [];
  LAYERS.forEach(function (L) {
    if (L.label === false || L.label == null) return;
    var below = (L.labelPos || (L.role === "band" ? "below" : "above")) === "below";
    var lb = visBounds(L);
    var g = el("g", { class: "el" + (L.reveal === "onNext" ? " gated" : ""), "data-appear": L.stage, "data-gate": (L.reveal === "onNext" ? L.key : "") }, gLabels);
    g.setAttribute("style", "cursor:pointer");
    g.addEventListener("click", function () { focusStage(L.stage); });
    var lcx = (lb.x1 + lb.x2) / 2;
    var ty = below ? lb.y2 + 34 : lb.y1 - 46;
    var italic = L.role === "aside";
    var tl = txt(lcx, ty, headingText(L), italic
      ? { "font-size": 10, "font-weight": 700, fill: "#11567F", "text-anchor": "middle", "letter-spacing": ".12em" }
      : { "font-size": 14, "font-weight": 700, fill: "#0F1A24", "text-anchor": "middle", "letter-spacing": ".1em" }, g);
    var tg = L.tagline ? txt(lcx, ty + 20, L.tagline, { "font-size": 12.5, fill: "#6B7785", "text-anchor": "middle" }, g) : null;
    // background plate so connector lines never show through the heading text
    var plate = null;
    try {
      var b1 = tl.getBBox(), bx1 = b1.x, by1 = b1.y, bx2 = b1.x + b1.width, by2 = b1.y + b1.height;
      if (tg) { var b2 = tg.getBBox(); bx1 = Math.min(bx1, b2.x); by1 = Math.min(by1, b2.y); bx2 = Math.max(bx2, b2.x + b2.width); by2 = Math.max(by2, b2.y + b2.height); }
      var px = 12, py = 5;
      plate = el("rect", { x: bx1 - px, y: by1 - py, width: (bx2 - bx1) + px * 2, height: (by2 - by1) + py * 2, rx: 2 });
      // match whatever sits under the heading: the tinted Snowflake zone, or the page
      var onTint = L.zone === "snowflake" && !below && boundaryRect();
      plate.setAttribute("fill", onTint ? "#F4FAFD" : (getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#FFFFFF"));
      g.insertBefore(plate, g.firstChild);
    } catch (e) {}
    HEADS.push({ L: L, label: tl, tagline: tg, plate: plate, below: below });
  });

  /* ======================================================================
     7. EDGE ROUTING — anti-sprawl
     Order of preference:
       a) governance rail   — one manifold under the spine for band layers
       b) trunk (bus)       — fan-in / fan-out of >= trunkMin collapses to one bus
       c) orthogonal elbow  — off-spine aside relationships
       d) smooth curve      — everything else (with a bow around obstacles)
     ====================================================================== */
  var STROKE_FLOW = "#29B5E8", STROKE_DOT = "#B8C4CF";
  function stroke(k) { return k === "flow" ? STROKE_FLOW : STROKE_DOT; }
  function edgeAttrs(k) {
    var f = k === "flow";
    return { fill: "none", stroke: stroke(k), "stroke-width": f ? 1.5 : 1.2, "stroke-dasharray": f ? "0" : "4 4" };
  }
  function edgeStage(e) { var a = N[e.f], b = N[e.t]; return Math.max(a ? a.stage : 1, b ? b.stage : 1); }
  function addFlowDot(g, pathEl, i) {
    var id = pathEl.getAttribute("id");
    var c = el("circle", { class: "flow-dot", r: 2.8, fill: STROKE_FLOW }, g);
    var am = el("animateMotion", { dur: (4.5 + (i % 4) * 0.6) + "s", repeatCount: "indefinite" }, c);
    el("mpath", { href: "#" + id }, am);
  }
  var pathSeq = 0;
  function drawPath(g, d, k, arrow, dotIndex) {
    var id = "ap" + (pathSeq++);
    var p = el("path", Object.assign({ id: id, d: d }, edgeAttrs(k), arrow ? { "marker-end": "url(#" + (k === "flow" ? "arrowA" : "arrow") + ")" } : {}), g);
    if (k === "flow" && dotIndex != null) addFlowDot(g, p, dotIndex);
    return p;
  }

  var handled = {};   // edge index -> true once routed by a bus/rail
  var lintNotes = [];
  var CURVED = O.edgeStyle === "curved";   // every edge a smooth curve; no bus/elbow/rail

  // ---- 7a. governance rail (replaces the old hardcoded drop() calls)

  // Is a vertical segment at x, between y1 and y2, blocked by any box?
  function verticalBlocked(x, y1, y2, exclude) {
    var lo = Math.min(y1, y2) + 2, hi = Math.max(y1, y2) - 2, hit = null;
    all.forEach(function (id) {
      var n = N[id];
      if (n === exclude || hit) return;
      if (x > n.x - 6 && x < n.x + n.w + 6 && n.y < hi && n.y + n.h > lo) hit = n;
    });
    return hit;
  }
  // A feeder drops from a node down to the rail. If the straight drop would run
  // through the boxes stacked beneath it, jog sideways clear of the column first.
  function feederD(s, railY) {
    var cx = s.x + s.w / 2, y0 = s.y + s.h;
    if (!verticalBlocked(cx, y0, railY, s)) return { d: "M" + cx + "," + y0 + " V" + railY, clean: true };
    var jogY = y0 + 18;
    var br = boundaryRect();
    var cands = [s.x - 28, s.x + s.w + 28, s.x - 52, s.x + s.w + 52];
    for (var i = 0; i < cands.length; i++) {
      var xx = cands[i];
      if (xx < 8 || xx > CANVAS_W - 8) continue;
      // don't run the drop right along the account-boundary line
      if (br && (Math.abs(xx - br.x) < 16 || Math.abs(xx - (br.x + br.w)) < 16)) continue;
      if (!verticalBlocked(xx, jogY, railY, s)) {
        return { d: "M" + cx + "," + y0 + " V" + jogY + " H" + xx + " V" + railY, clean: true };
      }
    }
    return { d: "M" + cx + "," + y0 + " V" + railY, clean: false };
  }

  BANDS.forEach(function (L) {
    var members = layerIds(L).filter(function (id) { return N[id]; });
    if (!members.length) return;
    if (L.rail === false) return;   // band drawn as a plain group: no rail, no drop lines
    var sources = (L.attachFrom || []).filter(function (id) { return N[id]; });
    if (L.attachFrom && sources.length !== (L.attachFrom || []).length) {
      lintNotes.push("band '" + L.key + "' attachFrom references unknown node id(s)");
    }
    // Curved mode: no shared rail — draw a smooth curve from each attach source
    // down to each band member (exits spread across the source's bottom edge).
    if (CURVED) {
      if (!sources.length) return;
      sources.forEach(function (sid) {
        var s = N[sid];
        members.forEach(function (mid, mi) {
          var m = N[mid];
          var sx = s.x + s.w * ((mi + 1) / (members.length + 1));
          var sy = s.y + s.h, tx = m.x + m.w / 2, ty = m.y, my = (sy + ty) / 2;
          var g = el("g", { class: "el", "data-appear": Math.max(L.stage, m.stage) }, gEdges);
          el("path", Object.assign({
            d: "M" + sx + "," + sy + " C" + sx + "," + my + " " + tx + "," + my + " " + tx + "," + ty
          }, edgeAttrs("dot"), { "marker-end": "url(#arrow)" }), g);
        });
      });
      return;
    }
    var railY = L._railY;
    // The rail must never reach past what has been revealed: band members can
    // carry a later stage (appearWith), so a single full-width path would leave
    // a dashed line hanging out into empty canvas for several stages. Instead
    // grow it in segments — at each stage draw only the new extension.
    // Nothing attached to a band may precede the band itself, hence the clamp.
    var attach = members.map(function (id) { return { cx: N[id].x + N[id].w / 2, stage: Math.max(L.stage, N[id].stage) }; })
      .concat(sources.map(function (id) { return { cx: N[id].x + N[id].w / 2, stage: Math.max(L.stage, N[id].stage) }; }));
    var railStages = attach.map(function (a) { return a.stage; })
      .filter(function (s, i, arr) { return arr.indexOf(s) === i; })
      .sort(function (a, b) { return a - b; });
    var prevMin = null, prevMax = null;
    railStages.forEach(function (s) {
      var upto = attach.filter(function (a) { return a.stage <= s; }).map(function (a) { return a.cx; });
      var mn = Math.min.apply(null, upto), mx = Math.max.apply(null, upto);
      var segs = [];
      if (prevMin === null) segs.push([mn, mx]);
      else {
        if (mn < prevMin) segs.push([mn, prevMin]);
        if (mx > prevMax) segs.push([prevMax, mx]);
      }
      segs.forEach(function (sg) {
        if (sg[1] - sg[0] < 0.5) return;   // a lone attach point needs no rail
        var g1 = el("g", { class: "el", "data-appear": s }, gEdges);
        el("path", Object.assign({ d: "M" + sg[0] + "," + railY + " H" + sg[1] }, edgeAttrs("dot")), g1);
      });
      prevMin = mn; prevMax = mx;
    });
    // short verticals up to each attach point (jogging clear of stacked boxes)
    sources.forEach(function (id) {
      var s = N[id];
      var g2 = el("g", { class: "el", "data-appear": Math.max(L.stage, s.stage) }, gEdges);
      var f = feederD(s, railY);
      if (!f.clean) lintNotes.push("governance feeder from '" + id + "' could not clear the boxes beneath it — attach the band to the lowest node in that column instead");
      el("path", Object.assign({ d: f.d }, edgeAttrs("dot")), g2);
    });
    // short verticals down to each band member
    members.forEach(function (id) {
      var m = N[id];
      var g2 = el("g", { class: "el", "data-appear": Math.max(L.stage, m.stage) }, gEdges);
      var dp = dropD(railY, m);
      el("path", Object.assign({ d: dp.d }, edgeAttrs("dot"), { "marker-end": "url(#arrow)" }), g2);
    });
  });

  // ---- 7b. trunk (bus) routing for fan-in and fan-out
  function groupBy(list, keyFn) {
    var m = {};
    list.forEach(function (it) { var k = keyFn(it); if (k == null) return; (m[k] = m[k] || []).push(it); });
    return m;
  }
  var idxEdges = EDGES.map(function (e, i) { return { e: e, i: i }; });

  // fan-in: many sources in ONE layer -> one target
  var fanIn = groupBy(idxEdges, function (it) {
    if (CURVED) return null;                           // curved mode: no bus, individual curves
    var a = N[it.e.f], b = N[it.e.t];
    if (!a || !b || it.e.k === "backloop") return null;
    if (b.x <= a.x + a.w) return null;                 // must read left-to-right
    return it.e.t + "|" + a.layerKey + "|" + (it.e.k || "flow");
  });
  Object.keys(fanIn).forEach(function (key) {
    var grp = fanIn[key]; if (grp.length < O.trunkMin) return;
    var t = N[grp[0].e.t], k = grp[0].e.k || "flow";
    var srcs = grp.map(function (it) { return N[it.e.f]; });
    var maxRight = Math.max.apply(null, srcs.map(function (n) { return n.x + n.w; }));
    var trunkX = Math.round((maxRight + t.x) / 2);
    var tcy = t.y + t.h / 2;
    var appear = Math.max.apply(null, grp.map(function (it) { return edgeStage(it.e); }));
    var g = el("g", { class: "edge el", "data-appear": appear }, gEdges);
    var ys = srcs.map(function (n) { return n.y + n.h / 2; }).concat([tcy]);
    srcs.forEach(function (n) {
      drawPath(g, "M" + (n.x + n.w) + "," + (n.y + n.h / 2) + " H" + trunkX, k, false);
    });
    el("path", Object.assign({ d: "M" + trunkX + "," + Math.min.apply(null, ys) + " V" + Math.max.apply(null, ys) }, edgeAttrs(k)), g);
    drawPath(g, "M" + trunkX + "," + tcy + " H" + t.x, k, true, 0);
    grp.forEach(function (it) { handled[it.i] = true; });
  });

  // fan-out: one source -> many targets in ONE layer
  var fanOut = groupBy(idxEdges, function (it) {
    if (CURVED || handled[it.i]) return null;          // curved mode: no bus, individual curves
    var a = N[it.e.f], b = N[it.e.t];
    if (!a || !b || it.e.k === "backloop") return null;
    if (b.x <= a.x + a.w) return null;
    return it.e.f + "|" + b.layerKey + "|" + (it.e.k || "flow");
  });
  Object.keys(fanOut).forEach(function (key) {
    var grp = fanOut[key]; if (grp.length < O.trunkMin) return;
    var s = N[grp[0].e.f], k = grp[0].e.k || "flow";
    var tgts = grp.map(function (it) { return N[it.e.t]; });
    var minLeft = Math.min.apply(null, tgts.map(function (n) { return n.x; }));
    var trunkX = Math.round(((s.x + s.w) + minLeft) / 2);
    var scy = s.y + s.h / 2;
    var appear = Math.max.apply(null, grp.map(function (it) { return edgeStage(it.e); }));
    var g = el("g", { class: "edge el", "data-appear": appear }, gEdges);
    var ys = tgts.map(function (n) { return n.y + n.h / 2; }).concat([scy]);
    drawPath(g, "M" + (s.x + s.w) + "," + scy + " H" + trunkX, k, false, 0);
    el("path", Object.assign({ d: "M" + trunkX + "," + Math.min.apply(null, ys) + " V" + Math.max.apply(null, ys) }, edgeAttrs(k)), g);
    tgts.forEach(function (n) {
      drawPath(g, "M" + trunkX + "," + (n.y + n.h / 2) + " H" + n.x, k, true);
    });
    grp.forEach(function (it) { handled[it.i] = true; });
  });

  // ---- 7c/7d. everything else: elbow for aside hops, smooth curve otherwise
  function anchors(a, b, k) {
    var acx = a.x + a.w / 2, acy = a.y + a.h / 2;
    if (k === "backloop") return { sx: acx, sy: a.y + a.h, tx: b.x + b.w * 0.72, ty: b.y + b.h, mode: "under" };
    if (b.x > a.x + a.w / 2) return { sx: a.x + a.w, sy: acy, tx: b.x, ty: b.y + b.h / 2, mode: "h" };
    if (b.x + b.w < a.x) return { sx: a.x, sy: acy, tx: b.x + b.w, ty: b.y + b.h / 2, mode: "h" };
    if (b.y > a.y) return { sx: acx, sy: a.y + a.h, tx: b.x + b.w / 2, ty: b.y, mode: "v" };
    return { sx: acx, sy: a.y, tx: b.x + b.w / 2, ty: b.y + b.h, mode: "v" };
  }
  function pathD(p) {
    if (p.mode === "under") return "M" + p.sx + "," + p.sy + " C" + p.sx + "," + (p.sy + 96) + " " + p.tx + "," + (p.ty + 96) + " " + p.tx + "," + p.ty;
    if (p.mode === "h") { var mx = (p.sx + p.tx) / 2; return "M" + p.sx + "," + p.sy + " C" + mx + "," + p.sy + " " + mx + "," + p.ty + " " + p.tx + "," + p.ty; }
    var my = (p.sy + p.ty) / 2; return "M" + p.sx + "," + p.sy + " C" + p.sx + "," + my + " " + p.tx + "," + my + " " + p.tx + "," + p.ty;
  }
  // orthogonal H-V-H elbow, used for off-spine (aside) relationships
  // Does an axis-aligned segment clip any box other than the two endpoints?
  function segHits(x1, y1, x2, y2, a, b) {
    var m = 8, hits = [];
    var xlo = Math.min(x1, x2), xhi = Math.max(x1, x2);
    var ylo = Math.min(y1, y2), yhi = Math.max(y1, y2);
    for (var id in N) {
      var n = N[id];
      if (n === a || n === b) continue;
      if (xhi < n.x - m || xlo > n.x + n.w + m) continue;
      if (yhi < n.y - m || ylo > n.y + n.h + m) continue;
      hits.push(n);
    }
    return hits;
  }
  // Orthogonal H-V-H elbow, used for off-spine (aside) relationships and any
  // edge with route:"elbow". The turn is CORRIDOR-AWARE: a midpoint turn puts
  // the long horizontal leg at the source's centre y, which lands exactly on
  // the centre line of any column standing between the two endpoints. So try
  // the midpoint first (keeps existing clean layouts identical), then the gaps
  // either side of each intervening column, and take the first turn whose three
  // legs are all clear. Falls back to the midpoint if nothing is clean.
  function elbowD(p, a, b, bias) {
    var lo = Math.min(p.sx, p.tx), hi = Math.max(p.sx, p.tx);
    var mid = (p.sx + p.tx) / 2;
    var cands = [mid];
    for (var id in N) {
      var n = N[id];
      if (n === a || n === b) continue;
      cands.push(n.x - 24, n.x + n.w + 24);
    }
    cands = cands.filter(function (x, i, arr) {
      return x > lo + 8 && x < hi - 8 && arr.indexOf(x) === i;
    }).sort(function (x, y) { return Math.abs(x - mid) - Math.abs(y - mid); });
    if (cands[0] !== mid) cands.unshift(mid);
    function clean(mx) {
      return !segHits(p.sx, p.sy, mx, p.sy, a, b).length
        && !segHits(mx, p.sy, mx, p.ty, a, b).length
        && !segHits(mx, p.ty, p.tx, p.ty, a, b).length;
    }
    for (var i = 0; i < cands.length; i++) {
      var mx = cands[i];
      if (!clean(mx)) continue;
      // stagger sibling fan-in turns so their vertical legs don't coincide
      if (bias && clean(mx + bias)) mx += bias;
      return "M" + p.sx + "," + p.sy + " H" + mx + " V" + p.ty + " H" + p.tx;
    }
    return "M" + p.sx + "," + p.sy + " H" + mid + " V" + p.ty + " H" + p.tx;
  }
  // If a near-straight edge would cross a box that isn't its endpoint, bow gently
  // around it (single smooth detour). Same-layer nodes are ignored so tidy
  // same-column stacks are never disturbed.
  function routeAround(a, b, p, k) {
    if (k === "backloop") return null;
    var m = 8, minX = Math.min(p.sx, p.tx), maxX = Math.max(p.sx, p.tx), hits = [];
    for (var id in N) {
      var n = N[id];
      if (n === a || n === b || n.layerKey === a.layerKey) continue;
      var cxn = n.x + n.w / 2;
      if (cxn <= minX || cxn >= maxX) continue;
      var yAt = (p.tx === p.sx) ? p.sy : p.sy + (p.ty - p.sy) * ((cxn - p.sx) / (p.tx - p.sx));
      if (yAt >= n.y - m && yAt <= n.y + n.h + m) hits.push(n);
    }
    if (!hits.length) return null;
    var mx = (p.sx + p.tx) / 2;
    var below = Math.max.apply(null, hits.map(function (n) { return n.y + n.h; })) + 16;
    var above = Math.min.apply(null, hits.map(function (n) { return n.y; })) - 16;
    var wy = (below <= CANVAS_H - 14) ? below : above;
    var c1x = p.sx + (mx - p.sx) * 0.45, c2x = mx - (mx - p.sx) * 0.45;
    var c3x = mx + (p.tx - mx) * 0.45, c4x = p.tx - (p.tx - mx) * 0.45;
    return "M" + p.sx + "," + p.sy + " C" + c1x + "," + p.sy + " " + c2x + "," + wy + " " + mx + "," + wy +
           " C" + c3x + "," + wy + " " + c4x + "," + p.ty + " " + p.tx + "," + p.ty;
  }
  // Two or three orthogonal edges into the same box would otherwise share their
  // whole approach leg and render as a single line, hiding all but one of them.
  // (4+ fan-in is already collapsed into a bus above.) Spread their entry points
  // across the target's left edge and stagger their turn columns.
  var elbowFanIn = {};
  idxEdges.forEach(function (it) {
    if (handled[it.i] || it.e.route !== "elbow") return;
    if (!N[it.e.f] || !N[it.e.t]) return;
    (elbowFanIn[it.e.t] = elbowFanIn[it.e.t] || []).push(it.i);
  });

  // Curved mode: individual curves that share a node's edge must fan out across
  // it, or they collapse onto one point. Spread exits across a source's right
  // edge (curveOut) and entries across a target's left edge (curveIn).
  var curveIn = {}, curveOut = {};
  if (CURVED) idxEdges.forEach(function (it) {
    if (handled[it.i]) return;
    var e = it.e, a = N[e.f], b = N[e.t];
    if (!a || !b || e.k === "backloop") return;
    (curveIn[e.t] = curveIn[e.t] || []).push(it.i);
    (curveOut[e.f] = curveOut[e.f] || []).push(it.i);
  });
  function spread(cx, cy, half, idxList, i) {
    var n = idxList.length; if (n < 2) return cy;
    var off = idxList.indexOf(i) - (n - 1) / 2;
    return cy + off * Math.min(18, (half * 2) / (n + 1));
  }

  idxEdges.forEach(function (it) {
    if (handled[it.i]) return;
    var e = it.e, a = N[e.f], b = N[e.t];
    if (!a || !b) { lintNotes.push("edge references unknown node id: " + e.f + " → " + e.t); return; }
    var k = e.k || "flow";
    var aL = byKey[a.layerKey], bL = byKey[b.layerKey];
    var isAsideHop = (aL && aL.role === "aside") || (bL && bL.role === "aside");
    var gate = (aL && aL.reveal === "onNext" && aL.key) || (bL && bL.reveal === "onNext" && bL.key) || "";
    var g = el("g", { class: "edge el" + (gate ? " gated" : ""), "data-appear": edgeStage(e), "data-gate": gate }, gEdges);
    var p = anchors(a, b, k);
    var fan = elbowFanIn[e.t] || [], fanIdx = fan.indexOf(it.i), fanN = fan.length;
    var bias = 0;
    if (CURVED && p.mode === "h") {
      // spread this curve's endpoints across the source and target vertical faces
      p.sy = spread(a.x + a.w, a.y + a.h / 2, a.h / 2 - 8, curveOut[e.f] || [], it.i);
      p.ty = spread(b.x, b.y + b.h / 2, b.h / 2 - 8, curveIn[e.t] || [], it.i);
    } else if (e.route === "elbow" && fanN > 1 && p.mode === "h") {
      var off = fanIdx - (fanN - 1) / 2;
      p.ty = b.y + b.h / 2 + off * Math.min(20, b.h / (fanN + 1));
      bias = off * 18;
    }
    var d = CURVED ? (routeAround(a, b, p, k) || pathD(p))
      : ((e.route === "elbow" || (isAsideHop && p.mode === "h")) ? elbowD(p, a, b, bias) : (routeAround(a, b, p, k) || pathD(p)));
    drawPath(g, d, k, true, k === "flow" ? it.i : null);
  });

  /* ======================================================================
     8. NODES
     ====================================================================== */
  function roundLeftBar(x, y, h, color, parent) {
    el("rect", { x: x, y: y, width: 12, height: h, rx: 11, fill: color }, parent);
    el("rect", { x: x + 6, y: y, width: 6, height: h, fill: color }, parent);
  }
  // Icons come from the packed bundles (window.ARCH_ICONS, see icons-*.js) when
  // they are loaded, otherwise from a loose icons/ folder beside the page.
  function iconHref(file) {
    var B = window.ARCH_ICONS;
    return (B && B[file]) || ("icons/" + file);
  }
  function drawIcon(g, icon, ty, x, y, size) {
    if (!icon) return;
    if (icon.indexOf("glyph:") === 0) {
      var kind = icon.slice(6), c = ty.c;
      if (kind === "window") {
        el("rect", { x: x, y: y + 3, width: size, height: size - 6, rx: 3, fill: "none", stroke: c, "stroke-width": 2 }, g);
        el("line", { x1: x, y1: y + 9, x2: x + size, y2: y + 9, stroke: c, "stroke-width": 2 }, g);
      } else if (kind === "chat") {
        el("rect", { x: x, y: y + 2, width: size, height: size - 9, rx: 5, fill: "none", stroke: c, "stroke-width": 2 }, g);
        el("path", { d: "M" + (x + 6) + "," + (y + size - 7) + " l0,6 l7,-6", fill: "none", stroke: c, "stroke-width": 2, "stroke-linejoin": "round" }, g);
      } else if (kind === "cloud") {
        el("path", { d: "M" + (x + 5) + "," + (y + 22) + " a6,6 0 0 1 1,-12 a8,8 0 0 1 15,1 a6,6 0 0 1 0,11 z", fill: "none", stroke: c, "stroke-width": 2, "stroke-linejoin": "round" }, g);
      }
      return;
    }
    var name = icon.indexOf("ext:") === 0 ? icon.slice(4) : icon;
    var file = /\.(svg|png|gif)$/i.test(name) ? name : name + ".svg";
    el("image", { href: iconHref(file), x: x, y: y, width: size, height: size, preserveAspectRatio: "xMidYMid meet" }, g);
  }

  LAYERS.forEach(function (L) {
    var gate = (L.reveal === "onNext") ? L.key : "";
    L.nodes.forEach(function (nd) {
      var n = N[nd.id]; if (!n) return;
      var ty = TYPE[n.type];
      if (!ty) { lintNotes.push("node '" + n.id + "' uses unknown type '" + n.type + "'"); ty = { c: "#94a3b8", label: n.type || "" }; }
      var dashed = !!ty.dashed || n.roadmap;
      var g = el("g", {
        class: "node el" + (gate ? " gated" : ""), "data-id": n.id, "data-appear": n.stage, "data-gate": gate,
        transform: "translate(" + n.x + "," + n.y + ")"
      }, gNodes);
      el("rect", {
        x: 0, y: 0, width: n.w, height: n.h, rx: 3,
        fill: ty.fill || "#fff",
        stroke: dashed ? ty.c : "var(--border)",
        "stroke-width": 1,
        "stroke-dasharray": dashed ? "4 3" : "0"
      }, g);
      el("rect", { x: 0, y: 0, width: n.w, height: 3, fill: ty.c }, g);
      if (n.iconBg) el("circle", { cx: 31, cy: n.h / 2, r: 18, fill: n.iconBg }, g);
      drawIcon(g, n.icon, ty, 16, (n.h - 30) / 2, 30);
      var tx = 58, maxTextW = n.w - tx - 12;
      fitText(txt(tx, 25, String(n.tag || ty.label || "").toUpperCase(), { "font-size": 9, "font-weight": 700, fill: ty.c, "letter-spacing": ".12em" }, g), maxTextW, { id: n.id, field: "tag" });
      fitText(txt(tx, 44, n.title, { "font-size": 13, "font-weight": 650, fill: "#0F1A24", "letter-spacing": "-.005em" }, g), maxTextW, { id: n.id, field: "title" });
      var det = DETAIL[n.id];
      if (n.go) {
        // link box: opens another region's architecture (handled by the navigator)
        el("rect", { x: tx, y: 50, width: 74, height: 16, rx: 3, fill: "#fff", stroke: ty.c, "stroke-width": 1 }, g);
        txt(tx + 8, 61.5, "OPEN \u203a", { "font-size": 8, "font-weight": 650, fill: "#11567F", "letter-spacing": ".08em" }, g);
        g.setAttribute("style", "cursor:pointer");
        g.addEventListener("click", function () { if (API.onJump) API.onJump(n.go); });
        det = true;   // suppress the proof line; the pill takes its place
      } else if (det) {
        var plabel = det.pill || (det.kind === "points" ? "why it matters ›" : ((det.items || []).length + " listings · open ›"));
        var pw = det.kind === "points" ? 106 : 128;
        el("rect", { x: tx, y: 50, width: pw, height: 16, rx: 3, fill: "#fff", stroke: "#E3E8ED", "stroke-width": 1 }, g);
        txt(tx + 8, 61.5, String(plabel).toUpperCase(), { "font-size": 8, "font-weight": 650, fill: "#11567F", "letter-spacing": ".08em" }, g);
        g.setAttribute("style", "cursor:pointer");
        g.addEventListener("click", function () { openPanel(n.id); });
      } else {
        g.setAttribute("style", "cursor:pointer");
        g.addEventListener("click", function () { focusStage(n.stage); });
      }
      if (!det && n.proof) {
        fitText(txt(tx, 60, n.proof, { "font-size": 10.5, fill: "#6B7785" }, g), maxTextW, { id: n.id, field: "proof" });
      }
      if (n.roadmap) {
        el("rect", { x: n.w - 74, y: 10, width: 64, height: 15, rx: 3, fill: "#fff", stroke: "#7D44CF", "stroke-width": 1 }, g);
        txt(n.w - 42, 20.5, "ROADMAP", { "font-size": 8, "font-weight": 650, fill: "#7D44CF", "text-anchor": "middle", "letter-spacing": ".1em" }, g);
      }
    });
  });

  /* ======================================================================
     10. REVEAL + CAMERA
     ====================================================================== */
  var caption = document.getElementById("caption");
  var rail = document.getElementById("rail");
  var prevBtn = document.getElementById("prev");
  var nextBtn = document.getElementById("next");
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  rail.innerHTML = "";
  for (var i = 0; i < TOTAL; i++) { var dd = document.createElement("span"); dd.className = "d"; rail.appendChild(dd); }
  var dots = rail.querySelectorAll(".d");

  var curVB = [0, 0, CANVAS_W, CANVAS_H];
  function sceneBounds() {
    var b = boundsOf(all);
    var br = boundaryRect();
    if (br) { b.x1 = Math.min(b.x1, br.x); b.y1 = Math.min(b.y1, br.y); b.x2 = Math.max(b.x2, br.x + br.w); b.y2 = Math.max(b.y2, br.y + br.h); }
    return b;
  }
  function targetVB() {
    if (focusIds) {
      var fb = boundsOf(focusIds), fw = Math.max(O.stageW, (fb.x2 - fb.x1) + 420), fh = Math.max(O.stageH, (fb.y2 - fb.y1) + 300);
      return [(fb.x1 + fb.x2) / 2 - fw / 2, (fb.y1 + fb.y2) / 2 - fh / 2, fw, fh];
    }
    if (stage >= TOTAL) {
      var s = sceneBounds(), p = 60;
      return [s.x1 - p, s.y1 - p, (s.x2 - s.x1) + p * 2, (s.y2 - s.y1) + p * 2];
    }
    var L = SPINE[stage - 1];
    // frame the layer, its asides, and — for a band — the spine it hangs from
    var ids = layerIds(L).filter(function (id) { return nodeVisible(N[id]); });
    ASIDES.forEach(function (A) {
      if (A.stage !== L.stage) return;
      layerIds(A).forEach(function (id) { if (nodeVisible(N[id])) ids.push(id); });
    });
    if (L.role === "band") {
      (L._spanCols || []).forEach(function (C) { layerIds(C).forEach(function (id) { ids.push(id); }); });
    }
    var b = boundsOf(ids) || layerBounds(L);
    var cam = L.camera || {};
    var w = Math.max(cam.w || O.stageW, (b.x2 - b.x1) + 340);
    var h = Math.max(cam.h || O.stageH, (b.y2 - b.y1) + 240);
    var cx = (b.x1 + b.x2) / 2, cy = (b.y1 + b.y2) / 2;
    return [cx - w / 2, cy - h / 2 - 10, w, h];
  }
  var animTok = 0;
  function animVB(to) {
    var tok = ++animTok;   // a newer camera move cancels this one
    if (reduce) { curVB = to.slice(); scene.setAttribute("viewBox", curVB.join(" ")); return; }
    var from = curVB.slice(), t0 = null, dur = 640;
    function step(ts) {
      if (!live()) return;
      if (tok !== animTok) return;
      if (t0 === null) t0 = ts;
      var p = Math.min(1, (ts - t0) / dur);
      var e = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      var vb = [0, 0, 0, 0];
      for (var j = 0; j < 4; j++) vb[j] = from[j] + (to[j] - from[j]) * e;
      curVB = vb;
      scene.setAttribute("viewBox", vb.join(" "));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function activeGatedCaption() {
    var g = gatedLayersFor(stage).filter(function (L) { return gated[L.key]; });
    for (var i = 0; i < g.length; i++) if (g[i].caption) return g[i].caption;
    return null;
  }
  function render() {
    scene.querySelectorAll(".el").forEach(function (elm) {
      var n = parseInt(elm.getAttribute("data-appear") || "1", 10);
      var on = explore || n <= stage;
      var gk = elm.getAttribute("data-gate");
      if (gk && !explore) on = on && !!gated[gk];
      elm.classList.toggle("on", on);
    });
    var c = activeGatedCaption() || CAPTIONS[stage - 1] || { t: "", b: "" };
    caption.innerHTML = "<div>" + c.t + "</div><div class='beatline'>" + c.b + "</div>";
    dots.forEach(function (dot, idx) { dot.classList.toggle("on", idx <= stage - 1); });
    var pendingBack = gatedLayersFor(stage).some(function (L) { return gated[L.key]; });
    prevBtn.disabled = (stage === 1 && !pendingBack);
    nextBtn.textContent = (stage === TOTAL) ? "Replay" : "Next ›";
    // recentre every heading on what's currently visible
    HEADS.forEach(function (H) {
      var b = visBounds(H.L);
      var cx = (b.x1 + b.x2) / 2;
      var y = H.below ? b.y2 + 34 : b.y1 - 46;
      H.label.setAttribute("x", cx); H.label.setAttribute("y", y);
      if (H.tagline) { H.tagline.setAttribute("x", cx); H.tagline.setAttribute("y", y + 18); }
      if (H.plate) {
        H.plate.setAttribute("x", cx - H.plate.getAttribute("width") / 2);
        H.plate.setAttribute("y", y - 14);
      }
    });
    animVB(targetVB());
    if (API.afterRender) API.afterRender(stage);
  }
  // Explore mode: clicking a heading or a plain node zooms to its stage.
  // In a guided tour (explore off) clicks only open detail panels.
  function focusStage(s) {
    if (!explore) return;
    stage = s; focusIds = null;
    if (API.onFocus) API.onFocus(s);
    render();
  }
  function next() {
    var pending = gatedLayersFor(stage).filter(function (L) { return !gated[L.key]; });
    if (pending.length) { pending.forEach(function (L) { gated[L.key] = true; }); render(); return; }
    if (stage < TOTAL) stage++;
    else { stage = 1; Object.keys(gated).forEach(function (k) { gated[k] = false; }); }
    render();
  }
  function prev() {
    var shown = gatedLayersFor(stage).filter(function (L) { return gated[L.key]; });
    if (shown.length) { shown.forEach(function (L) { gated[L.key] = false; }); render(); return; }
    if (stage > 1) {
      stage--;
      gatedLayersFor(stage).forEach(function (L) { gated[L.key] = true; });
      render();
    }
  }

  /* ======================================================================
     11. CLICK-TO-EXPAND OVERLAY
     ====================================================================== */
  var overlay = document.getElementById("overlay");
  var ovPanel = document.getElementById("ovPanel");
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function openPanel(id) {
    var d = DETAIL[id]; if (!d) return;
    var h = '<button class="ov-close" id="ovClose" aria-label="Close">×</button>';
    h += '<div class="ov-h">' + esc(d.kicker || (d.kind === "points" ? "Snowflake capability" : "Snowflake Marketplace")) + '</div>';
    h += '<div class="ov-title">' + esc(d.title) + '</div>';
    if (d.tagline) h += '<div class="ov-sub">' + esc(d.tagline) + '</div>';
    if (d.fit) h += '<div class="ov-fit">' + esc(d.fit) + '</div>';
    if (d.kind === "points") {
      h += '<ul class="ov-points">';
      (d.points || []).forEach(function (p) {
        h += '<li><span class="pdot"></span><div><div class="ph">' + esc(p.h) + '</div>' + (p.d ? '<div class="pd">' + esc(p.d) + '</div>' : '') + '</div></li>';
      });
      h += '</ul>';
    } else {
      h += '<div class="ov-list">';
      (d.items || []).forEach(function (it) {
        h += '<div class="ov-item"><div class="nm">' + esc(it.name) + '</div>';
        if (it.note) h += '<div class="nt">' + esc(it.note) + '</div>';
        if (it.links) {
          h += '<div class="lk">';
          it.links.forEach(function (l) { h += '<a href="' + l.href + '" target="_blank" rel="noopener"' + (l.sample ? ' class="sample"' : '') + '>' + esc(l.label) + ' →</a>'; });
          h += '</div>';
        }
        h += '</div>';
      });
      h += '</div>';
    }
    ovPanel.innerHTML = h;
    overlay.classList.add("show");
    document.getElementById("ovClose").addEventListener("click", closePanel);
  }
  function closePanel() { overlay.classList.remove("show"); }
  document.getElementById("ovBackdrop").addEventListener("click", function () { if (live()) closePanel(); });

  if (!O.externalNav) {
  nextBtn.addEventListener("click", next);
  prevBtn.addEventListener("click", prev);
  document.addEventListener("keydown", function (e) {
    if (!live()) return;
    if (e.key === "Escape") { closePanel(); return; }
    if (overlay.classList.contains("show")) return;
    if (e.key === "ArrowRight" || e.key === " " || e.key === "Spacebar") { e.preventDefault(); next(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); prev(); }
  });
  }

  /* ======================================================================
     12. PDF EXPORT PAGES (from the same DETAIL data — they never drift)
     ====================================================================== */
  function esc2(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function printHead() {
    var firstChip = document.querySelector("header.bar .logo-chip");
    var custImg = firstChip ? firstChip.querySelector("img") : null;
    var custWord = firstChip ? firstChip.querySelector(".logo-text") : document.querySelector("header.bar .logo-text");
    var brand = custImg ? '<img class="mm" src="' + custImg.getAttribute("src") + '" alt=""/>'
                        : '<span class="mm-word">' + esc2(custWord ? custWord.textContent : "") + '</span>';
    var titleEl = document.querySelector("header.bar .titles .t");
    var sol = esc2(titleEl ? titleEl.textContent : "Architecture");
    return '<header class="rhead">' + brand + '<span class="rh-t">' + sol + ' \u00b7 How it works</span>'
         + '<img class="sf" src="snowflake-logo-full.png" alt="Snowflake"/></header>';
  }
  function buildPrintPages() {
    var host = document.getElementById("printPages"); if (!host) return;
    var ids = [];
    LAYERS.forEach(function (L) { L.nodes.forEach(function (nd) { if (DETAIL[nd.id]) ids.push(nd.id); }); });
    Object.keys(DETAIL).forEach(function (k) { if (ids.indexOf(k) < 0) ids.push(k); });
    var caps = ids.filter(function (id) { return DETAIL[id].kind === "points"; });
    var listings = ids.filter(function (id) { return DETAIL[id].kind !== "points" && (DETAIL[id].items || []).length; });
    var head = printHead();
    var foot = '<footer class="rfoot">' + esc2((document.querySelector("header.bar .titles .t") || {}).textContent || "") + ' &middot; Confidential</footer>';
    var html = "";
    caps.forEach(function (id) {
      var d = DETAIL[id];
      html += '<section class="page cap">' + head;
      html += '<div class="cap-eyebrow">' + esc2(d.kicker || "Snowflake capability") + '</div>';
      html += '<h2 class="cap-title">' + esc2(d.title) + '</h2>';
      if (d.tagline) html += '<p class="cap-tagline">' + esc2(d.tagline) + '</p>';
      if (d.fit) html += '<div class="cap-fit">' + esc2(d.fit) + '</div>';
      html += '<div class="cap-points">';
      (d.points || []).forEach(function (p) {
        html += '<div class="pt"><div class="pt-h">' + esc2(p.h) + '</div>' + (p.d ? '<div class="pt-d">' + esc2(p.d) + '</div>' : '') + '</div>';
      });
      html += '</div>' + foot + '</section>';
    });
    if (listings.length) {
      html += '<section class="page mkt">' + head;
      html += '<div class="cap-eyebrow">Snowflake Marketplace</div>';
      html += '<h2 class="cap-title">Data you could add \u2014 without building pipelines</h2>';
      html += '<p class="cap-tagline">Procure governed, analytics-ready data directly in Snowflake instead of building and maintaining feeds \u2014 it lands in the same governed foundation and inherits the same controls.</p>';
      html += '<div class="mkt-grid">';
      listings.forEach(function (id) {
        var d = DETAIL[id];
        html += '<div class="mkt-cat"><div class="mkt-h">' + esc2(d.title) + '</div>';
        if (d.tagline) html += '<div class="mkt-tag">' + esc2(d.tagline) + '</div>';
        (d.items || []).forEach(function (it) {
          html += '<div class="mkt-item"><span class="mkt-nm">' + esc2(it.name) + '</span>';
          if (it.note) html += '<span class="mkt-nt">' + esc2(it.note) + '</span>';
          if (it.links) { html += '<span class="mkt-lk">'; it.links.forEach(function (l) { html += '<a href="' + l.href + '">' + esc2(l.label) + ' \u2192</a>'; }); html += '</span>'; }
          html += '</div>';
        });
        html += '</div>';
      });
      html += '</div>' + foot + '</section>';
    }
    host.innerHTML = html;
  }

  /* ======================================================================
     13. LAYOUT LINT — dev-only sanity checks (silent in print mode)
     ====================================================================== */
  function lint() {
    var warn = lintNotes.slice();
    // duplicate ids + dangling appearWith references
    var seen = {};
    LAYERS.forEach(function (L) {
      L.nodes.forEach(function (nd) {
        if (!nd.id) { warn.push("a node in layer '" + L.key + "' has no id"); return; }
        if (seen[nd.id]) warn.push("duplicate node id '" + nd.id + "'");
        seen[nd.id] = 1;
        if (nd.appearWith && !byKey[nd.appearWith]) {
          warn.push("node '" + nd.id + "' has appearWith '" + nd.appearWith + "' but no layer has that key — it fell back to its own layer's stage");
        }
      });
      if (L.of && !byKey[L.of]) warn.push("aside '" + L.key + "' attaches to unknown layer key '" + L.of + "'");
      (L.span || []).forEach(function (k) { if (!byKey[k]) warn.push("band '" + L.key + "' spans unknown layer key '" + k + "'"); });
      if (L._wrapped) warn.push("band '" + L.key + "' wrapped onto " + L._wrapped + " rows to stay inside its span — consider fewer members or a wider span");
    });
    // overlapping boxes
    for (var i = 0; i < all.length; i++) {
      for (var j = i + 1; j < all.length; j++) {
        var a = N[all[i]], b = N[all[j]];
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
          warn.push("boxes overlap: '" + a.id + "' and '" + b.id + "'");
        }
      }
    }
    // off-canvas
    all.forEach(function (id) {
      var n = N[id];
      if (n.x < 0 || n.y < 0 || n.x + n.w > CANVAS_W || n.y + n.h > CANVAS_H) warn.push("node '" + id + "' falls outside the canvas");
    });
    // edges crossing a non-endpoint box (only the ones we drew as plain curves)
    idxEdges.forEach(function (it) {
      if (handled[it.i]) return;
      var a = N[it.e.f], b = N[it.e.t]; if (!a || !b) return;
      var p = anchors(a, b, it.e.k);
      if (p.mode !== "h") return;
      // Elbows are collision-checked when they are routed, so this straight-line
      // approximation doesn't describe them — it used to fire on a clean elbow and
      // advise route:'elbow' on an edge that already had it.
      var aLk = byKey[a.layerKey], bLk = byKey[b.layerKey];
      if (it.e.route === "elbow" || (aLk && aLk.role === "aside") || (bLk && bLk.role === "aside")) return;
      all.forEach(function (id) {
        var n = N[id];
        if (n === a || n === b) return;
        var cxn = n.x + n.w / 2;
        if (cxn <= Math.min(p.sx, p.tx) || cxn >= Math.max(p.sx, p.tx)) return;
        var yAt = p.sy + (p.ty - p.sy) * ((cxn - p.sx) / (p.tx - p.sx));
        if (yAt >= n.y && yAt <= n.y + n.h && n.layerKey !== a.layerKey) {
          warn.push("edge " + it.e.f + " → " + it.e.t + " passes near box '" + id + "' (a bow was applied; consider route:'elbow')");
        }
      });
    });
    // DETAIL keys with no node
    Object.keys(DETAIL).forEach(function (k) { if (!N[k]) warn.push("DETAIL key '" + k + "' does not match any node id"); });
    // the account boundary must not clip or enclose an out-of-zone box
    var br = boundaryRect();
    if (br) {
      all.forEach(function (id) {
        var n = N[id];
        if (n.zone === "snowflake") return;
        if (n.x < br.x + br.w && n.x + n.w > br.x && n.y < br.y + br.h && n.y + n.h > br.y) {
          warn.push("account boundary overlaps out-of-zone node '" + id + "' — widen OPTS.zoneGap");
        }
      });
    }
    // captions
    if (CAPTIONS.length !== TOTAL) warn.push("CAPTIONS has " + CAPTIONS.length + " entries; expected " + TOTAL + " (" + SPINE.length + " layer stages + 1 overview)");
    // flow sprawl
    var flowOut = {};
    EDGES.forEach(function (e) { if ((e.k || "flow") === "flow") flowOut[e.f] = (flowOut[e.f] || 0) + 1; });
    Object.keys(flowOut).forEach(function (id) {
      if (flowOut[id] > 6) warn.push("node '" + id + "' has " + flowOut[id] + " outgoing flow edges — consider 'dot' for the secondary ones");
    });
    // missing icon files
    all.forEach(function (id) {
      var ic = N[id].icon; if (!ic || ic.indexOf("glyph:") === 0) return;
      var name = ic.indexOf("ext:") === 0 ? ic.slice(4) : ic;
      var file = /\.(svg|png|gif)$/i.test(name) ? name : name + ".svg";
      if (window.ARCH_ICONS && window.ARCH_ICONS[file]) return;
      var img = new Image();
      img.onerror = function () { console.warn("[arch] missing icon: " + file + " (node '" + id + "') — not in the icon bundles or icons/"); };
      img.src = "icons/" + file;
    });
    if (warn.length) {
      console.warn("[arch] layout lint found " + warn.length + " issue(s):");
      warn.forEach(function (w) { console.warn("  • " + w); });
    } else {
      console.info("[arch] layout lint: clean — " + all.length + " nodes, " + SPINE.length + " stages, canvas " + Math.round(CANVAS_W) + "×" + Math.round(CANVAS_H));
    }
  }

  /* ======================================================================
     14. BOOT
     ====================================================================== */
  buildPrintPages();
  var isPrint = /[?&]print=1/.test(location.search);
  // Public API for an external navigator (region-nav.js).
  Object.assign(API, {
    TOTAL: TOTAL,
    stage: function () { return stage; },
    stageLabel: function (s) { var L = SPINE[s - 1]; return L ? headingText(L) : "Whole picture"; },
    goStage: function (s) { stage = Math.max(1, Math.min(TOTAL, s)); focusIds = null; Object.keys(gated).forEach(function (k) { gated[k] = true; }); render(); },
    focusNodes: function (ids, s) { if (s) stage = s; focusIds = ids.filter(function (id) { return N[id]; }); render(); },
    setExplore: function (b) { explore = !!b; render(); },
    isExplore: function () { return explore; },
    openPanel: openPanel, closePanel: closePanel,
    panelOpen: function () { return overlay.classList.contains("show"); },
    isPrint: isPrint
  });
  if (isPrint) {
    stage = TOTAL; reduce = true;
    Object.keys(gated).forEach(function (k) { gated[k] = true; });
  }
  render();
  if (O.lint && !isPrint) lint();
  // Support the browser's own Print (Cmd/Ctrl+P): snap to the full-diagram overview.
  window.addEventListener("beforeprint", function () {
    if (!live()) return;
    stage = TOTAL; reduce = true;
    Object.keys(gated).forEach(function (k) { gated[k] = true; });
    render();
  });
  return API;
  }
  window.ArchEngine = { mount: mount };
  // Single-diagram pages auto-mount; multi-model pages set window.ARCH_DEFER and call mount() themselves.
  if (window.ARCH && !window.ARCH_DEFER) mount(window.ARCH);
})();
