// Winear.me - invoices for wineries and receipts for guests, for the finance director. No packages. Used by team.js.
// Every online payment does two things:
//   1. The buyer gets a payment confirmation by e-mail (it says that it is not the tax document).
//   2. A line is added to "Invoices and receipts to issue" on the Task manager page, under AI team, with all details.
// The administrator issues the official document (AADE timologio / myDATAapp, or a licensed e-invoicing provider), enters its
// number and link, and the server e-mails it to the buyer. In Greece only those channels produce valid documents, so
// nothing here calls itself an invoice or receipt. A provider's API can later fill in the number and link by itself.
// Who issues: plans and tours = Winear.me. Event tickets = the winery (it is the seller); Winear.me invoices the winery its fee.
//
// Private Firestore collection (server only): fiscalDocs/{id}, id = Stripe payment or invoice.
module.exports = function fiscal(ctx) {
  const { clean, DB, db, createOnce, flow, notify } = ctx, { fsData, fsWhere, fsPatch } = db;
  const money = (c, cur) => (Math.round(+c || 0) / 100).toFixed(2) + " " + String(cur || "eur").toUpperCase();
  const okLink = s => { try { const u = new URL(s); return u.protocol === "https:" && s.length < 1000; } catch { return false; } };
  const idOf = s => String(s || "").replace(/[^\w-]/g, "").slice(0, 120);

  async function add(d) {
    const id = idOf(d.id); if (!DB || !id) return;
    const doc = { kind: d.kind, what: d.kind === "plan" ? "invoice" : d.kind === "credit" ? "credit note" : "receipt", issuer: d.kind === "event" ? "winery" : "winear", name: clean(d.name, 120), email: clean(d.email, 120),
      vat: clean(d.vat, 40), address: clean(d.address, 300), about: clean(d.about, 250), amount: Math.round(+d.amount || 0), tax: d.tax == null ? null : Math.round(+d.tax), fee: Math.round(+d.fee || 0), cur: clean(d.cur, 5) || "eur",
      seller: clean(d.seller, 120), test: !!d.test, status: "open", number: "", link: "", at: Date.now() };
    if (await createOnce("fiscalDocs", id, doc) && doc.kind !== "credit") await confirmMail(id, doc, d.pdf).catch(e => console.error("payment mail", e.message));
  }
  async function confirmMail(id, d, pdf) {
    if (!flow.MAIL || !d.email) return;
    const el = d.issuer === "winery" ? `Την απόδειξη την εκδίδει το οινοποιείο (${d.seller}).` : d.kind === "plan" ? "Το τιμολόγιο θα σας σταλεί χωριστά." : "Η απόδειξη θα σας σταλεί χωριστά.";
    const en = d.issuer === "winery" ? `The receipt is issued by the winery (${d.seller}).` : d.kind === "plan" ? "Your invoice will be sent separately." : "Your receipt will be sent separately.";
    const t = d.test ? "ΔΟΚΙΜΗ, χωρίς πραγματική χρέωση / TEST, no real charge\n\n" : "", p = okLink(pdf) ? `\n\nΑνάλυση χρέωσης / Payment details:\n${pdf}` : "";
    await flow.sendOnce(`paid|${id}`, d.email, `Επιβεβαίωση πληρωμής / Payment confirmation: ${money(d.amount, d.cur)}`,
      `${t}Λάβαμε την πληρωμή σας: ${money(d.amount, d.cur)}\n${d.about}\nΑυτό το email δεν είναι φορολογικό παραστατικό. ${el}\n\nWe received your payment: ${money(d.amount, d.cur)}\n${d.about}\nThis e-mail is not a tax document. ${en}${p}\n\nWinear.me`);
  }
  // money went back: an unissued document is no longer needed, an issued one needs a credit note
  async function refunded(id) {
    const key = idOf(id), d = DB && key && await fsData("fiscalDocs", key); if (!d || d.kind === "credit") return;
    if (d.status === "open") return fsPatch("fiscalDocs", key, { status: "not needed", number: "refunded" });
    if (d.status === "issued") await add({ ...d, id: "credit-" + key, kind: "credit", about: `Refund of ${d.number}: ${d.about}` });
  }
  async function list() {
    const [open, issued] = await Promise.all([fsWhere("fiscalDocs", { status: "open" }, 300), fsWhere("fiscalDocs", { status: "issued" }, 300)]);
    return [...open, ...issued].map(x => ({ id: x.id, ...x.data })).sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || (a.status === "open" ? a.at - b.at : b.at - a.at));
  }
  // the administrator issued the document: keep its number and send it to the buyer
  async function issued(id, number, link, by) {
    const key = idOf(id), d = await fsData("fiscalDocs", key); number = clean(number, 80); link = String(link || "").trim();
    if (!d || d.status !== "open") return "This was already handled.";
    if (d.issuer !== "winear") return "The winery issues this receipt, not Winear.me.";
    if (!number) return "Enter the document's number.";
    if (link && !okLink(link)) return "The link must start with https://";
    let sent = false;
    if (link && flow.MAIL && d.email) { // send first: if it fails the document stays in the list
      const el = { invoice: "Το τιμολόγιό σας", receipt: "Η απόδειξή σας", "credit note": "Το πιστωτικό σας" }[d.what], en = { invoice: "Your invoice", receipt: "Your receipt", "credit note": "Your credit note" }[d.what];
      sent = await flow.sendOnce(`doc|${key}`, d.email, `${el} / ${en}: Winear.me ${number}`, `${el}: ${number}\n${d.about}\n${money(d.amount, d.cur)}\n\n${en}: ${number}\n\n${link}\n\nWinear.me`);
    }
    await fsPatch("fiscalDocs", key, { status: "issued", number, link, by, sent, issuedAt: Date.now() });
    return { ok: true, sent };
  }
  const notNeeded = async (id, by) => { const d = await fsData("fiscalDocs", idOf(id)); if (!d || d.status !== "open") return "This was already handled."; await fsPatch("fiscalDocs", idOf(id), { status: "not needed", by }); return { ok: true, sent: false }; };
  // for the finance director: no guest e-mails or full names
  async function overview() {
    const all = await list(), open = all.filter(d => d.status === "open"), mine = open.filter(d => d.issuer === "winear"), short = d => d.kind === "plan" ? d.name : d.name.split(/\s+/).map((x, i) => i ? x[0] + "." : x).slice(0, 2).join(" ");
    const line = d => `${d.what} for ${short(d)}: ${d.about}, ${money(d.amount, d.cur)}${d.tax != null ? ` (tax ${money(d.tax, d.cur)})` : ""}, paid ${new Date(d.at).toISOString().slice(0, 10)}${d.kind === "plan" && !d.vat ? ", VAT NUMBER MISSING" : ""}${d.test ? ", TEST payment, do not issue" : ""}`;
    const month = new Date().toISOString().slice(0, 7), fees = {}; for (const d of all) if (d.kind === "event" && d.fee && !d.test && new Date(d.at).toISOString().startsWith(month)) fees[d.seller] = (fees[d.seller] || 0) + d.fee;
    return `Winear.me still has to issue ${mine.length}: ${mine.slice(0, 40).map(line).join("; ") || "none"}.\nIssued: ${all.filter(d => d.status === "issued").length}, of which ${all.filter(d => d.status === "issued" && !d.sent).length} not e-mailed.\nEvent tickets, where the winery issues the receipt: ${open.length - mine.length} open.\nTicket fees this month, to be invoiced to the wineries: ${Object.entries(fees).map(([k, v]) => `${k} ${money(v)}`).join(", ") || "none"}.`;
  }
  return { add, refunded, list, issued, notNeeded, overview, openCount: async () => (await fsWhere("fiscalDocs", { status: "open", issuer: "winear" }, 300)).length };
};
