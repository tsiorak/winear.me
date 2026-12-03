# Winear.me

A world map of wineries: wine-bottle markers, winery stories, wines and prices, and an events calendar with "Add to Google Calendar".

## Structure
- `public/` – the website (index.html, sample wineries in `wineries.json`, map outline in `countries.json`, Leaflet map library)
- `server.js` – small Node.js server that serves `public/` (no dependencies)
- `package.json` – start command for GoDaddy Node.js Hosting (`npm start`)

## Run locally
```
npm start
```
Then open http://localhost:3000

## Deploy (GoDaddy Node.js Hosting)
Push to `main`, then in the GoDaddy app page click **Update Preview**, check it, and click **Publish to Live**.

## Gold membership (winery owners)
- Free listing: story, wines, events. **Gold** adds a full winery page (`/?w=<winery id>`) with gallery (24 photos), YouTube/Vimeo videos, extra sections, special offers, awards, facilities, languages and social links; news to visitors within 300 km and followers (with push notifications); newsletter list of followers; gold map pin.
- Owners request Gold from their winery card (★ Become Gold) or the editor's ★ Gold tab → `goldRequests/{wineryId}`. Payment is not built yet: the administrator turns Gold on in the admin page (writes `gold/{wineryId}`).
- Push: `server.js` `/api/push/*` (no packages). Subscribers are kept in `DATA_DIR/push-subs.json`. Web-push keys: set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in the app settings (otherwise a pair is created in `DATA_DIR/vapid.json` and printed in the log once). Browsers re-register on every visit, so a lost subscriber file refills itself.
- Firestore: publish the latest `firestore.rules` after updating.

## Online payments (Stripe, Dec 2026)
Code: `payments.js` (server, no packages) and "Online payments" in `public/index.html`. Off until the keys below are set; without them the site works as before.
- **Winery plans**: Bronze/Silver/Gold monthly or yearly as Stripe subscriptions. Paying switches the plan on, renewals keep it on, a cancelled or unpaid subscription sets it back to Free. Owners change plan, cancel, update their card and download invoices from the Plan tab ("Manage billing & invoices" = Stripe customer portal).
- **Wine tours**: tick "Take card payment online" on a tour. Seats are booked after payment (held 30 min during checkout); guests cancel online with a full refund until 48 h before; the admin refunds from Passengers.
- **Event tickets**: a winery (Silver+) connects its own Stripe account (Events tab → Connect Stripe). Priced events then show "Buy tickets"; money goes to the winery, Winear.me keeps `EVENT_FEE_PERCENT` (default 5%). Optional "Tickets available" per event.

Setup (test mode first):
1. Stripe dashboard → Developers → API keys: copy the **secret key** (`sk_test_…`).
2. Developers → Webhooks → Add endpoint `https://winear.me/api/pay/webhook`, events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`. Copy its **signing secret** (`whsec_…`).
3. Settings → Billing → Customer portal: save the default settings once (allow cancelling, updating cards, invoice history).
4. Settings → Connect: turn on Connect (Express accounts) for event tickets.
5. GoDaddy app settings: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (and `FIREBASE_SERVICE_ACCOUNT`, needed). Optional: `STRIPE_TAX=1` (after setting up Stripe Tax), `EVENT_FEE_PERCENT`, `TOUR_REFUND_HOURS`, `EVENT_REFUND_HOURS`, `SITE_URL`.
6. Publish the latest `firestore.rules`.
To go live: repeat 1–5 with live-mode keys.

## Not yet included
Sign-in, saved plans, winery requests and admin approvals need a backend (planned: Firebase with Google sign-in) and Google Maps.
