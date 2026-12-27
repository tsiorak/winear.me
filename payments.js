// Winear.me online payments with Stripe (3 Dec 2026). No packages: Stripe's REST API with fetch,
// webhook signatures checked with HMAC, Firebase sign-in tokens checked against Google's public keys.
//
// What can be paid:
//   - Winery plans (Bronze / Silver / Gold, monthly or yearly): Stripe subscriptions. Paying turns the plan
//     on (gold/{wineryId}); renewals keep it on; a cancelled or unpaid subscription sets it back to Free.
//   - Wine tour seats (tours announced by Winear.me, "Take card payment online" ticked): money to Winear.me.
//   - Winery event tickets: paid to the winery's own Stripe account (Stripe Connect Express), with an
//     optional Winear.me fee (EVENT_FEE_PERCENT).
//
// Environment settings:
//   STRIPE_SECRET_KEY      sk_test_… (test mode) or sk_live_… — payments are off without it.
//   STRIPE_WEBHOOK_SECRET  whsec_… of the webhook endpoint https://winear.me/api/pay/webhook (comma-separate several).
//   FIREBASE_SERVICE_ACCOUNT  required too (the server writes bookings and plans with it).
//   SITE_URL               default https://winear.me (where Stripe sends people back).
//   STRIPE_TAX=1           let Stripe Tax add VAT (turn on Stripe Tax in the Stripe dashboard first).
//   EVENT_FEE_PERCENT      Winear.me's share of event tickets (default 5). Stripe's card fee is paid from it.
//   TOUR_REFUND_HOURS / EVENT_REFUND_HOURS  guests can cancel online with a full refund until this many
//                          hours before the start (default 48). After that they contact the organiser.
//
// Private Firestore collections (server only, closed to browsers by firestore.rules):
//   payments/{checkoutSessionId}  one per checkout: kind, status pending|paid|refunded|expired, details.
//   billing/{wineryId}            Stripe customer, subscription and Connect account of a winery.
// Public: payouts/{wineryId} = { ready } — the winery can sell tickets online (read by the live feed).

