#!/usr/bin/env python3
"""Import the wineries of every country except the USA (see import-us-wineries.py) into public/wineries.json,
and build approximate wine-area outlines for the source's regions into public/areas-world.json.

Source: https://github.com/oOo0oOo/winerymap (MIT License, data collected Aug–Oct 2024, ~34k wineries, 2,078 regions).
The author asks for a link to the repository: it is credited in the map legend and on every imported card.

Usage (from the repo root):
  git clone --depth 1 https://github.com/oOo0oOo/winerymap /tmp/winerymap
  mkdir -p /tmp/geo && cd /tmp/geo && npm i world-atlas@2 us-atlas@3 topojson-client@3 && node -e "
    const t=require('topojson-client'),fs=require('fs');
    const w=require('world-atlas/countries-10m.json');fs.writeFileSync('countries.geojson',JSON.stringify(t.feature(w,w.objects.countries)));
    const us=require('us-atlas/states-10m.json');fs.writeFileSync('states.geojson',JSON.stringify(t.feature(us,us.objects.states)));"
  pip install shapely
  python3 tools/import-world-wineries.py /tmp/winerymap /tmp/geo public

Re-running replaces earlier imported entries (ids starting with "wm-") and areas-world.json.
Hand-made wineries are kept; when one matches an imported winery (same name, within 40 km) it keeps its
content and gets the exact map position and the website from the source (field "ll": "winerymap").
"""
import json, re, sys, unicodedata, math, collections
from shapely.geometry import shape, Point, MultiPoint, mapping, Polygon, MultiPolygon
from shapely.strtree import STRtree
from shapely.ops import unary_union
try:
    from shapely import concave_hull
except ImportError:
    concave_hull = None

src_dir, geo_dir, pub = sys.argv[1:4]
vy = json.load(open(f"{src_dir}/vineyards.json"))
gn = json.load(open(f"{src_dir}/grape_names.json"))
GRAPES, VARIETIES = gn["grape_names"], gn["varieties"]

# ---------- countries from coordinates ----------
NE_NAME = {"United States of America": "USA", "Bosnia and Herz.": "Bosnia and Herzegovina", "Macedonia": "North Macedonia",
           "Dominican Rep.": "Dominican Republic", "N. Cyprus": "Cyprus", "Cyprus U.N. Buffer Zone": "Cyprus",
           "Czech Rep.": "Czechia", "Central African Rep.": "Central African Republic", "Dem. Rep. Congo": "DR Congo",
           "Eq. Guinea": "Equatorial Guinea", "S. Sudan": "South Sudan", "W. Sahara": "Western Sahara",
           "Akrotiri": "Cyprus", "Dhekelia": "Cyprus", "Åland": "Finland", "Faeroe Is.": "Faroe Islands"}
SRC_NAME = {"United States": "USA", "Russian Federation": "Russia"}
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
    return cnames[i] if cgeoms[i].distance(p) < 0.1 else None  # ~10 km: coast or lake shore
land_by_country = collections.defaultdict(list)
for g, n in zip(cgeoms, cnames):
    land_by_country[n].append(g)
land_by_country = {n: unary_union(gs) for n, gs in land_by_country.items()}

sf = json.load(open(f"{geo_dir}/states.geojson"))["features"]
sgeoms = [shape(f["geometry"]) for f in sf]
stree = STRtree(sgeoms)
def in_us(lat, lng):
    p = Point(lng, lat)
    return any(sgeoms[i].contains(p) for i in stree.query(p)) or sgeoms[stree.nearest(p)].distance(p) < 0.08

# ---------- helpers ----------
WINEY = re.compile(r"(?i)\b(winery|wineries|vineyards?|wines?|cellars?|vino|vini|vinos?|vins?|ch[aâ]teau|domaine|estate|bodegas?|vinícola|vinicola|cantina|cantine|weingut|weing[üu]ter|azienda|quinta|tenuta|fattoria|podere|clos|mas|cave|caves|adega|pince|vinařství|winnica|vinarija|vinska|vinárstvo|k[üu]lliyesi|şarap|sarap|ktima|κτήμα|οινοποιείο|вино|винарн\w*|винодельн\w*|bodega|viña|vina|vignobles?|wine estate|wijngaard|vingård|vinery|vinícola|viticola|vitivin\w*|szőlőbirtok|borászat|pincészet)\b")
NOT_WINERY = re.compile(r"(?i)\b(wine bar|enoteca|vinoteca|grocery|liquor|bottle shop|total wine|supermarket|supermercado|mercado|market|restaurant|ristorante|trattoria|osteria|pizzeria|hotel|hostel|bar à vin|caviste|weinhandlung|weinbar|tienda|shop|store|boutique)\b")
ONLY_OTHER = re.compile(r"(?i)\b(meadery|cidery|cider house|cidrerie|sidrería|brewery|brasserie|brauerei|cervecer[ií]a|distillery|distillerie|destilería|brennerei|rakia|rakija)\b")

