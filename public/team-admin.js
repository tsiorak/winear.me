/* Winear.me - AI team on the Task manager page (server side: team.js).
   Loaded by index.html only when an administrator opens the page. index.html passes in its S, esc, rich and toast. */
window.teamAdmin = (function () {
  "use strict";
  var S, esc, rich, toast; // from index.html
  var box, roles = [], approvals = [], role = "ceo", msgs = [], busy = false, timer = 0, on = null, lastSpoken = "", err = "";
  var SHORT = { ceo: "CEO", coo: "COO", finance: "Finance", marketing: "Marketing", sales: "Sales", events: "Events", tours: "Tours" };
  var me = { main: false, approve: false };
  var KINDS = { send: "Send", publish: "Publish", spend: "Spend", price: "Price", booking: "Booking", other: "Other" };
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  var seen = {}; try { seen = JSON.parse(ls("winear.teamSeen") || "{}") || {}; } catch (e) {}
  var lang = ls("winear.teamLang") || (/^el/i.test((navigator.languages || [navigator.language]).join(",")) || (window.WL && WL.lang === "el") ? "el-GR" : "en-US");

  async function call(path, body) {
    var u = S.realUser || S.fbUser; if (!u) throw new Error("Please sign in first.");
    var tok = await u.getIdToken(), r;
    try { r = await fetch("/api/team/" + path, { method: body ? "POST" : "GET", cache: "no-store", headers: Object.assign({ Authorization: "Bearer " + tok }, body ? { "Content-Type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { throw new Error("No connection. Please try again."); }
    var j = await r.json().catch(function () { return {}; }); if (!r.ok) throw new Error(j.error || "Something went wrong. Please try again."); return j;
  }
  var visible = function () { return box && box.isConnected && !document.getElementById("taskPage").hidden; };
  var time = function (t) { return new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };
  var locked = function (id) { var r = roles.find(function (x) { return x.id === id; }); return !!(r && r.locked); };
  var nameOf = function (id) { var r = roles.find(function (x) { return x.id === id; }); return r ? r.name : id; };

  /* ---------- voice: the browser's own speech recognition and reading aloud ---------- */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition, rec = null, talk = false, state = "";
  var canSpeak = "speechSynthesis" in window;
  function setState(s) { state = s; drawTalk(); }
  function stopTalk() { talk = false; if (rec) { var r = rec; rec = null; try { r.abort(); } catch (e) {} } if (canSpeak) speechSynthesis.cancel(); setState(""); }
  function listen() {
    if (!talk || !SR || !visible()) return stopTalk();
    if (rec) return;
    var r = new SR(), text = "", fail = ""; rec = r; r.lang = lang; r.interimResults = true; r.continuous = false;
    r.onresult = function (e) {
      text = ""; for (var i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      var t = box.querySelector("#tmText"); if (t) t.value = text;
    };
    r.onerror = function (e) { fail = e.error; };
    r.onend = function () {
      if (rec !== r) return; rec = null; if (!talk) return;
      if (text.trim()) { setState("wait"); send(text.trim()); return; }
      var why = { "not-allowed": "Allow the microphone for this site in your browser, then try again.", "service-not-allowed": "Voice input is turned off on this device.", "audio-capture": "No microphone found.", network: "Voice input needs a connection.", "language-not-supported": "This browser can't listen in this language." }[fail];
      stopTalk(); if (why) toast(why);
    };
    try { r.start(); setState("listen"); } catch (e) { rec = null; stopTalk(); toast("Voice input could not start."); }
  }
  function speak(text, then) {
    if (!canSpeak) return then && then();
    speechSynthesis.cancel();
    var plain = text.replace(/[*_#`>]/g, "").replace(/https?:\/\/\S+/g, ""), code = /[\u0370-\u03ff]/.test(plain) ? "el" : lang.slice(0, 2) === "el" ? "en" : lang.slice(0, 2);
    var voice = speechSynthesis.getVoices().find(function (v) { return v.lang.toLowerCase().slice(0, 2) === code; });
    // short pieces: some browsers stop in the middle of long ones
    var parts = (plain.match(/[^.!?;\n]+[.!?;\n]*/g) || []).map(function (s) { return s.trim(); }).filter(Boolean), i = 0;
    (function next() {
      if (i >= parts.length) return then && then();
      var u = new SpeechSynthesisUtterance(parts[i++]), done = false; u.lang = code === "el" ? "el-GR" : code === "en" ? "en-US" : lang; if (voice) u.voice = voice;
      u.onend = function () { if (!done) { done = true; next(); } };
      u.onerror = function (e) { if (done) return; done = true; if (e.error !== "canceled" && e.error !== "interrupted" && then) then(); };
      speak.u = u; speechSynthesis.speak(u);
    })();
  }
  function startTalk() {
    if (!SR) return toast("This browser has no voice input. Use Chrome or Safari, or the microphone on your phone's keyboard.");
    if (busy) return toast("Wait for the answer first.");
    talk = true; if (canSpeak) { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance("")); } // iPhones allow speech only after a tap
    listen();
  }

  /* ---------- drawing ---------- */
  function shell() {
    box.innerHTML = '<h2 class="adm-h">Your team</h2><div id="tmOff"></div><div id="tmMails"></div><div id="tmOn" hidden><button type="button" class="btn" id="tmWait" data-tm="wait" hidden></button>' +
      '<div class="tm"><div class="tm-side"><div class="tm-roles" role="group" aria-label="Team members"></div><div id="tmTasks" class="tm-tasks"></div><form id="tmAdd" class="tm-add"><label class="sr" for="tmNew">New task</label><input id="tmNew" maxlength="200" placeholder="New task"><label class="sr" for="tmDue">Due date, optional</label><input id="tmDue" type="date"><button class="btn">Add</button></form></div><p id="tmNone" class="tm-none" hidden>The main administrator hasn\'t given you access to a member of the team yet.</p><div class="tm-chat"><div class="tm-top"><b id="tmName"></b><span class="acts"><label class="btn" id="tmCsvL" hidden>Add email results (CSV)<input type="file" id="tmCsv" accept=".csv,text/csv" class="sr"></label><button type="button" class="btn" data-tm="report">Report now</button></span></div>' +
      '<div class="tm-log" id="tmLog" role="log" aria-live="polite" tabindex="0" aria-label="Conversation"></div>' +
      '<form class="tm-form" id="tmForm"><label class="sr" for="tmText">Your message</label><textarea id="tmText" rows="2" maxlength="4000" placeholder="Write a message"></textarea>' +
      '<div class="tm-acts"><button type="button" class="btn" id="tmTalk" data-tm="talk"></button><select id="tmLang" aria-label="Voice language"><option value="el-GR">Ελληνικά</option><option value="en-US">English</option></select><button class="btn pri" id="tmSend">Send</button></div></form></div></div><div id="tmKnow"></div><div id="tmAppr"></div><div id="tmAcc"></div><div id="tmMem"></div><div id="tmDocs"></div>' +
      '<p class="note">Every Monday morning each director writes a report here and the CEO sums them up. On Tuesdays and Fridays marketing prepares an email for wineries, and once a month a newsletter. The team prepares and asks. Availability emails to wineries, the monthly newsletter and Buffer posts go out from here only after you approve them. Your messages and the site\'s totals go to Anthropic\'s Claude. For voice input, your browser may send the sound to its maker (Google or Apple).</p></div>';
    box.querySelector("#tmLang").value = lang; drawTalk();
  }
  function drawTalk() {
    var b = box && box.querySelector("#tmTalk"); if (!b) return;
    b.textContent = !talk ? "🎤 Talk" : state === "listen" ? "● Listening… tap to stop" : state === "speak" ? "🔊 Speaking… tap to stop" : "Thinking… tap to stop";
    b.classList.toggle("on", talk); b.setAttribute("aria-pressed", String(talk));
  }
  function drawRoles() {
    if (window.wfTeam) window.wfTeam({ roles: roles, approvals: approvals, me: me, role: role }); // the Workflow map (workflow.js)
    // every member is a star: the CEO in the middle, the directors around. The number inside = open tasks
    var el = box.querySelector(".tm-roles"), had = el.contains(document.activeElement) && document.activeElement.dataset.tmrole, around = roles.filter(function (r) { return r.id !== "ceo"; }), n = around.length || 1;
    var at = function (i, of, rad, c) { var t = -Math.PI / 2 + 2 * Math.PI * i / of; return [c + rad * Math.cos(t), c + rad * Math.sin(t)]; }, pts = [];
    for (var i = 0; i < 10; i++) pts.push(at(i, 10, i % 2 ? 26 : 46, 50).map(function (v) { return v.toFixed(1); }).join(","));
    var star = '<svg viewBox="0 0 100 100" aria-hidden="true"><polygon points="' + pts.join(" ") + '"/></svg>';
    el.innerHTML = '<svg class="ln" viewBox="0 0 380 380" aria-hidden="true">' + around.map(function (r, k) { var p = at(k, n, 66, 190), q = at(k, n, 84, 190); return Math.abs(p[0] - 190) < 5 ? "" : '<line x1="' + p[0].toFixed(1) + '" y1="' + p[1].toFixed(1) + '" x2="' + q[0].toFixed(1) + '" y2="' + q[1].toFixed(1) + '"/>'; }).join("") + "</svg>" + roles.map(function (r) {
      var fresh = r.lastAt > (seen[r.id] || 0) && r.id !== role, p = r.id === "ceo" ? [190, 190] : at(around.indexOf(r), n, 134, 190), word = r.locked ? "locked" : r.busy ? "working" : fresh ? "new" : "", open = (r.tasks || []).filter(function (t) { return !t.done; }).length;
      return '<button type="button" data-tmrole="' + esc(r.id) + '" class="' + (r.id === "ceo" ? "ceo " : "") + word + '" style="left:' + (p[0] / 3.8).toFixed(2) + "%;top:" + (p[1] / 3.8).toFixed(2) + '%" aria-pressed="' + (r.id === role) + '" aria-label="' + esc(r.name + ", " + open + (open === 1 ? " open task" : " open tasks") + (word ? ", " + word : "")) + '"><i aria-hidden="true">' + star + "<b>" + (r.locked ? "🔒" : open) + "</b></i><span>" + esc(SHORT[r.id] || r.name) + "</span>" + (word ? "<small>" + word + "</small>" : "") + "</button>";
    }).join("");
    drawTasks();
    if (had) { var f = el.querySelector('[data-tmrole="' + had + '"]'); if (f) f.focus({ preventScroll: true }); }
    box.querySelector("#tmName").textContent = nameOf(role); box.querySelector("#tmCsvL").hidden = role !== "marketing";
  }
  var taskSig = "";
  function drawTasks() {
    var r = roles.find(function (x) { return x.id === role; }); if (!r) return;
    var sig = role + JSON.stringify(r.tasks); if (sig === taskSig) return; taskSig = sig;
    var today = new Date().toLocaleDateString("en-CA"), row = function (t) { return '<li><label><input type="checkbox" data-tmtask="' + esc(t.id) + '"' + (t.done ? " checked" : "") + "><span>" + esc(t.title) + (t.due ? " <small>" + (!t.done && t.due < today ? "Late, " : "") + "due " + esc(new Date(t.due + "T12:00").toLocaleDateString(undefined, { day: "numeric", month: "short" })) + "</small>" : "") + '</span></label>' + (t.done || r.locked ? "" : '<button type="button" class="go" data-tmgo="' + esc(t.id) + '" aria-label="' + esc("Start now: " + t.title) + '">Start</button>') + '<button type="button" data-tmdrop="' + esc(t.id) + '" aria-label="' + esc("Remove: " + t.title) + '">✕</button></li>'; };
    var open = (r.tasks || []).filter(function (t) { return !t.done; }).sort(function (a, b) { return (a.due || "9").localeCompare(b.due || "9"); }), done = (r.tasks || []).filter(function (t) { return t.done; });
    box.querySelector("#tmTasks").innerHTML = "<h3>" + esc(r.name) + ": tasks</h3>" + (open.length ? "<ul>" + open.map(row).join("") + "</ul>" : "<p>No open tasks. Add one, or ask in the chat for a plan.</p>") + (done.length ? "<details><summary>Done (" + done.length + ")</summary><ul>" + done.map(row).join("") + "</ul></details>" : "") +
      "<details" + (open.length ? "" : " open") + "><summary>Always looks after</summary><ul class=\"du\">" + (r.duties || []).map(function (d) { return "<li>" + esc(d) + "</li>"; }).join("") + "</ul></details>";
  }
  async function task(body) {
    try { await call("task", Object.assign({ role: role }, body)); } catch (x) { toast(x.message); taskSig = ""; refresh(); return false; }
    refresh(); return true;
  }
  function apCard(a) {
    var open = a.status === "pending";
    return '<div class="req"><small>' + esc(nameOf(a.role)) + " · " + esc(KINDS[a.kind] || a.kind) + " · Cost: " + esc(a.cost || "not given") + " · " + esc(time(a.at)) + "</small><b>" + esc(a.title) + "</b><details" + (open && a.reply ? " open" : "") + '><summary>Read what you approve</summary><div class="tm-det">' + esc(a.details) + "</div></details>" +
      (a.html ? '<div class="acts"><button type="button" class="btn" data-tmview="' + esc(a.id) + '">Preview email</button>' + (a.status === "approved" ? '<button type="button" class="btn" data-tmcopy="' + esc(a.id) + '">Copy HTML for your mailing service</button>' : "") + '</div><div id="v-' + esc(a.id) + '"></div>' : "") +
      bufHtml(a, open) + (open && !me.approve ? "<small>Waiting for the main administrator</small>" : open ? '<label class="sr" for="n-' + esc(a.id) + '">Note</label><input id="n-' + esc(a.id) + '" class="tm-note" maxlength="1000" placeholder="' + (a.reply ? "To change it: write what, then press Reject" : "Note (optional)") + '"><div class="acts"><button type="button" class="btn pri" data-tmyes="' + esc(a.id) + '">' + (a.reply ? "Approve and send" : "Approve") + '</button><button type="button" class="btn" data-tmno="' + esc(a.id) + '">Reject</button></div>'
        : "<small><b>" + esc(a.status) + "</b> " + esc(a.by || "") + (a.decidedAt ? " · " + esc(time(a.decidedAt)) : "") + (a.note ? " · " + esc(a.note) : "") + "</small>") + "</div>";
  }
  // a post that goes to Buffer when approved: its photo or video is added here
  var sending = {};
  function bufHtml(a, open) {
    var b = a.buffer; if (!b || !b.create) return ""; var m = b.media, id = esc(a.id);
    return "<div>" + (m ? (m.type === "video" ? "Video: " : "Photo: ") + "<b>" + esc(m.name) + "</b>" : b.needsMedia ? "<b>Needs a photo or video</b>" : "No photo or video (optional)") + "</div>" +
      (open && me.approve ? '<div class="acts"><label class="btn"' + (sending[a.id] ? ' aria-disabled="true"' : "") + '><span id="u-' + id + '">' + (sending[a.id] || (m ? "Change the file" : "Add photo or video")) + '</span><input type="file" class="sr" data-tmfileup="' + id + '" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime"' + (sending[a.id] ? " disabled" : "") + '></label></div><small>Approving puts exactly this in Buffer. To change the text, reject it and write what to change in the note.</small>' : "");
  }
  async function sendFile(id, file) {
    if (sending[id]) return; if (file.size > 95 * 1048576) return toast("The file is too big (95 MB at most).");
    var say = function (t) { sending[id] = t; var el = document.getElementById("u-" + id); if (el) el.textContent = t || "Add photo or video"; };
    say("Uploading…");
    try {
      var tok = await (S.realUser || S.fbUser).getIdToken();
      await new Promise(function (ok, fail) {
        var x = new XMLHttpRequest(); x.open("POST", "/api/team/media?id=" + encodeURIComponent(id) + "&name=" + encodeURIComponent(file.name)); x.setRequestHeader("Authorization", "Bearer " + tok); x.setRequestHeader("Content-Type", "application/octet-stream");
        x.upload.onprogress = function (e) { if (e.lengthComputable) say("Uploading " + Math.min(99, Math.round(e.loaded / e.total * 100)) + "%"); };
        x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (e) {} if (x.status === 200) ok(); else fail(new Error(j.error || "The file could not be uploaded.")); };
        x.onerror = function () { fail(new Error("The upload stopped. Please try again.")); }; x.send(file);
      });
      toast("The file is ready. Now you can approve.");
    } catch (e) { toast(e.message); }
    sending[id] = ""; apSig = ""; refresh();
  }
  /* what marketing knows: notes the main administrator writes or loads from a file */
  var know = null;
  async function drawKnow(force) {
    var el = box.querySelector("#tmKnow"); if (role !== "marketing" || locked(role)) { el.innerHTML = ""; know = null; return; }
    var t = el.querySelector("#tmKnowT"); if (!force && know && ((t && t.value !== know.text) || Date.now() - drawKnow.at < 25000)) return; // keep what is being typed
    drawKnow.at = Date.now(); var k; try { k = await call("knowledge?role=marketing"); } catch (e) { return; }
    if (role !== "marketing" || (!force && know && k.at === know.at)) return;
    t = el.querySelector("#tmKnowT"); if (!force && t && know && t.value !== know.text) return;
    know = k; var was = el.querySelector("details"), open = was ? was.open : !k.text;
    el.innerHTML = '<details class="tm-old"' + (open ? " open" : "") + "><summary><b>What marketing knows</b> (" + (k.text ? "updated " + esc(time(k.at)) + (k.by ? " by " + esc(k.by) : "") : "empty") + ')</summary><p class="note">The marketing director reads these notes before every answer. They are private: only administrators who can open marketing see them.</p><label class="sr" for="tmKnowT">Notes for marketing</label><textarea id="tmKnowT" class="tm-note" rows="12" maxlength="' + k.max + '"' + (k.edit ? "" : " readonly") + "></textarea>" +
      (k.edit ? '<div class="acts"><button type="button" class="btn pri" data-tm="know">Save notes</button><label class="btn">Load from a text file<input type="file" class="sr" id="tmKnowF" accept=".txt,.md,text/plain,text/markdown"></label></div>' : "") + "</details>";
    el.querySelector("#tmKnowT").value = k.text;
  }
  var apSig = "";
  function drawApprovals() {
    var sig = JSON.stringify(approvals.map(function (a) { return a.id + a.status + (a.buffer && a.buffer.media ? a.buffer.media.id : ""); })); if (sig === apSig) return; // keep a note being typed
    apSig = sig;
    var wait = approvals.filter(function (a) { return a.status === "pending"; }), go = box.querySelector("#tmWait");
    var tab = document.getElementById("tkmWait"); if (tab) { tab.hidden = !wait.length; tab.textContent = wait.length; } go.hidden = !wait.length; go.textContent = "Waiting for your approval: " + wait.length;
    var done = approvals.filter(function (a) { return a.status !== "pending"; });
    var kept = {}; box.querySelectorAll(".tm-note").forEach(function (i) { kept[i.id] = i.value; });
    box.querySelector("#tmAppr").innerHTML = '<h3 class="tm-h">Waiting for your approval <span class="badge">' + wait.length + "</span></h3>" + (wait.map(apCard).join("") || '<p class="note">Nothing waiting.</p>') +
      (done.length ? '<details class="tm-old"><summary>Decided (' + done.length + ")</summary>" + done.slice(0, 30).map(apCard).join("") + "</details>" : "");
    for (var id in kept) { var el = document.getElementById(id); if (el) el.value = kept[id]; }
  }
  /* the main administrator chooses who talks to whom */
  var accSig = "";
  async function drawAccess(force) {
    var el = box.querySelector("#tmAcc"); if (!me.main) { el.innerHTML = ""; return; }
    if (!force && drawAccess.at > Date.now() - 60000) return; drawAccess.at = Date.now();
    var list; try { list = (await call("access")).admins; } catch (e) { return; }
    var sig = JSON.stringify(list); if (sig === accSig) return; accSig = sig; var was = el.querySelector("details"), open = !!(was && was.open);
    el.innerHTML = '<details class="tm-old"' + (open ? " open" : "") + "><summary><b>Who talks to whom</b> (" + list.length + ')</summary><p class="note">Every administrator can open the Task manager. Here you choose which members of the team each one can open. Anyone who can talk to the CEO can learn what the other members know.</p>' +
      (list.map(function (a) { return '<fieldset class="req tm-acc" data-uid="' + esc(a.uid) + '"><legend>' + esc(a.name || a.email) + "</legend><small>" + esc(a.email) + "</small><div>" + roles.map(function (r) { return '<label><input type="checkbox" data-r="' + esc(r.id) + '"' + (a.roles.indexOf(r.id) >= 0 ? " checked" : "") + "> " + esc(SHORT[r.id] || r.name) + "</label>"; }).join("") + '</div><label><input type="checkbox" data-ok' + (a.approve ? " checked" : "") + "> May also approve what these members propose</label></fieldset>"; }).join("") || '<p class="note">There are no other administrators yet. Make someone an administrator on the Administrator page, under Users, then choose here.</p>') + "</details>";
  }
  async function saveAccess(f) {
    var body = { uid: f.dataset.uid, approve: f.querySelector("[data-ok]").checked, roles: Array.prototype.map.call(f.querySelectorAll("[data-r]:checked"), function (i) { return i.dataset.r; }) };
    try { await call("access", body); toast("Saved."); } catch (x) { toast(x.message); accSig = ""; } drawAccess(true);
  }
  /* ownership checks and subscriptions, shown with the finance chat */
  var memSig = "", PL = { bronze: "Bronze", silver: "Silver", gold: "Gold" };
  async function drawMembers() {
    var el = box.querySelector("#tmMem"); if (role !== "finance" || locked(role)) { el.innerHTML = ""; memSig = ""; return; }
    var m; try { m = await call("members"); } catch (e) { return; }
    if (role !== "finance") return; var sig = JSON.stringify(m); if (sig === memSig) return; memSig = sig;
    var kept = {}; el.querySelectorAll("input").forEach(function (i) { kept[i.id] = i.value; });
    var d = function (t) { return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); };
    var open = m.checks.filter(function (c) { return c.status === "review" || c.status === "needed"; }), done = m.checks.filter(function (c) { return open.indexOf(c) < 0; });
    var file = function (c) { return c.parts ? '<button type="button" class="btn" data-tmfile="' + esc(c.wid) + '">Open the document</button>' : ""; };
    var head = function (c) { return "<b>" + esc(c.name) + ", " + esc(PL[c.tier] || c.tier) + "</b><small>" + (c.test ? "TEST PAYMENT · " : "") + "Paid " + esc(d(c.at)) + " · " + esc([c.place, c.email].filter(Boolean).join(" · ")) + "</small>" + (c.found ? "<div>" + esc(c.found) + "</div>" : ""); };
    el.innerHTML = '<h3 class="tm-h">Ownership checks <span class="badge">' + open.length + '</span></h3><p class="note">After paying, a winery sends a document that shows it is theirs. Finance accepts clear matches and the plan opens; the rest is for you.</p>' +
      (open.map(function (c) { var w = esc(c.wid); return '<div class="req">' + head(c) + (c.status === "needed" ? "<div><b>Waiting for their document</b>" + (c.note ? ": " + esc(c.note) : "") + "</div>" : c.found ? "" : "<div>Finance is reading the document…</div>") + '<label for="mn-' + w + '">Message to the winery</label><input class="tm-note" id="mn-' + w + '" maxlength="400" placeholder="Needed when you ask for another document"><div class="acts"><button type="button" class="btn pri" data-tmmem="accept" data-w="' + w + '">Accept and open the plan</button>' + file(c) + '<button type="button" class="btn" data-tmmem="again" data-w="' + w + '">Ask for another</button><button type="button" class="btn" data-tmmem="reject" data-w="' + w + '">Reject and refund</button></div></div>'; }).join("") || '<p class="note">Nothing to check.</p>') +
      (done.length ? '<details class="tm-old"><summary>Decided (' + done.length + ")</summary>" + done.slice(0, 50).map(function (c) { return '<div class="req">' + head(c) + "<small><b>" + esc(c.status) + "</b> by " + esc(c.by || "") + " · " + esc(d(c.decidedAt)) + "</small>" + (c.parts ? '<div class="acts">' + file(c) + "</div>" : "") + "</div>"; }).join("") + "</details>" : "") +
      '<h3 class="tm-h">Subscriptions <span class="badge">' + m.subs.length + "</span></h3>" + (m.subs.map(function (s) { var w = esc(s.wid), soon = s.end && s.end - Date.now() < 30 * 864e5;
        var when = s.card ? (s.status === "past_due" ? "Renewal payment failed" : (s.renews ? "Renews by itself on " : "Ends on ") + (s.end ? d(s.end) : "unknown date")) : s.end ? (s.end < Date.now() ? "Ended on " : "Ends on ") + d(s.end) : "No end date set";
        return '<div class="req"><b>' + esc(s.name) + ", " + esc(PL[s.tier] || s.tier) + "</b><small>" + (s.card ? "Paid by card, " + (s.period === "year" ? "yearly" : "monthly") : "Switched on by you") + "</small><div>" + (soon && !s.renews ? "<b>" + esc(when) + "</b>" : esc(when)) + "</div>" + (s.card ? "" : '<div class="acts"><label class="sr" for="me-' + w + '">End date</label><input type="date" class="tm-note tm-date" id="me-' + w + '" value="' + (s.end ? new Date(s.end).toISOString().slice(0, 10) : "") + '"><button type="button" class="btn" data-tmmem="end" data-w="' + w + '">Save end date</button></div>') + "</div>"; }).join("") || '<p class="note">No active plans.</p>');
    for (var id in kept) { var k = document.getElementById(id); if (k && kept[id]) k.value = kept[id]; }
  }
  async function memberClick(b, d) {
    if (d.tmfile) {
      b.disabled = true; var win = window.open("", "_blank"); // opened now, so that the browser allows it
      try { var f = await call("proof?w=" + encodeURIComponent(d.tmfile)), bin = atob(f.b64), a = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
        var url = URL.createObjectURL(new Blob([a], { type: f.type })); if (win) win.location = url; else location.href = url; setTimeout(function () { URL.revokeObjectURL(url); }, 60000); } catch (x) { if (win) win.close(); toast(x.message); }
      b.disabled = false; return;
    }
    var act = d.tmmem, val = act === "end" ? document.getElementById("me-" + d.w).value : document.getElementById("mn-" + d.w).value.trim();
    if (act === "reject" && !confirm("Reject? The subscription ends and the payment is refunded.")) return;
    b.disabled = true;
    try { var r = await call("member", act === "end" ? { wid: d.w, action: act, date: val } : { wid: d.w, action: act, note: val }); toast(act === "accept" ? "Accepted. The plan is open." : act === "end" ? "Saved." : r.sent ? "Done, and the winery was emailed." : "Done. The winery was not emailed: email is not set up."); }
    catch (x) { toast(x.message); b.disabled = false; }
    memSig = ""; drawMembers();
  }
  /* invoices and receipts, shown with the finance chat */
  var docSig = "";
  async function drawDocs() {
    var el = box.querySelector("#tmDocs"); if (role !== "finance" || locked(role)) { el.innerHTML = ""; docSig = ""; return; }
    var docs; try { docs = (await call("documents")).docs; } catch (e) { return; }
    if (role !== "finance") return; var sig = JSON.stringify(docs); if (sig === docSig) return; docSig = sig; // keep what is being typed
    var kept = {}; el.querySelectorAll("input").forEach(function (i) { kept[i.id] = i.value; });
    var sum = function (d) { return (d.amount / 100).toFixed(2) + " " + d.cur.toUpperCase(); }, W = { invoice: "Invoice", receipt: "Receipt", "credit note": "Credit note" };
    var open = docs.filter(function (d) { return d.status === "open" && d.issuer === "winear"; }), win = docs.filter(function (d) { return d.status === "open" && d.issuer !== "winear"; }), done = docs.filter(function (d) { return d.status === "issued"; });
    var info = function (d) { return "<b>" + W[d.what] + ": " + esc(d.name || d.email) + ", " + esc(sum(d)) + "</b><small>" + (d.test ? "TEST PAYMENT, do not issue · " : "") + "Paid " + esc(time(d.at)) + (d.tax != null ? " · Tax " + (d.tax / 100).toFixed(2) : "") + "</small><div>" + esc(d.about) + "</div><small>" + esc([d.vat ? "VAT number " + d.vat : d.kind === "plan" ? "VAT number missing" : "", d.address, d.email].filter(Boolean).join(" · ")) + "</small>"; };
    el.innerHTML = '<h3 class="tm-h">Invoices and receipts to issue <span class="badge">' + open.length + '</span></h3><p class="note">Issue the official document in timologio (AADE) or with your provider, then add its number and link here. We email it to the buyer.</p>' +
      (open.map(function (d) { var i = esc(d.id); return '<div class="req">' + info(d) + '<label for="dn-' + i + '">Document number or MARK</label><input class="tm-note" id="dn-' + i + '" maxlength="80"><label for="dl-' + i + '">Link to the document (https)</label><input class="tm-note" id="dl-' + i + '" type="url" maxlength="900"><div class="acts"><button type="button" class="btn pri" data-tmdoc="' + i + '">Save and email it</button><button type="button" class="btn" data-tmnodoc="' + i + '">Not needed</button></div></div>'; }).join("") || '<p class="note">Nothing to issue.</p>') +
      (win.length ? '<details class="tm-old"><summary>Event tickets, issued by the winery (' + win.length + ")</summary>" + win.map(function (d) { return '<div class="req">' + info(d) + "</div>"; }).join("") + "</details>" : "") +
      (done.length ? '<details class="tm-old"><summary>Issued (' + done.length + ")</summary>" + done.slice(0, 50).map(function (d) { return '<div class="req">' + info(d) + "<small><b>" + esc(d.number) + "</b> · " + (d.sent ? "emailed" : "not emailed") + (/^https:/.test(d.link) ? ' · <a href="' + esc(d.link) + '" target="_blank" rel="noopener">Open</a>' : "") + "</small></div>"; }).join("") + "</details>" : "");
    for (var id in kept) { var k = document.getElementById(id); if (k) k.value = kept[id]; }
  }
  // one series, so one colour; every bar carries its number, which is also the accessible version
  function chartHtml(c) {
    var max = c.max || Math.max.apply(null, c.rows.map(function (r) { return r.v; }).concat(1e-9));
    return '<figure class="tm-ch"><figcaption>' + esc(c.title) + "</figcaption><ul>" + c.rows.map(function (r) {
      return "<li><span>" + esc(r.k) + '</span><i aria-hidden="true"><b style="width:' + Math.max(0, Math.min(100, r.v / max * 100)).toFixed(1) + '%"></b></i><em>' + esc(Number(r.v).toLocaleString() + (c.unit || "")) + "</em></li>";
    }).join("") + "</ul>" + (c.note ? '<p class="note">' + esc(c.note) + "</p>" : "") + "</figure>";
  }
  function drawLog() {
    var log = box.querySelector("#tmLog"), end = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.innerHTML = msgs.map(function (m) {
      var cls = m.from === "user" ? "me" : m.from === "role" ? "bot" : "ev";
      var tag = m.kind === "report" && m.from === "role" ? "Weekly report · " : m.kind === "ceo" && m.from === "role" ? "To the CEO · " : "";
      return '<div class="tm-m ' + cls + '"><small>' + tag + esc(m.by ? m.by + " · " : "") + esc(time(m.at)) + "</small>" + (m.chart ? chartHtml(m.chart) : rich(m.text)) + (m.from === "role" && canSpeak ? '<button type="button" class="lnk" data-tmsay="' + esc(m.id) + '">🔊 Listen</button>' : "") + "</div>";
    }).join("") + (busy ? '<p class="note">' + esc(nameOf(role)) + (role === "ceo" ? " is working, and may be asking the directors…" : " is working…") + "</p>" : "") + (err ? '<p class="note">' + esc(err) + "</p>" : "") || '<p class="note">No messages yet. Say what you need.</p>';
    if (end || busy) log.scrollTop = log.scrollHeight;
    box.querySelector("#tmSend").disabled = busy; box.querySelector('[data-tm="report"]').disabled = busy;
  }

  /* ---------- data ---------- */
  function plan() { clearTimeout(timer); if (visible() && on) timer = setTimeout(refresh, busy ? 2000 : 30000); }
  async function refresh() {
    clearTimeout(timer); if (!visible()) return stopTalk();
    if (document.hidden && !busy) return plan();
    var mine = role;
    try {
      var st, ch = null;
      if (roles.length && !locked(mine)) { var got = await Promise.all([call("state"), call("chat?role=" + mine)]); st = got[0]; ch = got[1]; }
      else { // first time, or a member this administrator has no access to: find one they may talk to
        st = await call("state"); if (st.on) { roles = st.roles; if (locked(mine)) { var first = roles.find(function (r) { return !r.locked; }); if (first) role = mine = first.id; } if (!locked(mine)) ch = await call("chat?role=" + mine); }
      }
      if (!st.on) { on = false; box.querySelector("#tmOff").innerHTML = '<p>The team is built but switched off. Add <b>' + (st.missing || []).map(esc).join("</b> and <b>") + "</b> in the GoDaddy app settings, then restart the app.</p>"; return; }
      on = true; box.querySelector("#tmOn").hidden = false; roles = st.roles; approvals = st.approvals; me = { main: st.main, approve: st.approve }; err = "";
      box.querySelector(".tm-chat").hidden = box.querySelector("#tmAdd").hidden = locked(role); box.querySelector("#tmNone").hidden = !locked(role);
      box.querySelector("#tmOff").innerHTML = st.mail ? "" : '<p class="note">Email is not set up yet, so wineries and tour guests get no messages. Add <b>BREVO_API_KEY</b> in the GoDaddy app settings.</p>';
      var ib = st.inbox || {}, mt = box.querySelector("#tmMailT"), mr = mt ? mt.textContent : "";
      box.querySelector("#tmOff").innerHTML += '<p class="note">' + (ib.hook && ib.seen ? "The COO reads " + esc(ib.address) + ". Last received " + esc(time(ib.seen)) + "." : ib.hook ? "<b>Incoming e-mail:</b> nothing has arrived yet. Forward " + esc(ib.address) + " to <b>" + esc(ib.target) + "</b>, keeping a copy." : "The team does not receive the e-mails of " + esc(ib.address || "the company") + " yet." + (st.main ? " Press Check email to connect it." : "")) + (st.main ? ' <button type="button" class="lnk" data-tm="mail">Check email</button> <button type="button" class="lnk" data-tm="mails">Last received</button> <span id="tmMailT" role="status">' + esc(mr) + "</span>" : "") + "</p>";
      if (!st.buffer && !locked("marketing")) box.querySelector("#tmOff").innerHTML += '<p class="note">Buffer is not connected yet, so marketing cannot schedule posts. Add <b>BUFFER_API_KEY</b> in the GoDaddy app settings.</p>';
      if (mine === role && ch && ch.msgs) {
        var was = busy; msgs = ch.msgs; busy = ch.busy;
        var last = msgs[msgs.length - 1];
        if (last && last.from === "role") { seen[role] = Math.max(seen[role] || 0, last.at); ls("winear.teamSeen", JSON.stringify(seen)); }
        if (was && !busy && talk && last && last.id !== lastSpoken) {
          lastSpoken = last.id;
          if (last.from === "role") { setState("speak"); speak(last.text, function () { if (talk) listen(); }); } else stopTalk();
        }
      }
      drawRoles(); drawApprovals(); drawLog(); drawMembers(); drawDocs(); drawAccess(); drawKnow();
    } catch (e) { err = e.message; if (on) drawLog(); else box.querySelector("#tmOff").innerHTML = '<p class="note">' + esc(err) + "</p>"; }
    plan();
  }
  async function send(text) {
    if (busy) return; var t = box.querySelector("#tmText"); busy = true; err = "";
    msgs = msgs.concat({ id: "x", from: "user", text: text, at: Date.now() }); t.value = ""; drawLog();
    try { await call("send", { role: role, text: text }); } catch (e) { busy = false; stopTalk(); msgs = msgs.filter(function (m) { return m.id !== "x"; }); t.value = text; drawLog(); toast(e.message); return; }
    clearTimeout(timer); timer = setTimeout(refresh, 1500);
  }
  async function click(e) {
    var b = e.target.closest("button"); if (!b) return; e.stopPropagation(); // the page's own click handler would switch the button off
    var d = b.dataset;
    if (d.tmrole) { if (d.tmrole === role) return; if (locked(d.tmrole)) return toast("You don't have access to " + nameOf(d.tmrole) + ". The main administrator can give it."); stopTalk(); role = d.tmrole; msgs = []; busy = false; drawRoles(); drawLog(); if (matchMedia("(max-width:760px)").matches) box.querySelector("#tmTasks").scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" }); return refresh(); }
    if (d.tmdrop) { if (confirm("Remove this task?")) task({ action: "remove", id: d.tmdrop }); return; }
    if (d.tm === "know") {
      b.disabled = true; var kt = box.querySelector("#tmKnowT").value;
      try { await call("knowledge", { role: "marketing", text: kt, seen: know.at }); toast("Saved. Marketing knows this from its next answer."); drawKnow(true); } catch (x) { toast(x.message); b.disabled = false; } return;
    }
    if (d.tmgo) { busy = true; drawLog(); if (!await task({ action: "work", id: d.tmgo })) busy = false; clearTimeout(timer); timer = setTimeout(refresh, 1500); return; }
    if (d.tm === "mails") {
      var list = box.querySelector("#tmMails"); if (list.firstChild) { list.textContent = ""; return; }
      try { var got = (await call("inbox")).mails; list.innerHTML = got.length ? got.map(function (m) { return '<details class="req"><summary>' + esc(time(m.at)) + " · " + esc(m.from) + " · " + esc(m.subject || "(no subject)") + "</summary><small>" + (m.status === "passed" ? "Passed to " + esc(nameOf(m.role)) : m.status === "spam" ? "Looks like junk" : m.status === "failed" ? "Could not be handled" : "Waiting") + '</small><div class="tm-det">' + esc(m.text) + "</div></details>"; }).join("") : '<p class="note">No e-mails have arrived yet. Our own test e-mails are not listed.</p>'; } catch (x) { toast(x.message); } return;
    }
    if (d.tm === "mail") {
      var say = function (t) { var el = box.querySelector("#tmMailT"); if (el) el.textContent = t; }; say("Checking, up to a minute…");
      try { var c = await call("mailtest", {}); say("Sending: " + c.send + " Reading: " + c.read); } catch (x) { say(x.message); } return;
    }
    if (d.tm === "wait") return box.querySelector("#tmAppr").scrollIntoView({ behavior: "smooth" });
    if (d.tm === "talk") return talk ? stopTalk() : startTalk();
    if (d.tmsay) { var m = msgs.find(function (x) { return x.id === d.tmsay; }); if (canSpeak && speechSynthesis.speaking) { stopTalk(); return; } if (m) speak(m.text); return; }
    if (d.tm === "report") { busy = true; drawLog(); try { await call("report", { role: role }); } catch (x) { busy = false; toast(x.message); drawLog(); return; } timer = setTimeout(refresh, 1500); return; }
    if (d.tmfile || d.tmmem) return memberClick(b, d);
    if (d.tmdoc || d.tmnodoc) {
      var did = d.tmdoc || d.tmnodoc; if (d.tmnodoc && !confirm("Take this off the list? No document will be sent.")) return;
      b.disabled = true;
      try { var r = await call("document", d.tmnodoc ? { id: did, notNeeded: true } : { id: did, number: document.getElementById("dn-" + did).value, link: document.getElementById("dl-" + did).value.trim() }); toast(d.tmnodoc ? "Taken off the list." : r.sent ? "Saved and emailed." : "Saved. Not emailed: add a link, and check that email is set up."); }
      catch (x) { toast(x.message); b.disabled = false; }
      return drawDocs();
    }
    var mail = d.tmview || d.tmcopy, ap = mail && approvals.find(function (x) { return x.id === mail; });
    if (d.tmview && ap) { var v = document.getElementById("v-" + ap.id); if (v.firstChild) { v.textContent = ""; return; } var f = document.createElement("iframe"); f.className = "tm-mail"; f.title = "Email preview"; f.setAttribute("sandbox", ""); f.srcdoc = ap.html; v.appendChild(f); return; }
    if (d.tmcopy && ap) { try { await navigator.clipboard.writeText(ap.html); toast("Copied. Paste it as an HTML email in your mailing service."); } catch (x) { toast("Couldn't copy. Please try again."); } return; }
    var id = d.tmyes || d.tmno; if (!id) return;
    var note = document.getElementById("n-" + id), apv = approvals.find(function (x) { return x.id === id; }) || {}, buf = apv.buffer; b.disabled = true;
    try { await call("decide", { id: id, decision: d.tmyes ? "approve" : "reject", note: note ? note.value : "" }); toast(d.tmyes ? buf ? "Approved. It goes to Buffer now; the result appears in the marketing chat." : apv.reply ? "The reply was sent." : "Approved. The director prepares the final version." : apv.reply && note && note.value.trim() ? "Rejected. A new reply is being prepared." : "Rejected."); }
    catch (x) { toast(x.message); b.disabled = false; }
    refresh();
  }
  return function open(el, page) {
    S = page.S; esc = page.esc; rich = page.rich; toast = page.toast;
    if (box !== el) {
      box = el; shell(); box.addEventListener("click", click);
      box.addEventListener("submit", function (e) { e.preventDefault();
        if (e.target.id === "tmAdd") { var n = box.querySelector("#tmNew"), w = box.querySelector("#tmDue"); if (n.value.trim()) task({ action: "add", title: n.value.trim(), due: w.value }).then(function (ok) { if (ok) { n.value = ""; w.value = ""; } }); return; }
        var v = box.querySelector("#tmText").value.trim(); if (v) send(v); });
      box.addEventListener("keydown", function (e) { if (e.target.id === "tmText" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); box.querySelector("#tmSend").click(); } });
      box.addEventListener("change", async function (e) {
        var fs = e.target.closest(".tm-acc"); if (fs) return saveAccess(fs);
        if (e.target.dataset.tmfileup) { var up = e.target.files[0]; e.target.value = ""; if (up) sendFile(e.target.dataset.tmfileup, up); return; }
        if (e.target.id === "tmKnowF") { var kf = e.target.files[0]; e.target.value = ""; if (!kf) return; if (kf.size > 3e5) return toast("This file is too long."); var ta = box.querySelector("#tmKnowT"); if (ta.value.trim() && !confirm("Replace the notes in the box with this file? Nothing is saved until you press Save notes.")) return; ta.value = await kf.text(); toast("Loaded. Press Save notes to keep it."); return; }
        if (e.target.dataset.tmtask) return task({ action: e.target.checked ? "done" : "open", id: e.target.dataset.tmtask });
        if (e.target.id !== "tmCsv" || !e.target.files[0]) return; var file = e.target.files[0]; e.target.value = "";
        if (file.size > 2e6) return toast("This file is too big (2 MB at most).");
        try { await call("results", { csv: await file.text() }); busy = true; drawLog(); refresh(); } catch (x) { toast(x.message); }
      });
      box.addEventListener("change", function (e) { if (e.target.id === "tmLang") { lang = e.target.value; ls("winear.teamLang", lang); } });
      document.addEventListener("visibilitychange", function () { if (!document.hidden && visible()) refresh(); });
      new MutationObserver(function () { if (!visible()) { stopTalk(); clearTimeout(timer); } }).observe(document.getElementById("taskPage"), { attributes: true, attributeFilter: ["hidden"] });
    }
    refresh();
  };
})();
