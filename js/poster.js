import { compass } from "./geo.js";
import { formatCost, formatMinutes, formatShare, stepLabels } from "./format.js";

// The poster is drawn in these units and scaled to whatever canvas it lands on.
export const PW = 1200;
export const PH = 1500;
const PAD = 60;
const MAP = { x: PAD, y: 232, w: PW - 2 * PAD, h: 1086 };
const LEGEND_TOP = MAP.y + MAP.h + 16;
const FONT = "Mukta, 'Helvetica Neue', Arial, sans-serif";
const MONO = "'IBM Plex Mono', ui-monospace, Menlo, monospace";
const MIN_WIDTH = 0.5;
const MAX_WIDTH = 12;

export const STYLES = {
  day: {
    bg: "#faf6ee", ink: "#1f2430", muted: "#70747d", rule: "#e2ddd0", neutral: "#b9b3a6",
    pal: ["#d1432b", "#1c7c7a", "#e39a12", "#3558a6", "#8f3f97", "#4f9a3a", "#e56aa6", "#8a6238", "#2a94c9"],
    ramp: ["#dcd7cb", "#c9dfc4", "#93cdb4", "#52b3ad", "#2c8fa6", "#2b6397", "#2a3577"],
  },
  night: {
    bg: "#0c111b", ink: "#efebe2", muted: "#8b93a1", rule: "#232b39", neutral: "#3a4354", glow: true,
    pal: ["#ff7b5e", "#3fd0c2", "#ffc44d", "#7fa2ff", "#d08cff", "#8fdc6a", "#ff7fb1", "#d9a878", "#5cc8f5"],
    ramp: ["#2c3445", "#2f5361", "#2f7f7c", "#4bab85", "#8fd07c", "#d7e873", "#fff7a3"],
  },
  ink: {
    bg: "#f7f5f0", ink: "#15171b", muted: "#74767b", rule: "#e2e0da", neutral: "#15171b", mono: true,
    pal: ["#15171b"],
    ramp: ["#d6d4ce", "#bab8b2", "#9c9a94", "#7c7a75", "#5b5954", "#3a3934", "#15171b"],
  },
};

const SOURCES = "Roads © OpenStreetMap contributors · People: WorldPop 2020 · Speeds are estimates by road class, with no traffic · After “All Roads Lead to Richmond” by Arterial Mapping";

