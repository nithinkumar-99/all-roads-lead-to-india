import { makeProjection, slugify } from "./geo.js";

// data/india-roads.bin, once gunzipped:
//   uint32 n            length of the JSON header
//   n bytes             header (states, cities, road names, array table, ...)
//   padding to 8 bytes
//   typed arrays        each at header.arrays[i] = [name, dtype, byteOffset, length]
//
// Per junction: jx, jy (position in units of header.Q km from x0, y0), jstate,
//               jarea (km2 of land nearest this junction), jpop (people likewise)
// Per link:     lu, lv (end junctions), lk (km), lt (minutes), lslow (minutes if
//               four-lane roads were ordinary ones), lname (index into names),
//               gcnt (number of shape points between the two ends)
// gd:           the shape points, as int16 (dx, dy) steps from the previous point,
//               starting at junction lu
const TYPES = { uint8: Uint8Array, uint16: Uint16Array, int16: Int16Array, uint32: Uint32Array, float32: Float32Array };

async function gunzipIfNeeded(buf) {
  const magic = new Uint8Array(buf, 0, 2);
  // A server may already have decoded it; only gunzip what is still gzip.
  if (magic[0] !== 0x1f || magic[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export async function loadNetwork(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const buf = await gunzipIfNeeded(await res.arrayBuffer());

  const n = new DataView(buf).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
  let base = 4 + n;
  while (base % 8) base++;
  const A = {};
  for (const [name, dtype, offset, length] of header.arrays) A[name] = new TYPES[dtype](buf, base + offset, length);

  const { nj, nl, Q, x0, y0 } = header;
  const jx = new Float32Array(nj);
  const jy = new Float32Array(nj);
  for (let i = 0; i < nj; i++) {
    jx[i] = x0 + A.jx[i] * Q;
    jy[i] = y0 + A.jy[i] * Q;
  }

  // Adjacency in compressed-row form: links at junction i are adjPtr[i]..adjPtr[i+1].
  const adjPtr = new Int32Array(nj + 1);
  for (let l = 0; l < nl; l++) {
    adjPtr[A.lu[l] + 1]++;
    adjPtr[A.lv[l] + 1]++;
  }
  for (let i = 0; i < nj; i++) adjPtr[i + 1] += adjPtr[i];
  const fill = adjPtr.slice(0, nj);
  const adjTo = new Int32Array(2 * nl);
  const adjLink = new Int32Array(2 * nl);
  for (let l = 0; l < nl; l++) {
    const u = A.lu[l];
    const v = A.lv[l];
    adjTo[fill[u]] = v;
    adjLink[fill[u]++] = l;
    adjTo[fill[v]] = u;
    adjLink[fill[v]++] = l;
  }

  // Full polyline per link, both end junctions included: vertices gOff[l]..gOff[l+1].
  const gOff = new Int32Array(nl + 1);
  for (let l = 0; l < nl; l++) gOff[l + 1] = gOff[l] + A.gcnt[l] + 2;
  const gx = new Float32Array(gOff[nl]);
  const gy = new Float32Array(gOff[nl]);
  for (let l = 0, k = 0, s = 0; l < nl; l++) {
    const u = A.lu[l];
    const v = A.lv[l];
    let qx = A.jx[u];
    let qy = A.jy[u];
    gx[k] = jx[u];
    gy[k++] = jy[u];
    for (let i = 0; i < A.gcnt[l]; i++, s += 2) {
      qx += A.gd[s];
      qy += A.gd[s + 1];
      gx[k] = x0 + qx * Q;
      gy[k++] = y0 + qy * Q;
    }
    gx[k] = jx[v];
    gy[k++] = jy[v];
  }

  const proj = makeProjection(header.proj);
  const states = header.states.map(([code, name]) => ({ code, name }));
  const cities = header.cities.map(([name, st, pop, lon, lat]) => {
    const [x, y] = proj.forward(lon, lat);
    const state = states[st];
    return {
      name, pop, lon, lat, x, y,
      stateIndex: st,
      code: state.code,
      label: `${name}, ${state.code}`,
      // "Delhi, Delhi" reads badly on a poster.
      title: name === state.name ? name : `${name}, ${state.name}`,
      slug: slugify(`${name}-${state.code}`),
    };
  });
  const citiesBySlug = new Map();
  for (const c of cities) if (!citiesBySlug.has(c.slug)) citiesBySlug.set(c.slug, c);

  return {
    header, proj, states, cities, citiesBySlug,
    capitals: header.capitals.map((i) => cities[i]),
    names: header.names,
    nj, nl, jx, jy,
    jstate: A.jstate, jarea: A.jarea, jpop: A.jpop,
    lu: A.lu, lv: A.lv, lt: A.lt, lk: A.lk, lslow: A.lslow, lname: A.lname,
    adjPtr, adjTo, adjLink, gOff, gx, gy,
  };
}

export function nearestJunction(net, x, y) {
  const { nj, jx, jy } = net;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < nj; i++) {
    const dx = jx[i] - x;
    const dy = jy[i] - y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// Nearest listed city within maxKm, or null.
export function nearestCity(net, x, y, maxKm) {
  let best = null;
  let bestD = maxKm * maxKm;
  for (const c of net.cities) {
    const d = (c.x - x) ** 2 + (c.y - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

// The place people would name a spot after: big and close beats small and closer.
export function landmarkCity(net, x, y, maxKm) {
  let best = null;
  let bestScore = 0;
  for (const c of net.cities) {
    const d = Math.hypot(c.x - x, c.y - y);
    if (d > maxKm) continue;
    const score = (c.pop + 2000) / (d + 3) ** 2;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}
