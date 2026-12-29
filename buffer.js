// Winear.me - Buffer (buffer.com) for the marketing director: reads the social channels and, only after an
// administrator approved that exact post, schedules, publishes, moves or removes it. No packages.
//
// Environment settings:
//   BUFFER_API_KEY   personal API key from https://publish.buffer.com/settings/api, with permission to read and
//                    write posts and to read and upload media. Without it, posts are published by hand as before.
//   BUFFER_ORG_ID    only when the account has more than one organization (default: the first one).
const http = require("http"), https = require("https");

const NETS = { facebook: "Facebook", instagram: "Instagram", tiktok: "TikTok" };
const FILES = { jpg: "image", jpeg: "image", png: "image", webp: "image", mp4: "video", mov: "video", m4v: "video" };
const MAX_FILE = 95 * 1048576; // Buffer takes at most 100 MB in one request
const TZ = "Europe/Athens";

module.exports = function buffer({ clean }) {
  const KEY = String(process.env.BUFFER_API_KEY || "").trim(), ON = !!KEY;
  const API = process.env.BUFFER_API_BASE || "https://api.buffer.com", UP = process.env.BUFFER_UPLOAD_BASE || "https://uploads.buffer.com";
  const say = (msg, extra) => Object.assign(new Error(msg), { say: msg, ...extra });

  async function gql(query, variables) {
    let r;
    try { r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + KEY }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000) }); }
    catch (e) { throw say("Buffer did not answer. It is not certain whether the last step went through: look in Buffer before trying again.", { unsure: true }); }
    if (r.status === 401 || r.status === 403) throw say("Buffer refused the key. Check BUFFER_API_KEY in the app settings, and that the key may read and write posts and media.");
    if (r.status === 429) throw say("Buffer's limit of requests is used up for now. Try again later.");
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || (j.errors && j.errors.length)) { const m = j && j.errors && j.errors[0] && j.errors[0].message; console.error("buffer", r.status, m || ""); throw say("Buffer answered with an error" + (m ? ": " + clean(m, 200) : " (" + r.status + ")."), { unsure: r.status >= 500 }); }
    return j.data;
  }

  let org = "", chans = { at: 0, list: [] };
  async function orgId() {
    if (org) return org; if (process.env.BUFFER_ORG_ID) return org = process.env.BUFFER_ORG_ID.trim();
    const o = (await gql("query { account { organizations { id name } } }")).account.organizations; if (!o.length) throw say("This Buffer account has no organization.");
    return org = o[0].id;
  }
  async function channels(fresh) {
    if (fresh || Date.now() - chans.at > 10 * 60e3) {
      const d = await gql("query($o: OrganizationId!) { channels(input: { organizationId: $o }) { id name service isDisconnected } }", { o: await orgId() });
      chans = { at: Date.now(), list: d.channels.filter(c => NETS[c.service]) };
    }
    return chans.list;
  }

  /* ---------- time: Athens clock time <-> moment ---------- */
  const wall = ms => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
  function fromAthens(s) {
    s = String(s || "").trim().replace(" ", "T").slice(0, 16); if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s)) return 0;
    for (const h of [2, 3]) { const t = Date.parse(s + ":00Z") - h * 36e5; if (t && wall(t) === s) return t; } return 0;
  }
  const show = ms => new Date(ms).toLocaleString("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) + " Athens time";
  // "" = next free place in Buffer's queue, "now", or an Athens clock time; a text that is not a time gives an error
  function timing(v) {
    v = String(v || "").trim().toLowerCase(); if (!v || v === "queue") return { mode: "addToQueue", at: 0, text: "At the next free time in Buffer's queue" };
    if (v === "now") return { mode: "shareNow", at: 0, text: "Straight after approval" };
    const at = fromAthens(v.toUpperCase()); if (!at) return { error: "Write the time like 2027-01-08T09:30 (Athens time), or now, or queue." };
    if (at < Date.now() + 5 * 60e3) return { error: "That time has already passed, or is less than five minutes away." };
    return { mode: "customScheduled", at, text: show(at) };
  }

  /* ---------- what is in Buffer ---------- */
  const FIELDS = "id status text dueAt sentAt channelService externalLink error { message } assets { id mimeType }";
  async function list(status, n, more = "") {
    const d = await gql(`query($o: OrganizationId!, $s: [PostStatus!], $n: Int) { posts(first: $n, input: { organizationId: $o, filter: { status: $s } }) { edges { node { ${FIELDS} ${more} } } } }`, { o: await orgId(), s: status, n });
    return (d.posts.edges || []).map(e => e.node).filter(p => NETS[p.channelService]);
  }
  const mediaOf = p => { const a = (p.assets || []).find(x => x && x.id && /^(image|video)\//.test(x.mimeType || "")); return a ? { id: a.id, type: a.mimeType.split("/")[0] } : null; };
  async function overview() {
    const [ch, open, sent] = await Promise.all([channels(true), list(["draft", "scheduled", "needs_approval", "error"], 40), list(["sent"], 30, "metricsUpdatedAt metrics { type value }")]);
    const line = (p, extra) => { const m = mediaOf(p); return `- ${NETS[p.channelService]}, ${extra}: "${clean(p.text, 160).replace(/\s+/g, " ") || "(no text)"}"${m ? ` (media ${m.type}:${m.id})` : ""}`; };
    const at = t => t ? show(Date.parse(t)) : "no time";
    sent.sort((a, b) => Date.parse(b.sentAt || b.dueAt || 0) - Date.parse(a.sentAt || a.dueAt || 0));
    return "CHANNELS\n" + (ch.map(c => `- ${NETS[c.service]} (${clean(c.name, 60)})${c.isDisconnected ? ": NOT CONNECTED, the founder must reconnect it in Buffer" : ": connected"}`).join("\n") || "- none")
      + "\n\nNOT SENT YET\n" + (open.map(p => line(p, `${p.status}, ${at(p.dueAt)}, id ${p.id}${p.error ? ", error: " + clean(p.error.message, 150) : ""}`)).join("\n") || "- nothing")
      + "\n\nSENT, newest first (numbers as last read by Buffer; missing numbers are not zero, and numbers read soon after posting may still be 0)\n"
      + (sent.map(p => line(p, `${at(p.sentAt || p.dueAt)}${p.externalLink ? ", " + p.externalLink : ""}, ${(p.metrics || []).length ? p.metrics.map(m => `${m.type} ${Math.round(m.value * 100) / 100}`).join(", ") + (p.metricsUpdatedAt ? `, read ${at(p.metricsUpdatedAt)}` : "") : "no numbers yet"}`)).join("\n") || "- nothing");
  }

  /* ---------- proposals: they become an entry in the approval list ---------- */
  async function propose(i) {
    const posts = Object.keys(NETS).map(k => ({ net: k, text: clean(i[k], 2200) })).filter(p => p.text), topic = clean(i.topic, 150);
    if (!posts.length || !topic) return "Not saved: a topic and the text for at least one network are needed.";
    const t = timing(i.publish_at); if (t.error) return "Not saved: " + t.error;
    const ch = await channels(), none = posts.filter(p => !ch.some(c => c.service === p.net)); if (none.length) return `Not saved: ${none.map(p => NETS[p.net]).join(" and ")} is not in Buffer. The founder can add it there.`;
    const m = /^(image|video):([a-f\d]{24})$/.exec(String(i.media || "").trim()); if (i.media && !m) return "Not saved: write media exactly as buffer_overview shows it, like video:ID, or leave it out.";
    return { title: `Buffer post for ${posts.map(p => NETS[p.net]).join(", ")}: ${topic}`, media: m ? { type: m[1], id: m[2], name: "already in Buffer" } : null,
      details: posts.map(p => `${NETS[p.net].toUpperCase()}\n${p.text}`).join("\n\n") + `\n\nPICTURE OR VIDEO\n${clean(i.picture, 600)}\n\nWHEN\n${t.text}`,
      action: { type: "buffer", op: "create", posts, mode: t.mode, at: t.at } };
  }
  async function proposeChange(i) {
    const p = (await list(["draft", "scheduled", "error"], 100)).find(x => x.id === i.post_id); if (!p) return "Not saved: no unsent post with this id. Use buffer_overview.";
    const name = `${NETS[p.channelService]} post "${clean(p.text, 60).replace(/\s+/g, " ")}"`, now = `\n\nTHE POST NOW (${p.status}${p.dueAt ? ", " + show(Date.parse(p.dueAt)) : ""})\n${clean(p.text, 2200)}`;
    if (i.change === "remove") return { title: `Remove from Buffer: ${name}`, details: "The post is deleted in Buffer. This cannot be undone." + now, action: { type: "buffer", op: "remove", id: p.id, net: p.channelService } };
    const t = timing(i.publish_at), text = clean(i.text, 2200); if (t.error) return "Not saved: " + t.error;
    return { title: `Schedule in Buffer: ${name}`, details: `NEW TIME\n${t.text}${text ? "\n\nNEW TEXT\n" + text : "\n\nThe text stays as it is."}${now}`, action: { type: "buffer", op: "schedule", id: p.id, net: p.channelService, mode: t.mode, at: t.at, text } };
  }

  /* ---------- approved: checked first, then done ---------- */
  const isMine = a => !!(a && a.action && a.action.type === "buffer");
  const needsMedia = a => isMine(a) && a.action.op === "create" && a.action.posts.some(p => p.net !== "facebook");
  // why an approval cannot go through yet, or ""
  function blocked(a) {
    if (!ON) return "Buffer is not connected any more. Add BUFFER_API_KEY in the app settings.";
    if (needsMedia(a) && !a.media) return "Add a photo or video first: Instagram and TikTok need one.";
    if (a.action.op !== "remove" && a.action.mode === "customScheduled" && a.action.at < Date.now() + 60e3) return "The planned time has passed. Reject this and ask for a new time.";
    return "";
  }
  // the page shows this; the action itself stays on the server
  const card = a => isMine(a) ? { create: a.action.op === "create", needsMedia: needsMedia(a), media: a.media || null } : null;
  const OUT = "{ __typename ... on PostActionSuccess { post { id status dueAt } } ... on MutationError { message } }";
  const plan = a => a.mode === "customScheduled" ? { mode: a.mode, dueAt: new Date(a.at).toISOString() } : { mode: a.mode };
  function metaOf(net, video) {
    if (net === "instagram") return { instagram: { type: video ? "reel" : "post", shouldShareToFeed: true } };
    if (net === "facebook") return { facebook: { type: video ? "reel" : "post" } };
    return { tiktok: { isBrandOrganic: true } }; // promotes our own business: TikTok asks for this label
  }
  async function run(a) {
    const x = a.action, done = [], bad = [];
    const one = async (net, fn, ok) => { try { const r = await fn(); if (r.message || !/Success$/.test(r.__typename)) bad.push(`${NETS[net]}: ${clean(r.message, 200) || "refused by Buffer"}`); else done.push(`${NETS[net]}: ${ok}`); } catch (e) { console.error("buffer run", e.message); bad.push(`${NETS[net]}: ${e.say || "it did not work"}`); } };
    const when = x.mode === "customScheduled" ? "scheduled for " + show(x.at) : x.mode === "shareNow" ? "handed over for publishing now" : "added to the queue";
    if (x.op === "remove") await one(x.net, async () => (await gql("mutation($i: DeletePostInput!) { deletePost(input: $i) { __typename ... on MutationError { message } } }", { i: { id: x.id } })).deletePost, "removed");
    else if (x.op === "schedule") await one(x.net, async () => (await gql(`mutation($i: EditPostInput!) { editPost(input: $i) ${OUT} }`, { i: { id: x.id, saveToDraft: false, ...plan(x), ...(x.text ? { text: x.text } : {}) } })).editPost, when);
    else {
      const ch = await channels(true).catch(() => null); if (!ch) return "Nothing was posted: Buffer could not be reached. Prepare the post again later." + kept(a);
      for (const p of x.posts) {
        const c = ch.find(k => k.service === p.net); if (!c || c.isDisconnected) { bad.push(`${NETS[p.net]}: not connected in Buffer. Reconnect it there first`); continue; }
        const video = !!a.media && a.media.type === "video";
        await one(p.net, async () => (await gql(`mutation($i: CreatePostInput!) { createPost(input: $i) ${OUT} }`, { i: { channelId: c.id, text: p.text, schedulingType: "automatic", ...plan(x), assets: a.media ? [{ [a.media.type]: { id: a.media.id } }] : [], metadata: metaOf(p.net, video) } })).createPost, when);
      }
    }
    return `Buffer, ${a.title}.\n` + (done.length ? "Done: " + done.join("; ") + "." : "") + (bad.length ? `${done.length ? "\n" : ""}NOT done: ${bad.join("; ")}.` + kept(a) : "");
  }
  const kept = a => a.media ? ` The file can be used again as media ${a.media.type}:${a.media.id}.` : "";

  // the administrator's photo or video goes straight through to Buffer, it is not kept on this server
  async function upload(req, name) {
    const ext = (/\.([a-z\d]+)$/i.exec(name) || ["", ""])[1].toLowerCase(), type = FILES[ext], size = Number(req.headers["content-length"]);
    if (!type) throw say("Use a photo (JPG, PNG, WebP) or a video (MP4, MOV)."); if (!(size > 0)) throw say("The file is empty."); if (size > MAX_FILE) throw say("The file is too big (95 MB at most).");
    const o = await orgId(), b64 = s => Buffer.from(s).toString("base64"), u = new URL(UP + "/uploads");
    const out = await new Promise((ok, fail) => {
      const r = (u.protocol === "http:" ? http : https).request(u, { method: "POST", headers: { Authorization: "Bearer " + KEY, "Tus-Resumable": "1.0.0", "Content-Type": "application/offset+octet-stream", "Content-Length": size, "Upload-Length": size, "Upload-Metadata": `filename ${b64(name)},organizationId ${b64(o)}` } }, res => {
        const parts = []; res.on("data", d => parts.push(d)); res.on("error", fail); res.on("end", () => ok({ code: res.statusCode, text: Buffer.concat(parts).toString("utf8") }));
      });
      r.setTimeout(120000, () => r.destroy(new Error("upload timeout"))); r.on("error", fail);
      req.on("aborted", () => r.destroy(new Error("upload stopped"))); req.pipe(r);
    }).catch(e => { console.error("buffer upload", e.message); throw say("The file could not be sent to Buffer. Please try again."); });
    let j = null; try { j = JSON.parse(out.text); } catch {}
    if (out.code >= 300 || !j || !j.id || j.status === "failed") { console.error("buffer upload", out.code, out.text.slice(0, 200)); throw say(out.code === 401 || out.code === 403 ? "Buffer refused the file. The key in BUFFER_API_KEY needs permission to upload media." : "Buffer did not accept this file" + (j && (j.message || j.error) ? ": " + clean(j.message || j.error, 200) : ".")); }
    return { id: String(j.id), type, name };
  }
  return { on: ON, overview, propose, proposeChange, isMine, blocked, card, run, upload, fromAthens };
};