// Draws the poster for result R. With opts.frames it draws everything except
// the roads and returns a scene whose frames reveal them in order of travel time.
export function drawPoster(ctx, scale, net, S, R, opts = {}) {
  const st = STYLES[S.style];
  const { jx, jy, gx, gy, gOff, lu, lv } = net;
  const { tree, flow } = R;
  const { dist, parent, parentLink, order, count } = tree;
  const frames = opts.frames || 0;

  // ---- view: fit the drawn junctions (or the result's own extent) to the map box
  let [x0, y0, x1, y1] = R.extent || [Infinity, Infinity, -Infinity, -Infinity];
  if (!R.extent) {
    for (let i = 0; i < net.nj; i++) {
      if (flow[i] <= 0) continue;
      if (jx[i] < x0) x0 = jx[i];
      if (jx[i] > x1) x1 = jx[i];
      if (jy[i] < y0) y0 = jy[i];
      if (jy[i] > y1) y1 = jy[i];
    }
  }
  const wKm = Math.max(x1 - x0, 40);
  const hKm = Math.max(y1 - y0, 40);
  const s = Math.min(MAP.w / wKm, MAP.h / hKm);
  const ox = MAP.x + MAP.w / 2 - ((x0 + x1) / 2) * s;
  const oy = MAP.y + MAP.h / 2 + ((y0 + y1) / 2) * s;
  const px = (x) => ox + x * s;
  const py = (y) => oy - y * s;

  // ---- roads, batched into one path per (time step, colour, width)
  const widthOf = (f) => MIN_WIDTH + (MAX_WIDTH - MIN_WIDTH) * Math.sqrt(Math.min(1, f / R.maxFlow));
  const colourOf = st.mono && !R.ramp ? () => 0 : R.colourOf;
  let tMax = 0;
  if (frames) for (let i = 0; i < count; i++) if (flow[order[i]] > 0) tMax = Math.max(tMax, dist[order[i]]);
  const groups = new Map();
  const groupFor = (colour, width, t) => {
    const bucket = Math.round(width * 4);
    const step = frames ? Math.min(frames - 1, Math.floor((t / tMax) * frames)) : 0;
    const key = (step * 64 + bucket) * 16 + colour + 1;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { width: bucket / 4, colour, step, path: new Path2D() }));
    return g.path;
  };
  const wholeLink = (path, l) => {
    path.moveTo(px(gx[gOff[l]]), py(gy[gOff[l]]));
    for (let k = gOff[l] + 1; k < gOff[l + 1]; k++) path.lineTo(px(gx[k]), py(gy[k]));
  };
  // The part of link l between fractions a and b of its length.
  const partLink = (path, l, a, b) => {
    let len = 0;
    for (let k = gOff[l] + 1; k < gOff[l + 1]; k++) len += Math.hypot(gx[k] - gx[k - 1], gy[k] - gy[k - 1]);
    const from = a * len;
    const to = b * len;
    let acc = 0;
    let started = false;
    for (let k = gOff[l] + 1; k < gOff[l + 1]; k++) {
      const seg = Math.hypot(gx[k] - gx[k - 1], gy[k] - gy[k - 1]);
      const s0 = acc;
      acc += seg;
      if (acc < from || s0 > to || seg === 0) continue;
      const t0 = Math.max(0, (from - s0) / seg);
      const t1 = Math.min(1, (to - s0) / seg);
      if (!started) {
        path.moveTo(px(gx[k - 1] + (gx[k] - gx[k - 1]) * t0), py(gy[k - 1] + (gy[k] - gy[k - 1]) * t0));
        started = true;
      }
      path.lineTo(px(gx[k - 1] + (gx[k] - gx[k - 1]) * t1), py(gy[k - 1] + (gy[k] - gy[k - 1]) * t1));
    }
  };
  for (let i = 0; i < count; i++) {
    const v = order[i];
    if (flow[v] <= 0 || parent[v] < 0) continue;
    wholeLink(groupFor(colourOf(v), widthOf(flow[v]), dist[v]), parentLink[v]);
  }
  // Links no route uses end to end: each end drives away towards its own
  // junction, and the two halves meet where the drive is equally long.
  for (let l = 0; l < net.nl; l++) {
    const u = lu[l];
    const v = lv[l];
    if (parentLink[u] === l || parentLink[v] === l) continue;
    const du = flow[u] > 0;
    const dv = flow[v] > 0;
    if (!du && !dv) continue;
    const c = R.cost[l];
    const f = c > 0 ? Math.max(0, Math.min(1, (dist[v] - dist[u] + c) / (2 * c))) : 0.5;
    const t = (dist[u] + dist[v] + c) / 2;
    if (du && f > 0) partLink(groupFor(colourOf(u), MIN_WIDTH, t), l, 0, f);
    if (dv && f < 1) partLink(groupFor(colourOf(v), MIN_WIDTH, t), l, f, 1);
  }
  const sorted = [...groups.values()].sort((a, b) => a.width - b.width || a.colour - b.colour);
  const colourCss = (c) => (c < 0 ? st.neutral : R.ramp ? st.ramp[c] : st.pal[c % st.pal.length]);

  const withMapClip = (fn) => {
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.beginPath();
    ctx.rect(MAP.x - 24, MAP.y - 10, MAP.w + 48, MAP.h + 20);
    ctx.clip();
    fn();
    ctx.restore();
  };
  const strokeGroups = (list) => {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (st.glow) {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.1;
      for (const g of list) {
        if (g.width < 2) continue;
        ctx.strokeStyle = colourCss(g.colour);
        ctx.lineWidth = g.width * 3;
        ctx.stroke(g.path);
      }
      ctx.globalCompositeOperation = "source-over";
    }
    for (const g of list) {
      ctx.strokeStyle = colourCss(g.colour);
      ctx.lineWidth = g.width;
      ctx.globalAlpha = g.width < 0.9 ? 0.85 : 1;
      ctx.stroke(g.path);
    }
    ctx.globalAlpha = 1;
  };

  const overlays = () => {
    if (R.kind === "sheds") drawSeedLabels(ctx, st, R, px, py);
    else if (R.kind === "meet") drawMeet(ctx, st, net, S, R, px, py);
    else drawMarker(ctx, st, px(jx[S.dest]), py(jy[S.dest]), 7.5);
  };

  // ---- paint
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = st.bg;
  ctx.fillRect(0, 0, PW, PH);
  drawText(ctx, st, net, S, R, widthOf);
  ctx.restore();
  withMapClip(() => {
    if (!frames) strokeGroups(sorted);
    overlays();
  });

  const view = { s, ox, oy };
  if (!frames) return { view };
  const byStep = Array.from({ length: frames }, () => []);
  for (const g of sorted) byStep[g.step].push(g);
  return {
    view,
    drawFrame(k) {
      withMapClip(() => strokeGroups(byStep[k]));
      // Clock in the map's lower-right corner.
      ctx.save();
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const bx = MAP.x + MAP.w - 250;
      const by = MAP.y + MAP.h - 76;
      ctx.fillStyle = st.bg;
      ctx.fillRect(bx, by, 250, 76);
      ctx.textAlign = "right";
      ctx.fillStyle = st.muted;
      ctx.font = `400 13px ${MONO}`;
      ctx.fillText(R.kind !== "effect" && S.metric === "dist" ? "distance" : "drive time", bx + 244, by + 20);
      ctx.fillStyle = st.ink;
      ctx.font = `600 34px ${MONO}`;
      ctx.fillText(formatCost((Math.min(frames, k + 1) / frames) * tMax, R.kind === "effect" ? "time" : S.metric), bx + 244, by + 60);
      ctx.restore();
    },
    finish() {
      withMapClip(overlays);
    },
  };
}

