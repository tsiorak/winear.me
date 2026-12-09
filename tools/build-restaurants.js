#!/usr/bin/env node
/* Builds public/restaurants.json from tools/restaurants-list.json (9 Dec 2026).
   For each restaurant: finds the town with OpenStreetMap Nominatim, then looks for a place with the
   same name on OpenStreetMap (Nominatim, inside a box of r km around the town). Found → exact pin ("p":"osm"); not found →
   pin near the town centre ("p":"area", the card says the location is approximate).
   A manual "lat"/"lng" in the list always wins.
   Run: node tools/build-restaurants.js [out]   (GitHub Actions "Build restaurants" runs it and commits the result)
   Optional env OSM_CONTACT = contact added to the User-Agent (Nominatim asks for one).
   Needs internet (nominatim.openstreetmap.org). Uses only Node 18+ built-ins. */
"use strict";
const fs = require("fs"), path = require("path");
const SRC = path.join(__dirname, "restaurants-list.json");
const OUT = process.argv[2] || path.join(__dirname, "..", "public", "restaurants.json");
const UA = "Winear.me restaurant map builder (https://winear.me" + (process.env.OSM_CONTACT ? "; " + process.env.OSM_CONTACT : "") + ")";
const sleep = ms => new Promise(r => setTimeout(r, ms));

const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/ς/g, "σ").replace(/&/g, " and ").replace(/[^a-z0-9α-ω]+/g, " ")
  .replace(/(^| )(restaurant|restaurants|εστιατοριο|taverna|ταβερνα|bar|and|kai|και|the|fine dining|by)(?= |$)/g, " ")
  .replace(/\s+/g, " ").trim();

async function getJson(url, opt = {}, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(60e3), ...opt, headers: { "User-Agent": UA, "Accept": "application/json", ...(opt.headers || {}) } });
      if (r.ok) return await r.json();
      console.warn("  HTTP", r.status, url.slice(0, 90));
    } catch (e) { console.warn("  ", e.message); }
    await sleep(3000 * (i + 1));
  }
  return null;
}

const geoCache = {};
async function geocode(q) {
  if (geoCache[q] !== undefined) return geoCache[q];
  const u = "https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=gr&accept-language=en&q=" + encodeURIComponent(q);
  const j = await getJson(u); await sleep(1100); // Nominatim: max 1 request a second
  const hit = j && j[0] ? { lat: +j[0].lat, lng: +j[0].lon } : null;
  return (geoCache[q] = hit);
}

// Places that share a name with a restaurant but are something else.
const BAD = /\b(studios?|apartments?|apartmetns|rooms|villas?|jewell?ery|chargespot|charging|parking|kiosk|atm|pharmacy)\b/i;
// Look the restaurant up by name with Nominatim, inside a box of r km around the town (1 request a second).
async function findByName(name, c, rKm) {
  const dLat = rKm / 111, dLng = rKm / (111 * Math.cos(c.lat * Math.PI / 180));
  const box = [c.lng - dLng, c.lat + dLat, c.lng + dLng, c.lat - dLat].map(v => v.toFixed(5)).join(",");
  const u = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=10&countrycodes=gr&extratags=1&namedetails=1&bounded=1&viewbox=" + box + "&q=" + encodeURIComponent(name);
  const j = await getJson(u, {}, 3); await sleep(1100);
  return (j || []).filter(e => /^(amenity|tourism)$/.test(e.category) && !BAD.test(e.name || ""))
    .map(e => { const nd = e.namedetails || {}, t = { ...(e.extratags || {}), name: nd.name || e.name, amenity: e.category === "amenity" ? e.type : undefined };
      return { id: e.osm_type + "/" + e.osm_id, lat: +e.lat, lng: +e.lon, t,
        names: [nd.name, nd["name:en"], nd["name:el"], nd.alt_name, nd.old_name, e.name].filter(Boolean).map(norm).filter(Boolean) }; });
}
async function placesAround(c, rKm, names) {
  const seen = new Map();
  for (const n of names.slice(0, 3)) {
    for (const p of await findByName(n, c, rKm)) seen.set(p.id, p);
    if ([...seen.values()].some(p => p.names.some(x => names.map(norm).includes(x)))) break; // exact hit: stop asking
  }
  return [...seen.values()];
}

