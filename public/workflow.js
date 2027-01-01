/* Winear.me - Workflow view on the Task manager page (1 Jan 2027).
   A map of the team: the administrator who is looking sits on top, the other administrators under them,
   then the AI team: CEO, COO and the directors. Every tag on a task or idea becomes an arrow from the
   writer's box to the tagged box. Colours: yellow = waiting, red = needs your approval, green = done.
   Data comes from task-board.js (window.wfBoard) and team-admin.js (window.wfTeam); nothing new on the server. */
window.workflow = (function () {
  "use strict";
  var el, esc, onSelect, board = null, team = null, sel = null, ro = null, sig = "";
  var SHORT = { ceo: "CEO", coo: "COO", finance: "Finance", marketing: "Marketing", sales: "Sales", events: "Events", tours: "Tours" };
  var COL = { open: "#D39B00", appr: "#C62828", done: "#2E8B57", tree: "#C9BFB2" };
  var DONE_DAYS = 14;
  var css = '.wf{border:1px solid var(--line,#e6dcd0);background:var(--card,#fff);border-radius:16px;padding:16px 16px 10px;margin:0 0 24px}' +
    '.wf-h{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 16px;margin-bottom:6px}.wf-h h2{font-size:26px;margin:0}' +
    '.wf-leg{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:13px;color:var(--mute,#6b5a5f)}.wf-leg span{display:inline-flex;align-items:center;gap:6px}.wf-leg i{display:inline-block;width:22px;height:0;border-top:3px solid}' +
    '.wf-map{position:relative;overflow:hidden}.wf-map>svg{position:absolute;left:0;top:0;overflow:visible}' +
    '.wf-b{position:absolute;display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:14px;border:2px solid var(--line,#e6dcd0);background:var(--bg,#fffdf8);color:var(--ink,#2a1a1e);font:inherit;text-align:left;cursor:pointer;z-index:1;box-shadow:0 3px 10px #0000000f}' +
    '.wf-b:hover{border-color:#C9A34E}.wf-b[aria-pressed=true]{border-color:#C9A34E;box-shadow:0 0 0 3px #C9A34E55,0 6px 16px #0002}.wf-b:focus-visible{outline:3px solid #C9A34E;outline-offset:2px}' +
    '.wf-b.wf-me{background:linear-gradient(135deg,#B3141F,#8E1219);color:#fff;border-color:#8E1219}.wf-b.wf-me small{color:#f6dcdc}' +
    '.wf-b.wf-ag{background:#FBF6EC}.wf-b.wf-lock{opacity:.55}' +
    '.wf-av{flex:none;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;font:700 14px "DM Sans",system-ui,sans-serif;background:#F3E3E5;color:#8E1219}.wf-b.wf-me .wf-av{background:#fff;color:#B3141F}' +
    '.wf-st{flex:none;width:34px;height:34px}.wf-st polygon{fill:#E0BC62;stroke:#B98F33;stroke-width:4}.wf-b.wf-busy .wf-st{animation:wfPulse 1.2s ease-in-out infinite}' +
    '.wf-t{min-width:0;display:flex;flex-direction:column;line-height:1.2}.wf-t b{font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wf-t small{font-size:12px;color:var(--mute,#6b5a5f)}' +
    '.wf-n{display:flex;flex-wrap:wrap;gap:4px;margin-top:3px}.wf-n em{font-style:normal;font-size:11.5px;font-weight:700;padding:1px 7px;border-radius:999px;background:#F1E7D4;color:#6a4b00}.wf-n em.r{background:#FBE3E3;color:#A01D1D}.wf-n em.w{background:#E4F2E9;color:#1F6B41}' +
    '.wf-b.wf-me .wf-n em{background:#ffffff26;color:#fff}' +
    '.wf-c{position:absolute;z-index:2;transform:translate(-50%,-50%);min-width:24px;height:24px;padding:0 6px;border-radius:999px;border:2px solid #fff;color:#fff;font:700 12px/20px "DM Sans",system-ui,sans-serif;text-align:center;cursor:pointer;box-shadow:0 2px 6px #0003}' +
    '.wf-c:focus-visible{outline:3px solid #C9A34E;outline-offset:1px}' +
    '.wf-list{list-style:none;margin:6px 0 0;padding:0;display:grid;gap:6px}.wf-list li{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:12px;background:var(--bg,#fffdf8);border-left:5px solid;font-size:14px;line-height:1.35}.wf-list b{font-weight:700}.wf-list small{display:block;color:var(--mute,#6b5a5f);font-size:12.5px}.wf-list button{all:unset;cursor:pointer;flex:1}.wf-list button:focus-visible{outline:3px solid #C9A34E}.wf-none{font-size:14px;color:var(--mute,#6b5a5f);margin:8px 0 0}' +
    '@keyframes wfPulse{50%{transform:scale(1.15)}}@media (prefers-reduced-motion:reduce){.wf-b.wf-busy .wf-st{animation:none}}';
  var star = (function () { var p = []; for (var i = 0; i < 10; i++) { var a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 20 : 44; p.push((50 + r * Math.cos(a)).toFixed(1) + "," + (50 + r * Math.sin(a)).toFixed(1)); } return '<svg class="wf-st" viewBox="0 0 100 100" aria-hidden="true"><polygon points="' + p.join(" ") + '"/></svg>'; })();
  var initials = function (n) { return String(n || "?").trim().split(/\s+/).slice(0, 2).map(function (w) { return w[0] || ""; }).join("").toUpperCase(); };

  // ---------- the boxes: me, the other administrators, CEO, COO, the directors ----------
  function nodes() {
    var me = board.people.find(function (p) { return p.uid === board.me; }) || { uid: board.me, name: "You", items: [] };
    var others = board.people.filter(function (p) { return p.uid !== board.me && p.active; }).sort(function (a, b) { return (b.main ? 1 : 0) - (a.main ? 1 : 0) || a.name.localeCompare(b.name); });
    var roles = team && team.roles && team.roles.length ? team.roles : (board.agents || []).map(function (a) { return { id: a.id, name: a.name, locked: !a.can }; });
    var ceo = roles.filter(function (r) { return r.id === "ceo"; }), coo = roles.filter(function (r) { return r.id === "coo"; }), rest = roles.filter(function (r) { return r.id !== "ceo" && r.id !== "coo"; });
    return { me: me, others: others, ceo: ceo, coo: coo, rest: rest };
  }
  function openOf(uid) { // open tasks written by or tagging this administrator
    var n = 0; board.people.forEach(function (p) { p.items.forEach(function (x) { if (x.kind === "task" && !x.done && (p.uid === uid || x.tags.indexOf("a:" + uid) >= 0)) n++; }); }); return n;
  }
  function apprOf(id) { return team && team.approvals ? team.approvals.filter(function (a) { return a.role === id && a.status === "pending"; }).length : 0; }

  // ---------- the arrows ----------
  function flows(boxes) {
    var now = Date.now(), m = {}, add = function (from, to, st, text) { if (!boxes[from] || !boxes[to] || from === to) return; var k = from + ">" + to + ">" + st; (m[k] = m[k] || { from: from, to: to, st: st, n: 0, t: [] }).n++; if (text && m[k].t.length < 4) m[k].t.push(text); };
    board.people.forEach(function (p) {
      p.items.forEach(function (x) {
        if (x.done && now - (x.doneAt || 0) > DONE_DAYS * 864e5) return;
        x.tags.forEach(function (t) { add("a:" + p.uid, t, x.done ? "done" : "open", x.text); });
      });
    });
    var canApprove = !team || !team.me || team.me.approve || team.me.main;
    if (canApprove && team && team.approvals) team.approvals.forEach(function (a) { if (a.status === "pending") add("r:" + a.role, "a:" + board.me, "appr", a.title); });
    return Object.keys(m).map(function (k) { return m[k]; });
  }

  function draw() {
    if (!el || !board) return;
    var W = el.querySelector(".wf-map").clientWidth || el.clientWidth || 360, small = W < 640;
    var bw = small ? Math.min(160, Math.floor((W - 24) / 2)) : 196, bh = small ? 76 : 70, gx = small ? 10 : 18, gy = small ? 56 : 64;
    var N = nodes(), rows = [], per = Math.max(1, Math.floor((W + gx) / (bw + gx)));
    rows.push([{ k: "a:" + N.me.uid, p: N.me, me: true }]);
    for (var i = 0; i < N.others.length; i += per) rows.push(N.others.slice(i, i + per).map(function (p) { return { k: "a:" + p.uid, p: p }; }));
    if (N.ceo.length) rows.push([{ k: "r:ceo", r: N.ceo[0] }]);
    if (N.coo.length) rows.push([{ k: "r:coo", r: N.coo[0] }]);
    for (i = 0; i < N.rest.length; i += per) rows.push(N.rest.slice(i, i + per).map(function (r) { return { k: "r:" + r.id, r: r }; }));
    var boxes = {}, H = 0;
    rows.forEach(function (row, ri) {
      var tot = row.length * bw + (row.length - 1) * gx, x0 = (W - tot) / 2, y = 8 + ri * (bh + gy);
      row.forEach(function (b, j) { b.x = x0 + j * (bw + gx); b.y = y; b.w = bw; b.h = bh; b.row = ri; boxes[b.k] = b; });
      H = y + bh + 14;
    });
    if (!sel || !boxes[sel]) sel = "a:" + N.me.uid;
    var fl = flows(boxes);
    var s = JSON.stringify([W, sel, fl, rows.map(function (r) { return r.map(function (b) { return [b.k, b.p ? [b.p.name, openOf(b.p.uid)] : [b.r.name, b.r.locked, b.r.busy, (b.r.tasks || []).filter(function (t) { return !t.done; }).length, apprOf(b.r.id)]]; }); })]);
    if (s === sig) return; sig = s;
    var focus = document.activeElement && el.contains(document.activeElement) ? document.activeElement.dataset.wf : null;

    // tree lines: me → administrators, me → CEO → COO → directors
    var tree = [], top = function (b) { return [b.x + b.w / 2, b.y]; }, bot = function (b) { return [b.x + b.w / 2, b.y + b.h]; };
    var elbow = function (a, b) { var p = bot(a), q = top(b), my = (p[1] + q[1]) / 2; return "M" + p[0] + " " + p[1] + "V" + my + "H" + q[0] + "V" + q[1]; };
    var meB = boxes["a:" + N.me.uid], ceoB = boxes["r:ceo"], cooB = boxes["r:coo"];
    N.others.forEach(function (p) { var b = boxes["a:" + p.uid]; if (b.row === 1) tree.push(elbow(meB, b)); });
    if (ceoB) tree.push("M" + bot(meB)[0] + " " + bot(meB)[1] + "V" + (ceoB.y)); // straight down to the CEO
    var boss = cooB || ceoB; if (ceoB && cooB) tree.push(elbow(ceoB, cooB));
    if (boss) N.rest.forEach(function (r) { var b = boxes["r:" + r.id]; if (b.row === boss.row + 1) tree.push(elbow(boss, b)); });

    // flow arrows: bend sideways so they don't run through the boxes in the middle
    var pair = {}; if (!small) fl.forEach(function (f) { var k = [f.from, f.to].sort().join("|"); (pair[k] = pair[k] || []).push(f); });
    var paths = [], chips = [];
    Object.keys(pair).forEach(function (k) {
      var list = pair[k];
      list.forEach(function (f, i) {
        var a = boxes[f.from], b = boxes[f.to], ac = [a.x + a.w / 2, a.y + a.h / 2], bc = [b.x + b.w / 2, b.y + b.h / 2];
        var off = (i - (list.length - 1) / 2) * 22, p0, p3, c1, c2;
        if (a.row === b.row) { // same row: arc above
          var dir = bc[0] > ac[0] ? 1 : -1; p0 = [ac[0] + dir * 20 + off, a.y]; p3 = [bc[0] - dir * 20 + off, b.y]; var lift = 44 + Math.abs(bc[0] - ac[0]) * .12;
          c1 = [p0[0], p0[1] - lift]; c2 = [p3[0], p3[1] - lift];
        } else {
          var down = b.y > a.y, side = bc[0] === ac[0] ? 1 : Math.sign(bc[0] - ac[0]), bend = (bc[0] === ac[0] ? 90 : 40) * side;
          p0 = [ac[0] + off + (bc[0] === ac[0] ? a.w * .3 : 0), down ? a.y + a.h : a.y]; p3 = [bc[0] + off + (bc[0] === ac[0] ? b.w * .3 : 0), down ? b.y : b.y + b.h];
          var dy = Math.abs(p3[1] - p0[1]) * .45; c1 = [p0[0] + bend, p0[1] + (down ? dy : -dy)]; c2 = [p3[0] + bend, p3[1] - (down ? dy : -dy)];
        }
        var d = "M" + p0.map(Math.round).join(" ") + "C" + [c1, c2, p3].map(function (q) { return q.map(Math.round).join(" "); }).join(","), on = f.from === sel || f.to === sel;
        var bz = function (t) { var u = 1 - t; return [0, 1].map(function (j) { return u * u * u * p0[j] + 3 * u * u * t * c1[j] + 3 * u * t * t * c2[j] + t * t * t * p3[j]; }); }, mid = bz(.8);
        var word = f.st === "open" ? "waiting" : f.st === "appr" ? "needs your approval" : "done", nm = function (key) { var x = boxes[key]; return x.p ? (x.me ? "You" : x.p.name) : (SHORT[x.r.id] || x.r.name); };
        var tip = nm(f.from) + " → " + nm(f.to) + ": " + f.n + " " + word + (f.t.length ? "\n• " + f.t.map(function (t) { return t.length > 80 ? t.slice(0, 79) + "…" : t; }).join("\n• ") : "");
        paths.push('<path d="' + d + '" stroke="' + COL[f.st] + '" stroke-width="' + (2.4 + Math.min(f.n, 5) * .5).toFixed(1) + '" fill="none" marker-end="url(#wf-' + f.st + ')" opacity="' + (on ? 1 : .28) + '"' + (f.st === "done" ? ' stroke-dasharray="7 5"' : "") + "><title>" + esc(tip) + "</title></path>");
        chips.push('<button type="button" class="wf-c" data-wfto="' + esc(f.st === "appr" ? f.from : f.to) + '" style="left:' + mid[0].toFixed(0) + "px;top:" + mid[1].toFixed(0) + "px;background:" + COL[f.st] + ";opacity:" + (on ? 1 : .45) + '" title="' + esc(tip) + '" aria-label="' + esc(tip.split("\n")[0]) + '">' + f.n + "</button>");
      });
    });
    var mk = function (id) { return '<marker id="wf-' + id + '" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="' + COL[id] + '"/></marker>'; };
    var svg = '<svg width="' + W + '" height="' + H + '" aria-hidden="true"><defs>' + mk("open") + mk("appr") + mk("done") + '</defs><g stroke="' + COL.tree + '" stroke-width="2" fill="none">' + tree.map(function (d) { return '<path d="' + d + '"/>'; }).join("") + "</g>" + paths.join("") + "</svg>";

    var html = Object.keys(boxes).map(function (k) {
      var b = boxes[k], st = "left:" + b.x.toFixed(0) + "px;top:" + b.y + "px;width:" + b.w + "px;height:" + b.h + "px";
      if (b.p) {
        var o = openOf(b.p.uid), sub = b.me ? "You" + (board.main ? " · main administrator" : "") : b.p.main ? "Main administrator" : "Administrator";
        return '<button type="button" class="wf-b' + (b.me ? " wf-me" : "") + '" data-wf="' + esc(k) + '" style="' + st + '" aria-pressed="' + (k === sel) + '"><span class="wf-av">' + esc(initials(b.p.name)) + '</span><span class="wf-t"><b>' + esc(b.me ? b.p.name : b.p.name) + "</b><small>" + sub + '</small><span class="wf-n">' + (o ? "<em>" + o + " open</em>" : "") + "</span></span></button>";
      }
      var r = b.r, open = (r.tasks || []).filter(function (t) { return !t.done; }).length, ap = apprOf(r.id);
      return '<button type="button" class="wf-b wf-ag' + (r.locked ? " wf-lock" : "") + (r.busy ? " wf-busy" : "") + '" data-wf="' + esc(k) + '" style="' + st + '" aria-pressed="' + (k === sel) + '"' + (r.locked ? ' title="You have no access to this member"' : "") + ">" + star + '<span class="wf-t"><b>' + esc(SHORT[r.id] || r.name) + (r.locked ? " 🔒" : "") + "</b><small>" + (r.busy ? "Working…" : "AI team") + '</small><span class="wf-n">' + (open ? "<em>" + open + (open > 1 ? " tasks" : " task") + "</em>" : "") + (ap ? '<em class="r">' + ap + " to approve</em>" : "") + "</span></span></button>";
    }).join("");
    el.querySelector(".wf-map").style.height = H + "px";
    el.querySelector(".wf-map").innerHTML = svg + html + chips.join("");
    el.querySelector(".wf-none").hidden = fl.length > 0;
    var nm2 = function (key) { var x = boxes[key]; return x.p ? (x.me ? "You" : x.p.name) : (SHORT[x.r.id] || x.r.name); }, WORD = { open: "waiting", appr: "to approve", done: "done" }, RANK = { appr: 0, open: 1, done: 2 };
    var lst = el.querySelector(".wf-list"); lst.hidden = !small || !fl.length;
    lst.innerHTML = !small ? "" : fl.slice().sort(function (a, b) { var s1 = (a.from === sel || a.to === sel ? 0 : 1) - (b.from === sel || b.to === sel ? 0 : 1); return s1 || RANK[a.st] - RANK[b.st]; }).map(function (f) {
      var on = f.from === sel || f.to === sel;
      return '<li style="border-color:' + COL[f.st] + ";opacity:" + (on ? 1 : .6) + '"><button type="button" data-wfto="' + esc(f.st === "appr" ? f.from : f.to) + '"><b>' + esc(nm2(f.from)) + " → " + esc(nm2(f.to)) + '</b> · <span style="color:' + COL[f.st] + ';font-weight:700">' + f.n + " " + WORD[f.st] + "</span>" + (f.t.length ? "<small>" + f.t.map(function (t) { return esc(t.length > 70 ? t.slice(0, 69) + "…" : t); }).join(" · ") + "</small>" : "") + "</button></li>";
    }).join("");
    if (focus) { var f2 = el.querySelector('[data-wf="' + focus + '"]'); if (f2) f2.focus({ preventScroll: true }); }
  }

  function pick(k, quiet) { sel = k; sig = ""; draw(); if (!quiet && onSelect) onSelect(k[0] === "a" ? { type: "admin", id: k.slice(2) } : { type: "agent", id: k.slice(2) }); }
  window.wfBoard = function (d) { board = d; draw(); };
  window.wfTeam = function (t) { team = t; if (t.role && sel && sel[0] === "r" && sel !== "r:" + t.role && board) { sel = "r:" + t.role; sig = ""; } draw(); };
  window.wfSelect = function (k) { if (k !== sel) { sel = k; sig = ""; draw(); } };
  return function (box, o) {
    esc = o.esc; onSelect = o.onSelect;
    if (el === box) return draw();
    el = box; sig = "";
    if (!document.getElementById("wf-css")) { var s = document.createElement("style"); s.id = "wf-css"; s.textContent = css; document.head.appendChild(s); }
    el.className = "wf";
    el.innerHTML = '<div class="wf-h"><h2>Workflow</h2><div class="wf-leg"><span><i style="border-color:' + COL.open + '"></i>Waiting</span><span><i style="border-color:' + COL.appr + '"></i>Needs your approval</span><span><i style="border-color:' + COL.done + ';border-top-style:dashed"></i>Done (last ' + DONE_DAYS + ' days)</span><span><i style="border-color:' + COL.tree + '"></i>Team</span></div></div>' +
      '<div class="wf-map"></div><ul class="wf-list" hidden></ul><p class="wf-none">No tags yet. Tag an administrator or an AI team member in a task or idea, and an arrow appears here.</p>';
    el.addEventListener("click", function (e) { var b = e.target.closest("[data-wf]"); if (b) return pick(b.dataset.wf); var c = e.target.closest("[data-wfto]"); if (c) pick(c.dataset.wfto); });
    if (window.ResizeObserver) { ro = new ResizeObserver(function () { sig = ""; draw(); }); ro.observe(el); }
    draw();
  };
})();
