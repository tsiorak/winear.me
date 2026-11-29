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

## Not yet included
Sign-in, saved plans, winery requests and admin approvals need a backend (planned: Firebase with Google sign-in) and Google Maps.
