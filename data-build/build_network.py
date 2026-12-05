"""Turn the extracted OSM roads into the routable network the map loads.

Inputs (all in cache/, see README):
  roads.npz, states.json, places.json   from extract_osm.py
  ind_pop_1km.tif                       WorldPop 2020, 1 km, UN-adjusted
  IN.txt                                GeoNames India dump (state fallback only)

Output: ../data/india-roads.bin, a gzipped file holding a JSON header followed
by typed arrays. js/data.js documents and decodes the layout.
"""
import csv
import gzip
import json
import math
import re
import struct
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import rasterio
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

HERE = Path(__file__).parent
CACHE = HERE / "cache"
OUT = HERE.parent / "data" / "india-roads.bin"

# ---- choices that shape the map -------------------------------------------

# Road classes kept: 0 expressway, 1 national highway, 2 state highway.
MAX_CLASS = 2

# Assumed travel speeds in km/h. OSM class says little about real conditions in
# India, so a carriageway mapped one-way (half of a divided road) or tagged with
# four or more lanes is treated as a faster "four-lane" road.
#            four-lane  two-lane  ramp
SPEED = {
    0: (90, 90, 45),
    1: (70, 50, 40),
    2: (55, 40, 35),
    3: (45, 35, 30),
}
# Speed a four-lane road is given in the "four-lane effect" comparison.
ORDINARY = {0: 50, 1: 50, 2: 40, 3: 35}

MAX_LINK_KM = 8.0      # longer stretches are cut so weights and animation stay fine-grained
SIMPLIFY_KM = 0.08     # Douglas-Peucker tolerance for link shapes
Q = 0.06               # coordinate quantum in km (uint16 range covers 3,900 km)
MAX_CELL_KM = 250.0    # population cells farther than this from any road are left out (islands)
URBAN_DENSITY = 4000   # people per km2 that counts as city fabric when sizing places
PLACE_REACH_KM = 15.0
CITY_REACH_KM = 25.0
MAJOR_CITY_TAG = 100_000   # OSM place=city nodes tagged at least this big anchor a metro area

# Albers equal-area conic for India. js/geo.js must use the same constants.
PROJ = {"R": 6371.0, "p1": 12.0, "p2": 28.0, "p0": 22.0, "l0": 80.0}

STATES = [
    ("AP", "Andhra Pradesh"), ("AR", "Arunachal Pradesh"), ("AS", "Assam"), ("BR", "Bihar"),
    ("CG", "Chhattisgarh"), ("GA", "Goa"), ("GJ", "Gujarat"), ("HR", "Haryana"),
    ("HP", "Himachal Pradesh"), ("JH", "Jharkhand"), ("KA", "Karnataka"), ("KL", "Kerala"),
    ("MP", "Madhya Pradesh"), ("MH", "Maharashtra"), ("MN", "Manipur"), ("ML", "Meghalaya"),
    ("MZ", "Mizoram"), ("NL", "Nagaland"), ("OD", "Odisha"), ("PB", "Punjab"),
    ("RJ", "Rajasthan"), ("SK", "Sikkim"), ("TN", "Tamil Nadu"), ("TS", "Telangana"),
    ("TR", "Tripura"), ("UP", "Uttar Pradesh"), ("UK", "Uttarakhand"), ("WB", "West Bengal"),
    ("AN", "Andaman and Nicobar Islands"), ("CH", "Chandigarh"),
    ("DH", "Dadra and Nagar Haveli and Daman and Diu"), ("DL", "Delhi"),
    ("JK", "Jammu and Kashmir"), ("LA", "Ladakh"), ("LD", "Lakshadweep"), ("PY", "Puducherry"),
]
STATE_INDEX = {code: i for i, (code, _) in enumerate(STATES)}
# OSM has no usable polygon for Arunachal Pradesh in the extract, so junctions
# outside every polygon are checked against the nearest GeoNames place.
GEONAMES_ARUNACHAL = "30"

