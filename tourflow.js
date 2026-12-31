// Winear.me - what happens around a wine tour, by e-mail. No packages. Used by team.js (tour and finance directors).
//   1. Availability: after an administrator approves the text and the list, each winery gets an e-mail with its own
//      link (/tour-invite?t=…). "Yes" for enough people puts the winery on the draft tour and tells the administrator.
//   2. Guests: when a seat is booked they hear "waiting for confirmation", or "confirmed" once the tour has reached
//      its minimum (tours/{id}.minPct, % of the seats, set in the tour editor).
//   3. Wineries on a confirmed tour hear the arrival time from the administrator's programme (stops[].time).
// Tours without minPct (made before Dec 2026) are left alone until an administrator saves them again.
//
// Environment settings: BREVO_API_KEY (brevo.com) and EMAIL_FROM (default "Winear.me <tours@winear.me>"; the domain must
// be authenticated in Brevo). Optional EMAIL_REPLY_TO (default: the main administrator), TEAM_NOTIFY_EMAIL.
//
// Private Firestore collections (server only): teamInvites/{token}, teamContacts/{wineryId} { email, no },
// teamMail/{key} one per e-mail sent, so nobody gets the same message twice.
module.exports = function tourflow(ctx) {
  const { crypto, limited, clean, readBody, DB, ON, db, admins, allWineries, notify, fsDel, createOnce, liveChanged } = ctx;
  const { fsDoc, fsData, fsWhere, fsCommit, fsPatch, patchW, retrying } = db;
  const KEY = String(process.env.BREVO_API_KEY || "").trim(), MAIL = !!(KEY && DB);
  const FROM = process.env.EMAIL_FROM || "Winear.me <tours@winear.me>", REPLY = process.env.EMAIL_REPLY_TO || admins[0];
  const SITE = String(process.env.SITE_URL || "https://winear.me").replace(/\/+$/, "");
  const API = process.env.BREVO_API_BASE || "https://api.brevo.com";
  const okMail = s => typeof s === "string" && s.length <= 120 && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]{2,}$/.test(s);
  const okId = s => typeof s === "string" && /^[\w-]{1,120}$/.test(s);
  const h = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // tour times are written as local time ("2027-04-18T09:00"): show them as written
  const day = (s, l) => { const d = new Date(String(s).slice(0, 10) + "T12:00:00Z"); return isNaN(d) ? "" : d.toLocaleDateString(l, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); };
  const hour = s => /T(\d\d:\d\d)/.test(s) ? RegExp.$1 : "";
  const over = t => { const e = Date.parse(t.start); return !e || e < Date.now(); };
  const need = t => Math.max(1, Math.ceil((+t.seats || 0) * Math.min(100, Math.max(1, +t.minPct || 50)) / 100));

  const fromM = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(FROM), SENDER = fromM ? { name: fromM[1] || "Winear.me", email: fromM[2] } : { name: "Winear.me", email: FROM.trim() };
  // Brevo wants an HTML body: plain messages become simple paragraphs with working links
  const plainHtml = s => `<div style="font:16px/1.55 Arial,sans-serif;color:#22171d;max-width:600px">${h(s).split(/\n\s*\n/).map(x => `<p style="margin:0 0 16px">${x.replace(/https:\/\/[^\s<]+/g, u => `<a href="${u}" style="color:#6d1a36">${u}</a>`).replace(/\n/g, "<br>")}</p>`).join("")}</div>`;
  async function send(to, subject, text, html, headers) {
    if (!MAIL) throw new Error("e-mail is not set up");
    if (!okMail(to)) throw new Error("bad address");
    const r = await fetch(API + "/v3/smtp/email", { method: "POST", headers: { "api-key": KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ sender: SENDER, to: [{ email: to }], replyTo: { email: REPLY }, subject: clean(subject, 200).replace(/[\r\n]+/g, " "), htmlContent: html || plainHtml(text), textContent: text, ...(headers ? { headers } : {}) }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("e-mail " + r.status + " " + (await r.text()).slice(0, 200));
  }
  // send once per key, also with two copies of the server running
  async function sendOnce(key, to, subject, text, html, headers) {
    const id = crypto.createHash("sha256").update(key).digest("hex").slice(0, 40);
    if (!(await createOnce("teamMail", id, { at: Date.now(), about: key.slice(0, 200) }))) return false;
    try { await send(to, subject, text, html, headers); return true; }
    catch (e) { await fsDel("teamMail", id).catch(() => {}); throw e; } // tried again on the next round
  }
  const tellAdmin = async (role, text) => {
    await notify(role, text);
    if (MAIL) await send(process.env.TEAM_NOTIFY_EMAIL || admins[0], "Winear.me: " + text.split("\n")[0].slice(0, 120), text + `\n\n${SITE}/#team`).catch(e => console.error("admin mail", e.message));
  };

  /* ---------- what the directors can look up and prepare ---------- */
  const low = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  async function contactOf(w) {
    const c = await fsData("teamContacts", w.id);
    return { email: c && okMail(c.email) ? c.email : okMail(w.email) ? w.email : "", no: !!(c && c.no) };
  }
  async function findWineries(area, limit) {
    const words = low(area).split(/[\s,]+/).filter(x => x.length > 2); if (!words.length) return "Give an area, such as a town, region or wine area, in English.";
    const all = allWineries().filter(w => w.lat != null && isFinite(w.lat)), text = w => low([w.name, w.region, w.country].join(" "));
    const hit = all.filter(w => { const t = text(w); return words.every(x => t.includes(x)); });
    if (!hit.length) return `No winery on the map matches "${clean(area, 80)}". Place names on the map are mostly in English.`;
    const rows = await Promise.all(hit.slice(0, Math.min(25, Math.max(1, +limit || 12))).map(async w => { const c = await contactOf(w); return `${w.id} | ${w.name} | ${w.region}, ${w.country} | ${c.no ? "ASKED NOT TO BE CONTACTED" : c.email ? "e-mail known" : "no e-mail known"}`; }));
    return `${hit.length} found. id | name | place | contact\n` + rows.join("\n");
  }
  async function toursText() {
    const list = [...await fsWhere("tours", { status: "draft" }), ...await fsWhere("tours", { status: "open" })].filter(t => !over(t.data)).sort((a, b) => String(a.data.start).localeCompare(String(b.data.start))).slice(0, 15);
    if (!list.length) return "No upcoming tours, neither drafts nor open.";
    return (await Promise.all(list.map(async ({ id, data: t }) => {
      const inv = await fsWhere("teamInvites", { tourId: id });
      return `TOUR ${id}: "${t.title}" [${t.status}] ${t.start}${t.end ? " to " + t.end : ""}, ${+t.booked || 0} of ${t.seats} seats booked, ${t.minPct ? `goes ahead from ${need(t)} seats (${t.minPct}%)${t.confirmed ? ", CONFIRMED" : ", not confirmed yet"}` : "no minimum set"}.
Programme: ${(t.stops || []).map(s => `${s.time || "no time"} ${s.name}${s.wid ? " (winery " + s.wid + ")" : ""}`).join("; ") || "empty"}.
Asked wineries: ${inv.map(({ data: i }) => `${i.name}: ${i.status === "yes" ? `yes, up to ${i.max} people` : i.status === "no" ? "no" : i.status === "sent" ? "no answer yet" : i.status}`).join("; ") || "none"}.`;
    }))).join("\n\n");
  }
  async function createDraft(i) {
    const title = clean(i.title, 150), start = String(i.start || ""), end = String(i.end || ""), seats = Math.round(+i.seats), pct = Math.round(+i.min_percent || 50);
    if (!title || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(start) || !(Date.parse(start) > Date.now())) return "Not saved: a title and a future start like 2027-04-18T09:00 are needed.";
    if (end && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(end) || end < start)) return "Not saved: the end must look like 2027-04-18T18:00 and be after the start.";
    if (!(seats >= 1 && seats <= 500)) return "Not saved: seats must be 1 to 500.";
    const id = "t-" + Date.now().toString(36) + crypto.randomBytes(2).toString("hex"), now = new Date();
    await fsCommit([patchW("tours", id, { title, summary: clean(i.summary, 200), desc: "", start, end, price: null, cur: "EUR", seats, languages: "English, Greek", includes: "", pay: "", status: "draft", stops: [], payOnline: false,
      minPct: Math.min(100, Math.max(1, pct)), booked: 0, by: "tour director", createdAt: now, updatedAt: now }, { currentDocument: { exists: false } })]);
    return `Draft tour ${id} saved. Only administrators see it; they open it for bookings in the Wine tours list.`;
  }
  // -> the approval card for a round of availability e-mails, or a string saying what is wrong
  async function prepareInvites(i) {
    if (!MAIL) return "E-mail is not set up on the server (BREVO_API_KEY). Tell the founder; the text can be sent by hand for now.";
    const tid = String(i.tour_id || ""), people = Math.round(+i.people), message = clean(i.message, 2500);
    const t = okId(tid) ? await fsData("tours", tid) : null;
    if (!t) return "Unknown tour_id. Use tour_overview to see the tours.";
    if (t.status === "cancelled" || over(t)) return "This tour is cancelled or in the past.";
    if (!(people >= 1 && people <= 500) || !message) return "People and message are needed.";
    const by = new Map(allWineries().map(w => [w.id, w])), asked = new Set((await fsWhere("teamInvites", { tourId: tid })).map(x => x.data.wineryId));
    const list = [], skip = [];
    for (const x of (Array.isArray(i.wineries) ? i.wineries : []).slice(0, 15)) {
      const w = by.get(String(x && x.id)); if (!w) { skip.push(`${clean(x && x.id, 60)}: not on the map`); continue; }
      if (asked.has(w.id) || list.some(y => y.id === w.id)) { skip.push(`${w.name}: already asked for this tour`); continue; }
      const c = await contactOf(w), email = okMail(x.email) ? x.email : c.email;
      if (c.no) skip.push(`${w.name}: asked not to be contacted`); else if (!email) skip.push(`${w.name}: no e-mail known, ask the founder for it`);
      else list.push({ id: w.id, name: clean(w.name, 120), email });
    }
    if (!list.length) return "Nothing to send. " + skip.join("; ");
    const action = { type: "invites", tourId: tid, people, message, list };
    return { title: `Ask ${list.length} wineries if they are free on ${day(t.start, "en-GB")} for ${people} people`,
      details: `To:\n${list.map(x => `- ${x.name}: ${x.email}`).join("\n")}\n\nE-mail:\n${inviteText(t, action, list[0], "[personal link]")}`, action, skip };
  }
  const inviteText = (t, a, x, link) => `${a.message}\n\n${t.title}\n${day(t.start, "el-GR")} / ${day(t.start, "en-GB")}\n${a.people} άτομα / people\n\nΑπαντήστε εδώ αν είστε διαθέσιμοι ή όχι / Please tell us here if you are available or not:\n${link}\n\nWinear.me · ${SITE}\nΑν δεν θέλετε άλλα μηνύματα, επιλέξτε το στην ίδια σελίδα. / You can opt out of further messages on the same page.`;
  // runs only after an administrator approved exactly this list and text
  async function runInvites(a) {
    const t = await fsData("tours", a.tourId); if (!t || t.status === "cancelled" || over(t)) return "Nothing was sent: the tour is cancelled or in the past.";
    const ok = [], bad = [];
    for (const x of a.list) {
      const token = crypto.randomBytes(24).toString("hex");
      try {
        if ((await contactOf({ id: x.id })).no) { bad.push(x.name + " (opted out)"); continue; }
        await fsPatch("teamContacts", x.id, { email: x.email, at: new Date() });
        await fsPatch("teamInvites", token, { tourId: a.tourId, wineryId: x.id, name: x.name, email: x.email, people: a.people, status: "sending", max: 0, note: "", at: Date.now() });
        await send(x.email, `Winear.me: ${t.title}, ${day(t.start, "el-GR")}`, inviteText(t, a, x, `${SITE}/tour-invite?t=${token}`));
        await fsPatch("teamInvites", token, { status: "sent" }); ok.push(x.name);
      } catch (e) { console.error("invite", x.id, e.message); await fsDel("teamInvites", token).catch(() => {}); bad.push(x.name); }
    }
    return `Availability e-mails sent: ${ok.length ? ok.join(", ") : "none"}.${bad.length ? " NOT sent: " + bad.join(", ") + "." : ""}`;
  }

  /* ---------- the winery's answer page ---------- */
  const page = (res, code, body) => { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" });
    res.end(`<!DOCTYPE html><html lang="el"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Winear.me</title><style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui,sans-serif;max-width:560px;margin:0 auto;padding:32px 20px}h1{font-size:26px;line-height:1.2}label{display:block;margin:14px 0}input[type=number],textarea{font:inherit;width:100%;box-sizing:border-box;padding:10px;margin-top:4px}button{font:inherit;font-weight:700;min-height:48px;padding:0 22px;border:0;border-radius:24px;background:#6d1a36;color:#fff}</style>${body}</html>`); };
  const thanks = (res, msg) => page(res, 200, `<h1>Winear.me</h1><p>${msg}</p>`);
  async function answerPage(req, res) {
    if (!DB) return page(res, 503, "<h1>Winear.me</h1><p>Δοκιμάστε ξανά αργότερα. / Please try again later.</p>");
    if (limited(req, "invite", 40, 60 * 60e3)) return page(res, 429, "<h1>Winear.me</h1><p>Δοκιμάστε ξανά αργότερα. / Please try again later.</p>");
    const token = new URL(req.url, "http://x").searchParams.get("t") || "", gone = () => page(res, 404, "<h1>Winear.me</h1><p>Ο σύνδεσμος δεν ισχύει πια. / This link is no longer valid.</p>");
    if (!/^[a-f0-9]{48}$/.test(token)) return gone();
    const inv = await fsData("teamInvites", token), t = inv && await fsData("tours", inv.tourId);
    if (!inv || !t || t.status === "cancelled" || over(t)) return gone();
    if (req.method !== "POST") return page(res, 200, `<h1>${h(t.title)}</h1><p><b>${h(inv.name)}</b><br>${h(day(t.start, "el-GR"))} / ${h(day(t.start, "en-GB"))}<br>${+inv.people} άτομα / people</p>
      <form method="post"><label><input type="radio" name="a" value="yes" required${inv.status === "yes" ? " checked" : ""}> Ναι, είμαστε διαθέσιμοι / Yes, we are available</label>
      <label>Για πόσα άτομα το πολύ; / For how many people at most?<input type="number" name="max" min="1" max="1000" value="${+inv.max || +inv.people}"></label>
      <label><input type="radio" name="a" value="no"${inv.status === "no" ? " checked" : ""}> Όχι / No</label>
      <label>Σχόλιο, προαιρετικά / Comment, optional<textarea name="note" rows="3" maxlength="500">${h(inv.note)}</textarea></label>
      <label><input type="checkbox" name="stop" value="1"> Μη μας ξαναστείλετε μήνυμα / Do not contact us again</label>
      <button>Αποστολή / Send</button></form>`);
    const f = new URLSearchParams(await readBody(req, 10000)), yes = f.get("a") === "yes"; if (!yes && f.get("a") !== "no") return gone();
    const max = yes ? Math.min(1000, Math.max(1, Math.round(+f.get("max")) || +inv.people)) : 0, note = clean(f.get("note"), 500), stop = f.get("stop") === "1";
    if (stop) await fsPatch("teamContacts", inv.wineryId, { no: true, at: new Date() });
    if (inv.status === (yes ? "yes" : "no") && +inv.max === max && inv.note === note) return thanks(res, "Ευχαριστούμε, το έχουμε ήδη. / Thank you, we already have your answer.");
    await fsPatch("teamInvites", token, { status: yes ? "yes" : "no", max, note, answeredAt: Date.now() });
    const fits = yes && max >= +inv.people, w = allWineries().find(x => x.id === inv.wineryId); let did = "";
    await retrying(async () => {
      did = ""; const d = await fsDoc("tours", inv.tourId); if (!d) return;
      const stops = Array.isArray(d.data.stops) ? d.data.stops : [], on = stops.some(s => s.wid === inv.wineryId);
      if (fits && on) { did = "It is already in the tour's programme."; return; }
      if (!fits && !on) return;
      if (d.data.status !== "draft") { did = fits ? "The tour is already open, so add it to the programme by hand if you want it." : "IT IS STILL IN THE PROGRAMME of an open tour: please check."; return; }
      let next;
      if (fits) {
        if (!w || !isFinite(w.lat) || !isFinite(w.lng) || w.lat == null) { did = "It has no place on the map, so add it to the programme by hand."; return; }
        next = [...stops, { k: "winery", wid: w.id, name: clean(w.name, 120), time: "", note: "", lat: +(+w.lat).toFixed(5), lng: +(+w.lng).toFixed(5) }]; did = "It was added to the tour's programme. Set the arrival time in the tour editor.";
      } else { next = stops.filter(s => s.wid !== inv.wineryId); did = "It was taken off the draft programme."; }
      await fsCommit([patchW("tours", inv.tourId, { stops: next, updatedAt: new Date() }, { currentDocument: { updateTime: d.updateTime } })]);
    });
    await tellAdmin("tours", `${inv.name} answered ${yes ? `YES, for up to ${max} people` : "NO"} for "${t.title}" on ${day(t.start, "en-GB")}${yes && !fits ? ` (we asked for ${inv.people})` : ""}. ${did}${note ? `\nThe winery's comment: "${note}"` : ""}`);
    return thanks(res, yes ? "Ευχαριστούμε! Θα σας στείλουμε την ώρα άφιξης μόλις επιβεβαιωθεί το tour. / Thank you! We will send you the arrival time once the tour is confirmed." : "Ευχαριστούμε για την απάντηση. / Thank you for your answer.");
  }

  /* ---------- guests and arrival times ---------- */
  let running = null, again = false;
  function check(withWineries) { // one round at a time
    if (!ON || !DB) return Promise.resolve();
    if (running) { again = true; return running; }
    return (running = round(withWineries).catch(e => console.error("tour check", e.message)).finally(() => { running = null; if (again) { again = false; setTimeout(() => check(false), 1000).unref(); } }));
  }
  async function round(withWineries) {
    const tours = [...await fsWhere("tours", { status: "open" }), ...(withWineries ? await fsWhere("tours", { status: "cancelled" }) : [])].filter(x => +x.data.minPct > 0 && !over(x.data));
    for (const { id, data: t } of tours) {
      try {
        const min = need(t), inv = withWineries ? (await fsWhere("teamInvites", { tourId: id })).map(x => x.data).filter(x => x.status === "yes") : [];
        if (t.status === "cancelled") {
          if (t.confirmed && inv.length && await createOnce("teamMail", `cancelled-${id}`, { at: Date.now() })) await tellAdmin("tours", `"${t.title}" was cancelled. These wineries were expecting you, please tell them: ${inv.map(x => `${x.name} (${x.email})`).join(", ")}.`);
          continue;
        }
        let sure = t.confirmed === true;
        if (!sure && (+t.booked || 0) >= min) {
          await fsPatch("tours", id, { confirmed: true, confirmedAt: new Date() }); sure = true; liveChanged();
          if (await createOnce("teamMail", `confirmed-${id}`, { at: Date.now() })) {
            const noTime = (t.stops || []).filter(s => s.wid && !s.time).map(s => s.name);
            await tellAdmin("tours", `"${t.title}" on ${day(t.start, "en-GB")} is confirmed: ${+t.booked} of ${t.seats} seats are booked (minimum ${min}). Guests are told by e-mail${MAIL ? "" : " ONLY after e-mail is set up"}.${noTime.length ? ` Arrival time missing for: ${noTime.join(", ")}. They are told once you set it in the tour editor.` : ""}`);
          }
        }
        if (!MAIL) continue;
        for (const { id: bid, data: b } of await fsWhere("tourBookings", { tourId: id })) {
          if (b.status !== "booked" || !okMail(b.email)) continue;
          const el = `${day(t.start, "el-GR")}${hour(t.start) ? ", " + hour(t.start) : ""}`, en = `${day(t.start, "en-GB")}${hour(t.start) ? ", " + hour(t.start) : ""}`, seats = +b.seats || 1, foot = `\n\n${t.title}\n${SITE}/?tour=${encodeURIComponent(id)}\n\nWinear.me`;
          try {
            if (sure) await sendOnce(`guest-ok|${bid}`, b.email, `Επιβεβαιώθηκε / Confirmed: ${t.title}`, `Το tour γίνεται! Σας περιμένουμε: ${el}. Θέσεις: ${seats}.\n\nThe tour is confirmed! See you on ${en}. Seats: ${seats}.${foot}`);
            else await sendOnce(`guest-wait|${bid}`, b.email, `Αναμένουμε επιβεβαίωση / Waiting for confirmation: ${t.title}`, `Λάβαμε την κράτησή σας (θέσεις: ${seats}) για ${el}. Το tour γίνεται μόλις κλείσουν τουλάχιστον ${min} θέσεις. Αναμένουμε επιβεβαίωση και θα σας στείλουμε νέο email.\n\nWe have your booking (seats: ${seats}) for ${en}. The tour goes ahead once at least ${min} seats are booked. We are waiting for confirmation and will e-mail you again.${foot}`);
          } catch (e) { console.error("guest mail", id, e.message); }
        }
        if (sure) for (const i of inv) {
          const s = (t.stops || []).find(x => x.wid === i.wineryId && /^\d\d:\d\d$/.test(x.time || "")); if (!s) continue;
          try {
            await sendOnce(`arrival|${id}|${i.wineryId}|${t.start}|${s.time}`, i.email, `Winear.me: ${t.title}, άφιξη / arrival ${s.time}`,
              `Το tour επιβεβαιώθηκε. Θα είμαστε στο ${i.name}: ${day(t.start, "el-GR")}, ώρα ${s.time}. Κρατημένες θέσεις μέχρι τώρα: ${+t.booked || 0}, το πολύ ${t.seats}.\n\nThe tour is confirmed. We will be at ${i.name} on ${day(t.start, "en-GB")} at ${s.time}. Seats booked so far: ${+t.booked || 0}, at most ${t.seats}.\n\nΓια αλλαγές απαντήστε σε αυτό το email. / Please reply to this e-mail if anything changes.\n\nWinear.me`);
          } catch (e) { console.error("arrival mail", id, e.message); }
        }
      } catch (e) { console.error("tour check", id, e.message); }
    }
  }

  /* ---------- finance: who has paid ---------- */
  const short = n => { const p = clean(n, 100).split(/\s+/); return p[0] + (p[1] ? " " + p[p.length - 1][0] + "." : ""); }; // first name and initial only
  async function tourPayments() {
    const list = [...await fsWhere("tours", { status: "open" }), ...await fsWhere("tours", { status: "cancelled" })].filter(x => Date.parse(x.data.start) > Date.now() - 30 * 864e5).slice(0, 15);
    if (!list.length) return "No open or recent tours.";
    return (await Promise.all(list.map(async ({ id, data: t }) => {
      const b = (await fsWhere("tourBookings", { tourId: id })).map(x => x.data).filter(x => x.status === "booked");
      const paid = b.filter(x => +x.paid > 0), not = b.filter(x => !(+x.paid > 0)), cur = String((paid[0] && paid[0].cur) || t.cur || "EUR").toUpperCase();
      return `"${t.title}" ${t.start} [${t.status}], price ${t.price == null || t.price === "" ? "not set" : t.price + " " + (t.cur || "EUR")}, card payment online ${t.payOnline ? "on" : "off"}. Paid online: ${paid.map(x => `${short(x.name)} ${x.seats} seats ${(x.paid / 100).toFixed(2)}`).join(", ") || "nobody"}${paid.length ? ` (total ${(paid.reduce((a, x) => a + +x.paid, 0) / 100).toFixed(2)} ${cur})` : ""}. No online payment recorded: ${not.map(x => `${short(x.name)} ${x.seats} seats`).join(", ") || "nobody"}.`;
    }))).join("\n") + "\nCash or bank payments are not recorded on the site.";
  }
  async function planPayments() {
    const g = await fsWhere("gold", { active: true }); if (!g.length) return "No active plans.";
    return (await Promise.all(g.slice(0, 100).map(async ({ id, data: x }) => {
      const b = x.by === "stripe" ? await fsData("billing", id) : null;
      return `${x.wineryName || id}: ${x.tier || "gold"} ${x.period || ""}, ${b ? `paid by card, subscription ${b.status || "unknown"}${b.periodEnd ? " until " + new Date(b.periodEnd).toISOString().slice(0, 10) : ""}${b.cancelAt ? ", ends then" : ""}` : "turned on by an administrator, no online payment"}`;
    }))).join("\n");
  }
  if (ON && DB) { setInterval(() => check(true), 5 * 60e3).unref(); setTimeout(() => check(true), 90e3).unref(); }
  return { MAIL, sender: SENDER.email.toLowerCase(), send, sendOnce, findWineries, toursText, createDraft, prepareInvites, runInvites, answerPage, check, round, tourPayments, planPayments, need };
};