def slug(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:48] or "winery"
GENERIC = r"\b(the|winery|wineries|vineyards?|wines?|cellars?|estate|tasting room|and|co|llc|inc|ltd|srl|sas|sarl|sa|gmbh|kg|ag|domaine|chateau|bodegas?|cantina|azienda agricola|azienda|agricola|weingut|quinta|tenuta|vinos?|vini|vins|cave|caves|famille|family|de|du|des|la|le|les|el|los|las|di|del|della|da|do|dos|von|vom|und|et|y|e)\b"
def norm(s):
    return " ".join(re.sub(GENERIC, " ", slug(s).replace("-", " ")).split())

def grapes(ids):
    red, white, rose = [], [], []
    for i in ids:
        if not (0 <= i < len(GRAPES)):
            continue
        name, vi = GRAPES[i]
        col = VARIETIES[vi][1] if 0 <= vi < len(VARIETIES) else None
        (red if col == 0 else white if col == 1 else rose).append(name)
    d = lambda l: list(dict.fromkeys(l))
    return d(red), d(white), d(rose)

def km(a, b):
    return math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 111 * math.cos(math.radians(a[0])))

# bottle colour from the region when no grapes are known
REGION_STYLE = [
    (r"champagne", "champagne"),
    (r"prosecco|cava\b|franciacorta|cr[eé]mant|conegliano|valdobbiadene|asti\b|trentodoc|sekt|lambrusco", "sparkling"),
    (r"tokaj|sauternes|barsac|jerez|sherry|montilla|madeira|m[aá]laga|marsala|pantelleria|banyuls|maury|rivesaltes|samos|commandaria|rutherglen|porto\b|vin santo|passito|recioto|icewine|ice wine", "sweet"),
    (r"provence|tavel|bandol|c[oô]tes de provence|rosato|cerasuolo", "rose"),
    (r"mosel|rheingau|nahe|pfalz|rheinhessen|franken|ahr|baden|w[üu]rttemberg|mittelrhein|saale|sachsen|alsace|elsass|chablis|sancerre|pouilly|muscadet|vouvray|savennières|touraine|entre-deux-mers|graves|marlborough|nelson|wachau|kamptal|kremstal|wagram|weinviertel|traisental|vinho verde|r[ií]as baixas|rueda|txakoli|soave|friuli|collio|alto adige|s[üu]dtirol|trentino|gavi|verdicchio|lugana|orvieto|frascati|santorini|clare valley|eden valley|tasmania|adelaide hills|margaret river|niagara|okanagan|finger lakes|casablanca|leyda|elgin|constantia|walker bay|tokaj|somló|badacsony|balaton|lavaux|valais|neuchâtel|luxembourg|moselle|mosella|styria|steiermark|vipava|brda|goriška|istria|dalmatia|kvarner|slavonia|podravina|jura|savoie|bugey|ribeiro|txakolina|getariako|valdeorras|monterrei|bierzo blanco", "white"),
    (r"georgia|kakheti|kartli|imereti|racha", "amber"),
]
def style_for(region, red, white, rose):
    if white and len(white) > len(red):
        return "white"
    if red:
        return "red"
    if rose and not red and not white:
        return "rose"
    for pat, st in REGION_STYLE:
        if re.search(pat, region or "", re.I):
            return st
    return "red"

