#!/usr/bin/env python3
"""Import US wineries into public/wineries.json.

Source: https://github.com/oOo0oOo/winerymap (MIT License, data collected Aug–Oct 2024).
Each US winery gets its state from its coordinates (us-atlas states-10m outlines).

Usage (from the repo root):
  git clone --depth 1 https://github.com/oOo0oOo/winerymap /tmp/winerymap
  cd /tmp/usb && npm i us-atlas@3 topojson-client@3 && node -e "const t=require('topojson-client'),us=require('us-atlas/states-10m.json');require('fs').writeFileSync('states.geojson',JSON.stringify(t.feature(us,us.objects.states)))"
  pip install shapely
  python3 tools/import-us-wineries.py /tmp/winerymap /tmp/usb/states.geojson public/wineries.json

Re-running replaces earlier imported entries (ids starting with "us-"); other wineries are kept.
"""
import json, re, sys, unicodedata, math
from shapely.geometry import shape, Point
from shapely.strtree import STRtree

src_dir, states_path, out_path = sys.argv[1:4]
vy = json.load(open(f"{src_dir}/vineyards.json"))
gn = json.load(open(f"{src_dir}/grape_names.json"))
GRAPES, VARIETIES = gn["grape_names"], gn["varieties"]

feats = json.load(open(states_path))["features"]
geoms = [shape(f["geometry"]) for f in feats]
snames = [f["properties"]["name"] for f in feats]
tree = STRtree(geoms)

def state_of(lat, lng):
    p = Point(lng, lat)
    for i in tree.query(p):
        if geoms[i].contains(p):
            return snames[i]
    i = tree.nearest(p)
    return snames[i] if geoms[i].distance(p) < 0.08 else None  # ~8 km: on the coast or a lake shore

WINEY = re.compile(r"(?i)\b(winery|wineries|vineyards?|wines?|cellars?|vino|ch[aâ]teau|estate|bodega|vintners?|winegrowers?)\b")
NOT_WINERY = re.compile(r"(?i)\b(wine bar|grocery|liquor|bottle shop|total wine|mercadito|latino market|gourmet grocery)\b")
ONLY_OTHER = re.compile(r"(?i)\b(meadery|cidery|cider house|brewery|distillery)\b")
# Wine regions known mostly for white wine (Riesling, Chardonnay…): bottle colour white
WHITE_AVAS = {"Seneca Lake", "Cayuga Lake", "Finger Lakes", "Keuka Lake", "Lake Erie", "Grand River Valley",
              "Lake Michigan Shore", "Leelanau Peninsula", "Old Mission Peninsula", "Tip of the Mitt",
              "Fennville", "Upper Hudson", "Champlain Valley of New York", "Lake Wisconsin", "Wisconsin Ledge",
              "Isle St. George", "Loramie Creek", "Southeastern New England", "Martha's Vineyard",
              "Western Connecticut Highlands", "Ohio River Valley", "Lancaster Valley", "Cumberland Valley"}

def slug(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:48] or "winery"

def norm(s):
    s = slug(s).replace("-", " ")
    return re.sub(r"\b(the|winery|wineries|vineyards?|wines?|cellars?|estate|tasting room|and|co|llc|inc)\b", " ", s).split() and \
        " ".join(re.sub(r"\b(the|winery|wineries|vineyards?|wines?|cellars?|estate|tasting room|and|co|llc|inc)\b", " ", s).split())

def grapes(ids):
    red, white, rose = [], [], []
    for i in ids:
        if not (0 <= i < len(GRAPES)):
            continue
        name, vi = GRAPES[i]
        col = VARIETIES[vi][1] if 0 <= vi < len(VARIETIES) else None
        (red if col == 0 else white if col == 1 else rose).append(name)
    dedup = lambda l: list(dict.fromkeys(l))
    return dedup(red), dedup(white), dedup(rose)

def km(a, b):
    return math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 111 * math.cos(math.radians(a[0])))

