"""Pull the major roads, state boundaries and towns out of an OpenStreetMap extract.

Reads cache/india-latest.osm.pbf and writes
  cache/roads.npz     one record per OSM way: class, flags, tags, node ids, coordinates
  cache/states.json   one polygon set per state or union territory (admin_level=4)
  cache/places.json   every node tagged place=city or place=town

This is the slow step (it scans the whole extract once per output), so
build_network.py works from these three files and never touches the .pbf.
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import osmium

CACHE = Path(__file__).parent / "cache"
PBF = CACHE / "india-latest.osm.pbf"

# OSM tagging convention in India: expressways are motorway, National Highways
# are trunk, State Highways are primary, major district roads are secondary.
CLASSES = {"motorway": 0, "trunk": 1, "primary": 2, "secondary": 3}


def extract_roads():
    values = list(CLASSES) + [c + "_link" for c in CLASSES]
    fp = (
        osmium.FileProcessor(str(PBF))
        .with_locations()
        .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
        .with_filter(osmium.filter.TagFilter(*[("highway", v) for v in values]))
    )
    cls, link, oneway, lanes, refs, names = [], [], [], [], [], []
    node_ids, lons, lats, counts = [], [], [], []
    skipped = 0
    for w in fp:
        tags = w.tags
        if tags.get("access") in ("no", "private") or tags.get("area") == "yes":
            skipped += 1
            continue
        hw = tags["highway"]
        base = hw[:-5] if hw.endswith("_link") else hw
        ids, xs, ys = [], [], []
        for n in w.nodes:
            if n.location.valid():
                ids.append(n.ref)
                xs.append(n.location.lon)
                ys.append(n.location.lat)
        if len(ids) < 2:
            skipped += 1
            continue
        ow = tags.get("oneway", "")
        is_oneway = ow in ("yes", "1", "true", "-1") or (base == "motorway" and ow != "no") or tags.get("junction") == "roundabout"
        try:
            ln = int(float(tags.get("lanes", "0").split(";")[0]))
        except ValueError:
            ln = 0
        cls.append(CLASSES[base])
        link.append(hw.endswith("_link"))
        oneway.append(is_oneway)
        lanes.append(min(ln, 255))
        refs.append(tags.get("ref", ""))
        names.append(tags.get("name:en") or tags.get("name", ""))
        node_ids.extend(ids)
        lons.extend(xs)
        lats.extend(ys)
        counts.append(len(ids))
    # When the extract was cut, e.g. "2026-12-04T21:20:00Z".
    stamp = osmium.io.Reader(str(PBF)).header().get("osmosis_replication_timestamp") or ""
    np.savez_compressed(
        CACHE / "roads.npz",
        timestamp=np.array(stamp),
        cls=np.array(cls, np.uint8),
        link=np.array(link, bool),
        oneway=np.array(oneway, bool),
        lanes=np.array(lanes, np.uint8),
        counts=np.array(counts, np.int32),
        node_ids=np.array(node_ids, np.int64),
        lon=np.array(lons, np.float64),
        lat=np.array(lats, np.float64),
        refs=np.array(json.dumps(refs)),
        names=np.array(json.dumps(names)),
    )
    print(f"roads: {len(cls):,} ways, {len(node_ids):,} nodes, {skipped:,} skipped")


def extract_states():
    fp = (
        osmium.FileProcessor(str(PBF))
        .with_areas(osmium.filter.TagFilter(("admin_level", "4")))
        .with_filter(osmium.filter.TagFilter(("admin_level", "4")))
        .with_filter(osmium.filter.GeoInterfaceFilter())
    )
    out = []
    for o in fp:
        if not o.is_area() or o.tags.get("boundary") != "administrative":
            continue
        geo = o.__geo_interface__
        out.append(
            {
                "name": o.tags.get("name:en") or o.tags.get("name", ""),
                "iso": o.tags.get("ISO3166-2", ""),
                "geometry": geo["geometry"],
            }
        )
        print("  state:", out[-1]["name"], out[-1]["iso"])
    (CACHE / "states.json").write_text(json.dumps(out))
    print(f"states: {len(out)}")


def extract_places():
    fp = (
        osmium.FileProcessor(str(PBF), osmium.osm.NODE)
        .with_filter(osmium.filter.TagFilter(("place", "city"), ("place", "town")))
    )
    out = []
    for n in fp:
        t = n.tags
        name = t.get("name:en") or t.get("name", "")
        if not name:
            continue
        out.append(
            {
                "name": name,
                "place": t["place"],
                "population": t.get("population", ""),
                "capital": t.get("capital", ""),
                "lon": n.location.lon,
                "lat": n.location.lat,
            }
        )
    (CACHE / "places.json").write_text(json.dumps(out, ensure_ascii=False))
    print(f"places: {len(out):,}")


if __name__ == "__main__":
    what = sys.argv[1:] or ["roads", "states", "places"]
    for name in what:
        t0 = time.time()
        {"roads": extract_roads, "states": extract_states, "places": extract_places}[name]()
        print(f"{name} done in {time.time() - t0:.0f} s")