# ---------- read the source ----------
cands, skipped = [], collections.Counter()
for key, reg in vy.items():
    region, _, src_country = key.rpartition(", ")
    src_country = SRC_NAME.get(src_country, src_country)
    if src_country == "USA":
        continue
    for lat, lng, name, web, gids in reg["vineyards"]:
        if not name or not str(name).strip():
            skipped["no_name"] += 1; continue
        name = re.sub(r"\s+", " ", str(name)).strip()
        if NOT_WINERY.search(name) and not re.search(r"(?i)\b(winery|vineyards?|weingut|bodega|domaine|ch[aâ]teau|cantina|quinta|tenuta)\b", name):
            skipped["not_winery"] += 1; continue
        if ONLY_OTHER.search(name) and not WINEY.search(name):
            skipped["not_winery"] += 1; continue
        if src_country == "Unknown" and in_us(lat, lng):
            continue  # US: handled by import-us-wineries.py
        # the source's country is trusted; position only decides for the "Unknown" ones
        ctry = src_country if src_country != "Unknown" else country_of(lat, lng)
        if not ctry or ctry == "USA":
            skipped["no_country" if not ctry else "us"] += 1; continue
        cands.append(dict(lat=round(lat, 5), lng=round(lng, 5), name=name, web=str(web or ""),
                          region=region if src_country != "Unknown" else "", country=ctry, gids=gids or []))

# Regions for the "Unknown" ones: the nearest named region within 25 km in the same country
named = [c for c in cands if c["region"]]
grid = collections.defaultdict(list)
for c in named:
    grid[(round(c["lat"] * 4), round(c["lng"] * 4))].append(c)
for c in cands:
    if c["region"]:
        continue
    best, bd = None, 25
    gx, gy = round(c["lat"] * 4), round(c["lng"] * 4)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for o in grid.get((gx + dx, gy + dy), []):
                if o["country"] == c["country"]:
                    d = km((o["lat"], o["lng"]), (c["lat"], c["lng"]))
                    if d < bd:
                        best, bd = o, d
    c["region"] = best["region"] if best else ""

# Duplicates in the source: same normalised name within 2 km
kept, seen = [], collections.defaultdict(list)
for c in sorted(cands, key=lambda c: (-bool(c["web"]), -len(c["gids"]), -bool(c["region"]))):
    k = norm(c["name"]) or slug(c["name"])
    cell = (round(c["lat"], 1), round(c["lng"], 1))
    dup = False
    for dx in (-0.1, 0, 0.1):
        for dy in (-0.1, 0, 0.1):
            for o in seen.get((round(cell[0] + dx, 1), round(cell[1] + dy, 1)), []):
                d = km((o["lat"], o["lng"]), (c["lat"], c["lng"]))
                if (o["_k"] == k and d < 2) or (d < 0.03 and o["_k"][:8] == k[:8]):
                    dup = True
    if dup:
        skipped["duplicate"] += 1; continue
    c["_k"] = k
    seen[cell].append(c)
    kept.append(c)

# ---------- merge with the existing list ----------
out = json.load(open(f"{pub}/wineries.json"))
others = [w for w in out if not str(w.get("id", "")).startswith("wm-")]
countries_new = {c["country"] for c in kept}
samples_removed = [w["id"] for w in others if not w.get("real") and w.get("country") in countries_new]
others = [w for w in others if w["id"] not in samples_removed]
taken = {w["id"] for w in others}
hand = collections.defaultdict(list)  # hand-made wineries by normalised name
for w in others:
    if not w.get("src"):
        hand[norm(w["name"])].append(w)

matched, new = 0, []
for c in sorted(kept, key=lambda c: (c["country"], c["region"], c["name"].lower())):
    red, white, rose = grapes(c["gids"])
    hit = None
    for w in hand.get(c["_k"], []) if c["_k"] else []:
        if w.get("country") == c["country"] and km((w["lat"], w["lng"]), (c["lat"], c["lng"])) < 40:
            hit = w; break
    if hit:
        matched += 1
        hit["lat"], hit["lng"], hit["ll"] = c["lat"], c["lng"], "winerymap"
        if c["web"].startswith(("http://", "https://")) and not hit.get("website"):
            hit["website"] = c["web"]
        continue
    base = "wm-" + slug(c["name"])
    wid, n = base, 2
    while wid in taken:
        wid = f"{base}-{n}"; n += 1
    taken.add(wid)
    style = style_for(c["region"], red, white, rose)
    where = f"the {c['region']} wine region of {c['country']}" if c["region"] else c["country"]
    story = f"Winery in {where}."
    parts = []
    if red: parts.append("red " + ", ".join(red[:8]))
    if white: parts.append("white " + ", ".join(white[:8]))
    if rose: parts.append("rosé " + ", ".join(rose[:4]))
    if parts:
        story += " Grapes: " + "; ".join(parts) + "."
    w = {"id": wid, "name": c["name"], "region": c["region"] or c["country"], "country": c["country"],
         "lat": c["lat"], "lng": c["lng"], "founded": "", "style": style, "story": story,
         "wines": [], "events": [], "real": True, "src": "winerymap"}
    if c["web"].startswith(("http://", "https://")):
        w["website"] = c["web"]
    new.append(w)

