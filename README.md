# All Roads Lead To India

A map of India drawn from routes instead of roads. Pick a destination and every
highway junction on the mainland routes to it; each road is drawn as thick as
the number of people whose quickest drive uses it. The result looks like a
river system with the destination at its mouth.

![Fastest driving routes to Delhi](docs/delhi.png)

It is an India edition of [All Roads Lead To](https://all-roads-lead-to.netlify.app/),
which covers the United States, and both follow Arterial Mapping's
"All Roads Lead to Richmond". The code here is written from scratch; only the
idea is shared.

## What it does

| Map | What it shows |
| --- | --- |
| One destination | The tree of quickest routes into one place, with its biggest branches coloured and named after the road they follow. |
| Catchments | Several rival cities split the country; each place goes to the city it reaches first. Use the biggest cities, the state capitals, or your own picks. |
| Meet up | The fairest place for a group of travellers to meet, and everyone's route there. |
| Four-lane effect | How much expressways and divided highways shorten each drive to the destination. |

Every map can route by time or by distance, weigh roads by people or by land
area, and be drawn in three poster styles. "Play arrival" animates the country
arriving at the destination, "Record video" saves that as a WebM, and
"Make print-size image" saves a 3600 × 4500 px PNG.

Clicking the map sets the destination, or adds and removes a city or traveller,
depending on the mode. The address bar keeps the current map: `#mumbai-mh`,
`#catchments`, `#capitals`, `#meet`, `#four-lane`.

![Catchments of the 40 biggest cities](docs/catchments.png)

## Run it

It is a static site with no build step and no dependencies. Serve the folder
with anything:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

It will not work from `file://`, because browsers block module scripts and
`fetch` there. To publish it, point any static host (GitHub Pages, Netlify,
Vercel, Cloudflare Pages) at the repository root.

The road network is one 4.7 MB file, `data/india-roads.bin`, which the browser
downloads once and routes on directly. A full route tree takes about 100 ms.

## The network

| | |
| --- | --- |
| Junctions | 144,069 |
| Road links | 195,288 |
| Length | 368,441 km (16,468 km expressway, 185,808 km national highway, 169,275 km state highway, access ramps included) |
| People on the network | 1,379.6 million |
| Road data | OpenStreetMap, extract of 4 December 2026 |

Roads come from OpenStreetMap, using the tagging convention followed in India:
`motorway` is an expressway, `trunk` a National Highway, `primary` a State
Highway. District roads (`secondary` and below) are left out.

Travel time is estimated from the road class alone:

| km/h | Four-lane | Two-lane | Ramps |
| --- | --- | --- | --- |
| Expressway | 90 | 90 | 45 |
| National Highway | 70 | 50 | 40 |
| State Highway | 55 | 40 | 35 |

A road counts as four-lane when it is mapped as a one-way carriageway or tagged
with four or more lanes. The four-lane effect map compares these times with
what they would be if every four-lane road ran at the two-lane speed
(50 km/h for expressways and National Highways, 40 for State Highways).

People come from the WorldPop 2020 grid (1 km, adjusted to UN totals). Each
grid cell is given to its nearest junction.

## What to keep in mind

- **Times are optimistic.** There is no traffic, no terrain and no cost for
  turns or towns. Delhi to Mumbai comes out at 17 h 02 m and Delhi to Leh at
  16 h 07 m; real drives are slower, mountain roads much more so. Distances are
  close to real ones (Delhi to Mumbai 1,326 km, Chennai to Bengaluru 325 km).
- **Every road can be driven both ways.** One-way carriageways are not
  enforced, which matters little at this scale because the paired carriageway
  is alongside.
- **The islands are left out.** Andaman and Nicobar and Lakshadweep have no
  road link to the mainland; that is about 449,000 people.
- **0.8% of road length is dropped** (3,062 km) because it is not connected to
  the main network in OpenStreetMap.
- **City sizes are estimates.** They are counted from the population grid
  around each place, because population tags in OpenStreetMap often hold
  district totals. Towns in the densely settled Ganges plain and Bengal come
  out too large (Asansol at 2.5 million), and spread-out cities such as those
  in Kerala too small. This affects the order of the "biggest cities" in
  Catchments, not the routing.
- **Arunachal Pradesh** has no usable state boundary in the extract, so its
  junctions are assigned from the nearest GeoNames place instead.
- **Boundaries** follow the Geofabrik India extract. The map draws roads only,
  no borders.

## Rebuild the data

Needs Python 3 (built with 3.12) and about 2 GB of disk.

```bash
pip install -r data-build/requirements.txt
data-build/download.sh                  # 1.8 GB into data-build/cache/
python3 data-build/extract_osm.py       # about 2.5 minutes
python3 data-build/build_network.py     # about 20 seconds, writes data/india-roads.bin
python3 data-build/check_network.py     # optional: route with SciPy and print known drives
```

`extract_osm.py` pulls the roads, state boundaries and towns out of the
OpenStreetMap extract. `build_network.py` joins the roads into a graph, keeps
the largest connected piece, simplifies the shapes, assigns people and land to
junctions, sizes the towns and writes the file. The speeds, road classes and
other choices are constants at the top of `build_network.py`.

`check_network.py` routes on the built file with SciPy rather than the app's
own router. For Delhi it gives the same figures the poster prints: half of the
people within 14 h 56 m, the farthest 42 h 19 m away, and a four-lane saving
of 7 h 11 m on the average drive.

## Layout

```
index.html            page and controls
css/style.css         page styles
js/main.js            state, controls, animation, export
js/maps.js            the four maps: what to route and how to colour it
js/routing.js         Dijkstra and flow accumulation
js/poster.js          canvas drawing
js/data.js            loads and decodes the network file
js/geo.js             Albers projection for India, bearings, slugs
js/format.js          times and distances as text
data/india-roads.bin  the built network
data-build/           scripts that build it
```

## Data and credits

- Roads, place names and state boundaries © [OpenStreetMap](https://www.openstreetmap.org/copyright)
  contributors, under the Open Database License. `data/india-roads.bin` is
  derived from that database and is available under the same licence.
- Population: [WorldPop](https://www.worldpop.org/) 2020, CC BY 4.0.
- [GeoNames](https://www.geonames.org/), CC BY 4.0, used only to place
  Arunachal Pradesh.
- Idea: Arterial Mapping's "All Roads Lead to Richmond", and the US edition
  at [all-roads-lead-to.netlify.app](https://all-roads-lead-to.netlify.app/).
