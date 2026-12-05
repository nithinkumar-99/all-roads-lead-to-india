# All Roads Lead To India

**[Open the map →](https://nithinkumar-99.github.io/all-roads-lead-to-india/)**

Every highway on the Indian mainland, redrawn as the path people actually take. Pick a destination and the country gathers itself into a tree of routes — thick where many travellers would drive, thin where few would. It looks less like a road atlas and more like a river system flowing into one city.

<p align="center">
  <img src="docs/social-preview.png" alt="All Roads Lead To India — every highway drawn as the route people take" width="100%">
</p>

An India edition of [All Roads Lead To](https://all-roads-lead-to.netlify.app/) (United States), after Arterial Mapping’s *All Roads Lead to Richmond*. The idea is shared; the code and the road network here are written from scratch.

---

## Four maps in one

| | |
| --- | --- |
| **One destination** | The quickest drive from everywhere else into one place. Coloured branches are named for the roads their trunks follow — Delhi–Vadodara Expressway, Ganga Expressway, NH 44. |
| **Catchments** | Rival cities split the country. Every junction goes to the city it reaches first. Seed with the biggest cities, the state capitals, or your own picks. |
| **Meet up** | The fairest place for a group to meet, and everyone’s route there. Shortest longest drive, or least total driving. |
| **Four-lane effect** | How much expressways and divided highways shorten each drive — India’s counterpart to an “interstate effect” map. |

Route by **time** or **distance**. Weigh lines by **people** or **land area**. Draw the poster in **day**, **night**, or **ink**. Play the country arriving at the destination, record a video, or export a print-size PNG.

<p align="center">
  <img src="docs/delhi.png" alt="Fastest driving routes to Delhi" width="48%">
  &nbsp;
  <img src="docs/catchments.png" alt="Catchments of the 40 biggest cities" width="48%">
</p>
<p align="center">
  <img src="docs/meet.png" alt="Meet up for six metros near Hinganghat" width="48%">
  &nbsp;
  <img src="docs/four-lane.png" alt="Four-lane effect for drives to Delhi" width="48%">
</p>

Live site: **[nithinkumar-99.github.io/all-roads-lead-to-india](https://nithinkumar-99.github.io/all-roads-lead-to-india/)** · try `#mumbai-mh`, `#catchments`, `#capitals`, `#meet`, `#four-lane`.

---

## A few numbers

| | |
| --- | --- |
| Network | **368,441 km** of expressways, national highways and state highways |
| Graph | **144,069** junctions · **195,288** links |
| People on the network | **1.38 billion** (WorldPop 2020) |
| Half of India to Delhi | **14 h 56 m** on the fastest tree |
| Four-lane saving to Delhi | **7 h 11 m** on the average drive (**31%**) |
| Data file | One **4.7 MB** download; a full route tree takes about **100 ms** in the browser |

Sanity checks against known journeys (fastest time / shortest distance): Delhi→Mumbai 17 h 02 m / 1,326 km · Delhi→Kolkata 18 h 54 m / 1,431 km · Chennai→Bengaluru 4 h 57 m / 325 km. Times are optimistic — no traffic, hills or turn costs. Distances are close to real ones.

---

## Run it locally

Static site. No build step, no npm install.

```bash
git clone https://github.com/nithinkumar-99/all-roads-lead-to-india.git
cd all-roads-lead-to-india
python3 -m http.server 8000
# open http://localhost:8000
```

Browsers block modules and `fetch` on `file://`, so a tiny local server is required.

<p align="center">
  <img src="docs/app.png" alt="The app: controls on the left, poster on the right" width="90%">
</p>

---

## Rebuild the network

Needs Python 3 and about 2 GB of disk for the OpenStreetMap extract.

```bash
pip install -r data-build/requirements.txt
data-build/download.sh              # Geofabrik India, WorldPop, GeoNames
python3 data-build/extract_osm.py   # ~2.5 minutes
python3 data-build/build_network.py # ~20 seconds → data/india-roads.bin
python3 data-build/check_network.py # optional SciPy cross-check
```

Speeds, road classes and other choices live as constants at the top of `data-build/build_network.py`.

---

## What to keep in mind

- **Times are estimates** from road class alone (expressway 90 km/h, NH 70/50, SH 55/40). Real drives are slower, mountain roads much more so.
- **District roads are left out.** The map is expressways, national highways and state highways.
- **The islands are left out.** Andaman & Nicobar and Lakshadweep have no road link to the mainland (~449,000 people).
- **Roads are treated as two-way.** One-way carriageways are not enforced at this scale.
- **City sizes are estimated** from the population grid around each place (OSM tags often hold district totals). That only affects the “biggest cities” ordering in Catchments.
- **0.8% of road length** (3,062 km) is dropped as disconnected from the main network in OSM.
- Road data as of **4 December 2026** (Geofabrik India extract).

---

## Layout

```
index.html            page and controls
css/style.css
js/main.js            state, controls, animation, export
js/maps.js            the four maps
js/routing.js         Dijkstra and flow
js/poster.js          canvas drawing
js/data.js            network loader
js/geo.js             Albers projection for India
js/format.js
data/india-roads.bin  the built network
data-build/           how to rebuild it
docs/                 README images and social preview
```

---

## Data & credits

- Roads, place names and state boundaries © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). `data/india-roads.bin` is derived from that database and is available under the same licence.
- Population: [WorldPop](https://www.worldpop.org/) 2020, CC BY 4.0.
- [GeoNames](https://www.geonames.org/), CC BY 4.0 — used only to place Arunachal Pradesh.
- Idea: Arterial Mapping’s *All Roads Lead to Richmond*, and the US edition at [all-roads-lead-to.netlify.app](https://all-roads-lead-to.netlify.app/).