json.dump(others + new, open(f"{pub}/wineries.json", "w"), ensure_ascii=False, indent=0)
print(f"added {len(new)} wineries in {len({w['country'] for w in new})} countries; updated {matched} hand-made wineries with exact positions; "
      f"removed samples {samples_removed}; skipped {dict(skipped)}")

# ---------- wine areas: an outline around each region's wineries ----------
curated = []
for f in ("pdo.json", "areas-europe.json"):
    for z in json.load(open(f"{pub}/{f}")):
        curated.append((norm(z["name"]), shape(z["geometry"]), z.get("country", "Greece")))
cur_tree = STRtree([g for _, g, _ in curated])

by_region = collections.defaultdict(list)
for w in new + [w for w in others if w.get("ll") == "winerymap"]:
    if w.get("region") and w["region"] != w["country"]:
        by_region[(w["country"], w["region"])].append(w)
for w in others:  # US wineries: region "AVA, State" -> area per AVA
    if str(w.get("id", "")).startswith("us-") and ", " in w.get("region", ""):
        by_region[("USA", w["region"].rsplit(", ", 1)[0])].append(w)

def outline(pts, land):
    mp = MultiPoint([(w["lng"], w["lat"]) for w in pts])
    lat0 = sum(w["lat"] for w in pts) / len(pts)
    r = 0.045  # ~5 km around each winery
    if len(pts) >= 4 and concave_hull:
        core = concave_hull(mp, ratio=0.35)
    else:
        core = mp.convex_hull
    g = unary_union([core, mp]).buffer(r, resolution=6)
    g = g.intersection(land.buffer(0.01)) if land is not None else g
    if g.is_empty:
        return None
    if isinstance(g, (Polygon, MultiPolygon)):
        g = g.simplify(0.006, preserve_topology=True)
    else:
        return None
    # round coordinates to keep the file small
    def rnd(o):
        if isinstance(o, (list, tuple)):
            if o and isinstance(o[0], (int, float)):
                return [round(o[0], 3), round(o[1], 3)]
            return [rnd(x) for x in o]
        return o
    m = mapping(g)
    geo = {"type": m["type"], "coordinates": rnd(m["coordinates"])}
    if geo["type"] not in ("Polygon", "MultiPolygon"):
        return None
    return geo

areas, skipped_areas = [], collections.Counter()
used_ids = set()
for (ctry, region), ws in sorted(by_region.items()):
    k = norm(region)
    cx = sum(w["lng"] for w in ws) / len(ws); cy = sum(w["lat"] for w in ws) / len(ws)
    p = Point(cx, cy)
    if any(curated[i][0] == k or curated[i][1].contains(p) for i in cur_tree.query(p)) or any(n == k and c == ctry for n, _, c in curated):
        skipped_areas["covered_by_curated"] += 1; continue
    geo = outline(ws, land_by_country.get(ctry))
    if not geo:
        skipped_areas["no_shape"] += 1; continue
    red = collections.Counter(); white = collections.Counter(); styles = collections.Counter(w["style"] for w in ws)
    for w in ws:
        m = re.search(r"Grapes: (.*)\.$", w.get("story", ""))
        if m:
            for part in m.group(1).split("; "):
                col, _, names = part.partition(" ")
                for g_ in names.split(", "):
                    (red if col == "red" else white)[g_] += 1
    top = [g for g, _ in (red + white).most_common(4)]
    desc = (f"{len(ws)} wineries on the map" if len(ws) > 1 else "1 winery on the map") + (f"; grapes grown here include {', '.join(top)}" if top else "")
    zid = "wm-" + slug(ctry)[:12] + "-" + slug(region)[:36]
    while zid in used_ids:
        zid += "x"
    used_ids.add(zid)
    areas.append({"id": zid, "name": region, "el": region, "kind": "Wine region", "country": ctry, "region": "Wine regions",
                  "styles": [s for s, _ in styles.most_common(3)], "wines": desc, "approx": True, "auto": True, "geometry": geo})
json.dump(areas, open(f"{pub}/areas-world.json", "w"), ensure_ascii=False, separators=(",", ":"))
print(f"areas-world.json: {len(areas)} areas in {len({a['country'] for a in areas})} countries; skipped {dict(skipped_areas)}")