const km = (a, b) => { const R = 6371, d = x => x * Math.PI / 180, dl = d(b.lat - a.lat), dg = d(b.lng - a.lng);
  return 2 * R * Math.asin(Math.sqrt(Math.sin(dl / 2) ** 2 + Math.cos(d(a.lat)) * Math.cos(d(b.lat)) * Math.sin(dg / 2) ** 2)); };

function best(places, want, c) {
  let top = null;
  for (const p of places) {
    let s = 0;
    for (const w of want) for (const n of p.names) {
      if (n === w) s = Math.max(s, 3);
      else if (w.length >= 5 && (" " + n + " ").includes(" " + w + " ")) s = Math.max(s, 2);
      else if (n.length >= 5 && (" " + w + " ").includes(" " + n + " ")) s = Math.max(s, 1);
    }
    if (!s) continue;
    if (p.t.amenity === "restaurant") s += .5;
    const d = km(c, p);
    if (!top || s > top.s || (s === top.s && d < top.d)) top = { p, s, d };
  }
  return top;
}

// Small stable offset so restaurants placed at the same town centre don't sit on top of each other.
function jitter(name, c) {
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const a = (h % 360) * Math.PI / 180, r = .004 + (h % 7) * .0012;
  return { lat: +(c.lat + r * Math.sin(a)).toFixed(6), lng: +(c.lng + r * Math.cos(a) / Math.cos(c.lat * Math.PI / 180)).toFixed(6) };
}

const slug = s => norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "r";

(async () => {
  const src = JSON.parse(fs.readFileSync(SRC, "utf8"));
  const out = [], ids = new Set();
  let exact = 0;
  for (const r of src.list) {
    let id = "r-" + slug(r.n + " " + (r.q || "").split(",")[0]); while (ids.has(id)) id += "-2"; ids.add(id);
    const o = { id, n: r.n, town: (r.q || "").split(",").map(s => s.trim()).filter(s => s && s !== "Greece").slice(-1)[0] || "" };
    for (const k of ["m", "h", "g", "c"]) if (r[k] != null) o[k] = r[k];
    if (r.lat != null && r.lng != null) { Object.assign(o, { lat: r.lat, lng: r.lng, p: "manual" }); out.push(o); exact++; continue; }
    const c = await geocode(r.q + ", Greece") || await geocode(r.q);
    if (!c) { console.warn("✗ no town for", r.n, "(", r.q, ")"); continue; }
    const want = [r.n, ...(r.el || [])].map(norm).filter(Boolean);
    const hit = best(await placesAround(c, r.r || 10, [r.n, ...(r.el || [])]), want, c);
    if (hit && hit.s >= 2) {
      Object.assign(o, { lat: +hit.p.lat.toFixed(6), lng: +hit.p.lng.toFixed(6), p: "osm", osm: hit.p.id });
      const w = hit.p.t.website || hit.p.t["contact:website"]; if (w) o.web = w;
      exact++; console.log("✓", r.n, "→", hit.p.t.name, hit.p.id, hit.d.toFixed(1) + " km");
    } else {
      Object.assign(o, jitter(r.n, c), { p: "area" });
      console.log("~", r.n, "→ near", r.q, hit ? "(weak match " + hit.p.t.name + ")" : "");
    }
    out.push(o);
  }
  const doc = { built: new Date().toISOString().slice(0, 10),
    sources: { m: "MICHELIN Guide Athens, Thessaloniki & Santorini 2027", h: "Athinorama Golden Chef's Hats 2026", g: "Athinorama Greek Cuisine Awards 2026", map: "Positions © OpenStreetMap contributors (ODbL)" },
    list: out };
  fs.writeFileSync(OUT, JSON.stringify(doc));
  console.log(`\n${out.length} restaurants, ${exact} exact positions, ${out.length - exact} near the town centre → ${OUT}`);
})();
