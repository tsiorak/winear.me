/* Winear.me - Task manager for administrators (server side: board.js).
   Loaded by index.html when an administrator opens menu → Task manager. */
window.taskBoard = (function () {
  "use strict";
  var S, esc, rich, toast, openAgent, box, data = null, sig = "", timer = 0, editing = null, saving = false;
  async function call(body) {
    var u = S.realUser || S.fbUser; if (!u) throw new Error("Please sign in first.");
    var tok = await u.getIdToken(), r;
    try { r = await fetch("/api/board", { method: body ? "POST" : "GET", cache: "no-store", headers: Object.assign({ Authorization: "Bearer " + tok }, body ? { "Content-Type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { throw new Error("No connection. Please try again."); }
    var j = await r.json().catch(function () { return {}; }); if (!r.ok) throw new Error(j.error || "Something went wrong. Please try again."); return j;
  }
  var visible = function () { return box && box.isConnected && !document.getElementById("taskPage").hidden; };
  var $ = function (q) { return box.querySelector(q); };
  var person = function (uid) { return data.people.find(function (p) { return p.uid === uid; }); };
  var tagName = function (t) { var id = t.slice(2), x = t[0] === "a" ? person(id) : data.agents.find(function (a) { return a.id === id; }); return x ? x.name : t[0] === "a" ? "Former administrator" : "AI team"; };
  var day = function (d) { return new Date(d + "T12:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.slice(0, 4) === String(new Date().getFullYear()) ? undefined : "numeric" }); };
  var stamp = function (t) { return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" }); };

  function shell() {
    box.innerHTML = '<form id="tkmForm" class="tkm-form"><h2 id="tkmFT">Add to your list</h2>' +
      '<div class="tkm-kind" role="radiogroup" aria-label="What is it?"><label><input type="radio" name="tkmKind" value="task" checked><span>Task</span></label><label><input type="radio" name="tkmKind" value="idea"><span>Idea</span></label></div>' +
      '<label for="tkmText" id="tkmTL">What needs to be done?</label><textarea id="tkmText" rows="2" maxlength="500" required></textarea>' +
      '<div id="tkmDueRow"><label for="tkmDue">Due date (optional)</label><input type="date" id="tkmDue"></div>' +
      '<div id="tkmTags"></div><div class="acts"><button class="btn pri" id="tkmSave">Add task</button><button type="button" class="btn" id="tkmCancel" hidden>Cancel</button></div></form>' +
      '<p id="tkmErr" class="note" role="status" hidden></p><div id="tkmLists" class="tkm-lists"><p class="note">Loading…</p></div>';
    $("#tkmForm").addEventListener("submit", save); $("#tkmForm").addEventListener("change", function (e) { if (e.target.name === "tkmKind") words(); });
    $("#tkmCancel").onclick = function () { clear(); };
  }
  var kind = function () { return $("[name=tkmKind]:checked").value; };
  function words() {
    var t = kind() === "task";
    $("#tkmTL").textContent = t ? "What needs to be done?" : "What is your idea?"; $("#tkmDueRow").hidden = !t;
    $("#tkmFT").textContent = editing ? "Change this " + editing.kind : "Add to your list"; $("#tkmSave").textContent = editing ? "Save changes" : t ? "Add task" : "Add idea"; $("#tkmCancel").hidden = !editing;
  }
  var picked = function () { return Array.prototype.map.call(box.querySelectorAll("#tkmTags input:checked"), function (i) { return i.value; }); };
  function drawTags(on) {
    var own = editing ? editing.uid : data.me, chip = function (v, n) { return '<label><input type="checkbox" value="' + esc(v) + '"' + (on.indexOf(v) >= 0 ? " checked" : "") + "><span>" + esc(n) + "</span></label>"; };
    var ps = data.people.filter(function (p) { return p.uid !== own && (p.active || on.indexOf("a:" + p.uid) >= 0); }), ag = data.agents.filter(function (a) { return a.can || on.indexOf("r:" + a.id) >= 0; });
    $("#tkmTags").innerHTML = '<fieldset><legend>Tag administrators</legend><div class="tkm-chips">' + (ps.map(function (p) { return chip("a:" + p.uid, p.name); }).join("") || '<span class="note">No other administrators yet. Add them on the Administrator page, under Users.</span>') + "</div></fieldset>" +
      (ag.length ? '<fieldset><legend>Tag AI agents</legend><div class="tkm-chips">' + ag.map(function (a) { return chip("r:" + a.id, a.name); }).join("") + "</div></fieldset>" : "");
  }
  function clear() { editing = null; $("#tkmForm").reset(); drawTags([]); words(); }

  function row(p, x) {
    var own = p.uid === data.me || data.main, tick = own || x.tags.indexOf("a:" + data.me) >= 0, today = new Date().toLocaleDateString("en-CA"), late = x.due && !x.done && x.due < today, k = esc(p.uid + "|" + x.id);
    var words = '<span class="tkm-text">' + esc(x.text) + "</span>";
    return '<li class="tkm-it' + (x.done ? " done" : "") + '">' + (x.kind === "task" ? '<label class="tkm-tick"><input type="checkbox" data-tick="' + k + '"' + (x.done ? " checked" : "") + (tick ? "" : ' disabled title="Only the writer or someone tagged can tick this"') + ">" + words + "</label>" : '<div class="tkm-tick"><i aria-hidden="true">💡</i>' + words + "</div>") +
      '<div class="tkm-meta">' + (x.by || x.from ? "<span>From " + esc(x.by || x.from) + "</span>" : "") + (x.due && !x.done ? '<span class="' + (late ? "late" : "") + '">' + (late ? "Late, was due " : "Due ") + esc(day(x.due)) + "</span>" : "") +
      x.tags.map(function (t) { var ag = t[0] === "r" && data.agents.find(function (a) { return a.id === t.slice(2); }), ans = ag && x.answers && x.answers[ag.id];
        if (ag && ag.can) return '<button type="button" class="tkm-tag ai" data-agent="' + esc(ag.id) + '">@' + esc(ag.name) + ((x.working || []).indexOf(ag.id) >= 0 ? ": working…" : ": open chat") + "</button>";
        return '<span class="tkm-tag' + (t[0] === "r" ? " ai" : "") + (t === "a:" + data.me ? " me" : "") + '">@' + esc(tagName(t)) + (ans ? " answered" : "") + "</span>"; }).join("") +
      (x.done ? "<span>✓ Done by " + esc(x.doneBy || "someone") + ", " + esc(stamp(x.doneAt)) + "</span>" : "") + "</div>" +
      Object.keys(x.answers || {}).map(function (r) {
        var a = x.answers[r], id = esc(k + "|" + r), was = Array.prototype.find.call(box.querySelectorAll("[data-ans]"), function (e) { return e.dataset.ans === p.uid + "|" + x.id + "|" + r && e.open; }); if (a.text === undefined) return "";
        return '<details class="tkm-ans" data-ans="' + id + '"' + (was ? " open" : "") + "><summary>" + esc(tagName("r:" + r)) + " answered, " + esc(stamp(a.at)) + (a.fresh ? ' <b class="badge">New</b>' : "") + "</summary>" + (a.text ? "<div>" + rich(a.text) + '</div><button type="button" class="btn" data-copy="' + id + '">Copy</button>' : "<p>This answer is older. Open the chat to read it.</p>") + "</details>";
      }).join("") +
      (own ? '<div class="tkm-acts">' + (x.kind === "idea" ? '<button type="button" data-make="' + k + '">Make it a task</button>' : "") + (x.done ? "" : '<button type="button" data-edit="' + k + '">Edit</button>') + '<button type="button" data-del="' + k + '" aria-label="' + esc("Remove: " + x.text.slice(0, 80)) + '">Remove</button></div>' : "") + "</li>";
  }
  function section(p) {
    var mine = p.items, tagged = [];
    data.people.forEach(function (q) { if (q !== p) q.items.forEach(function (x) { if (x.tags.indexOf("a:" + p.uid) >= 0) tagged.push([q, Object.assign({ from: q.name }, x)]); }); });
    var by = function (a, b) { return (a[1].due || "9").localeCompare(b[1].due || "9") || a[1].at - b[1].at; }, all = mine.map(function (x) { return [p, x]; });
    var open = all.concat(tagged).filter(function (e) { return e[1].kind === "task" && !e[1].done; }).sort(by), ideas = all.concat(tagged).filter(function (e) { return e[1].kind === "idea"; }).sort(function (a, b) { return b[1].at - a[1].at; });
    var done = all.concat(tagged).filter(function (e) { return e[1].done; }).sort(function (a, b) { return b[1].doneAt - a[1].doneAt; }), ul = function (l) { return "<ul>" + l.map(function (e) { return row(e[0], e[1]); }).join("") + "</ul>"; };
    // a finished task keeps its new answer in sight
    var fresh = function (e) { return Object.keys(e[1].answers || {}).some(function (r) { return e[1].answers[r].fresh; }); };
    var sub = p.uid === data.me ? "You" : !p.active ? "No longer an administrator" : p.main ? "Main administrator" : "Administrator", was = box.querySelector('[data-done="' + p.uid + '"]');
    return '<section class="tkm-sec' + (p.uid === data.me ? " me" : "") + '" aria-labelledby="tkm-' + esc(p.uid) + '"><header><h2 id="tkm-' + esc(p.uid) + '">' + esc(p.name) + "</h2><small>" + sub + "</small></header>" +
      "<h3>Tasks <span>" + open.length + "</span></h3>" + (open.length ? ul(open) : '<p class="note">No open tasks.</p>') +
      (ideas.length ? "<h3>Ideas <span>" + ideas.length + "</span></h3>" + ul(ideas) : "") +
      (done.length ? '<details data-done="' + esc(p.uid) + '"' + ((was && was.open) || (p.uid === data.me && done.some(fresh)) ? " open" : "") + "><summary>Done (" + done.length + ")</summary>" + ul(done) + "</details>" : "") + "</section>";
  }
  function draw(d) {
    if (window.wfBoard) window.wfBoard(d); // the Workflow map above the lists (workflow.js)
    var s = JSON.stringify(d), first = !data, who = data && JSON.stringify([data.people.map(function (p) { return [p.uid, p.name, p.active]; }), data.agents]); data = d; $("#tkmErr").hidden = true; if (s === sig) return; sig = s;
    if (first) clear(); else if (who !== JSON.stringify([d.people.map(function (p) { return [p.uid, p.name, p.active]; }), d.agents])) drawTags(picked());
    var f = document.activeElement, key = f && box.contains(f) && ["tick", "make", "edit", "del"].filter(function (k) { return f.dataset[k]; })[0], val = key && f.dataset[key];
    var order = function (p) { return p.uid === d.me ? 0 : !p.active ? 3 : p.main ? 1 : 2; };
    $("#tkmLists").innerHTML = d.people.slice().sort(function (a, b) { return order(a) - order(b) || a.name.localeCompare(b.name); }).map(section).join("");
    if (key) { var n = Array.prototype.find.call(box.querySelectorAll("[data-" + key + "]"), function (e) { return e.dataset[key] === val; }); if (n) n.focus({ preventScroll: true }); }
  }
  async function refresh() {
    clearTimeout(timer); if (!visible()) return;
    if (!document.hidden && !saving) try { var d = await call(); if (!saving) draw(d); } catch (e) { var el = $("#tkmErr"); el.textContent = e.message; el.hidden = false; if (!data) $("#tkmLists").innerHTML = ""; }
    clearTimeout(timer); var on = data && data.people.some(function (p) { return p.items.some(function (x) { return x.working && x.working.length; }); }); timer = setTimeout(refresh, on ? 3000 : 20000);
  }
  async function send(body) {
    if (saving) return false; saving = true;
    try { draw(await call(body)); clearTimeout(timer); timer = setTimeout(refresh, 2000); return true; } catch (e) { toast(e.message); sig = ""; draw(data); return false; } finally { saving = false; }
  }
  async function save(e) {
    e.preventDefault(); if (!data) return; var t = $("#tkmText").value.trim(); if (!t) return $("#tkmText").focus();
    var b = $("#tkmSave"), was = editing; b.disabled = true;
    var ok = await send(Object.assign({ action: was ? "edit" : "add", kind: kind(), text: t, due: $("#tkmDue").value, tags: picked() }, was ? { uid: was.uid, id: was.id } : {})); b.disabled = false;
    if (ok) { var k = kind(); clear(); if (!was) { $("[name=tkmKind][value=" + k + "]").checked = true; words(); $("#tkmText").focus(); } toast(was ? "Saved." : k === "idea" ? "Idea added." : "Task added."); }
  }
  function answer(k) { var a = k.split("|"), p = person(a[0]), x = p && p.items.find(function (i) { return i.id === a[1]; }); return x && x.answers[a[2]]; }
  // opening an answer marks it as read, for the person it was written for
  function opened(e) {
    var d = e.target; if (!d.dataset || !d.dataset.ans || !d.open) return; var a = answer(d.dataset.ans), k = d.dataset.ans.split("|"); if (!a || !a.fresh) return; a.fresh = false;
    var b = d.querySelector(".badge"); if (b) b.remove(); call({ action: "seen", uid: k[0], id: k[1], role: k[2] }).catch(function () {});
  }
  function click(e) {
    var c = e.target.closest("[data-copy]"); if (c) { var t = answer(c.dataset.copy); navigator.clipboard.writeText(t ? t.text : "").then(function () { toast("Copied."); }, function () { toast("Couldn't copy. Please try again."); }); return; }
    var g = e.target.closest("[data-agent]"); if (g) return openAgent(g.dataset.agent);
    var b = e.target.closest("[data-make],[data-edit],[data-del]"); if (!b) return;
    var k = (b.dataset.make || b.dataset.edit || b.dataset.del).split("|"), p = person(k[0]), x = p && p.items.find(function (i) { return i.id === k[1]; }); if (!x) return;
    if (b.dataset.del) { if (confirm("Remove this " + x.kind + "?")) { if (editing && editing.id === x.id) clear(); send({ action: "remove", uid: k[0], id: k[1] }); } return; }
    if (b.dataset.make) return void send({ action: "edit", uid: k[0], id: k[1], kind: "task", text: x.text, due: "", tags: x.tags });
    editing = { uid: k[0], id: k[1], kind: x.kind }; $("[name=tkmKind][value=" + x.kind + "]").checked = true; $("#tkmText").value = x.text; $("#tkmDue").value = x.due || ""; drawTags(x.tags); words();
    $("#tkmForm").scrollIntoView({ block: "center" }); $("#tkmText").focus({ preventScroll: true });
  }
  function tick(e) {
    var i = e.target; if (!i.dataset || !i.dataset.tick) return; var k = i.dataset.tick.split("|");
    if (saving) { i.checked = !i.checked; return; } send({ action: i.checked ? "done" : "open", uid: k[0], id: k[1] });
  }
  return function (el, o) {
    S = o.S; esc = o.esc; toast = o.toast; rich = o.rich; openAgent = o.openAgent; var u = (S.realUser || S.fbUser).uid;
    if (box !== el || box.dataset.u !== u) { box = el; box.dataset.u = u; data = null; sig = ""; editing = null; shell(); if (!box.dataset.on) { box.dataset.on = 1; box.addEventListener("click", click); box.addEventListener("change", tick); box.addEventListener("toggle", opened, true); document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); }); } }
    refresh();
  };
})();