# State and union-territory capitals on the mainland, as (OSM place name, state).
CAPITALS = [
    ("Amaravati", "AP"), ("Itanagar", "AR"), ("Dispur", "AS"), ("Patna", "BR"), ("Raipur", "CG"),
    ("Panaji", "GA"), ("Gandhinagar", "GJ"), ("Chandigarh", "CH"), ("Shimla", "HP"), ("Ranchi", "JH"),
    ("Bengaluru", "KA"), ("Thiruvananthapuram", "KL"), ("Bhopal", "MP"), ("Mumbai", "MH"),
    ("Imphal", "MN"), ("Shillong", "ML"), ("Aizawl", "MZ"), ("Kohima", "NL"), ("Bhubaneswar", "OD"),
    ("Jaipur", "RJ"), ("Gangtok", "SK"), ("Chennai", "TN"), ("Hyderabad", "TS"), ("Agartala", "TR"),
    ("Lucknow", "UP"), ("Dehradun", "UK"), ("Kolkata", "WB"), ("Delhi", "DL"), ("Srinagar", "JK"),
    ("Leh", "LA"), ("Puducherry", "PY"), ("Daman", "DH"),
]


# OSM's English name where it differs from the official spelling.
PLACE_SPELLING = {"Bhubaneshwar": "Bhubaneswar"}


def log(*a):
    print(f"[{time.time() - T0:6.1f}s]", *a, flush=True)


def albers(lon, lat):
    d = math.pi / 180
    R, p1, p2, p0, l0 = PROJ["R"], PROJ["p1"] * d, PROJ["p2"] * d, PROJ["p0"] * d, PROJ["l0"] * d
    n = (math.sin(p1) + math.sin(p2)) / 2
    C = math.cos(p1) ** 2 + 2 * n * math.sin(p1)
    rho0 = R * math.sqrt(C - 2 * n * math.sin(p0)) / n
    th = n * (np.asarray(lon) * d - l0)
    rho = R * np.sqrt(C - 2 * n * np.sin(np.asarray(lat) * d)) / n
    return rho * np.sin(th), rho0 - rho * np.cos(th)


# ---- road labels ----------------------------------------------------------

REF_RE = re.compile(r"^(?:[A-Z]{2}[\s\-]+)?(NE|ME|NH|AH|MSH|SH|MDR|ODR)[\s\-_.]*0*(\d+)\s*([A-Z]{0,2})$")
REF_RANK = {"NE": 0, "ME": 1, "NH": 2, "SH": 3, "MSH": 3, "AH": 4, "MDR": 5, "ODR": 6}


def clean_ref(ref):
    """'NH44;AH 1' -> 'NH 44'. Returns '' when nothing usable is tagged."""
    best = None
    for part in ref.upper().split(";"):
        m = REF_RE.match(part.strip())
        if not m:
            continue
        kind, num, suffix = m.groups()
        cand = (REF_RANK[kind], f"{kind} {num}{suffix}")
        if best is None or cand < best:
            best = cand
    return best[1] if best else ""


def ascii_name(s):
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.replace("\u2013", "-").replace("\u2014", "-").replace("\u2019", "'")
    return s.strip() if all(ord(c) < 128 for c in s) else ""


def road_label(cls, ref, name):
    ref, name = clean_ref(ref), ascii_name(name)
    if len(name) > 40:
        name = ""
    # Expressways are known by name; highways by number.
    return (name or ref) if cls == 0 else (ref or name)


# ---- 1. roads -> links ----------------------------------------------------

