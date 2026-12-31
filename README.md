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

## AI team on the Task manager page (Dec 2026)
Code: `team.js` (server, no packages) and `public/team-admin.js` (loaded only on the Task manager page, part "AI team"). A CEO and six directors (operations, finance, marketing, sales, events, tours), each with its own chat, in writing or by voice.
- **CEO** can ask the directors, answers with one summary, and draws charts from the site's data (users, bookings, payments, plans, tour seats, wineries). A main administrator (`ADMINS` in payments.js) talks to everyone and chooses, under "Who talks to whom", which members each extra administrator can open and whether they may approve. Extra administrators have no access to the team until then; they see the rest of the page as before.
- **Tasks**: on the page every member is a star around the CEO, with the number of open tasks inside. Administrators add, tick and remove tasks; the CEO can give tasks to directors, and each role keeps its own list.
- **Approvals**: a director puts a finished proposal in the list; an administrator approves or rejects it. The server sends only approved availability e-mails, newsletters and Buffer posts; for anything else the director hands over the final text for the administrator to use.
- **Weekly reports**: Mondays from 08:00 Athens time, six directors and then the CEO. If the app was asleep, they are written when it wakes or when an administrator opens the page.
- **Finance** (`members.js`): after paying, a winery sends a document that shows it is theirs. The AI reads it; a clear match opens the plan (and a new winery's page) and the COO is told, anything else waits for the administrator: accept, ask for another, or reject and refund. Asked once per winery. Claiming a winery that is already on the map still needs the administrator first. Documents are deleted 30 days after the decision. Finance also lists every subscription with its renewal or end date and reminds wineries by e-mail (yearly renewal 30 days before, ending plans 14 and 3 days before, failed payments).
- **Invoices and receipts** (`fiscal.js`): each online payment sends the buyer a payment confirmation (not a tax document) and adds a line under the finance chat. Issue the official document in AADE timologio/myDATAapp or with a licensed provider, enter its number and link, and the server e-mails it. Event tickets: the winery issues the receipt. Plan renewals need the Stripe webhook (`invoice.paid`).
- **Tours** (`tourflow.js`): the tour director prepares availability e-mails; after approval the server sends them. A winery's "yes" for enough people puts it on the draft tour. Each tour has a minimum (% of seats, default 50): guests hear "waiting" or "confirmed", and wineries that said yes hear their arrival time from the stops.
- **Events**: wineries write to events@winear.me. A mail service passes each e-mail on as `POST /api/events-mail` with header `x-mail-key: <EVENTS_MAIL_KEY>` (16+ characters) and JSON `{from, subject, text}`; until then paste the e-mail in the events chat. Gold gets a newsletter plus Facebook and Instagram, Silver and Bronze get the two posts, free listings get nothing. All after approval.
- **Marketing**: on Tuesdays and Fridays an e-mail for wineries is prepared for approval. Copy its HTML into a mailing service (a Brevo campaign or similar), which adds the unsubscribe link. Unsolicited marketing e-mail generally needs consent in the EU. Afterwards add the service's results file (CSV with an email and an opened column) in the marketing chat: the director reports who did not open it. Once a month (`newsletter.js`) a newsletter is prepared; after approval the server sends it to people who chose "keep me informed" and to winery owners, each with the tours and events within 200 km, and an unsubscribe link. Posts for Facebook, Instagram and TikTok are prepared for approval too. With `BUFFER_API_KEY` (`buffer.js`; key from publish.buffer.com/settings/api with permission to read and write posts and media) the administrator adds the photo or video to the approval, and after approval the server puts the post in Buffer; the director also sees what is waiting there and how sent posts did. Without the key the administrator publishes them by hand.
- **What marketing knows**: private notes under the marketing chat (Firestore `teamKnowledge/marketing`), read by the director before every answer. This repository is public: keep plans, offers and budgets there, not in the code.
- **Voice** uses the browser's speech recognition and reading aloud (Chrome, Edge, Safari). Not available in Firefox or in the Android app.

Setup in the GoDaddy app settings: `TEAM_API_KEY` (Claude API key; it also turns on Dionysus's AI answers for visitors, unless `DIONYSUS_AI=off`; `ANTHROPIC_API_KEY` gives him a key of his own, and `CHAT_DAILY_CALLS`, default 300, caps his answers per day) and `FIREBASE_SERVICE_ACCOUNT`. Optional: `TEAM_MODEL_CEO`, `TEAM_MODEL_COO`, `TEAM_MODEL_FINANCE`, `TEAM_MODEL_MARKETING`, `TEAM_MODEL_SALES`, `TEAM_MODEL_EVENTS`, `TEAM_MODEL_TOURS` (defaults: CEO `claude-opus-5-6`; operations and finance `claude-haiku-5-5`; the others `claude-sonnet-5-6`), or `TEAM_MODEL` for all, `TEAM_DAILY_CALLS` (default 200, caps the cost). For e-mails to wineries and tour guests: `BREVO_API_KEY` (brevo.com, with the winear.me domain authenticated; Brevo starts blocking API calls from new IP addresses after 30 days, so authorise the server's address or turn that off under Settings → Security) and `EMAIL_FROM`. Then publish the latest `firestore.rules`.

## Company mailbox

`inbox.js`: info@winear.me forwards a copy of each e-mail to info@in.winear.me; Brevo receives it (MX records of in.winear.me) and posts it to `/api/inbox-mail`. The COO makes each one a task for the right AI agent and its administrators, and the agent prepares a reply, which is sent through Brevo only after approval. "Check email" on the AI team part registers the address at Brevo and tests it. IMAP does not work: GoDaddy blocks it (EACCES). Settings: `BREVO_API_KEY`, optional `MAILBOX_USER`, `INBOX_DOMAIN`, `MAILBOX_DAILY` (60 e-mails a day). Data: Firestore `teamInbox`, server only, deleted after 90 days.

## Task manager

Menu → Task manager, for administrators only. Code: `board.js` (server) and `public/task-board.js` (page). Each administrator has a list of ideas and tasks and can tag other administrators or AI agents. Data: Firestore `adminBoard/{uid}`, reached only through the server (`/api/board`). Tasks with a tagged agent are also on that agent's list (`teamTasks`), and a tick in one place shows in the other.

## Languages (Dec 2026)
The site is written in English in `public/index.html` and shown in 10 languages: English, Greek, German, French, Italian, Spanish, Polish, Russian, Japanese and Chinese (simplified).
- **Visitors** pick a language with the 🌐 button in the top bar (the page reloads). Otherwise the browser language is used, else English. Links can force one: `winear.me/?lang=de`. The choice is kept on the browser (`localStorage winear.lang`).
- **How it works**: `public/i18n.js` (loaded first in `<head>`) translates every text, placeholder, aria-label and title on the page as it appears, plus alert/confirm/prompt messages and dates, using `public/i18n/<lang>.json`. Nothing in index.html had to change. Elements with `translate="no"` and the Administrator page stay in English. Dionysus's AI answers in the chosen language (`lang` is sent to `/api/chat`).
- **Not translated**: what wineries write (stories, wine notes, event titles), wine-area descriptions, emails and push messages sent by the server, the Administrator page, `privacy.html`.
- **After changing texts in index.html** (`tools/i18n/`):
  1. `npm i` (once), then `node extract.js ../../public/index.html catalog.json && node catalog.js` → `en.tsv` lists every English text; new ones get new numbers at the end.
  2. Add translations for the new numbers in a file in `chunks/` (one line per text: number, then el, de, fr, it, es, pl, ru, ja, zh, separated by tabs). `{0}`, `{1}`… stand for the parts that change and must stay in the translation.
  3. `node merge.js && node build.js` → writes `public/i18n/*.json` and reports missing texts and placeholder mistakes.
  4. Bump `VER` in `public/i18n.js` so browsers drop their saved copy.
- Texts the extractor can't see (built from several pieces, or written by the map library) go in `extra.txt`; code-like strings to ignore go in `skip.txt`.

## Not yet included
Sign-in, saved plans, winery requests and admin approvals need a backend (planned: Firebase with Google sign-in) and Google Maps.