module.exports = function payments(ctx) {
  const { crypto, sendJson, limited, clean, fsFetch, FS_BASE, fromFs, PROJECT, DB, liveChanged, onEvent, onDoc, onRefund, proofOk, needProof } = ctx;
  const KEY = String(process.env.STRIPE_SECRET_KEY || "").trim();
  const WH = String(process.env.STRIPE_WEBHOOK_SECRET || "").split(",").map(s => s.trim()).filter(Boolean);
  const SITE = String(process.env.SITE_URL || "https://winear.me").replace(/\/+$/, "");
  const API = process.env.STRIPE_API_BASE || "https://api.stripe.com";
  const CERTS_URL = process.env.FIREBASE_CERTS_URL || "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
  const TAX = process.env.STRIPE_TAX === "1";
  const num = (v, d) => { const n = Number(v); return v !== undefined && v !== "" && isFinite(n) ? n : d; };
  const FEE_PCT = Math.min(50, Math.max(0, num(process.env.EVENT_FEE_PERCENT, 5)));
  const TOUR_REFUND_H = Math.max(0, num(process.env.TOUR_REFUND_HOURS, 48));
  const EVENT_REFUND_H = Math.max(0, num(process.env.EVENT_REFUND_HOURS, 48));
  const ON = !!(KEY && DB && PROJECT);
  const TEST = /^[sr]k_test_/.test(KEY);
  const ADMINS = ["tsiorak@gmail.com"];
  const TIERS = ["bronze", "silver", "gold"];
  const TIER_N = { bronze: "Bronze", silver: "Silver", gold: "Gold" };
  // must match PLANS in public/index.html (euro cents, VAT not included)
  const PLAN_PRICES = { bronze: { month: 900, year: 9000 }, silver: { month: 1900, year: 19000 }, gold: { month: 3900, year: 39000 } };
  const TAX_COUNTRIES = ["GR", "CY", "AT", "BE", "BG", "HR", "CZ", "DK", "EE", "FI", "FR", "DE", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO",
    "SK", "SI", "ES", "SE", "GB", "CH", "NO", "IS", "LI", "AL", "MK", "ME", "RS", "BA", "MD", "GE", "AM", "TR", "IL", "LB", "US", "CA", "AU", "NZ", "ZA", "AR", "CL"];
  const TOUR_MAX_SEATS = 10, EVENT_MAX_PEOPLE = 20;
  const LIVE_SUB = ["active", "trialing", "past_due"];
  if (KEY && !DB) console.error("Payments are off: STRIPE_SECRET_KEY is set but FIREBASE_SERVICE_ACCOUNT is missing.");
  if (ON) console.log(`Payments on (Stripe ${TEST ? "TEST mode" : "LIVE"})${WH.length ? "" : " — STRIPE_WEBHOOK_SECRET missing: renewals and cancellations made in Stripe won't reach the site"}`);

  const b64u = b => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = s => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const okId = s => typeof s === "string" && s.length > 0 && s.length <= 150 && !/[/\u0000-\u001f]/.test(s) && s !== "." && s !== "..";
  const err = (code, msg, extra) => Object.assign(new Error(msg), { http: code, extra });
  const cents = v => Math.round(Number(v) * 100);

  /* ---------- Stripe API ---------- */
  function form(obj, pre, out) {
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null) continue;
      const key = pre ? `${pre}[${k}]` : k;
      if (Array.isArray(v)) v.forEach((x, i) => x !== null && typeof x === "object" ? form(x, `${key}[${i}]`, out) : out.push(encodeURIComponent(`${key}[${i}]`) + "=" + encodeURIComponent(String(x))));
      else if (typeof v === "object") form(v, key, out);
      else out.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(v)));
    }
    return out;
  }
  async function stripe(method, p, params, opt = {}) {
    const headers = { Authorization: "Bearer " + KEY, "Stripe-Version": "2024-06-20" };
    if (opt.idem) headers["Idempotency-Key"] = opt.idem;
    const q = params ? form(params, "", []).join("&") : "";
    let url = `${API}/v1/${p}`, body;
    if (method === "GET") { if (q) url += "?" + q; } else { headers["Content-Type"] = "application/x-www-form-urlencoded"; body = q; }
    const r = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(25000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(`stripe ${method} ${p.split("/")[0]} ${r.status}: ${(j.error && j.error.message) || ""}`); e.stripe = j.error || {}; e.status = r.status; throw e; }
    return j;
  }

  /* ---------- Firestore (service account) ---------- */
  const docName = (col, id) => `projects/${PROJECT}/databases/(default)/documents/${col}/${id}`;
  function fv(v) { // JS → Firestore value (Date → timestamp)
    if (v == null) return { nullValue: null };
    if (v instanceof Date) return { timestampValue: v.toISOString() };
    if (typeof v === "boolean") return { booleanValue: v };
    if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === "string") return { stringValue: v };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(fv) } };
    return { mapValue: { fields: fields(v) } };
  }
  const fields = o => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined).map(([k, x]) => [k, fv(x)]));
  async function fsDoc(col, id) {
    const r = await fsFetch(`${FS_BASE()}/${col}/${encodeURIComponent(id)}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`firestore read ${col} ${r.status}`);
    const d = await r.json();
    return { data: fromFs(d), updateTime: d.updateTime };
  }
  const fsData = async (col, id) => { const d = await fsDoc(col, id); return d ? d.data : null; };
  async function fsCommit(writes) {
    const r = await fsFetch(`${FS_BASE()}:commit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ writes }) });
    if (!r.ok) { const e = new Error(`firestore commit ${r.status} ${(await r.text()).slice(0, 200)}`); e.status = r.status; throw e; }
    return r.json();
  }
  // merge some fields into a document (creates it if missing)
  const patchW = (col, id, obj, extra = {}) => ({ update: { name: docName(col, id), fields: fields(obj) }, updateMask: { fieldPaths: Object.keys(obj).filter(k => obj[k] !== undefined) }, ...extra });
  const fsPatch = (col, id, obj) => fsCommit([patchW(col, id, obj)]);
  async function fsWhere(col, eq, limit = 500) {
    const filters = Object.entries(eq).map(([k, v]) => ({ fieldFilter: { field: { fieldPath: k }, op: "EQUAL", value: fv(v) } }));
    const r = await fsFetch(`${FS_BASE()}:runQuery`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ structuredQuery: { from: [{ collectionId: col }], where: filters.length > 1 ? { compositeFilter: { op: "AND", filters } } : filters[0], limit } }) });
    if (!r.ok) throw new Error(`firestore query ${col} ${r.status}`);
    return (await r.json()).filter(x => x.document).map(x => ({ id: decodeURIComponent(x.document.name.split("/").pop()), data: fromFs(x.document) }));
  }
  // retry a read-check-commit a few times when another write got there first
  async function retrying(fn) {
    for (let i = 0; ; i++) {
      try { return await fn(); }
      catch (e) { if (i >= 5 || !(e.status === 400 || e.status === 409 || e.status === 412)) throw e; await new Promise(r => setTimeout(r, 150 * (i + 1) + Math.random() * 200)); }
    }
  }

  /* ---------- who is asking (Firebase sign-in token) ---------- */
  let certs = { at: 0, keys: null };
  async function googleCerts(force) {
    if (!force && certs.keys && Date.now() - certs.at < 3600e3) return certs.keys;
    const r = await fetch(CERTS_URL, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error("google certs " + r.status);
    certs = { at: Date.now(), keys: await r.json() }; return certs.keys;
  }
  async function who(req) {
    const m = /^Bearer\s+([\w-]+\.[\w-]+\.[\w-]+)$/.exec(req.headers.authorization || ""); if (!m) return null;
    const [h, p, s] = m[1].split(".");
    let head, pay; try { head = JSON.parse(unb64u(h)); pay = JSON.parse(unb64u(p)); } catch { return null; }
    if (head.alg !== "RS256" || !head.kid) return null;
    let pem = (await googleCerts())[head.kid]; if (!pem) pem = (await googleCerts(true))[head.kid]; if (!pem) return null;
    let ok = false; try { ok = crypto.verify("RSA-SHA256", Buffer.from(h + "." + p), new crypto.X509Certificate(pem).publicKey, unb64u(s)); } catch { return null; }
    const now = Date.now() / 1000;
    if (!ok || pay.aud !== PROJECT || pay.iss !== "https://securetoken.google.com/" + PROJECT || !(pay.exp > now) || !(pay.iat < now + 300) || !pay.sub) return null;
    const email = String(pay.email || "").toLowerCase(), verified = pay.email_verified === true;
    let admin = verified && ADMINS.includes(email);
    // extra administrators: users/{uid}.admin == true (set by a main administrator on Administrator → Users)
    if (!admin && verified) { try { const me = await fsData("users", String(pay.sub)); admin = !!(me && me.admin === true); } catch { } }
    return { uid: String(pay.sub), email, verified, name: clean(pay.name, 100), admin };
  }
  async function canManage(u, wid) {
    if (u.admin) return true;
    const [me, w] = await Promise.all([fsData("users", u.uid), fsData("wineries", wid)]);
    if (me && me.role === "winery" && me.wineryId === wid) return true;
    return !!(w && u.verified && u.email && (w.team || []).map(x => String(x).toLowerCase()).includes(u.email));
  }
  async function needManager(u, wid) { if (!okId(wid)) throw err(400, "Unknown winery"); if (!(await canManage(u, wid))) throw err(403, "Only the winery's owner or team can do this."); }

  /* ---------- winery plans (subscriptions) ---------- */
  const prices = new Map();
  async function planPrice(tier, period) {
    const amt = PLAN_PRICES[tier][period], lk = `winear_${tier}_${period}_${amt}`;
    if (prices.has(lk)) return prices.get(lk);
    const found = await stripe("GET", "prices", { lookup_keys: [lk], active: true, limit: 1 });
    let pr = found.data && found.data[0];
    if (!pr) {
      const prod = "winear_plan_" + tier;
      try { await stripe("POST", "products", { id: prod, name: `Winear.me ${TIER_N[tier]} plan`, description: "Winery membership on winear.me", tax_code: "txcd_10000000" }); }
      catch (e) { if (!(e.stripe && e.stripe.code === "resource_already_exists")) throw e; }
      pr = await stripe("POST", "prices", { product: prod, currency: "eur", unit_amount: amt, recurring: { interval: period }, lookup_key: lk, tax_behavior: "exclusive", nickname: `${TIER_N[tier]} ${period === "year" ? "yearly" : "monthly"}` }, { idem: "price-" + lk });
    }
    prices.set(lk, pr); return pr;
  }
  const planOfPrice = pr => { const m = /^winear_(bronze|silver|gold)_(month|year)_/.exec((pr && pr.lookup_key) || ""); return m ? { tier: m[1], period: m[2] } : null; };
  const subEnd = s => (s.current_period_end || (s.items && s.items.data[0] && s.items.data[0].current_period_end) || 0) * 1000;
  const rank = (tier, period) => TIERS.indexOf(tier) * 2 + (period === "year" ? 1 : 0);

  // Bring gold/{wineryId} and billing/{wineryId} in line with a Stripe subscription
  async function syncSub(sub) {
    const wid = sub.metadata && sub.metadata.wineryId; if (!okId(wid)) return null;
    const item = sub.items && sub.items.data && sub.items.data[0], plan = planOfPrice(item && item.price) || { tier: sub.metadata.tier, period: sub.metadata.period };
    if (!TIERS.includes(plan.tier)) return null;
    const live = LIVE_SUB.includes(sub.status), end = subEnd(sub);
    const bill = await fsData("billing", wid) || {};
    if (bill.subscription && bill.subscription !== sub.id && !live) return null; // an older subscription ending: ignore
    await fsPatch("billing", wid, { customer: typeof sub.customer === "string" ? sub.customer : sub.customer.id, subscription: sub.id, status: sub.status, tier: plan.tier, period: plan.period,
      periodEnd: end ? new Date(end) : null, cancelAt: sub.cancel_at_period_end && end ? new Date(end) : null, updatedAt: new Date() });
    const g = await fsData("gold", wid) || {}, w = await fsData("wineries", wid) || {};
    if (live && !(g.active && g.paid === true) && !(await proofOk(wid))) return { wineryId: wid, tier: plan.tier, period: plan.period, status: sub.status, waiting: true }; // paid, but ownership isn't shown yet (members.js)
    if (live) {
      await fsPatch("gold", wid, { active: true, tier: plan.tier, period: plan.period, wineryName: String(w.name || g.wineryName || ""), by: "stripe", paid: true, since: g.active && g.since ? undefined : new Date() });
      const rq = await fsData("goldRequests", wid); if (rq && rq.status === "new") await fsPatch("goldRequests", wid, { status: "active", decidedAt: new Date() });
    } else if (g.paid === true && g.active) {
      await fsPatch("gold", wid, { active: false, tier: "free", endedAt: new Date(), by: "stripe", paid: false });
    }
    liveChanged();
    return { wineryId: wid, tier: plan.tier, period: plan.period, status: sub.status };
  }
  async function planCheckout(u, b) {
    const wid = clean(b.wineryId, 150), tier = b.tier, period = b.period === "year" ? "year" : "month";
    if (!TIERS.includes(tier)) throw err(400, "Unknown plan");
    await needManager(u, wid);
    const w = await fsData("wineries", wid); if (!w) throw err(400, "Save your winery page once before choosing a plan.");
    const price = await planPrice(tier, period), bill = await fsData("billing", wid) || {};
    if (bill.subscription) { // already paying: change the plan of the running subscription
      const sub = await stripe("GET", "subscriptions/" + bill.subscription);
      if (LIVE_SUB.includes(sub.status)) return changePlan(sub, price, tier, period);
    }
    let customer = bill.customer;
    if (!customer) {
      const c = await stripe("POST", "customers", { email: u.email || undefined, name: clean(w.name, 120), metadata: { wineryId: wid } }, { idem: "cust-" + wid });
      customer = c.id; await fsPatch("billing", wid, { customer, updatedAt: new Date() });
    }
    return planSession(u, { wid, name: w.name, tier, period, price, customer, cancel: `${SITE}/?paycancel=plan&wid=${encodeURIComponent(wid)}` });
  }
  async function planSession(u, { wid, name, tier, period, price, customer, cancel, join }) {
    const s = await stripe("POST", "checkout/sessions", {
      mode: "subscription", customer, client_reference_id: wid,
      line_items: [{ price: price.id, quantity: 1 }],
      success_url: `${SITE}/?paid={CHECKOUT_SESSION_ID}`, cancel_url: cancel,
      metadata: { kind: "plan", wineryId: wid, tier, period, uid: u.uid },
      subscription_data: { metadata: { wineryId: wid, tier, period }, description: `Winear.me ${TIER_N[tier]} plan for ${clean(name, 100)}` },
      custom_text: await proofOk(wid) ? undefined : { submit: { message: "Μετά την πληρωμή θα σας ζητήσουμε ένα έγγραφο που δείχνει ότι το οινοποιείο είναι δικό σας. / After payment we ask for a document that shows the winery is yours. The plan opens when it is accepted." } },
      allow_promotion_codes: true, billing_address_collection: "required",
      tax_id_collection: { enabled: true }, customer_update: { name: "auto", address: "auto", shipping: TAX ? "auto" : undefined },
      automatic_tax: TAX ? { enabled: true } : undefined,
      // Stripe hides Google Pay when automatic tax is on without a shipping address, so with Stripe Tax
      // we also ask for the winery's (business) address as the "shipping" address.
      shipping_address_collection: TAX ? { allowed_countries: TAX_COUNTRIES } : undefined
    });
    await fsPatch("payments", s.id, { kind: "plan", status: "pending", uid: u.uid, email: u.email, wineryId: wid, tier, period, join: join || undefined, createdAt: new Date() });
    return { url: s.url };
  }
  const tell = text => { try { onEvent && onEvent((TEST ? "[Stripe test mode, no real money] " : "") + text); } catch (e) { console.error(e.message); } };
  // a payment that needs an invoice or receipt (fiscal.js); a few tries, and never a reason for the payment itself to fail
  const paper = (fn, what) => { let n = 0; const go = () => Promise.resolve().then(fn).catch(e => { console.error("fiscal", what, e.message); if (++n < 4) setTimeout(go, n * 5000).unref(); }); go(); };
  const paidInvoice = id => paper(async () => {
    const i = typeof id === "object" ? id : await stripe("GET", "invoices/" + id); if (i.status !== "paid" || !(i.amount_paid > 0)) return;
    const a = i.customer_address || {}, wid = i.subscription_details && i.subscription_details.metadata && i.subscription_details.metadata.wineryId;
    await onDoc({ id: i.id, kind: "plan", name: i.customer_name, email: i.customer_email, vat: (i.customer_tax_ids || []).map(x => x.value).join(", "), address: [a.line1, a.line2, a.postal_code, a.city, a.country].filter(Boolean).join(", "),
      about: ((i.lines && i.lines.data || [])[0] || {}).description || "Winear.me plan" + (wid ? " " + wid : ""), amount: i.amount_paid, tax: i.tax, cur: i.currency, pdf: i.hosted_invoice_url, test: TEST });
  }, "invoice");
  /* A new winery that pays needs no administrator: the page is made when the payment arrives.
     Only for wineries that are NOT on the map yet; claiming a listed one always needs the administrator. */
  async function joinCheckout(u, b) {
    const tier = b.tier, period = b.period === "year" ? "year" : "month"; if (!TIERS.includes(tier)) throw err(400, "Unknown plan");
    if (!u.verified) throw err(403, "Please confirm your e-mail address first.");
    const [rq, me] = await Promise.all([fsData("wineryRequests", u.uid), fsData("users", u.uid)]);
    if (me && me.role === "winery" && me.wineryId) throw err(409, "Your account already has a winery.");
    if (!rq || rq.kind !== "new" || rq.status !== "new" || !clean(rq.wineryName, 120)) throw err(400, "Send your winery's details first.");
    const wid = "w-" + crypto.createHash("sha256").update(u.uid).digest("hex").slice(0, 16), price = await planPrice(tier, period), bill = await fsData("billing", wid) || {};
    if (bill.subscription) { const sub = await stripe("GET", "subscriptions/" + bill.subscription); if (LIVE_SUB.includes(sub.status)) throw err(409, "This winery already has a paid plan. Please contact us."); }
    let customer = bill.customer;
    if (!customer) { const c = await stripe("POST", "customers", { email: u.email || undefined, name: clean(rq.wineryName, 120), metadata: { wineryId: wid } }, { idem: "cust-" + wid }); customer = c.id; await fsPatch("billing", wid, { customer, updatedAt: new Date() }); }
    return planSession(u, { wid, name: rq.wineryName, tier, period, price, customer, cancel: `${SITE}/?paycancel=join`, join: true });
  }
  async function joinWinery(pay) {
    const { uid, wineryId: wid } = pay; let note = "";
    await retrying(async () => {
      note = ""; const [rq, me, w] = await Promise.all([fsDoc("wineryRequests", uid), fsDoc("users", uid), fsDoc("wineries", wid)]);
      if (w && w.data.ownerUid === uid) return; // done already
      if (w || !rq || rq.data.status !== "new" || rq.data.kind !== "new" || (me && me.data.wineryId && me.data.wineryId !== wid)) { note = `NEEDS YOUR ATTENTION: ${rq ? clean(rq.data.wineryName, 120) : "a new winery"} paid, but its request was already handled, so no page was made automatically. Link the account by hand or refund it in Stripe.`; return; }
      const r = rq.data, at = String(r.wineryPlace || "").split(",").map(x => x.trim()).filter(Boolean), now = new Date();
      await fsCommit([
        patchW("wineries", wid, { name: clean(r.wineryName, 120), region: clean(at.length > 1 ? at.slice(0, -1).join(", ") : at[0] || "", 120), country: clean(at.length > 1 ? at[at.length - 1] : "", 60), style: "red", story: "", wines: [], events: [], published: true, ownerUid: uid, createdAt: now, updatedAt: now }, { currentDocument: { exists: false } }),
        patchW("users", uid, { role: "winery", wineryId: wid, updatedAt: now }),
        patchW("wineryRequests", uid, { status: "approved", wineryId: wid, decidedAt: now, by: "payment" }, { currentDocument: { updateTime: rq.updateTime } }),
        patchW("gold", wid, { wineryName: clean(r.wineryName, 120) })
      ]);
      note = `New winery ${clean(r.wineryName, 120)} (${clean(r.wineryPlace, 120)}) made its own page by paying, without administrator approval.`;
    });
    if (note) tell(note); liveChanged(true);
  }
  // ownership accepted: open the page of a new winery and switch the plan on
  async function activate(wid, sid) {
    const [pr, bill] = await Promise.all([fsData("payments", sid), fsData("billing", wid)]); if (!bill || !bill.subscription) return { on: false };
    const sub = await stripe("GET", "subscriptions/" + bill.subscription); if (!LIVE_SUB.includes(sub.status)) return { on: false };
    if (pr && pr.join) await joinWinery({ ...pr, wineryId: wid });
    const r = await syncSub(sub); liveChanged(true); return { on: !!(r && !r.waiting), tier: r && r.tier };
  }
  // ownership rejected: end the subscription and give the money back. true = refunded
  async function rejectPlan(wid) {
    const bill = await fsData("billing", wid); if (!bill || !bill.subscription) return false;
    let sub = await stripe("GET", "subscriptions/" + bill.subscription), done = false; const iid = sub.latest_invoice && (sub.latest_invoice.id || sub.latest_invoice);
    if (sub.status !== "canceled") sub = await stripe("DELETE", "subscriptions/" + sub.id);
    if (iid) { const i = await stripe("GET", "invoices/" + iid), pi = i.payment_intent && (i.payment_intent.id || i.payment_intent);
      if (i.amount_paid > 0 && pi) { await stripe("POST", "refunds", { payment_intent: pi, reason: "requested_by_customer", metadata: { why: "ownership not confirmed" } }, { idem: "refund-" + pi }); done = true; paper(() => onRefund(i.id), "refund"); } }
    await syncSub(sub); return done;
  }
  const refresh = async wid => { const b = await fsData("billing", wid); if (b && b.subscription) await syncSub(await stripe("GET", "subscriptions/" + b.subscription)); };
  async function changePlan(sub, price, tier, period) {
    const item = sub.items.data[0], cur = planOfPrice(item.price);
    if (item.price.id === price.id) {
      if (sub.cancel_at_period_end) { await syncSub(await stripe("POST", "subscriptions/" + sub.id, { cancel_at_period_end: false })); return { done: true, resumed: true }; }
      return { done: true, same: true };
    }
    if (sub.cancel_at_period_end) await stripe("POST", "subscriptions/" + sub.id, { cancel_at_period_end: false });
    const up = !cur || rank(tier, period) > rank(cur.tier, cur.period);
    // upgrades are charged now (the unused part of the old plan is credited); downgrades credit the next invoice
    const s2 = await stripe("POST", "subscriptions/" + sub.id, { items: [{ id: item.id, price: price.id }], proration_behavior: up ? "always_invoice" : "create_prorations",
      payment_behavior: up ? "pending_if_incomplete" : "allow_incomplete", expand: ["latest_invoice"] });
    if (s2.pending_update) return { pending: true, url: s2.latest_invoice && s2.latest_invoice.hosted_invoice_url };
    await syncSub(s2);
    return { done: true, tier, period };
  }

  /* ---------- seats and tickets held by unfinished checkouts (30 minutes) ---------- */
  async function held(eq) {
    const now = Date.now();
    return (await fsWhere("payments", { ...eq, status: "pending" })).reduce((a, x) => a + (x.data.expiresAt > now ? (+x.data.qty || 0) : 0), 0);
  }

  /* ---------- wine tour seats ---------- */
  async function tourCheckout(u, b) {
    const tid = clean(b.tourId, 100), seats = Math.round(+b.seats);
    if (!okId(tid)) throw err(400, "Unknown tour");
    if (!(seats >= 1 && seats <= TOUR_MAX_SEATS)) throw err(400, `Seats: 1 to ${TOUR_MAX_SEATS}.`);
    const name = clean(b.name, 100); if (!name) throw err(400, "Add your name.");
    if (!u.email) throw err(400, "Your Google account has no email address.");
    const t = await fsData("tours", tid);
    if (!t || t.status !== "open" || Date.parse(t.start) < Date.now()) throw err(409, "Booking is closed for this tour.");
    if (t.payOnline !== true || !(+t.price > 0)) throw err(400, "This tour is not paid online.");
    const mine = await fsData("tourBookings", tid + "_" + u.uid), have = mine && mine.status === "booked" ? +mine.seats || 0 : 0;
    if (have + seats > TOUR_MAX_SEATS) throw err(400, `Up to ${TOUR_MAX_SEATS} seats per person (you have ${have}).`);
    const left = (+t.seats || 0) - (+t.booked || 0) - await held({ kind: "tour", ref: tid });
    if (seats > left) throw err(409, left > 0 ? `Only ${left} seat${left > 1 ? "s" : ""} left.` : "Sorry, the tour is fully booked.", { left: Math.max(0, left) });
    const cur = String(t.cur || "EUR").toLowerCase(), unit = cents(t.price), exp = Math.floor(Date.now() / 1000) + 31 * 60;
    const s = await stripe("POST", "checkout/sessions", {
      mode: "payment", customer_email: u.email, client_reference_id: u.uid, expires_at: exp,
      line_items: [{ quantity: seats, price_data: { currency: cur, unit_amount: unit, product_data: { name: `Wine tour: ${clean(t.title, 120)}`, description: `${String(t.start).replace("T", " ")} · seat${seats > 1 ? "s" : ""} for ${name}` } } }],
      success_url: `${SITE}/?paid={CHECKOUT_SESSION_ID}`, cancel_url: `${SITE}/?tour=${encodeURIComponent(tid)}&paycancel=tour`,
      metadata: { kind: "tour", tourId: tid, uid: u.uid, seats },
      payment_intent_data: { description: `Winear.me wine tour ${clean(t.title, 100)} · ${seats} seat(s)`, metadata: { kind: "tour", tourId: tid, uid: u.uid } }
    });
    await fsPatch("payments", s.id, { kind: "tour", ref: tid, status: "pending", uid: u.uid, email: u.email, name, phone: clean(b.phone, 40), message: clean(b.message, 1000),
      qty: seats, amount: unit * seats, cur, title: clean(t.title, 150), start: String(t.start || "").slice(0, 20), createdAt: new Date(), expiresAt: exp * 1000 });
    return { url: s.url };
  }

  /* ---------- winery event tickets (Stripe Connect) ---------- */
  const COUNTRY = { greece: "GR", cyprus: "CY", france: "FR", italy: "IT", spain: "ES", portugal: "PT", germany: "DE", austria: "AT", hungary: "HU", slovenia: "SI", croatia: "HR",
    romania: "RO", bulgaria: "BG", switzerland: "CH", netherlands: "NL", belgium: "BE", luxembourg: "LU", czechia: "CZ", "czech republic": "CZ", slovakia: "SK", poland: "PL",
    "united kingdom": "GB", uk: "GB", england: "GB", ireland: "IE", denmark: "DK", sweden: "SE", norway: "NO", finland: "FI", malta: "MT", estonia: "EE", latvia: "LV", lithuania: "LT",
    "united states": "US", usa: "US" };
  const acctCache = new Map();
  async function account(id, fresh) {
    const c = acctCache.get(id); if (!fresh && c && Date.now() - c.at < 10 * 60e3) return c.a;
    const a = await stripe("GET", "accounts/" + id); acctCache.set(id, { at: Date.now(), a }); return a;
  }
  const acctReady = a => !!(a && a.charges_enabled && a.details_submitted);
  async function setPayouts(wid, ready) {
    const p = await fsData("payouts", wid);
    if (!p || p.ready !== ready) { await fsPatch("payouts", wid, { ready, updatedAt: new Date() }); liveChanged(); }
  }
  async function connectStart(u, b) {
    const wid = clean(b.wineryId, 150); await needManager(u, wid);
    const w = await fsData("wineries", wid); if (!w) throw err(400, "Save your winery page once first.");
    const bill = await fsData("billing", wid) || {};
    let acct = bill.account;
    if (!acct) {
      const a = await stripe("POST", "accounts", { type: "express", country: COUNTRY[String(w.country || "").trim().toLowerCase()] || "GR", email: u.email || undefined,
        business_profile: { name: clean(w.name, 100), url: /^https?:\/\//.test(w.website || "") ? clean(w.website, 200) : undefined, product_description: "Wine tastings and winery events sold on winear.me" },
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } }, metadata: { wineryId: wid } }, { idem: "acct-" + wid });
      acct = a.id; await fsPatch("billing", wid, { account: acct, updatedAt: new Date() });
    }
    const a = await account(acct, true);
    if (acctReady(a)) { await setPayouts(wid, true); const l = await stripe("POST", `accounts/${acct}/login_links`, {}); return { url: l.url, ready: true }; }
    const link = await stripe("POST", "account_links", { account: acct, type: "account_onboarding",
      refresh_url: `${SITE}/?connect=retry&wid=${encodeURIComponent(wid)}`, return_url: `${SITE}/?connect=done&wid=${encodeURIComponent(wid)}` });
    return { url: link.url };
  }
  async function eventCheckout(u, b) {
    const wid = clean(b.wineryId, 150), eid = clean(b.eventId, 60), people = Math.round(+b.people);
    if (!okId(wid) || !eid) throw err(400, "Unknown event");
    if (!(people >= 1 && people <= EVENT_MAX_PEOPLE)) throw err(400, `Tickets: 1 to ${EVENT_MAX_PEOPLE}.`);
    const name = clean(b.name, 100); if (!name) throw err(400, "Add your name.");
    if (!u.email) throw err(400, "Your Google account has no email address.");
    const [w, g, bill] = await Promise.all([fsData("wineries", wid), fsData("gold", wid), fsData("billing", wid)]);
    const e = w && (w.events || []).find(x => x && x.id === eid);
    if (!e) throw err(404, "This event is no longer listed.");
    if (Date.parse(e.end || e.start) < Date.now()) throw err(409, "This event is over.");
    if (!(+e.price > 0)) throw err(400, "This event is free: send a sign-up instead.");
    if (!(g && g.active && ["silver", "gold"].includes(g.tier || "gold"))) throw err(409, "This winery doesn't sell tickets online right now.");
    const acct = bill && bill.account, a = acct ? await account(acct) : null;
    if (!acctReady(a)) { if (acct) await setPayouts(wid, false); throw err(409, "This winery doesn't sell tickets online right now."); }
    const cap = Math.round(+e.cap || 0);
    if (cap > 0) {
      const left = cap - await ticketsSold(wid, eid) - await held({ kind: "event", ref: wid + "|" + eid });
      if (people > left) throw err(409, left > 0 ? `Only ${left} ticket${left > 1 ? "s" : ""} left.` : "Sorry, this event is sold out.", { left: Math.max(0, left) });
    }
    const unit = cents(e.price), amount = unit * people, fee = Math.round(amount * FEE_PCT / 100), exp = Math.floor(Date.now() / 1000) + 31 * 60;
    const s = await stripe("POST", "checkout/sessions", {
      mode: "payment", customer_email: u.email, client_reference_id: u.uid, expires_at: exp,
      line_items: [{ quantity: people, price_data: { currency: "eur", unit_amount: unit, product_data: { name: `${clean(e.title, 100)} · ${clean(w.name, 80)}`, description: `${String(e.start).replace("T", " ")} · ticket${people > 1 ? "s" : ""} for ${name}` } } }],
      success_url: `${SITE}/?paid={CHECKOUT_SESSION_ID}`, cancel_url: `${SITE}/?paycancel=event&wid=${encodeURIComponent(wid)}`,
      metadata: { kind: "event", wineryId: wid, eventId: eid, uid: u.uid, people },
      payment_intent_data: { application_fee_amount: fee || undefined, on_behalf_of: acct, transfer_data: { destination: acct },
        description: `${clean(e.title, 80)} at ${clean(w.name, 60)} · ${people} ticket(s)`, metadata: { kind: "event", wineryId: wid, eventId: eid, uid: u.uid } }
    });
    await fsPatch("payments", s.id, { kind: "event", ref: wid + "|" + eid, status: "pending", uid: u.uid, email: u.email, name, phone: clean(b.phone, 40), message: clean(b.message, 1000),
      wineryId: wid, wineryName: clean(w.name, 120), eventId: eid, title: clean(e.title, 120), start: String(e.start || "").slice(0, 16),
      qty: people, amount, fee, cur: "eur", account: acct, createdAt: new Date(), expiresAt: exp * 1000 });
    return { url: s.url };
  }
  async function ticketsSold(wid, eid) {
    return (await fsWhere("bookings", { wineryId: wid, eventId: eid })).filter(x => x.data.paid && x.data.status === "confirmed").reduce((a, x) => a + (+x.data.people || 0), 0);
  }

  /* ---------- after payment: book the seats / tickets (webhook, or the guest coming back) ---------- */
  async function refund(pay, why) {
    const extra = pay.kind === "event" ? { reverse_transfer: true, refund_application_fee: true } : {};
    if (!pay.pi) throw new Error("no payment to refund");
    const r = await stripe("POST", "refunds", { payment_intent: pay.pi, reason: "requested_by_customer", metadata: { why }, ...extra }, { idem: "refund-" + pay.pi });
    paper(() => onRefund(pay.pi), "refund"); return r;
  }
  async function fulfill(sid, sess) {
    const s = sess || await stripe("GET", "checkout/sessions/" + sid, { expand: ["subscription"] });
    const kind = s.metadata && s.metadata.kind;
    if (kind === "plan") {
      if (s.status === "complete" && s.subscription) {
        const sub = typeof s.subscription === "string" ? await stripe("GET", "subscriptions/" + s.subscription) : s.subscription;
        const r = await syncSub(sub), pr = await fsDoc("payments", s.id);
        if (r && r.waiting && pr) { const rq = pr.data.join ? await fsData("wineryRequests", pr.data.uid) || {} : {}, w = await fsData("wineries", r.wineryId) || {};
          await needProof({ wid: r.wineryId, uid: pr.data.uid, email: pr.data.email, name: w.name || rq.wineryName || r.wineryId, place: rq.wineryPlace || [w.region, w.country].filter(Boolean).join(", "), tier: r.tier, period: r.period, sid: s.id, join: !!pr.data.join, test: TEST }); }
        else if (pr && pr.data.join && pr.data.status !== "paid") await joinWinery(pr.data);
        if (pr && pr.data.status !== "paid") { // told once: the webhook and the guest coming back may both arrive here
          const first = await fsCommit([patchW("payments", s.id, { status: "paid", paidAt: new Date() }, { currentDocument: { updateTime: pr.updateTime } })]).then(() => true, e => { if (e.status === 400 || e.status === 409 || e.status === 412) return false; throw e; });
          if (first && r && !r.waiting) { const w = await fsData("wineries", r.wineryId); tell(`${w && w.name || r.wineryId} paid for the ${TIER_N[r.tier]} plan (${r.period === "year" ? "yearly" : "monthly"}, subscription ${r.status}). The plan is switched on.`); }
          if (first && sub.latest_invoice) paidInvoice(typeof sub.latest_invoice === "string" ? sub.latest_invoice : sub.latest_invoice.id);
        } else if (!pr) await fsPatch("payments", s.id, { status: "paid", paidAt: new Date() });
      } else if (s.status === "expired") await fsPatch("payments", s.id, { status: "expired" });
      return;
    }
    if (kind !== "tour" && kind !== "event") return;
    if (s.status === "expired") { const p = await fsDoc("payments", s.id); if (p && p.data.status === "pending") await fsPatch("payments", s.id, { status: "expired" }); return; }
    if (s.payment_status !== "paid") return;
    const pi = typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent && s.payment_intent.id;
    await retrying(async () => {
      const p = await fsDoc("payments", s.id);
      if (!p) throw new Error("payment record missing for " + s.id);
      if (p.data.status !== "pending" && p.data.status !== "expired") return; // done already
      const pay = { ...p.data, pi }, pre = { currentDocument: { updateTime: p.updateTime } };
      const refundAll = async why => { await refund(pay, why); await fsCommit([patchW("payments", s.id, { status: "refunded", pi, refundReason: why, paidAt: new Date() }, pre)]); };
      if (kind === "tour") {
        const tid = pay.ref, bid = tid + "_" + pay.uid, [t, bk] = await Promise.all([fsDoc("tours", tid), fsDoc("tourBookings", bid)]);
        const was = bk && bk.data.status === "booked" ? bk.data : null, have = was ? +was.seats || 0 : 0;
        if (!t || t.data.status !== "open" || (+t.data.booked || 0) + pay.qty > (+t.data.seats || 0) || have + pay.qty > TOUR_MAX_SEATS) return refundAll(!t || t.data.status !== "open" ? "tour closed" : "tour full");
        const b = { tourId: tid, tourTitle: pay.title, tourStart: pay.start, uid: pay.uid, email: pay.email, name: pay.name, phone: pay.phone, message: pay.message,
          seats: have + pay.qty, status: "booked", paid: (was ? +was.paid || 0 : 0) + pay.amount, cur: pay.cur, payments: [...(was && Array.isArray(was.payments) ? was.payments : []), s.id], updatedAt: new Date() };
        if (!bk) b.createdAt = new Date();
        await fsCommit([
          patchW("payments", s.id, { status: "paid", pi, paidAt: new Date() }, pre),
          { update: { name: docName("tours", tid), fields: {} }, updateMask: { fieldPaths: [] }, updateTransforms: [{ fieldPath: "booked", increment: { integerValue: String(pay.qty) } }], currentDocument: { updateTime: t.updateTime } },
          patchW("tourBookings", bid, b, { currentDocument: bk ? { updateTime: bk.updateTime } : { exists: false } })
        ]);
        liveChanged(); tell(`Tour payment: ${pay.qty} seat${pay.qty > 1 ? "s" : ""} on "${pay.title}" (${String(pay.start).replace("T", " ")}), ${(pay.amount / 100).toFixed(2)} ${String(pay.cur || "eur").toUpperCase()} received.`);
        paper(() => onDoc({ id: pi, kind: "tour", name: pay.name, email: pay.email, about: `${pay.title}, ${String(pay.start).replace("T", " ")}, ${pay.qty} x`, amount: pay.amount, cur: pay.cur, test: TEST }), "tour");
      } else {
        const [wid, eid] = String(pay.ref).split("|"), w = await fsData("wineries", wid), e = w && (w.events || []).find(x => x && x.id === eid), cap = Math.round(+(e && e.cap) || 0);
        if (cap > 0 && await ticketsSold(wid, eid) + pay.qty > cap) return refundAll("sold out");
        await fsCommit([
          patchW("payments", s.id, { status: "paid", pi, paidAt: new Date() }, pre),
          patchW("bookings", "pay_" + s.id.slice(-40), { wineryId: wid, wineryName: pay.wineryName, kind: "event", eventId: eid, eventTitle: pay.title, date: String(pay.start).slice(0, 10), time: String(pay.start).slice(11, 16),
            people: pay.qty, name: pay.name, email: pay.email, phone: pay.phone, message: pay.message, uid: pay.uid, status: "confirmed", reply: "", paid: pay.amount, cur: pay.cur, payment: s.id,
            createdAt: new Date(), updatedAt: new Date() }, { currentDocument: { exists: false } })
        ]);
        paper(() => onDoc({ id: pi, kind: "event", name: pay.name, email: pay.email, seller: pay.wineryName, about: `${pay.title}, ${pay.wineryName}, ${String(pay.start).replace("T", " ")}, ${pay.qty} x`, amount: pay.amount, fee: pay.fee, cur: pay.cur, test: TEST }), "event");
      }
    });
  }

  /* ---------- cancelling paid seats / tickets, with a refund ---------- */
  async function tourCancel(u, b) {
    const tid = clean(b.tourId, 100), uid = u.admin && b.uid ? clean(b.uid, 128) : u.uid;
    if (!okId(tid) || !okId(uid)) throw err(400, "Unknown booking");
    const bid = tid + "_" + uid, first = await fsData("tourBookings", bid), t = await fsData("tours", tid);
    if (!first || first.status !== "booked") return { ok: true, already: true };
    if (!u.admin && t && t.status !== "cancelled" && Date.parse(t.start) - Date.now() < TOUR_REFUND_H * 3600e3)
      throw err(409, `Less than ${TOUR_REFUND_H} hours before the start: please contact us to cancel.`);
    let refunded = 0;
    for (const sid of first.payments || []) { // refund every payment of this booking (idempotent per payment)
      const p = await fsData("payments", sid);
      if (p && p.status === "paid" && p.pi) { await refund(p, u.admin && uid !== u.uid ? "cancelled by Winear.me" : "cancelled by guest"); await fsPatch("payments", sid, { status: "refunded", refundedAt: new Date() }); refunded += +p.amount || 0; }
      else if (p && p.status === "refunded") refunded += +p.amount || 0;
    }
    await retrying(async () => {
      const [bk, td] = await Promise.all([fsDoc("tourBookings", bid), fsDoc("tours", tid)]);
      if (!bk || bk.data.status !== "booked") return;
      const seats = +bk.data.seats || 0, writes = [patchW("tourBookings", bid, { status: "cancelled", refunded, updatedAt: new Date() }, { currentDocument: { updateTime: bk.updateTime } })];
      if (td) writes.push({ update: { name: docName("tours", tid), fields: { booked: fv(Math.max(0, (+td.data.booked || 0) - seats)) } }, updateMask: { fieldPaths: ["booked"] }, currentDocument: { updateTime: td.updateTime } });
      await fsCommit(writes);
    });
    liveChanged();
    return { ok: true, refunded, cur: first.cur || "eur" };
  }
  async function eventCancel(u, b) {
    const bid = clean(b.bookingId, 100); if (!okId(bid)) throw err(400, "Unknown booking");
    const bk = await fsData("bookings", bid); if (!bk) throw err(404, "Booking not found");
    const mine = bk.uid === u.uid, mgr = !mine || u.admin ? await canManage(u, bk.wineryId) : false;
    if (!mine && !mgr) throw err(403, "Not your booking");
    if (bk.status === "cancelled" || bk.status === "declined") return { ok: true, already: true };
    if (!bk.paid) throw err(400, "Not a paid booking");
    if (!mgr && Date.parse(bk.date + "T" + (bk.time || "00:00")) - Date.now() < EVENT_REFUND_H * 3600e3)
      throw err(409, `Less than ${EVENT_REFUND_H} hours before the event: please contact the winery.`);
    const p = await fsData("payments", bk.payment);
    if (p && p.status === "paid") { await refund(p, mgr && !mine ? "declined by winery" : "cancelled by guest"); await fsPatch("payments", bk.payment, { status: "refunded", refundedAt: new Date() }); }
    await fsPatch("bookings", bid, { status: mgr && !mine ? "declined" : "cancelled", refunded: bk.paid, reply: mgr && !mine ? clean(b.reply, 500) || bk.reply || "" : bk.reply || "", updatedAt: new Date() });
    return { ok: true, refunded: bk.paid, cur: bk.cur || "eur" };
  }

  /* ---------- webhook ---------- */
  function verifySig(raw, header) {
    const parts = Object.create(null); for (const kv of String(header || "").split(",")) { const i = kv.indexOf("="); if (i > 0) (parts[kv.slice(0, i).trim()] ||= []).push(kv.slice(i + 1).trim()); }
    const t = +(parts.t || [])[0]; if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false;
    for (const secret of WH) {
      const want = crypto.createHmac("sha256", secret).update(t + ".").update(raw).digest();
      for (const v1 of parts.v1 || []) { const got = Buffer.from(v1, "hex"); if (got.length === want.length && crypto.timingSafeEqual(got, want)) return true; }
    }
    return false;
  }
  async function webhook(req, res) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 1e6) return sendJson(res, 413, { error: "too big" }); chunks.push(c); }
    const raw = Buffer.concat(chunks);
    if (!WH.length || !verifySig(raw, req.headers["stripe-signature"])) return sendJson(res, 400, { error: "bad signature" });
    let ev; try { ev = JSON.parse(raw.toString("utf8")); } catch { return sendJson(res, 400, { error: "bad json" }); }
    if (ev.account && ev.type !== "account.updated") return sendJson(res, 200, { ok: true, ignored: "connected account event" });
    const o = ev.data && ev.data.object || {};
    try {
      switch (ev.type) {
        case "checkout.session.completed": case "checkout.session.async_payment_succeeded": case "checkout.session.expired":
          await fulfill(o.id); break;
        case "customer.subscription.created": case "customer.subscription.updated": case "customer.subscription.deleted":
          await syncSub(await stripe("GET", "subscriptions/" + o.id)); break; // always the fresh object, in our API version
        case "invoice.paid": case "invoice.payment_failed":
          if (ev.type === "invoice.paid") paidInvoice(o.id);
          if (o.subscription) await syncSub(await stripe("GET", "subscriptions/" + (typeof o.subscription === "string" ? o.subscription : o.subscription.id))); break;
        case "account.updated": { const wid = o.metadata && o.metadata.wineryId; if (okId(wid)) await setPayouts(wid, acctReady(await account(o.id, true))); break; }
      }
      return sendJson(res, 200, { ok: true });
    } catch (e) { console.error("stripe webhook", ev.type, e.message); return sendJson(res, 500, { error: "retry later" }); }
  }

  /* ---------- API ---------- */
  async function readJson(req) {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 20000) throw err(413, "Too big"); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { throw err(400, "Bad request"); }
  }
  async function api(req, res, p) {
    const q = new URL(req.url, "http://x").searchParams;
    if (p === "/api/pay/config") return sendJson(res, 200, ON ? { on: true, test: TEST, tax: TAX, fee: FEE_PCT, tourRefundHours: TOUR_REFUND_H, eventRefundHours: EVENT_REFUND_H } : { on: false });
    if (!ON) return sendJson(res, 503, { error: "Online payment is not set up yet." });
    if (p === "/api/pay/webhook" && req.method === "POST") return webhook(req, res);
    try {
      if (limited(req, "pay", 60, 10 * 60e3)) throw err(429, "Too many requests, try again in a few minutes.");
      const u = await who(req); if (!u) throw err(401, "Please sign in again.");
      if (p === "/api/pay/status" && req.method === "GET") { // the guest is back from Stripe
        const sid = clean(q.get("session"), 200); if (!/^cs_[\w]+$/.test(sid)) throw err(400, "Unknown payment");
        let pay = await fsData("payments", sid); if (!pay) throw err(404, "Unknown payment");
        if (pay.uid !== u.uid && !u.admin) throw err(403, "Not your payment");
        if (pay.status === "pending") { await fulfill(sid); pay = await fsData("payments", sid); }
        return sendJson(res, 200, { kind: pay.kind, status: pay.status, ref: pay.ref || pay.wineryId, qty: pay.qty, amount: pay.amount, cur: pay.cur, title: pay.title || "", join: !!pay.join, tier: pay.tier, period: pay.period, wineryId: pay.wineryId || "", proof: pay.kind === "plan" && pay.status === "paid" && !(await proofOk(pay.wineryId)), reason: pay.refundReason || "" });
      }
      if (p === "/api/pay/plan" && req.method === "GET") { // a winery's billing summary for its Plan tab
        const wid = clean(q.get("w"), 150); await needManager(u, wid);
        const bill = await fsData("billing", wid) || {};
        let connect = { account: !!bill.account, ready: false };
        if (bill.account) { try { const a = await account(bill.account, true); connect = { account: true, ready: acctReady(a), due: (a.requirements && a.requirements.currently_due || []).length }; await setPayouts(wid, connect.ready); } catch (e) { console.error(e.message); } }
        return sendJson(res, 200, { status: bill.status || "", tier: bill.tier || "", period: bill.period || "", periodEnd: bill.periodEnd || 0, cancelAt: bill.cancelAt || 0, customer: !!bill.customer, subscription: !!bill.subscription, connect, fee: FEE_PCT, proof: !!bill.subscription && LIVE_SUB.includes(bill.status) && !(await proofOk(wid)) });
      }
      if (req.method !== "POST") throw err(404, "Not found");
      const b = await readJson(req);
      if (p === "/api/pay/checkout") {
        if (b.kind === "plan") return sendJson(res, 200, await planCheckout(u, b));
        if (b.kind === "join") return sendJson(res, 200, await joinCheckout(u, b));
        if (b.kind === "tour") return sendJson(res, 200, await tourCheckout(u, b));
        if (b.kind === "event") return sendJson(res, 200, await eventCheckout(u, b));
        throw err(400, "Unknown payment");
      }
      if (p === "/api/pay/plan-cancel" || p === "/api/pay/plan-resume") {
        const wid = clean(b.wineryId, 150); await needManager(u, wid);
        const bill = await fsData("billing", wid); if (!bill || !bill.subscription) throw err(400, "No paid plan to change.");
        const s = await syncSub(await stripe("POST", "subscriptions/" + bill.subscription, { cancel_at_period_end: p === "/api/pay/plan-cancel" }));
        return sendJson(res, 200, { ok: true, ...s });
      }
      if (p === "/api/pay/portal") {
        const wid = clean(b.wineryId, 150); await needManager(u, wid);
        const bill = await fsData("billing", wid); if (!bill || !bill.customer) throw err(400, "No payments yet.");
        const s = await stripe("POST", "billing_portal/sessions", { customer: bill.customer, return_url: `${SITE}/?billing=${encodeURIComponent(wid)}` });
        return sendJson(res, 200, { url: s.url });
      }
      if (p === "/api/pay/connect") return sendJson(res, 200, await connectStart(u, b));
      if (p === "/api/pay/tour-cancel") return sendJson(res, 200, await tourCancel(u, b));
      if (p === "/api/pay/event-cancel") return sendJson(res, 200, await eventCancel(u, b));
      throw err(404, "Not found");
    } catch (e) {
      if (e.http) return sendJson(res, e.http, { error: e.message, ...(e.extra || {}) });
      console.error("pay", p, e.message);
      const msg = e.stripe && e.stripe.type === "invalid_request_error" && /tax|Tax/.test(e.message) ? "Payment setup problem (tax settings). Please tell the Winear.me team." : "The payment service didn't answer. Please try again.";
      return sendJson(res, 502, { error: msg });
    }
  }
  return { api, on: ON, form, verifySig, who, activate, rejectPlan, refresh, test: TEST, admins: ADMINS, db: { fsDoc, fsData, fsWhere, fsCommit, fsPatch, patchW, retrying } };
};