def build_links():
    with np.load(CACHE / "roads.npz") as z:
        d = {k: z[k] for k in z.files}   # NpzFile re-reads an array on every access
    keep = d["cls"] <= MAX_CLASS
    counts = d["counts"]
    off = np.concatenate([[0], np.cumsum(counts)])
    refs, names = json.loads(str(d["refs"])), json.loads(str(d["names"]))
    X, Y = albers(d["lon"], d["lat"])
    _, node = np.unique(d["node_ids"], return_inverse=True)
    lon, lat = d["lon"], d["lat"]

    # True ground length of the segment starting at each vertex (the projection
    # is equal-area, so its distances are a few percent off at the edges).
    la, lo = np.radians(lat), np.radians(lon)
    h = np.sin(np.diff(la) / 2) ** 2 + np.cos(la[:-1]) * np.cos(la[1:]) * np.sin(np.diff(lo) / 2) ** 2
    seg_len = np.append(2 * PROJ["R"] * np.arcsin(np.sqrt(h)), 0.0)

    ways = np.flatnonzero(keep)
    log(f"ways kept: {len(ways):,} of {len(keep):,}")

    # How many road ends meet at each node: 2 means the road just passes through.
    starts = np.repeat(keep, counts)
    starts[off[1:] - 1] = False          # the last vertex of a way starts no segment
    pos = np.flatnonzero(starts)
    deg = np.bincount(node[pos], minlength=node.max() + 1) + np.bincount(node[pos + 1], minlength=node.max() + 1)
    is_junction = deg != 2

    four = (d["oneway"] | (d["lanes"] >= 4)) & ~d["link"]
    way_km = np.add.reduceat(np.where(starts, seg_len, 0.0), off[:-1])
    total_km = {c: float(way_km[keep & (d["cls"] == c)].sum()) for c in range(MAX_CLASS + 1)}
    four_lane_km = {c: float(way_km[keep & four & (d["cls"] == c)].sum()) for c in range(MAX_CLASS + 1)}

    labels, label_index = [""], {"": 0}
    way_label = {}

    # Cut every way at junctions into pieces; each piece keeps per-segment costs.
    pieces = []          # (node_a, node_b, slice into the global node arrays)
    piece_way = []
    ends = defaultdict(list)   # pass-through node -> pieces that end there
    for w in ways:
        a = node[off[w]:off[w + 1]]
        cuts = [0] + [i for i in range(1, len(a) - 1) if is_junction[a[i]]] + [len(a) - 1]
        for i0, i1 in zip(cuts[:-1], cuts[1:]):
            pid = len(pieces)
            pieces.append((a[i0], a[i1], off[w] + i0, off[w] + i1))
            piece_way.append(w)
            for nd in (a[i0], a[i1]):
                if not is_junction[nd]:
                    ends[nd].append(pid)
        c = int(d["cls"][w])
        lab = road_label(c, refs[w], names[w])
        if lab not in label_index:
            label_index[lab] = len(labels)
            labels.append(lab)
        way_label[w] = label_index[lab]
    log(f"pieces: {len(pieces):,}, labels: {len(labels):,}")

    def way_speeds(w):
        c = int(d["cls"][w])
        fast, slow, ramp = SPEED[c]
        if d["link"][w]:
            return ramp, ramp
        v = fast if four[w] else slow
        return v, (min(v, ORDINARY[c]) if four[w] else v)

    # Follow pass-through nodes to chain pieces into junction-to-junction runs.
    used = np.zeros(len(pieces), bool)
    runs = []
    for start in range(len(pieces)):
        if used[start]:
            continue
        a, b, _, _ = pieces[start]
        if not (is_junction[a] or is_junction[b]):
            continue  # reached later from a junction, or part of an isolated ring
        chain = []
        pid, forward = start, bool(is_junction[a])
        while True:
            used[pid] = True
            chain.append((pid, forward))
            tail = pieces[pid][1] if forward else pieces[pid][0]
            if is_junction[tail]:
                break
            nxt = [p for p in ends[tail] if p != pid]
            if len(nxt) != 1 or used[nxt[0]]:
                break
            pid = nxt[0]
            forward = pieces[pid][0] == tail
        runs.append(chain)
    log(f"runs: {len(runs):,} (isolated rings dropped: {int((~used).sum()):,} pieces)")

    # Flatten each run into vertex and per-segment arrays, then cut long runs.
    L = {k: [] for k in ("u", "v", "km", "min", "slow", "label", "geom")}
    jn_index, jn_x, jn_y, jn_lon, jn_lat = {}, [], [], [], []

    def junction(key, x, y, lo, la):
        j = jn_index.get(key)
        if j is None:
            j = jn_index[key] = len(jn_x)
            jn_x.append(x); jn_y.append(y); jn_lon.append(lo); jn_lat.append(la)
        return j

    for chain in runs:
        idx, seg_km, seg_v, seg_s, seg_l = [], [], [], [], []
        for pid, forward in chain:
            _, _, i0, i1 = pieces[pid]
            rng = np.arange(i0, i1 + 1) if forward else np.arange(i1, i0 - 1, -1)
            idx.append(rng if not idx else rng[1:])
            seg_km.append(seg_len[i0:i1] if forward else seg_len[i0:i1][::-1])
            w = piece_way[pid]
            v, s = way_speeds(w)
            n = len(rng) - 1
            seg_v += [v] * n; seg_s += [s] * n; seg_l += [way_label[w]] * n
        idx = np.concatenate(idx)
        x, y = X[idx], Y[idx]
        seg_km = np.concatenate(seg_km)
        seg_v, seg_s, seg_l = np.array(seg_v, float), np.array(seg_s, float), np.array(seg_l)
        cum = np.concatenate([[0], np.cumsum(seg_km)])
        total = cum[-1]
        if total <= 0:
            continue
        parts = max(1, math.ceil(total / MAX_LINK_KM))
        cut = [0]
        for k in range(1, parts):
            i = int(np.searchsorted(cum, total * k / parts))
            if cut[-1] < i < len(cum) - 1:
                cut.append(i)
        cut.append(len(cum) - 1)
        for i0, i1 in zip(cut[:-1], cut[1:]):
            ka = ("n", int(node[idx[i0]])) if i0 == 0 else ("c", int(idx[i0]))
            kb = ("n", int(node[idx[i1]])) if i1 == len(cum) - 1 else ("c", int(idx[i1]))
            ua = junction(ka, x[i0], y[i0], lon[idx[i0]], lat[idx[i0]])
            ub = junction(kb, x[i1], y[i1], lon[idx[i1]], lat[idx[i1]])
            if ua == ub:
                continue
            km = seg_km[i0:i1]
            L["u"].append(ua); L["v"].append(ub)
            L["km"].append(km.sum())
            L["min"].append((km / seg_v[i0:i1]).sum() * 60)
            L["slow"].append((km / seg_s[i0:i1]).sum() * 60)
            L["label"].append(int(np.bincount(seg_l[i0:i1], weights=km).argmax()))
            L["geom"].append(np.column_stack([x[i0:i1 + 1], y[i0:i1 + 1]]))

    J = {"x": np.array(jn_x), "y": np.array(jn_y), "lon": np.array(jn_lon), "lat": np.array(jn_lat)}
    for k in ("u", "v", "label"):
        L[k] = np.array(L[k], np.int64)
    for k in ("km", "min", "slow"):
        L[k] = np.array(L[k], np.float64)
    log(f"links: {len(L['u']):,}, junctions: {len(J['x']):,}, km: {L['km'].sum():,.0f}")
    stats = {
        "osm_date": str(d["timestamp"]),
        "km_by_class": {str(c): round(total_km[c]) for c in sorted(total_km)},
        "four_lane_km_by_class": {str(c): round(four_lane_km[c]) for c in sorted(four_lane_km)},
    }
    return J, L, labels, stats


