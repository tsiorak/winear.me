// Winear.me - the marketing director's e-mails. No packages. Used by team.js.
//   - html(): the designed e-mail, for the twice-weekly invitation to wineries (sent by hand from a mailing service)
//     and for the monthly newsletter.
//   - Monthly newsletter: after an administrator approves it, the server sends it to signed-in people who told Dionysus
//     "keep me informed" and to winery owners who did not say no, each with the tours and events coming up
//     (near them, only for people who said yes to hearing about events near them).
//     Every e-mail has an unsubscribe link (/newsletter-off). Needs BREVO_API_KEY (see tourflow.js).
//   - results(): reads the results file (CSV) of the mailing service: who opened the e-mail and who did not.
module.exports = function newsletter(ctx) {
  const { crypto, clean, readBody, fsWhere, fsData, fsPatch, allWineries, liveTours, flow, secret } = ctx;
  const SITE = String(process.env.SITE_URL || "https://winear.me").replace(/\/+$/, ""), NEAR_KM = 200;
  const h = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const isReal = w => (w.real === true || !!w.src || !!w.ownerUid) && w.published !== false; // the base list also holds a few made-up samples
  const wineryById = id => allWineries().find(w => w.id === String(id || ""));
  async function planOf(id) { const g = await fsData("gold", id); return g && g.active === true ? (["bronze", "silver", "gold"].includes(g.tier) ? g.tier : "gold") : ""; }
  async function wineryOfMail(m) { // the owner's sign-in address, a team member, or the winery's own address
    const [u] = await fsWhere("users", { email: m }), id = u && u.data.role === "winery" && u.data.wineryId; if (id) return wineryById(id) || null;
    const c = (await fsWhere("teamContacts", { email: m }))[0]; if (c && wineryById(c.id)) return wineryById(c.id);
    return allWineries().find(w => String(w.email || "").toLowerCase() === m) || null;
  }
  const paras = s => String(s).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);

  // table layout and inline styles: that is what e-mail programs understand
  function html(n) {
    const el = n.lang === "el", p = s => paras(s).map(x => `<p style="margin:0 0 16px;font:16px/1.6 Arial,sans-serif;color:#22171d">${h(x).replace(/\n/g, "<br>")}</p>`).join("");
    const list = (n.items || []).map(x => `<p style="margin:0 0 14px;font:16px/1.5 Arial,sans-serif;color:#22171d"><a href="${h(x.url)}" style="font-weight:bold;color:#6d1a36">${h(x.title)}</a><br>${h(x.when)}${x.where ? " · " + h(x.where) : ""}</p>`).join("");
    return `<!DOCTYPE html><html lang="${el ? "el" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(n.subject)}</title></head><body style="margin:0;background:#f4eee9"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4eee9"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff">
<tr><td style="background:#4a0f24;padding:22px 32px;font:bold 26px Georgia,serif;color:#ffffff">winear<span style="color:#d7ae4e">.me</span></td></tr>
<tr><td style="padding:36px 32px 12px"><h1 style="margin:0 0 18px;font:bold 30px/1.2 Georgia,serif;color:#4a0f24">${h(n.heading)}</h1>${p(n.body)}</td></tr>
<tr><td style="padding:0 32px 36px"><a href="${h(n.buttonLink || SITE + "/")}" style="display:inline-block;background:#6d1a36;color:#ffffff;font:bold 16px Arial,sans-serif;text-decoration:none;padding:14px 26px;border-radius:26px">${h(n.button)}</a></td></tr>
${n.promo_title ? `<tr><td style="background:#f5edf0;padding:28px 32px"><h2 style="margin:0 0 10px;font:bold 22px/1.25 Georgia,serif;color:#4a0f24">${h(n.promo_title)}</h2>${p(n.promo)}<a href="${h(n.link)}" style="font:bold 16px Arial,sans-serif;color:#6d1a36">${el ? "Δείτε το στο winear.me" : "See it on winear.me"}</a></td></tr>` : ""}
${n.items ? `<tr><td style="background:#f5edf0;padding:28px 32px"><h2 style="margin:0 0 14px;font:bold 22px/1.25 Georgia,serif;color:#4a0f24">${n.near ? (el ? "Κοντά σας" : "Near you") : (el ? "Έρχονται" : "Coming up")}</h2>${list}</td></tr>` : ""}
${n.off ? `<tr><td style="padding:22px 32px;font:13px/1.5 Arial,sans-serif;color:#6d5d65">${el ? "Λαμβάνετε αυτό το email επειδή έχετε λογαριασμό στο Winear.me." : "You get this e-mail because you have an account on Winear.me."} <a href="${h(n.off)}" style="color:#6d5d65">${el ? "Διακοπή newsletter" : "Unsubscribe"}</a></td></tr>` : ""}
</table></td></tr></table></body></html>`;
  }

  /* ---------- monthly newsletter ---------- */
  const km = (a, b, c, d) => { const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  function coming(days = 40) { // real tours and events only
    const now = Date.now(), end = now + days * 864e5, out = [], inside = s => { const t = Date.parse(s); return t > now && t < end; };
    for (const t of liveTours()) if (t.status === "open" && inside(t.start)) { const s = (t.stops || []).find(x => isFinite(x.lat)); out.push({ title: t.title, start: t.start, where: "", url: `${SITE}/?tour=${encodeURIComponent(t.id)}`, lat: s && s.lat, lng: s && s.lng }); }
    for (const w of allWineries()) if (isReal(w)) for (const e of w.events || []) if (e && inside(e.start)) out.push({ title: e.title, start: e.start, where: `${w.name}, ${w.region}`, url: `${SITE}/?w=${encodeURIComponent(w.id)}`, lat: w.lat, lng: w.lng });
    return out.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }
  const show = (x, lang) => ({ ...x, when: new Date(String(x.start).slice(0, 10) + "T12:00:00Z").toLocaleDateString(lang === "el" ? "el-GR" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) });
  function pick(all, loc, lang) {
    const near = Array.isArray(loc) && isFinite(loc[0]) && isFinite(loc[1]) ? all.filter(x => x.lat != null && isFinite(x.lat) && km(loc[0], loc[1], +x.lat, +x.lng) <= NEAR_KM) : [];
    return { near: near.length > 0, items: (near.length ? near : all).slice(0, 6).map(x => show(x, lang)) };
  }
  const sign = uid => crypto.createHmac("sha256", secret).update("newsletter-off:" + uid).digest("hex").slice(0, 40);
  const offLink = uid => `${SITE}/newsletter-off?u=${encodeURIComponent(uid)}&s=${sign(uid)}`;
  async function audience() {
    const [yes, owners] = await Promise.all([fsWhere("users", { "taste.informed": "yes" }, 5000), fsWhere("users", { role: "winery" }, 5000)]), m = new Map();
    for (const x of [...yes, ...owners]) if (x.data.email && !(x.data.taste && x.data.taste.informed === "no")) m.set(x.id, x.data);
    return m;
  }
  async function monthlyRun(n) {
    if (!flow.MAIL) return "The newsletter was not sent: e-mail is not set up on the server (BREVO_API_KEY).";
    const all = coming(), people = await audience(); let sent = 0, off = 0, bad = 0;
    for (const [uid, u] of people) {
      if (await fsData("mailOff", uid)) { off++; continue; }
      const c = n.single ? { near: false, items: [] } : pick(all, u.taste && u.taste.informed === "yes" ? u.loc : null, n.lang), link = offLink(uid);
      try {
        const text = `${n.heading}\n\n${n.body}\n\n${c.items.map(x => `${x.title}\n${x.when}${x.where ? ", " + x.where : ""}\n${x.url}`).join("\n\n")}\n\n${n.lang === "el" ? "Διακοπή newsletter" : "Unsubscribe"}: ${link}`;
        if (await flow.sendOnce(`monthly|${n.id}|${uid}`, u.email, n.subject, text, html({ ...n, items: c.items.length ? c.items : null, near: c.near, off: link }))) sent++;
      } catch (e) { bad++; console.error("newsletter", e.message); if (/ 429 /.test(e.message)) await new Promise(r => setTimeout(r, 5000)); }
      await new Promise(r => setTimeout(r, 600)); // the mail service takes about two a second
    }
    return `Newsletter "${n.subject}" sent to ${sent} people.${off ? ` ${off} have unsubscribed.` : ""}${bad ? ` ${bad} could not be sent (see the server log; the mail service may have a daily limit).` : ""}`;
  }
  async function offPage(req, res) {
    const q = new URL(req.url, "http://x").searchParams, uid = clean(q.get("u"), 128), s = q.get("s") || "", good = sign(uid);
    const out = (code, body) => { res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" }); res.end(`<!DOCTYPE html><html lang="el"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Winear.me</title><body style="font:17px/1.5 system-ui,sans-serif;max-width:520px;margin:0 auto;padding:32px 20px"><h1 style="font-size:26px">Winear.me</h1>${body}</body></html>`); };
    if (!/^[\w-]{1,128}$/.test(uid) || s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return out(404, "<p>Ο σύνδεσμος δεν ισχύει. / This link is not valid.</p>");
    if (req.method === "POST") { await readBody(req, 5000); await fsPatch("mailOff", uid, { at: new Date() }); return out(200, "<p>Δεν θα λάβετε άλλο newsletter. / You will get no more newsletters.</p>"); }
    return out(200, '<form method="post"><p>Να σταματήσει το newsletter; / Stop the newsletter?</p><button style="font:inherit;font-weight:700;min-height:48px;padding:0 22px;border:0;border-radius:24px;background:#6d1a36;color:#fff">Διακοπή / Unsubscribe</button></form>');
  }

  /* ---------- results of the mailing service ---------- */
  function csv(text) {
    const first = text.split(/\r?\n/)[0], sep = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0], rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"') q = true; else if (c === sep) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); } return rows.filter(r => r.some(x => x.trim()));
  }
  async function results(text) {
    const rows = csv(String(text).replace(/^\uFEFF/, "")), head = (rows.shift() || []).map(x => x.trim().toLowerCase());
    const mail = head.findIndex(x => /e-?mail/.test(x)), open = head.findIndex(x => /open/.test(x)); if (mail < 0 || open < 0) return null;
    const known = new Map(); for (const w of allWineries()) if (w.email) known.set(String(w.email).toLowerCase(), w);
    const by = new Map(allWineries().map(w => [w.id, w])); for (const c of await fsWhere("teamContacts", {}, 5000)) if (c.data.email && by.has(c.id)) known.set(String(c.data.email).toLowerCase(), by.get(c.id));
    const yes = [], no = []; let other = 0, total = 0;
    for (const r of rows.slice(0, 20000)) {
      const m = String(r[mail] || "").trim().toLowerCase(); if (!m.includes("@")) continue; total++;
      const did = !/^(|0|no|false|n|never|-|unopened|not opened)$/i.test(String(r[open] || "").trim()), w = known.get(m); (did ? yes : no).push(w || null); if (!w) other++;
    }
    const say = w => `${clean(w.name, 80)} (${clean([w.region, w.country].filter(Boolean).join(", "), 80)}), ${w.phone ? "phone " + clean(w.phone, 40) : "no phone on the site"}`, miss = no.filter(Boolean);
    return `Results of the last e-mail campaign: ${total} addresses, ${yes.length} opened, ${no.length} did not. ${other} addresses do not match a winery we know. Did not open: ${miss.slice(0, 60).map(say).join("; ") || "no known winery"}${miss.length > 60 ? `; and ${miss.length - 60} more` : ""}.`;
  }
  function wineryFacts(q) {
    const low = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""), words = low(q).split(/[\s,]+/).filter(Boolean), stamp = w => (w.createdAt && w.createdAt.$ts) || 0;
    const all = allWineries().filter(isReal);
    const hit = words.length ? all.filter(w => { const t = low([w.name, w.region, w.country].join(" ")); return words.every(x => t.includes(x)); }) : all.filter(stamp).sort((a, b) => stamp(b) - stamp(a));
    if (!hit.length) return words.length ? "No winery on the map matches this. Names of places are mostly in English." : "No winery pages were made on the site yet.";
    const today = new Date().toISOString().slice(0, 10);
    return `${hit.length} found.\n` + hit.slice(0, 6).map(w => `${w.name}, ${[w.region, w.country].filter(Boolean).join(", ")}${w.founded ? ", founded " + w.founded : ""}. Page: ${SITE}/?w=${w.id}. Story: ${clean(w.story, 900) || "none written"}. Wines: ${(w.wines || []).slice(0, 6).map(x => clean(x.name, 60)).join(", ") || "none listed"}. Coming events: ${(w.events || []).filter(e => e && String(e.start).slice(0, 10) >= today).slice(0, 4).map(e => `${clean(e.title, 80)} ${String(e.start).slice(0, 10)}`).join(", ") || "none"}.`).join("\n\n");
  }
  return { html, wineryById, planOf, wineryOfMail, isReal, wineryFacts, coming, monthlyRun, audience, offPage, results };
};