// ---- markers and labels ---------------------------------------------------

function drawMarker(ctx, st, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, 2 * Math.PI);
  ctx.fillStyle = st.bg;
  ctx.fill();
  ctx.lineWidth = r * 0.3;
  ctx.strokeStyle = st.ink;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, r * 0.36, 0, 2 * Math.PI);
  ctx.fillStyle = st.ink;
  ctx.fill();
}

// Writes `text` beside (x, y) in the first of four positions that hits nothing
// already placed. `placed` collects the boxes taken. Returns false if none fit.
function placeLabel(ctx, st, text, x, y, size, gap, placed, colour) {
  const w = ctx.measureText(text).width;
  const spots = [[x + gap, y], [x - gap - w, y], [x - w / 2, y - size - 2], [x - w / 2, y + size + 2]];
  for (const [tx, ty] of spots) {
    const box = [tx - 2, ty - size / 2 - 1, tx + w + 2, ty + size / 2 + 1];
    if (box[0] < MAP.x - 20 || box[2] > MAP.x + MAP.w + 20 || box[1] < MAP.y || box[3] > MAP.y + MAP.h) continue;
    if (placed.some((p) => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue;
    placed.push(box);
    ctx.lineWidth = 3.5;
    ctx.lineJoin = "round";
    ctx.strokeStyle = st.bg;
    ctx.strokeText(text, tx, ty);
    ctx.fillStyle = colour;
    ctx.fillText(text, tx, ty);
    return true;
  }
  return false;
}

function drawSeedLabels(ctx, st, R, px, py) {
  const placed = [];
  const items = R.basins.slice().sort((a, b) => b.share - a.share);
  const maxShare = Math.max(items[0].share, 1e-9);
  for (const it of items) {
    const x = px(it.x);
    const y = py(it.y);
    ctx.beginPath();
    ctx.arc(x, y, 4.2, 0, 2 * Math.PI);
    ctx.fillStyle = st.bg;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = st.ink;
    ctx.stroke();
    placed.push([x - 5, y - 5, x + 5, y + 5]);
  }
  ctx.textBaseline = "middle";
  for (const it of items) {
    const size = Math.round(12 + 8 * Math.sqrt(it.share / maxShare));
    ctx.font = `${size > 15 ? 700 : 600} ${size}px ${FONT}`;
    placeLabel(ctx, st, it.name, px(it.x), py(it.y), size, 8, placed, st.ink);
  }
  ctx.textBaseline = "alphabetic";
}

function drawMeet(ctx, st, net, S, R, px, py) {
  const { gx, gy, gOff, jx, jy } = net;
  // Travellers' routes, wider where more of them share the road.
  const byCount = new Map();
  for (let l = 0; l < net.nl; l++) {
    const c = R.onRoute[l];
    if (!c) continue;
    let p = byCount.get(c);
    if (!p) byCount.set(c, (p = new Path2D()));
    p.moveTo(px(gx[gOff[l]]), py(gy[gOff[l]]));
    for (let k = gOff[l] + 1; k < gOff[l + 1]; k++) p.lineTo(px(gx[k]), py(gy[k]));
  }
  const counts = [...byCount.keys()].sort((a, b) => a - b);
  const routeWidth = (c) => Math.min(10, 2.4 + 1.1 * (c - 1));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = st.bg;
  for (const c of counts) {
    ctx.lineWidth = routeWidth(c) + 3.5;
    ctx.stroke(byCount.get(c));
  }
  ctx.strokeStyle = st.ink;
  for (const c of counts) {
    ctx.lineWidth = routeWidth(c);
    ctx.stroke(byCount.get(c));
  }

  const bx = px(jx[R.best]);
  const by = py(jy[R.best]);
  const placed = [[bx - 14, by - 14, bx + 14, by + 14]];
  for (const t of S.travellers) placed.push([px(jx[t.j]) - 7, py(jy[t.j]) - 7, px(jx[t.j]) + 7, py(jy[t.j]) + 7]);
  ctx.textBaseline = "middle";

  if (S.meetView === "spot") {
    // Zoomed in: name the towns around the spot, biggest first.
    let shown = 0;
    for (const c of net.cities) {
      if (shown >= 36) break;
      const x = px(c.x);
      const y = py(c.y);
      if (x < MAP.x + 6 || x > MAP.x + MAP.w - 6 || y < MAP.y + 6 || y > MAP.y + MAP.h - 6) continue;
      const size = c.pop >= 300000 ? 17 : c.pop >= 50000 ? 15 : 13;
      ctx.font = `${c.pop >= 300000 ? 700 : 500} ${size}px ${FONT}`;
      const dot = [x - 4, y - 4, x + 4, y + 4];
      if (placed.some((p) => dot[0] < p[2] && dot[2] > p[0] && dot[1] < p[3] && dot[3] > p[1])) continue;
      if (!placeLabel(ctx, st, c.name, x, y, size, 7, placed, st.muted)) continue;
      placed.push(dot);
      ctx.beginPath();
      ctx.arc(x, y, 2.8, 0, 2 * Math.PI);
      ctx.fillStyle = st.muted;
      ctx.fill();
      shown++;
    }
  }

  drawMarker(ctx, st, bx, by, 11);
  for (const t of S.travellers) {
    const x = px(jx[t.j]);
    const y = py(jy[t.j]);
    ctx.beginPath();
    ctx.arc(x, y, 5.5, 0, 2 * Math.PI);
    ctx.fillStyle = st.ink;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = st.bg;
    ctx.stroke();
  }
  ctx.font = `700 17px ${FONT}`;
  for (const t of S.travellers) placeLabel(ctx, st, t.name, px(jx[t.j]), py(jy[t.j]), 17, 10, placed, st.ink);
  ctx.textBaseline = "alphabetic";
}

// ---- words ----------------------------------------------------------------

function fitFont(ctx, text, weight, size, minSize, family, maxWidth) {
  ctx.font = `${weight} ${size}px ${family}`;
  while (size > minSize && ctx.measureText(text).width > maxWidth) {
    size -= size > 24 ? 2 : 0.5;
    ctx.font = `${weight} ${size}px ${family}`;
  }
}

export function shedTitle(S, R) {
  const n = R.seeds.length;
  if (S.seeds === "capitals") return "the State Capitals";
  if (S.seeds === "top") return `the ${n} Biggest Cities`;
  if (n <= 3) return R.seeds.map((s) => s.name).join(" vs. ");
  return `${n} Chosen Cities`;
}

function scopeText(net, S, metric) {
  if (S.scope === "state") return `From everywhere in ${net.states[net.jstate[S.dest]].name}`;
  if (S.scope === "reach") return `From everywhere within ${metric === "dist" ? `${Math.round(S.reach * 60)} km` : `${S.reach} hours`}`;
  return "From everywhere in mainland India";
}

function headerText(net, S, R) {
  const byTime = S.metric !== "dist";
  const what = S.weight === "pop" ? "people" : "land";
  const widthNote = `line width shows the ${what} whose route uses each road`;
  if (R.kind === "one") {
    return {
      lead: byTime ? "Fastest driving routes to" : "Shortest road routes to",
      title: S.destTitle,
      line1: `${scopeText(net, S, S.metric)} · ${widthNote}`,
      strong: `Half of the ${what} ${what === "people" ? "start" : "lies"} within ${formatCost(R.half, S.metric)}`,
      rest: R.far >= 0 ? `Farthest: ${formatCost(R.farDist, S.metric)}, ${R.farPlace}` : "",
    };
  }
  if (R.kind === "sheds") {
    return {
      lead: byTime ? "Fastest-route catchments of" : "Shortest-route catchments of",
      title: shedTitle(S, R),
      line1: `Every place goes to the city it reaches first · ${widthNote}`,
      strong: `Half of the ${what} ${what === "people" ? "live" : "lies"} within ${formatCost(R.half, S.metric)} of ${S.seeds === "capitals" ? "a capital" : "one of these cities"}`,
      rest: R.far >= 0 ? `Most remote: ${formatCost(R.farDist, S.metric)}, ${R.farPlace}` : "",
    };
  }
  if (R.kind === "meet") {
    const K = R.times.length;
    const total = R.times.reduce((a, b) => a + b, 0);
    const longest = R.times.indexOf(Math.max(...R.times));
    const longText = `Longest drive: ${formatCost(R.times[longest], S.metric)} (${S.travellers[longest].name})`;
    const totalText = `Total: ${formatCost(total, S.metric)}, average ${formatCost(total / K, S.metric)}`;
    return {
      lead: R.fair ? "The fairest place to meet is" : "The place with the least total driving is",
      title: R.spot.title,
      line1: `${K} traveller${K === 1 ? "" : "s"} · ${byTime ? "fastest" : "shortest"} routes · ${[R.spot.where === R.spot.title ? "" : R.spot.where, R.spot.roadText].filter(Boolean).join(", ")}`,
      strong: R.fair ? longText : totalText,
      rest: R.fair ? totalText : longText,
    };
  }
  const pct = R.avgSlow ? Math.round((100 * R.avgSaved) / R.avgSlow) : 0;
  return {
    lead: "How much four-lane roads speed up every drive to",
    title: S.destTitle,
    line1: `${scopeText(net, S, "time")} · ${widthNote}`,
    strong: `Expressways and divided highways cut the average drive by ${formatMinutes(R.avgSaved)} (${pct}%)`,
    rest: R.bestNode >= 0 ? `Biggest saving: ${formatMinutes(R.bestSaved)}, ${R.bestPlace}` : "",
  };
}

function drawText(ctx, st, net, S, R, widthOf) {
  const full = PW - 2 * PAD;
  const h = headerText(net, S, R);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = st.ink;
  ctx.font = `300 30px ${FONT}`;
  ctx.fillText(h.lead, PAD, 70);
  fitFont(ctx, h.title, 800, 76, 30, FONT, full);
  ctx.fillText(h.title, PAD - 2, 142);

  ctx.fillStyle = st.muted;
  fitFont(ctx, h.line1, 400, 14.5, 10, MONO, full);
  ctx.fillText(h.line1, PAD, 180);
  const both = h.rest ? `${h.strong} · ${h.rest}` : h.strong;
  fitFont(ctx, both, 600, 14.5, 10, MONO, full);
  const size = parseFloat(ctx.font.match(/([\d.]+)px/)[1]);
  ctx.fillStyle = st.ink;
  ctx.fillText(h.strong, PAD, 204);
  if (h.rest) {
    const x = PAD + ctx.measureText(`${h.strong} · `).width;
    ctx.font = `400 ${size}px ${MONO}`;
    ctx.fillStyle = st.muted;
    ctx.fillText(h.rest, x, 204);
  }

  // ---- legend
  ctx.strokeStyle = st.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PAD, LEGEND_TOP);
  ctx.lineTo(PW - PAD, LEGEND_TOP);
  ctx.stroke();

  const rows = [];
  let note;
  const what = S.weight === "pop" ? "people" : "land";
  const widthKey = () => ({
    lead: "Share of all routes carried",
    items: [0.01, 0.05, 0.2, 0.5]
      .filter((f) => f * R.total <= R.maxFlow * 1.05)
      .map((f) => ({ line: widthOf(f * R.total), colour: st.ink, label: `${Math.round(f * 100)}% of the ${what}` })),
  });
  if (R.kind === "one") {
    if (st.mono) rows.push(widthKey());
    else {
      const items = R.branches
        .filter((b) => b.share > 0.002)
        .sort((a, b) => b.share - a.share)
        .map((b) => ({ colour: st.pal[b.pal % st.pal.length], label: b.road, meta: `${formatShare(b.share)} · from the ${compass(b.bearing)}` }));
      if (R.otherShare > 0.005) items.push({ colour: st.neutral, label: "other roads", meta: formatShare(R.otherShare) });
      rows.push({ items });
    }
    note = st.mono
      ? "Every junction on the expressway, national and state highway network routes to the marked point."
      : "Each colour is one branch of the route tree, named for the road its trunk follows.";
  } else if (R.kind === "sheds") {
    if (st.mono) rows.push(widthKey());
    else {
      rows.push({
        lead: `Largest catchments by ${what}`,
        items: R.basins.slice().sort((a, b) => b.share - a.share).slice(0, 12)
          .map((b) => ({ colour: st.pal[b.pal % st.pal.length], label: b.name, meta: formatShare(b.share) })),
      });
    }
    note = "Each colour is the area whose route reaches that city before any other; lines show the route tree inside each catchment.";
  } else if (R.kind === "meet") {
    const idx = R.times.map((_, i) => i).sort((a, b) => R.times[b] - R.times[a]);
    rows.push({ lead: "Drive to the spot", items: idx.map((i) => ({ label: S.travellers[i].name, meta: formatCost(R.times[i], S.metric) })) });
    const labels = stepLabels(R.steps, S.metric);
    rows.push({ lead: `${R.fair ? "Longest" : "Average"} drive grows by`, compact: true, items: labels.map((label, i) => ({ colour: st.ramp[st.ramp.length - 1 - i], label })) });
    note = `Bold lines are each traveller's route. Other roads are shaded by how much ${R.fair ? "the longest drive" : "the average drive"} would grow if the group met there instead.`;
  } else {
    rows.push({ lead: "Time saved", compact: true, items: stepLabels(R.steps, "time").map((label, i) => ({ colour: st.ramp[i], label })) });
    note = "Each road is coloured by how much longer the drive from there would take if expressways and divided highways were ordinary two-lane roads.";
  }
  drawLegend(ctx, st, rows);

  ctx.fillStyle = st.muted;
  fitFont(ctx, note, 400, 12.5, 9, MONO, full);
  ctx.fillText(note, PAD, PH - 44);
  fitFont(ctx, SOURCES, 400, 11, 8, MONO, full);
  ctx.fillText(SOURCES, PAD, PH - 24);
}

// rows: [{ lead?, compact?, items: [{ colour?, line?, label, meta? }] }], flowed
// left to right and wrapped; rows that do not fit above the notes are dropped.
function drawLegend(ctx, st, rows) {
  const right = PW - PAD;
  const rowH = 29;
  const bottom = PH - 70;
  let y = LEGEND_TOP + 36;
  for (const row of rows) {
    let x = PAD;
    const labelFont = `600 ${row.compact ? 15 : 17}px ${FONT}`;
    const metaFont = `400 13px ${MONO}`;
    if (row.lead) {
      ctx.font = metaFont;
      ctx.fillStyle = st.muted;
      ctx.fillText(row.lead, x, y);
      x += ctx.measureText(row.lead).width + 22;
    }
    for (const it of row.items) {
      const swatch = it.colour ? (it.line ? 46 : 24) + 10 : 0;
      ctx.font = labelFont;
      const lw = ctx.measureText(it.label).width;
      ctx.font = metaFont;
      const mw = it.meta ? ctx.measureText(it.meta).width + 8 : 0;
      const w = swatch + lw + mw;
      if (x + w > right && x > PAD) {
        x = PAD;
        y += rowH;
      }
      if (y > bottom) return;
      if (it.colour) {
        ctx.strokeStyle = it.colour;
        ctx.lineWidth = it.line || 6;
        ctx.lineCap = it.line ? "butt" : "round";
        ctx.beginPath();
        ctx.moveTo(x + 3, y - 6);
        ctx.lineTo(x + swatch - 13, y - 6);
        ctx.stroke();
      }
      ctx.font = labelFont;
      ctx.fillStyle = st.ink;
      ctx.fillText(it.label, x + swatch, y);
      if (it.meta) {
        ctx.font = metaFont;
        ctx.fillStyle = st.muted;
        ctx.fillText(it.meta, x + swatch + lw + 8, y);
      }
      x += w + (row.compact ? 20 : 28);
    }
    y += rowH;
  }
}