def largest_component(J, L, labels):
    nj = len(J["x"])
    g = coo_matrix((np.ones(len(L["u"])), (L["u"], L["v"])), shape=(nj, nj))
    _, comp = connected_components(g, directed=False)
    sizes = np.bincount(comp, weights=None)
    km_by_comp = np.bincount(comp[L["u"]], weights=L["km"], minlength=len(sizes))
    main = int(km_by_comp.argmax())
    keep_l = comp[L["u"]] == main
    dropped = L["km"][~keep_l].sum()
    log(f"components: {len(sizes):,}; dropped {dropped:,.0f} km ({dropped / L['km'].sum():.2%}) not connected to the main network")
    keep_j = comp == main
    remap = np.full(nj, -1, np.int64)
    remap[keep_j] = np.arange(keep_j.sum())
    for k in J:
        J[k] = J[k][keep_j]
    geom = [g for g, k in zip(L["geom"], keep_l) if k]
    for k in ("u", "v", "km", "min", "slow", "label"):
        L[k] = L[k][keep_l]
    L["u"], L["v"], L["geom"] = remap[L["u"]], remap[L["v"]], geom
    # Drop labels no surviving link uses.
    used = np.unique(L["label"])
    relabel = np.zeros(len(labels), np.int64)
    relabel[used] = np.arange(len(used))
    L["label"] = relabel[L["label"]]
    return [labels[i] for i in used], float(dropped)


# ---- 2. shapes ------------------------------------------------------------

