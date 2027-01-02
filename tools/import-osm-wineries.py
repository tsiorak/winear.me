#!/usr/bin/env python3
"""Add OpenStreetMap wineries to public/wineries.json and enrich the ones already there.

Source: OpenStreetMap (© OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright),
elements tagged craft=winery, industrial=winery or tourism=wine_cellar, downloaded with the Overpass API
(see the fetch loop in the winear-world-wineries project note; parts saved as JSON files with "els").

  python3 tools/import-osm-wineries.py /tmp/osm/parts /tmp/geo public

- Existing winery with the same name within 3 km (or any name starting the same within 150 m):
  keeps its content; empty phone, email, address, website, opening-hours text and founding year are
  filled from OSM; field "osm" = "n123" / "w456" / "r789".
- OSM winery with a name and no match: new entry, id "osm-n123…", src "osm", country from the position,
  wine region from the nearest winery within 20 km that has one.
Re-running replaces earlier "osm-" entries; enrichments are re-applied the same way.
ODbL: the map and every OSM-based card credit "© OpenStreetMap contributors"; the OSM-derived data in
wineries.json stays under ODbL (it is public in that file).
"""
import json, re, sys, os, glob, math, unicodedata, collections
from shapely.geometry import shape, Point
from shapely.strtree import STRtree

parts_dir, geo_dir, pub = sys.argv[1:4]

NE_NAME = {"United States of America": "USA", "Bosnia and Herz.": "Bosnia and Herzegovina", "Macedonia": "North Macedonia",
           "Dominican Rep.": "Dominican Republic", "N. Cyprus": "Cyprus", "Cyprus U.N. Buffer Zone": "Cyprus",
           "Akrotiri": "Cyprus", "Dhekelia": "Cyprus", "Åland": "Finland", "Faeroe Is.": "Faroe Islands",
           "Dem. Rep. Congo": "DR Congo", "Eq. Guinea": "Equatorial Guinea", "S. Sudan": "South Sudan", "W. Sahara": "Western Sahara"}
cf = json.load(open(f"{geo_dir}/countries.geojson"))["features"]
cgeoms = [shape(f["geometry"]).buffer(0) for f in cf]
cnames = [NE_NAME.get(f["properties"]["name"], f["properties"]["name"]) for f in cf]
ctree = STRtree(cgeoms)
def country_of(lat, lng):
    p = Point(lng, lat)
    for i in ctree.query(p):
        if cgeoms[i].contains(p):
            return cnames[i]
    i = ctree.nearest(p)
    return cnames[i] if cgeoms[i].distance(p) < 0.1 else None

def slug(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:48] or "winery"
GENERIC = r"\b(the|winery|wineries|vineyards?|wines?|cellars?|estate|tasting room|and|co|llc|inc|ltd|srl|sas|sarl|sa|gmbh|kg|ag|domaine|chateau|bodegas?|cantina|azienda agricola|azienda|agricola|weingut|quinta|tenuta|vinos?|vini|vins|cave|caves|famille|family|de|du|des|la|le|les|el|los|las|di|del|della|da|do|dos|von|vom|und|et|y|e|ktima|oinopoieio|vinarija|vinarstvi|pince)\b"
def norm(s):
    return " ".join(re.sub(GENERIC, " ", slug(s).replace("-", " ")).split())
def km(a, b):
    return math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 111 * math.cos(math.radians(a[0])))

NOT_WINERY = re.compile(r"(?i)\b(wine bar|enoteca|vinoteca|grocery|liquor|bottle shop|supermarket|restaurant|ristorante|trattoria|hotel|shop|store|tienda)\b")
ONLY_OTHER = re.compile(r"(?i)\b(meadery|cidery|cider|cidrerie|sidrer[ií]a|brewery|brasserie|brauerei|cervecer[ií]a|distillery|distillerie|brennerei)\b")
WINEY = re.compile(r"(?i)(win|vin|wein|cantin|bodeg|ch[aâ]teau|domaine|quinta|tenuta|cellar|cave|ktima|κτήμα|οινοπ|вин|pince|estate)")

# ---------- read the OSM parts ----------
els = {}
for fn in glob.glob(f"{parts_dir}/*.json"):
    for e in json.load(open(fn)).get("els", []):
        els[(e["type"], e["id"])] = e
osm = []
skip = collections.Counter()
for (t, i), e in els.items():
    tg = e.get("tags", {})
    name = (tg.get("name") or tg.get("name:en") or tg.get("brand") or "").strip()
    if not name:
        skip["no_name"] += 1; continue
    if NOT_WINERY.search(name) and not re.search(r"(?i)\b(winery|vineyards?|weingut|bodega|domaine|ch[aâ]teau|cantina|quinta|tenuta)\b", name):
        skip["not_winery"] += 1; continue
    if ONLY_OTHER.search(name) and not WINEY.search(name):
        skip["not_winery"] += 1; continue
    if tg.get("disused:craft") or tg.get("abandoned") or tg.get("disused") == "yes":
        skip["closed"] += 1; continue
    lat = e.get("lat", (e.get("center") or {}).get("lat")); lng = e.get("lon", (e.get("center") or {}).get("lon"))
    if lat is None or lng is None:
        skip["no_position"] += 1; continue
    osm.append(dict(oid=t[0] + str(i), name=re.sub(r"\s+", " ", name), lat=round(lat, 5), lng=round(lng, 5), tg=tg))

def pick(tg, *keys):
    for k in keys:
        v = (tg.get(k) or "").strip()
        if v:
            return v.split(";")[0].strip()
    return ""
