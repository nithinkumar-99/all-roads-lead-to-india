#!/usr/bin/env bash
# Fetch the three source files the build needs into data-build/cache/ (about 1.8 GB).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p cache
cd cache

get() { [ -s "$2" ] || curl -L --fail --retry 4 -o "$2" "$1"; }

get https://download.geofabrik.de/asia/india-latest.osm.pbf india-latest.osm.pbf
get https://data.worldpop.org/GIS/Population/Global_2000_2020_1km_UNadj/2020/IND/ind_ppp_2020_1km_Aggregated_UNadj.tif ind_pop_1km.tif
get https://download.geonames.org/export/dump/IN.zip IN.zip
[ -s IN.txt ] || unzip -o IN.zip IN.txt