def encode_geometry(J, L, x0, y0):
    """Simplify each link and store its interior vertices as int16 steps."""
    simp = shapely.simplify(shapely.from_ragged_array(
        shapely.GeometryType.LINESTRING,
        np.concatenate(L["geom"]),
        (np.concatenate([[0], np.cumsum([len(g) for g in L["geom"]])]),),
    ), SIMPLIFY_KM, preserve_topology=False)
    jq = np.column_stack([np.round((J["x"] - x0) / Q), np.round((J["y"] - y0) / Q)]).astype(np.int64)
    gcnt = np.zeros(len(L["u"]), np.uint16)
    steps = []
    for l, line in enumerate(simp):
        c = shapely.get_coordinates(line)
        q = np.column_stack([np.round((c[:, 0] - x0) / Q), np.round((c[:, 1] - y0) / Q)]).astype(np.int64)
        q[0], q[-1] = jq[L["u"][l]], jq[L["v"][l]]
        # drop vertices that quantise onto their predecessor
        keep = np.ones(len(q), bool)
        keep[1:] = np.any(np.diff(q, axis=0) != 0, axis=1)
        keep[-1] = True
        q = q[keep]
        inner = np.diff(q, axis=0)[:-1] if len(q) > 2 else np.zeros((0, 2), np.int64)
        gcnt[l] = len(inner)
        steps.append(inner)
    gd = np.concatenate(steps).astype(np.int64)
    assert np.abs(gd).max() < 32767
    return jq, gcnt, gd.astype(np.int16).ravel()


# ---- 3. states, weights, places -------------------------------------------

def load_state_polygons():
    polys, idx = [], []
    for s in json.loads((CACHE / "states.json").read_text()):
        code = s["iso"].replace("IN-", "")
        if code not in STATE_INDEX:
            continue
        poly = shapely.geometry.shape(s["geometry"])
        shapely.prepare(poly)
        polys.append(poly)
        idx.append(STATE_INDEX[code])
    missing = sorted(set(STATE_INDEX) - {STATES[i][0] for i in idx})
    log(f"state polygons: {len(polys)}; none for {missing}")
    return polys, np.array(idx)


def geonames_arunachal_tree():
    pts = []
    with open(CACHE / "IN.txt", encoding="utf8") as f:
        for r in csv.reader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
            if r[6] == "P" and r[10]:
                pts.append((float(r[5]), float(r[4]), r[10] == GEONAMES_ARUNACHAL))
    a = np.array(pts)
    x, y = albers(a[:, 0], a[:, 1])
    return cKDTree(np.column_stack([x, y])), a[:, 2].astype(bool)


def assign_states(lon, lat, polys, poly_state, gn_tree, gn_is_ar):
    """State index per point; -1 where the point is outside India."""
    out = np.full(len(lon), -1, np.int64)
    for poly, si in zip(polys, poly_state):
        x0, y0, x1, y1 = poly.bounds
        cand = np.flatnonzero((out < 0) & (lon >= x0) & (lon <= x1) & (lat >= y0) & (lat <= y1))
        if len(cand):
            hit = shapely.contains_xy(poly, lon[cand], lat[cand])
            out[cand[hit]] = si
    miss = np.flatnonzero(out < 0)
    if len(miss):
        x, y = albers(lon[miss], lat[miss])
        dist, near = gn_tree.query(np.column_stack([x, y]))
        ar = gn_is_ar[near] & (dist < 30)
        out[miss[ar]] = STATE_INDEX["AR"]
    return out


def raster_cells():
    with rasterio.open(CACHE / "ind_pop_1km.tif") as r:
        a = r.read(1)
        rows, cols = np.nonzero(a != r.nodata)
        res = r.res[0]
        lon = r.bounds.left + (cols + 0.5) * res
        lat = r.bounds.top - (rows + 0.5) * res
    pop = a[rows, cols].astype(np.float64)
    km_per_deg = math.pi * PROJ["R"] / 180
    area = (res * km_per_deg) ** 2 * np.cos(np.radians(lat))
    x, y = albers(lon, lat)
    return x, y, pop, area


def junction_weights(J, cx, cy, cpop, carea):
    tree = cKDTree(np.column_stack([J["x"], J["y"]]))
    dist, near = tree.query(np.column_stack([cx, cy]), workers=-1)
    ok = dist <= MAX_CELL_KM
    nj = len(J["x"])
    jpop = np.bincount(near[ok], weights=cpop[ok], minlength=nj)
    jarea = np.bincount(near[ok], weights=carea[ok], minlength=nj)
    log(f"weights: {cpop[ok].sum() / 1e6:,.1f} M people and {carea[ok].sum() / 1e6:.3f} M km2 on the network; "
        f"left out {cpop[~ok].sum() / 1e3:,.0f} k people, {carea[~ok].sum():,.0f} km2 (beyond {MAX_CELL_KM:.0f} km)")
    log(f"  farthest counted cell: {dist[ok].max():.0f} km from a junction; median {np.median(dist[ok]):.1f} km")
    return jpop, jarea, {"people": float(cpop[ok].sum()), "km2": float(carea[ok].sum()),
                         "left_out_people": float(cpop[~ok].sum()), "left_out_km2": float(carea[~ok].sum())}