def web_of(tg):
    w = pick(tg, "website", "contact:website", "url", "operator:website")
    if w and not re.match(r"^https?://", w, re.I):
        w = "https://" + w
    return w if re.match(r"^https?://[^\s]+\.[^\s]+", w) else ""
NUMBER_FIRST = {"USA", "Canada", "United Kingdom", "Ireland", "Australia", "New Zealand", "South Africa", "Israel", "India", "Thailand"}
def addr_of(tg, country=""):
    st, no = pick(tg, "addr:street", "addr:place"), pick(tg, "addr:housenumber")
    street = " ".join(x for x in ([no, st] if country in NUMBER_FIRST else [st, no]) if x)
    town = " ".join(x for x in [pick(tg, "addr:postcode"), pick(tg, "addr:city", "addr:town", "addr:village", "addr:hamlet")] if x)
    return ", ".join(x for x in [street, town] if x)[:200] or pick(tg, "addr:full")[:200]
def year_of(tg):
    m = re.search(r"\b(1[0-9]{3}|20[0-2][0-9])\b", pick(tg, "start_date", "founded", "established"))
    return m.group(1) if m else ""
def hours_of(tg):
    h = pick(tg, "opening_hours")
    return h[:120] if h and len(h) <= 120 else ""
def extras(o, country=""):
    tg = o["tg"]
    return {"website": web_of(tg), "phone": pick(tg, "phone", "contact:phone", "contact:mobile")[:40],
            "email": pick(tg, "email", "contact:email")[:120], "address": addr_of(tg, country),
            "hours": hours_of(tg), "founded": year_of(tg)}

# ---------- match with the existing list ----------
out = json.load(open(f"{pub}/wineries.json"))
others = [w for w in out if not str(w.get("id", "")).startswith("osm-")]
for w in others:  # earlier enrichment is re-done from scratch
    for k in list(w.get("_osm_fields", [])):
        w.pop(k, None)
    w.pop("_osm_fields", None); w.pop("osm", None)
grid = collections.defaultdict(list)
cell = lambda la, lo: (math.floor(la * 20), math.floor(lo * 20))  # ~5 km cells
for w in others:
    if isinstance(w.get("lat"), (int, float)) and isinstance(w.get("lng"), (int, float)):
        w["_k"] = norm(w["name"])
        grid[cell(w["lat"], w["lng"])].append(w)
def near(la, lo):
    cx, cy = cell(la, lo)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            yield from grid.get((cx + dx, cy + dy), [])

enriched, added_fields, new = 0, collections.Counter(), []
taken = {w["id"] for w in others}
seen_new = collections.defaultdict(list)
for o in sorted(osm, key=lambda o: o["oid"]):
    k = norm(o["name"]) or slug(o["name"])
    hit, best = None, 9e9
    for w in near(o["lat"], o["lng"]):
        d = km((w["lat"], w["lng"]), (o["lat"], o["lng"]))
        if (w["_k"] == k and d < 3) or (d < 0.15 and (w["_k"][:6] == k[:6] or k in w["_k"] or w["_k"] in k)):
            if d < best:
                hit, best = w, d
    if hit:
        ex = extras(o, hit.get("country", ""))
        if hit.get("osm"):
            continue  # already enriched by a closer/earlier OSM element
        enriched += 1; hit["osm"] = o["oid"]; filled = []
        for f, v in ex.items():
            if v and not hit.get(f):
                hit[f] = v; filled.append(f); added_fields[f] += 1
        if filled:
            hit["_osm_fields"] = filled
        continue
    # duplicate OSM elements of one winery (e.g. the building and the point)
    c = cell(o["lat"], o["lng"])
    if any(km((x["lat"], x["lng"]), (o["lat"], o["lng"])) < 1 and norm(x["name"]) == k for x in seen_new[c]):
        skip["osm_duplicate"] += 1; continue
    ctry = country_of(o["lat"], o["lng"])
    if not ctry:
        skip["no_country"] += 1; continue
    ex = extras(o, ctry)
    region, style, bd = "", "red", 20
    for w in near(o["lat"], o["lng"]):
        d = km((w["lat"], w["lng"]), (o["lat"], o["lng"]))
        if d < bd and w.get("country") == ctry and w.get("region") and w["region"] != w.get("country"):
            region, style, bd = w["region"], w.get("style") or "red", d
    wid = "osm-" + o["oid"]
    if wid in taken:
        continue
    taken.add(wid)
    where = f"the {region} wine region of {ctry}" if region else ctry
    story = f"Winery in {where}."
    d = (o["tg"].get("description") or o["tg"].get("description:en") or "").strip()
    if d and len(d) > 20:
        story += " " + d[:400]
    w = {"id": wid, "name": o["name"], "region": region or ctry, "country": ctry, "lat": o["lat"], "lng": o["lng"],
         "founded": ex["founded"], "style": style, "story": story, "wines": [], "events": [], "real": True, "src": "osm", "osm": o["oid"]}
    for f in ("website", "phone", "email", "address", "hours"):
        if ex[f]:
            w[f] = ex[f]
    new.append(w); seen_new[c].append(w)

for w in others:
    w.pop("_k", None)
# _osm_fields is kept so a re-run can undo exactly what OSM filled in
json.dump(others + new, open(f"{pub}/wineries.json", "w"), ensure_ascii=False, indent=0)
print(f"OSM elements {len(els)}, named wineries {len(osm)}; enriched {enriched} existing ({dict(added_fields)}); "
      f"added {len(new)} new in {len({w['country'] for w in new})} countries; skipped {dict(skip)}")
print("new per country:", collections.Counter(w["country"] for w in new).most_common(30))
