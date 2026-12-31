// Winear.me - Task manager: a page for administrators only (menu → Task manager). Page side: public/task-board.js.
// Every administrator has a list of ideas and tasks, and can tag other administrators or members of the AI team (team.js).
//
// Private Firestore collection (server only, closed to browsers by firestore.rules):
//   adminBoard/{uid}  { name, main, items: [{ id, kind: task|idea, text, due, tags: ["a:<uid>" | "r:<role>"], answers: { role: { at, text, seen } }, at, done, doneBy, doneAt, mail, by }] } (mail, by: an e-mail passed on by the COO, see inbox.js)
//
// Who may do what: everyone reads everything and writes in their own list. A task is ticked by its writer, by an administrator
// tagged in it, or by a tagged member of the AI team when it finishes the work; the page shows who ticked it.
// The main administrator may also tick, change and remove everything.
"use strict";
module.exports = function (ctx) {
  const { crypto, sendJson, limited, clean, readBody, fsPut, fsGetPriv, fsQuery, fsWhere, fromFs, docId, DB, who, admins, team } = ctx;
  const OPEN_MAX = 100, DONE_KEEP = 50, TEXT_MAX = 500;
  const okDay = s => /^\d{4}-\d\d-\d\d$/.test(String(s || "")) && !isNaN(Date.parse(s)) ? String(s) : "";
  const bad = (status, text) => Object.assign(new Error(text), { status });
  const isMain = u => u.verified && admins.includes(u.email);
  const rolesOf = it => it.tags.filter(t => t.startsWith("r:")).map(t => t.slice(2));

  const locks = new Map(); // one change at a time per list
  function inLine(key, fn) { const p = (locks.get(key) || Promise.resolve()).then(fn, fn); locks.set(key, p.catch(() => {})); return p; }
  const read = async uid => { const d = await fsGetPriv("adminBoard", uid); return { name: d && d.name || "", main: !!(d && d.main), items: d && Array.isArray(d.items) ? d.items : [] }; };
  const change = (uid, fn) => inLine(uid, async () => {
    const d = await read(uid), out = await fn(d); // fn changes d.items and throws when the change is not allowed
    const open = d.items.filter(x => !x.done), done = d.items.filter(x => x.done).sort((a, b) => b.doneAt - a.doneAt).slice(0, DONE_KEEP);
    await fsPut("adminBoard", uid, { ...d, items: [...open, ...done] }); return out;
  });

  // Extra administrators come from users/{uid}.admin, which only a main administrator can set. A main administrator is known from
  // their own verified sign-in: the e-mail in a users document is written by its owner, so it proves nothing.
  async function people() {
    const [extra, docs] = await Promise.all([fsWhere("users", { admin: true }, 200), fsQuery({ from: [{ collectionId: "adminBoard" }], limit: 300 })]);
    const boards = new Map(docs.map(d => [docId(d), fromFs(d)])), out = new Map();
    const add = (uid, name, main, active) => { const b = boards.get(uid) || {}; out.set(uid, { uid, name: name || b.name || "Administrator", main, active, items: Array.isArray(b.items) ? b.items : [] }); };
    for (const [uid, b] of boards) if (b.main) add(uid, b.name, true, true);
    for (const x of extra) if (!out.has(x.id)) add(x.id, clean(x.data.name || [x.data.firstName, x.data.lastName].filter(Boolean).join(" ") || String(x.data.email || "").split("@")[0], 100), false, true);
    for (const [uid, b] of boards) if (!out.has(uid) && (b.items || []).length) add(uid, b.name, false, false); // no longer an administrator: the list stays readable
    return out;
  }
  // the first visit of a main administrator puts them on the page
  async function register(u) {
    const d = await fsGetPriv("adminBoard", u.uid), main = isMain(u); if (d ? !!d.main === main : !main) return;
    const p = await fsGetPriv("users", u.uid);
    await change(u.uid, d => { d.main = main; d.name = clean(p && p.name, 100) || u.name || u.email.split("@")[0]; });
  }
  async function view(u) {
    const [ps, can] = await Promise.all([people(), team.canOf(u)]);
    // the words of an answer: for the writer, and for administrators who may open that member's chat
    const show = (p, x) => ({ ...x, working: rolesOf(x).filter(r => team.isWorking(r, p.uid + ":" + x.id)), answers: Object.fromEntries(Object.entries(x.answers || {}).map(([r, a]) => [r, p.uid === u.uid || can(r) ? { at: a.at, text: a.text, fresh: p.uid === u.uid && !a.seen } : { at: a.at }])) });
    return { me: u.uid, main: isMain(u), people: [...ps.values()].map(p => ({ ...p, items: p.items.map(x => show(p, x)) })), agents: team.on ? team.members.map(m => ({ ...m, can: can(m.id) })) : [] };
  }
  const waitingFor = (v, uid) => v.people.reduce((n, p) => n + (p.uid === uid ? p.items.reduce((k, x) => k + Object.values(x.answers).filter(a => a.fresh).length, 0) : p.items.filter(x => x.kind === "task" && !x.done && x.tags.includes("a:" + uid)).length), 0);

  // the same entry on the list of every tagged member of the AI team
  async function sync(uid, name, it, before = []) {
    const ref = uid + ":" + it.id, now = rolesOf(it);
    for (const r of before.filter(r => !now.includes(r))) await team.boardTask(r, ref, null);
    for (const r of now) await team.boardTask(r, ref, { title: (it.kind === "idea" ? "Idea, give your view: " : "") + it.text.replace(/\s+/g, " "), due: it.due, by: it.by || name, mail: it.mail, done: it.kind === "idea" ? undefined : it.done });
  }
  // a member of the AI team finished (or reopened) a task that came from this page
  async function fromAgent(ref, done, by) {
    const [uid, id] = String(ref).split(":"); if (!uid || !id) return;
    const r = await change(uid, d => { const x = d.items.find(x => x.id === id); if (!x || x.kind !== "task" || x.done === done) return null; Object.assign(x, { done, doneBy: done ? by : "", doneAt: done ? Date.now() : 0 }); return { x, name: d.name }; });
    if (r) await sync(uid, r.name, r.x);
  }

  // the answer of a tagged member, for the person who wrote the entry
  const answered = (ref, role, text) => { const [uid, id] = String(ref).split(":"); return change(uid, d => {
    const x = d.items.find(x => x.id === id), was = x && x.answers && x.answers[role]; text = clean(text, 6000); if (!x || !text || (was && was.text === text)) return;
    x.answers = { ...x.answers, [role]: { at: Date.now(), text, seen: false } };
    // a Firestore document holds 1 MB: the oldest answers lose their text first (it stays in the chat)
    const all = d.items.flatMap(y => Object.values(y.answers || {})).sort((a, b) => a.at - b.at); for (const a of all) { if (Buffer.byteLength(JSON.stringify(d.items)) < 7e5) break; a.text = ""; }
  }); };

  async function act(u, b) {
    const ps = await people(), main = isMain(u), mine = ps.get(u.uid), myName = mine ? mine.name : u.name || u.email, action = String(b.action || "");
    const uid = action === "add" ? u.uid : String(b.uid || ""), owner = ps.get(uid); if (!owner || !/^[\w-]{1,128}$/.test(uid)) throw bad(404, "This list is no longer here.");
    const own = uid === u.uid || main, can = await team.canOf(u);
    const tagsOf = async was => {
      const l = [...new Set((Array.isArray(b.tags) ? b.tags : []).map(String))].slice(0, 30), out = [];
      for (const t of l) {
        const id = t.slice(2);
        if (was.includes(t)) out.push(t);
        else if (t.startsWith("a:") && id !== uid && ps.has(id) && ps.get(id).active) out.push(t);
        else if (t.startsWith("r:") && team.on && team.members.some(m => m.id === id)) {
          if (!can(id)) throw bad(403, "You don't have access to this member of the AI team. The main administrator can give it.");
          if (await team.taskRoom(id) < 1) throw bad(409, "This member of the AI team already has 30 open tasks. Finish or remove some first.");
          out.push(t);
        }
      }
      return out;
    };
    const fields = async was => {
      const text = clean(b.text, TEXT_MAX); if (!text) throw bad(400, "Write something first.");
      return { kind: b.kind === "idea" ? "idea" : "task", text, due: b.kind === "idea" ? "" : okDay(b.due), tags: await tagsOf(was) };
    };
    const find = d => { const x = d.items.find(x => x.id === String(b.id || "")); if (!x) throw bad(409, "This was removed by someone else."); return x; };
    let before = [], was = "";
    const it = await change(uid, async d => {
      d.name = owner.name; d.main = owner.main;
      if (action === "add") {
        if (d.items.filter(x => !x.done).length >= OPEN_MAX) throw bad(409, `You already have ${OPEN_MAX} open entries. Finish or remove some first.`);
        const x = { id: Date.now().toString(36) + crypto.randomBytes(4).toString("hex"), ...await fields([]), at: Date.now(), done: false, doneBy: "", doneAt: 0 }; d.items.push(x); return x;
      }
      const x = find(d); before = rolesOf(x); was = x.kind;
      if (action === "seen") { const a = uid === u.uid && x.answers && x.answers[String(b.role || "")]; if (a) a.seen = true; return null; }
      if (action === "done" || action === "open") {
        if (x.kind !== "task") throw bad(400, "Only tasks can be ticked.");
        if (!own && !x.tags.includes("a:" + u.uid)) throw bad(403, "Only the person who wrote this task, or someone tagged in it, can tick it.");
        const done = action === "done"; if (x.done !== done) Object.assign(x, { done, doneBy: done ? myName : "", doneAt: done ? Date.now() : 0 }); return x;
      }
      if (!own) throw bad(403, "Only the person who wrote this can change it.");
      if (action === "edit") return Object.assign(x, await fields(x.tags), x.done && b.kind === "idea" ? { done: false, doneBy: "", doneAt: 0 } : {});
      if (action === "remove") { d.items = d.items.filter(y => y !== x); return { ...x, tags: [] }; }
      throw bad(400, "Bad request");
    });
    if (it) try {
      await sync(uid, owner.name, it, before);
      // newly tagged members start at once, and so do all of them when an idea becomes a task
      if (action === "add" || action === "edit") for (const r of rolesOf(it)) if (!it.done && (!before.includes(r) || was !== it.kind)) await team.work(r, x => x.board === uid + ":" + it.id, myName);
    } catch (e) { console.error("board sync", e.message); }
  }

  // an e-mail that the COO passes on: a task for one member of the AI team and for the administrators who may open that member's chat.
  // The main administrator gets it too when none of them may approve the reply, and alone when there are none.
  async function addMail(role, text, mail) {
    const ps = [...(await people()).values()].filter(p => p.active), mains = ps.filter(p => p.main), theirs = []; let approve = false;
    for (const p of ps.filter(p => !p.main)) { const a = await fsGetPriv("teamAccess", p.uid); if (a && (a.roles || []).includes(role)) { theirs.push(p); if (a.approve === true) approve = true; } }
    const all = theirs.length ? [...theirs, ...(approve ? [] : mains)] : mains, by = "COO"; if (!all.length) { await team.boardTask(role, "mail:" + mail, { title: text.replace(/\s+/g, " "), due: "", by, mail, done: false }); return []; }
    const x = { id: Date.now().toString(36) + crypto.randomBytes(4).toString("hex"), kind: "task", text, due: "", tags: [...all.slice(1).map(p => "a:" + p.uid), "r:" + role], at: Date.now(), done: false, doneBy: "", doneAt: 0, mail, by };
    await change(all[0].uid, d => { d.name = all[0].name; d.main = all[0].main; d.items.push(x); }); await sync(all[0].uid, all[0].name, x);
    return all.map(p => p.name);
  }

  async function api(req, res) {
    const u = await who(req).catch(() => null);
    if (!u) return sendJson(res, 401, { error: "Please sign in again." });
    if (!u.admin) return sendJson(res, 403, { error: "Administrators only." });
    if (!DB) return sendJson(res, 503, { error: "The task manager needs FIREBASE_SERVICE_ACCOUNT in the server's settings." });
    try {
      await register(u);
      if (req.method === "GET") { const v = await view(u); return sendJson(res, 200, /[?&]count=1/.test(req.url) ? { waiting: waitingFor(v, u.uid) } : v); }
      if (req.method !== "POST") return sendJson(res, 405, { error: "Bad request" });
      if (limited(req, "board", 300, 10 * 60e3)) return sendJson(res, 429, { error: "Too many changes. Try again in a few minutes." });
      let b; try { b = JSON.parse(await readBody(req, 20000)); } catch { b = null; } if (!b || typeof b !== "object") return sendJson(res, 400, { error: "Bad request" });
      await act(u, b); return sendJson(res, 200, await view(u));
    } catch (e) {
      if (e.status && e.status < 500) return sendJson(res, e.status, { error: e.message });
      console.error("board", e.message); return sendJson(res, 500, { error: "The list could not be saved or read just now. Please try again." });
    }
  }
  return { api, fromAgent, answered, addMail };
};