def build_places(J, polys, poly_state, gn_tree, gn_is_ar, cx, cy, cpop, carea):
    raw = json.loads((CACHE / "places.json").read_text())
    names, lon, lat, tagged = [], [], [], []
    for p in raw:
        nm = ascii_name(p["name"])
        nm = PLACE_SPELLING.get(nm, nm)
        if not nm:
            continue
        try:
            tag = float(p["population"].replace(",", ""))
        except ValueError:
            tag = 0.0
        names.append(nm); lon.append(p["lon"]); lat.append(p["lat"])
        tagged.append(tag if p["place"] == "city" else 0.0)
    lon, lat, tagged = np.array(lon), np.array(lat), np.array(tagged)
    st = assign_states(lon, lat, polys, poly_state, gn_tree, gn_is_ar)
    px, py = albers(lon, lat)
    size = np.zeros(len(names))
    cells = np.column_stack([cx, cy])
    dense = (cpop / carea) >= URBAN_DENSITY

    # Sizes come from the population grid, not from OSM or GeoNames population
    # tags, many of which hold district totals. Tags are only used to decide
    # which of two neighbouring cities a built-up cell belongs to.
    #
    # Step 1: each city-dense cell goes to a major city within reach, the pull
    # of a city growing with the cube root of its tagged population, so that
    # Delhi is not carved up by New Delhi, Noida and Ghaziabad.
    major = np.flatnonzero(tagged >= MAJOR_CITY_TAG)
    pull = (tagged[major] / 1e6) ** (1 / 3)
    k = min(8, len(major))
    d, nb = cKDTree(np.column_stack([px[major], py[major]])).query(cells[dense], k=k, workers=-1)
    eff = np.where(d <= CITY_REACH_KM, d / pull[nb], np.inf)
    best = eff.argmin(axis=1)
    hit = np.isfinite(eff[np.arange(len(eff)), best])
    claimed = np.zeros(len(cx), bool)
    claimed[np.flatnonzero(dense)[hit]] = True
    np.add.at(size, major[nb[np.arange(len(nb)), best][hit]], cpop[dense][hit])

    # Step 2: what is left goes to the nearest place of any kind, counted where
    # the ground is city-dense or within 3 km. A suburb inside a major city's
    # area keeps only its own 3 km.
    is_major = np.zeros(len(names), bool)
    is_major[major] = True
    dist, near = cKDTree(np.column_stack([px, py])).query(cells, workers=-1)
    ok = np.where(claimed, (dist <= 3) & ~is_major[near], (dist <= 3) | (dense & (dist <= PLACE_REACH_KM)))
    size += np.bincount(near[ok], weights=cpop[ok], minlength=len(names))

    jtree = cKDTree(np.column_stack([J["x"], J["y"]]))
    jd, _ = jtree.query(np.column_stack([px, py]))

    order = np.argsort(-size)
    seen, out = set(), []
    dropped = Counter()
    for i in order:
        if st[i] < 0:
            dropped["outside India"] += 1
            continue
        if jd[i] > 60:
            dropped["no road within 60 km"] += 1
            continue
        key = (names[i].lower(), int(st[i]))
        if key in seen:
            dropped["duplicate name in state"] += 1
            continue
        seen.add(key)
        out.append([names[i], int(st[i]), int(round(size[i])), round(float(lon[i]), 4), round(float(lat[i]), 4)])
    log(f"places: {len(out):,} kept; dropped {dict(dropped)}")
    log("  largest: " + ", ".join(f"{c[0]} {c[2] / 1e6:.1f}M" for c in out[:150]))
    log("  size cut-offs: " + ", ".join(f"#{n} {out[n - 1][2]:,}" for n in (500, 1000, 2000, 4000) if n <= len(out)))

    lookup = {(c[0], STATES[c[1]][0]): i for i, c in enumerate(out)}
    caps = []
    for name, code in CAPITALS:
        if (name, code) not in lookup:
            sys.exit(f"capital not found in places: {name}, {code}")
        caps.append(lookup[(name, code)])
    return out, caps