cands, skipped = [], {"not_winery": 0, "no_state": 0, "duplicate": 0}
for key, reg in vy.items():
    region, _, country = key.rpartition(", ")
    if country not in ("United States", "Unknown"):
        continue
    for lat, lng, name, web, gids in reg["vineyards"]:
        if not name or not name.strip():
            continue
        name = re.sub(r"\s+", " ", name).strip()
        if NOT_WINERY.search(name) and not re.search(r"(?i)\b(winery|vineyards?)\b", name):
            skipped["not_winery"] += 1; continue
        if ONLY_OTHER.search(name) and not WINEY.search(name):
            skipped["not_winery"] += 1; continue
        st = state_of(lat, lng)
        if not st:
            if country == "United States":
                skipped["no_state"] += 1
            continue
        cands.append(dict(lat=round(lat, 5), lng=round(lng, 5), name=name, web=web or "",
                          ava=region if country == "United States" else "", state=st, gids=gids))

# Duplicates: same normalised name within 2 km, or the exact same point and name start
kept = []
grid = {}
for c in sorted(cands, key=lambda c: (-bool(c["web"]), -len(c["gids"]), -bool(c["ava"]))):
    k = norm(c["name"]) or slug(c["name"])
    cell = (round(c["lat"], 1), round(c["lng"], 1))
    dup = False
    for dx in (-0.1, 0, 0.1):
        for dy in (-0.1, 0, 0.1):
            for o in grid.get((round(cell[0] + dx, 1), round(cell[1] + dy, 1)), []):
                if (o["_k"] == k and km((o["lat"], o["lng"]), (c["lat"], c["lng"])) < 2) or \
                   (km((o["lat"], o["lng"]), (c["lat"], c["lng"])) < 0.03 and o["_k"][:8] == k[:8]):
                    dup = True
                    if not o["ava"] and c["ava"]:
                        o["ava"] = c["ava"]
    if dup:
        skipped["duplicate"] += 1; continue
    c["_k"] = k
    grid.setdefault(cell, []).append(c)
    kept.append(c)

out = json.load(open(out_path))
others = [w for w in out if not str(w.get("id", "")).startswith("us-")]
taken = {w["id"] for w in others}
existing = {(norm(w["name"]), round(w["lat"], 1), round(w["lng"], 1)) for w in others if w.get("country") == "USA"}

new = []
for c in sorted(kept, key=lambda c: (c["state"], c["ava"], c["name"].lower())):
    if (c["_k"], round(c["lat"], 1), round(c["lng"], 1)) in existing:
        continue
    base = "us-" + slug(c["name"])
    wid, n = base, 2
    while wid in taken:
        wid = f"{base}-{n}"; n += 1
    taken.add(wid)
    red, white, rose = grapes(c["gids"])
    if white and len(white) > len(red):
        style = "white"
    elif red:
        style = "red"
    elif c["ava"] in WHITE_AVAS:
        style = "white"
    else:
        style = "red"
    where = f"the {c['ava']} wine region of {c['state']}" if c["ava"] else c["state"]
    story = f"Winery in {where}."
    parts = []
    if red: parts.append("red " + ", ".join(red[:8]))
    if white: parts.append("white " + ", ".join(white[:8]))
    if rose: parts.append("rosé " + ", ".join(rose[:4]))
    if parts:
        story += " Grapes: " + "; ".join(parts) + "."
    w = {"id": wid, "name": c["name"], "region": f"{c['ava']}, {c['state']}" if c["ava"] else c["state"],
         "country": "USA", "lat": c["lat"], "lng": c["lng"], "founded": "", "style": style,
         "story": story, "wines": [], "events": [], "real": True, "src": "winerymap"}
    if re.match(r"^https?://", c["web"]):
        w["website"] = c["web"]
    new.append(w)

json.dump(others + new, open(out_path, "w"), ensure_ascii=False, indent=0)  # same layout as the file already uses
print(f"added {len(new)} US wineries; kept {len(others)} others; skipped {skipped}")
