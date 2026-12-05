import { accumulate } from "./routing.js";
import { compass, formatLatLon } from "./geo.js";
import { landmarkCity, nearestCity, nearestJunction } from "./data.js";

// Every junction in scope gets this much extra weight so that roads through
// empty country still draw as hairlines.
const EPS = 1e-6;
const KM_PER_HOUR_AT_REACH = 60; // "Nearby" by distance: one slider hour = 60 km

// Each compute* returns what the poster needs:
//   tree      shortest-path tree being drawn
//   cost      link costs that tree was built with
//   flow      weight routed through each junction (0 = not drawn)
//   maxFlow   flow that gets the thickest line
//   colourOf  junction -> palette index, or -1 for the neutral colour
//   ramp      true when colourOf indexes the sequential ramp, not the palette
// plus the numbers and names its text is written from.

export function makeEngine(net, route) {
  const { nj, nl } = net;
  const trees = new Map();
  const cachedTree = (key, build) => {
    if (!trees.has(key)) {
      if (trees.size >= 24) trees.delete(trees.keys().next().value);
      trees.set(key, build());
    }
    return trees.get(key);
  };
  const costFor = (metric) => (metric === "dist" ? net.lk : net.lt);
  const weightFor = (weight) => (weight === "pop" ? net.jpop : net.jarea);

  function describePlace(j) {
    const x = net.jx[j];
    const y = net.jy[j];
    const near = landmarkCity(net, x, y, 40);
    if (near) return `near ${near.title}`;
    const c = nearestCity(net, x, y, Infinity);
    const km = Math.hypot(c.x - x, c.y - y);
    return `${Math.round(km)} km ${compass(Math.atan2(x - c.x, y - c.y))} of ${c.title}`;
  }

  function roadRank(name) {
    if (/expressway|^NE |^ME /i.test(name)) return 3;
    if (/^NH /.test(name)) return 2;
    if (/^M?SH /.test(name)) return 1.2;
    return 1;
  }

  // Half the weight lies within `half`; `far` is the last weighted junction reached.
  function reachStats(tree, own, total) {
    let half = 0;
    let acc = 0;
    let far = -1;
    for (let i = 0; i < tree.count; i++) {
      const v = tree.order[i];
      const w = own[v] - EPS;
      if (own[v] <= 0) continue;
      acc += w;
      if (!half && acc >= total / 2) half = tree.dist[v];
      if (w > 1e-5) far = v;
    }
    return { half, far, farDist: far >= 0 ? tree.dist[far] : 0, farPlace: far >= 0 ? describePlace(far) : "" };
  }

  // ---- one destination ----------------------------------------------------

  function scopedWeights(tree, S) {
    const weight = weightFor(S.weight);
    const own = new Float64Array(nj);
    const reach = S.metric === "dist" ? S.reach * KM_PER_HOUR_AT_REACH : S.reach * 60;
    let total = 0;
    for (let i = 0; i < nj; i++) {
      if (tree.dist[i] === Infinity) continue;
      if (S.scope === "state" && net.jstate[i] !== net.jstate[S.dest]) continue;
      if (S.scope === "reach" && tree.dist[i] > reach) continue;
      own[i] = weight[i] + EPS;
      total += weight[i];
    }
    return { own, total };
  }

  function computeOne(S) {
    const cost = costFor(S.metric);
    const tree = cachedTree(`${S.dest}|${S.metric}`, () => route([S.dest], cost));
    const { own, total } = scopedWeights(tree, S);
    const flow = accumulate(tree, own);
    const root = S.dest;
    const { order, parent, parentLink, count } = tree;

    // Child lists, and each junction's heaviest child (the way its trunk continues).
    const head = new Int32Array(nj).fill(-1);
    const next = new Int32Array(nj).fill(-1);
    const heavy = new Int32Array(nj).fill(-1);
    for (let i = 1; i < count; i++) {
      const v = order[i];
      if (flow[v] <= 0) continue;
      const p = parent[v];
      next[v] = head[p];
      head[p] = v;
      if (heavy[p] < 0 || flow[v] > flow[heavy[p]]) heavy[p] = v;
    }

    // Branches: start from the roads leaving the destination, and keep taking
    // the heaviest remaining fork. Taking a branch offers the forks along its
    // trunk as candidates too, so one dominant corridor still splits up.
    const branchOf = new Int32Array(nj).fill(-1);
    const branchRoots = [];
    const candidates = [];
    for (let c = head[root]; c >= 0; c = next[c]) candidates.push(c);
    const floor = 0.01 * flow[root];
    while (branchRoots.length < S.branches && candidates.length) {
      let bi = 0;
      for (let i = 1; i < candidates.length; i++) if (flow[candidates[i]] > flow[candidates[bi]]) bi = i;
      const c = candidates[bi];
      candidates[bi] = candidates[candidates.length - 1];
      candidates.pop();
      if (flow[c] < floor) break;
      branchOf[c] = branchRoots.length;
      branchRoots.push(c);
      for (let v = c; v >= 0; v = heavy[v]) {
        for (let k = head[v]; k >= 0; k = next[k]) if (k !== heavy[v]) candidates.push(k);
      }
    }
    const col = new Int32Array(nj).fill(-1);
    for (let i = 1; i < count; i++) {
      const v = order[i];
      if (flow[v] > 0) col[v] = branchOf[v] >= 0 ? branchOf[v] : col[parent[v]];
    }

    const nb = branchRoots.length;
    const share = new Float64Array(nb);
    const cx = new Float64Array(nb);
    const cy = new Float64Array(nb);
    for (let i = 0; i < nj; i++) {
      const b = col[i];
      if (b < 0 || own[i] <= 0) continue;
      share[b] += own[i];
      cx[b] += own[i] * net.jx[i];
      cy[b] += own[i] * net.jy[i];
    }
    // Name each branch after the road its trunk follows for the first 400 km.
    // Bigger branches choose first, and a name is not handed out twice while
    // the trunk offers another.
    const taken = new Set();
    const branches = [];
    for (const b of [...branchRoots.keys()].sort((p, q) => share[q] - share[p])) {
      const score = new Map();
      for (let v = branchRoots[b], km = 0; v >= 0 && col[v] === b && km < 400; v = heavy[v]) {
        const l = parentLink[v];
        const name = net.names[net.lname[l]];
        if (name) score.set(name, (score.get(name) || 0) + net.lk[l] * roadRank(name) * Math.sqrt(flow[v]));
        km += net.lk[l];
      }
      const ranked = [...score].sort((p, q) => q[1] - p[1]).map(([name]) => name);
      const road = ranked.find((name) => !taken.has(name)) || ranked[0] || "unnamed roads";
      taken.add(road);
      const bearing = share[b] > 0 ? Math.atan2(cx[b] / share[b] - net.jx[root], cy[b] / share[b] - net.jy[root]) : 0;
      branches[b] = { index: b, road, share: total ? share[b] / total : 0, bearing };
    }
    // Hand out palette slots going round the compass so neighbours differ.
    branches.slice().sort((a, b) => a.bearing - b.bearing).forEach((br, i) => (br.pal = i));
    const pal = branches.map((b) => b.pal);

    let maxFlow = 0;
    for (let c = head[root]; c >= 0; c = next[c]) maxFlow = Math.max(maxFlow, flow[c]);
    return {
      kind: "one", tree, cost, flow, maxFlow, total, branches,
      otherShare: Math.max(0, 1 - branches.reduce((s, b) => s + b.share, 0)),
      colourOf: (v) => (col[v] < 0 ? -1 : pal[col[v]]),
      ...reachStats(tree, own, total),
    };
  }

  // ---- four-lane effect ---------------------------------------------------

  const SAVED_STEPS = [15, 60, 120, 240, 480, 720]; // minutes

  function computeEffect(S) {
    const tree = cachedTree(`${S.dest}|time`, () => route([S.dest], net.lt));
    const slow = cachedTree(`${S.dest}|slow`, () => route([S.dest], net.lslow));
    const { own, total } = scopedWeights(tree, { ...S, metric: "time" });
    const flow = accumulate(tree, own);
    const saved = new Float32Array(nj);
    let sumW = 0;
    let sumSaved = 0;
    let sumSlow = 0;
    let best = -1;
    for (let i = 0; i < nj; i++) {
      if (own[i] <= 0) continue;
      saved[i] = Math.max(0, slow.dist[i] - tree.dist[i]);
      const w = own[i] - EPS;
      sumW += w;
      sumSaved += w * saved[i];
      sumSlow += w * slow.dist[i];
      if (w > 1e-5 && (best < 0 || saved[i] > saved[best])) best = i;
    }
    let maxFlow = 0;
    for (let k = net.adjPtr[S.dest]; k < net.adjPtr[S.dest + 1]; k++) {
      const v = net.adjTo[k];
      if (tree.parent[v] === S.dest) maxFlow = Math.max(maxFlow, flow[v]);
    }
    return {
      kind: "effect", tree, cost: net.lt, flow, maxFlow, total, ramp: true,
      steps: SAVED_STEPS,
      colourOf: (v) => {
        let b = 0;
        while (b < SAVED_STEPS.length && saved[v] >= SAVED_STEPS[b]) b++;
        return b;
      },
      avgSaved: sumW ? sumSaved / sumW : 0,
      avgSlow: sumW ? sumSlow / sumW : 0,
      bestNode: best,
      bestSaved: best >= 0 ? saved[best] : 0,
      bestPlace: best >= 0 ? describePlace(best) : "",
    };
  }

  // ---- catchments ---------------------------------------------------------

  const PALETTE_SIZE = 9;

  function computeSheds(S, seeds) {
    const cost = costFor(S.metric);
    const tree = cachedTree(`sheds|${seeds.map((s) => s.j).join(",")}|${S.metric}`, () => route(seeds.map((s) => s.j), cost));
    const weight = weightFor(S.weight);
    const own = new Float64Array(nj);
    let total = 0;
    for (let i = 0; i < nj; i++) {
      if (tree.dist[i] === Infinity) continue;
      own[i] = weight[i] + EPS;
      total += weight[i];
    }
    const flow = accumulate(tree, own);
    const basin = tree.basin;
    const nb = seeds.length;
    const share = new Float64Array(nb);
    for (let i = 0; i < nj; i++) if (basin[i] >= 0) share[basin[i]] += own[i];

    // Colour the basins like a political map: greedy, most-connected first,
    // avoiding neighbours' colours and then neighbours-of-neighbours'.
    const adj = Array.from({ length: nb }, () => new Set());
    for (let l = 0; l < nl; l++) {
      const a = basin[net.lu[l]];
      const b = basin[net.lv[l]];
      if (a >= 0 && b >= 0 && a !== b) {
        adj[a].add(b);
        adj[b].add(a);
      }
    }
    const pal = new Int32Array(nb).fill(-1);
    const byDegree = [...Array(nb).keys()].sort((a, b) => adj[b].size - adj[a].size || share[b] - share[a]);
    for (const b of byDegree) {
      const clash = new Array(PALETTE_SIZE).fill(0);
      for (const n of adj[b]) {
        if (pal[n] >= 0) clash[pal[n]] += 1000;
        for (const m of adj[n]) if (m !== b && pal[m] >= 0) clash[pal[m]] += 1;
      }
      pal[b] = clash.indexOf(Math.min(...clash));
    }

    let maxFlow = 0;
    for (let i = 0; i < nj; i++) if (tree.parent[i] >= 0 && flow[i] > maxFlow) maxFlow = flow[i];
    return {
      kind: "sheds", tree, cost, flow, maxFlow, total, seeds,
      basins: seeds.map((s, b) => ({ ...s, share: total ? share[b] / total : 0, pal: pal[b] })),
      colourOf: (v) => (basin[v] < 0 ? -1 : pal[basin[v]]),
      ...reachStats(tree, own, total),
    };
  }

  // The n largest places, skipping any within 40 km of a bigger one already
  // taken (so Thane and Noida do not stand in for Mumbai and Delhi).
  function biggestCities(n) {
    const out = [];
    for (const c of net.cities) {
      if (out.length >= n) break;
      if (out.some((o) => (o.x - c.x) ** 2 + (o.y - c.y) ** 2 < 40 * 40)) continue;
      out.push(c);
    }
    return out.map(seedFromCity);
  }
  const seedFromCity = (c) => ({ name: c.name, x: c.x, y: c.y, j: nearestJunction(net, c.x, c.y) });

  // ---- meet up ------------------------------------------------------------

  const WORSE_STEPS = [15, 30, 60, 120, 240, 480]; // minutes, or km when routing by distance
  const distCache = new Map();
  function distancesFrom(j, metric) {
    const key = `${j}|${metric}`;
    if (!distCache.has(key)) {
      if (distCache.size >= 40) distCache.delete(distCache.keys().next().value);
      distCache.set(key, Float32Array.from(route([j], costFor(metric)).dist));
    }
    return distCache.get(key);
  }

  function computeMeet(S) {
    const T = S.travellers;
    const K = T.length;
    const fair = S.objective === "fair";
    const ds = T.map((t) => distancesFrom(t.j, S.metric));
    // Objective per junction: the longest drive (fair) or the total. The other
    // one breaks ties, scaled down so it never outweighs the main term.
    const objective = new Float64Array(nj);
    let best = 0;
    let bestScore = Infinity;
    for (let i = 0; i < nj; i++) {
      let sum = 0;
      let max = 0;
      for (let k = 0; k < K; k++) {
        const d = ds[k][i];
        sum += d;
        if (d > max) max = d;
      }
      objective[i] = fair ? max : sum;
      const score = fair ? max + (sum / K) * 1e-3 : sum + max * 1e-3;
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    const cost = costFor(S.metric);
    const tree = cachedTree(`${best}|${S.metric}`, () => route([best], cost));
    const onRoute = new Uint16Array(nl); // travellers whose drive uses each link
    for (const t of T) {
      for (let v = t.j, guard = 0; tree.parent[v] >= 0 && guard < nj; v = tree.parent[v], guard++) onRoute[tree.parentLink[v]]++;
    }
    const times = ds.map((d) => d[best]);
    const flow = new Float64Array(nj).fill(1);

    let x0 = net.jx[best];
    let x1 = x0;
    let y0 = net.jy[best];
    let y1 = y0;
    for (const t of T) {
      x0 = Math.min(x0, net.jx[t.j]);
      x1 = Math.max(x1, net.jx[t.j]);
      y0 = Math.min(y0, net.jy[t.j]);
      y1 = Math.max(y1, net.jy[t.j]);
    }
    const pad = Math.max(120, 0.15 * Math.max(x1 - x0, y1 - y0));
    const base = objective[best];
    return {
      kind: "meet", tree, cost, flow, maxFlow: Infinity, ramp: true, fair,
      best, times, onRoute, steps: WORSE_STEPS,
      spot: describeSpot(best),
      extent: S.meetView === "spot"
        ? [net.jx[best] - 70, net.jy[best] - 70, net.jx[best] + 70, net.jy[best] + 70]
        : [x0 - pad, y0 - pad, x1 + pad, y1 + pad],
      // Darkest where meeting would cost the group least extra.
      colourOf: (v) => {
        const extra = (objective[v] - base) / (fair ? 1 : K);
        let b = 0;
        while (b < WORSE_STEPS.length && extra >= WORSE_STEPS[b]) b++;
        return WORSE_STEPS.length - b;
      },
    };
  }

  function describeSpot(j) {
    const x = net.jx[j];
    const y = net.jy[j];
    const [lon, lat] = net.proj.inverse(x, y);
    const town = landmarkCity(net, x, y, 25) || nearestCity(net, x, y, Infinity);
    const km = Math.hypot(town.x - x, town.y - y);
    const inside = km < 2;
    const title = `${inside ? "In" : "Near"} ${town.title}`;
    const where = inside ? title : `${km < 10 ? km.toFixed(1) : Math.round(km)} km ${compass(Math.atan2(x - town.x, y - town.y))} of ${town.title}`;
    const roads = [];
    for (let k = net.adjPtr[j]; k < net.adjPtr[j + 1]; k++) {
      const name = net.names[net.lname[net.adjLink[k]]];
      if (name && !roads.includes(name)) roads.push(name);
    }
    roads.sort((a, b) => roadRank(b) - roadRank(a));
    const roadText = roads.length >= 2 ? `where ${roads[0]} meets ${roads[1]}` : roads.length ? `on ${roads[0]}` : "";
    // The nearest big city, when the spot is not already named after it.
    let big = null;
    let bigKm = Infinity;
    for (const c of net.cities) {
      if (c.pop < 500000) break; // cities are sorted by size
      const d = Math.hypot(c.x - x, c.y - y);
      if (d < bigKm) [bigKm, big] = [d, c];
    }
    const bigText = big && big !== town && bigKm >= 5 ? `${Math.round(bigKm)} km from ${big.name}` : "";
    return { title, where, roadText, bigText, lon, lat };
  }

  function travellerAt(x, y) {
    const j = nearestJunction(net, x, y);
    const c = nearestCity(net, net.jx[j], net.jy[j], 25);
    const [lon, lat] = net.proj.inverse(net.jx[j], net.jy[j]);
    return { name: c ? c.name : formatLatLon(lon, lat, 1), x: net.jx[j], y: net.jy[j], j };
  }

  return { computeOne, computeEffect, computeSheds, computeMeet, biggestCities, seedFromCity, travellerAt };
}