# ---- 4. write -------------------------------------------------------------

def write(header, arrays):
    blobs, table, pos = [], [], 0
    for name, arr in arrays:
        raw = np.ascontiguousarray(arr).tobytes()
        table.append([name, str(arr.dtype), pos, int(arr.size)])
        pad = (-len(raw)) % 8
        blobs.append(raw + b"\0" * pad)
        pos += len(raw) + pad
    header["arrays"] = table
    hj = json.dumps(header, separators=(",", ":"), ensure_ascii=True).encode()
    body = struct.pack("<I", len(hj)) + hj
    body += b"\0" * ((-len(body)) % 8) + b"".join(blobs)
    OUT.parent.mkdir(exist_ok=True)
    with open(OUT, "wb") as f:
        with gzip.GzipFile(fileobj=f, mode="wb", compresslevel=9, mtime=0) as g:
            g.write(body)
    log(f"wrote {OUT} ({OUT.stat().st_size / 1e6:.2f} MB gzipped, {len(body) / 1e6:.2f} MB raw)")


def main():
    J, L, labels, stats = build_links()
    labels, dropped_km = largest_component(J, L, labels)
    assert len(labels) < 65536

    x0, y0 = math.floor(J["x"].min()) - 1.0, math.floor(J["y"].min()) - 1.0
    assert (J["x"].max() - x0) / Q < 65535 and (J["y"].max() - y0) / Q < 65535
    jq, gcnt, gd = encode_geometry(J, L, x0, y0)
    log(f"shape vertices: {len(gd) // 2:,} interior")

    polys, poly_state = load_state_polygons()
    gn_tree, gn_is_ar = geonames_arunachal_tree()
    jstate = assign_states(J["lon"], J["lat"], polys, poly_state, gn_tree, gn_is_ar)
    outside = jstate < 0
    if outside.any():
        # Road stubs that cross the border: give them the state they connect to.
        inside = np.flatnonzero(~outside)
        _, near = cKDTree(np.column_stack([J["x"][inside], J["y"][inside]])).query(
            np.column_stack([J["x"][outside], J["y"][outside]]))
        jstate[outside] = jstate[inside[near]]
    log(f"junction states: {int(outside.sum()):,} outside every polygon, assigned to the nearest state")
    log("  junctions per state: " + ", ".join(f"{STATES[i][0]} {n}" for i, n in enumerate(np.bincount(jstate, minlength=len(STATES)))))

    cx, cy, cpop, carea = raster_cells()
    jpop, jarea, wstats = junction_weights(J, cx, cy, cpop, carea)
    cities, capitals = build_places(J, polys, poly_state, gn_tree, gn_is_ar, cx, cy, cpop, carea)

    header = {
        "version": 1,
        "osm_date": stats.pop("osm_date"),
        "proj": PROJ, "Q": Q, "x0": x0, "y0": y0,
        "nj": len(J["x"]), "nl": len(L["u"]), "nv": int(len(gd) // 2),
        "states": STATES,
        "names": labels,
        "cities": cities,
        "capitals": capitals,
        "speeds": {"classes": ["expressway", "national highway", "state highway"],
                   "kmh": {str(k): v for k, v in SPEED.items() if k <= MAX_CLASS},
                   "ordinary_kmh": {str(k): v for k, v in ORDINARY.items() if k <= MAX_CLASS}},
        "stats": {**stats, **wstats, "network_km": round(float(L["km"].sum())), "dropped_km": round(dropped_km)},
    }
    arrays = [
        ("jx", jq[:, 0].astype(np.uint16)), ("jy", jq[:, 1].astype(np.uint16)),
        ("jstate", jstate.astype(np.uint8)),
        ("jarea", np.round(jarea, 1).astype(np.float32)), ("jpop", np.round(jpop).astype(np.float32)),
        ("lu", L["u"].astype(np.uint32)), ("lv", L["v"].astype(np.uint32)),
        ("lt", L["min"].astype(np.float32)), ("lk", L["km"].astype(np.float32)),
        ("lslow", L["slow"].astype(np.float32)),
        ("lname", L["label"].astype(np.uint16)),
        ("gcnt", gcnt), ("gd", gd),
    ]
    write(header, arrays)
    log("stats: " + json.dumps(header["stats"]))


if __name__ == "__main__":
    T0 = time.time()
    main()
