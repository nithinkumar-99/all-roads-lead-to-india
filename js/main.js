import { loadNetwork, nearestCity, nearestJunction } from "./data.js";
import { formatLatLon } from "./geo.js";
import { makeRouter } from "./routing.js";
import { makeEngine } from "./maps.js";
import { drawPoster, shedTitle, PW, PH } from "./poster.js";
import { formatKm } from "./format.js";

const DATA_URL = "data/india-roads.bin";
const DEFAULT_CITY = "delhi-dl";
const QUICK = ["delhi-dl", "mumbai-mh", "kolkata-wb", "chennai-tn", "bengaluru-ka", "hyderabad-ts", "nagpur-mh", "ahmedabad-gj", "lucknow-up", "bhopal-mp", "guwahati-as", "srinagar-jk"];
const PRESETS = {
  Metros: ["delhi-dl", "mumbai-mh", "kolkata-wb", "chennai-tn", "bengaluru-ka", "hyderabad-ts"],
  "IPL cities": ["mumbai-mh", "chennai-tn", "kolkata-wb", "bengaluru-ka", "hyderabad-ts", "delhi-dl", "jaipur-rj", "ahmedabad-gj", "lucknow-up", "mohali-pb"],
  "Four corners": ["srinagar-jk", "kanyakumari-tn", "bhuj-gj", "dibrugarh-as"],
};
const DEFAULT_PRESET = "Metros";
const KIND_HINT = {
  one: "Every junction in mainland India routes to one place.",
  sheds: "Rival cities split the country. Each place goes to whichever city it reaches first.",
  meet: "Finds the best place for a group to meet and draws everyone's route there.",
  effect: "Colours every road by how much time expressways and divided highways save on the drive to one place.",
};
const KIND_HASH = { sheds: "catchments", meet: "meet", effect: "four-lane" };

// Everything the poster depends on. Controls write here, then call update().
const S = {
  kind: "one",
  dest: null, destLabel: "", destTitle: "", destSlug: null,
  metric: "time", scope: "all", reach: 6, weight: "pop", branches: 6,
  style: matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "day",
  seeds: "top", nSeeds: 40, custom: [],
  travellers: [], objective: "fair", meetView: "trip",
};

const $ = (id) => document.getElementById(id);
const canvas = $("poster");
const statusEl = $("status");
let net, engine, R, view;
let stopAnimation = null;

// ---- compute and draw -----------------------------------------------------

function currentSeeds() {
  if (S.seeds === "capitals") return net.capitals.map(engine.seedFromCity);
  if (S.seeds === "custom") return S.custom;
  return engine.biggestCities(S.nSeeds);
}
let seedMemo = { key: "", list: [] };
function seeds() {
  const key = S.seeds === "custom" ? `custom:${S.custom.map((s) => s.j)}` : `${S.seeds}:${S.nSeeds}`;
  if (key !== seedMemo.key) seedMemo = { key, list: currentSeeds() };
  return seedMemo.list;
}

function compute() {
  if (S.kind === "sheds") R = engine.computeSheds(S, seeds());
  else if (S.kind === "meet") R = engine.computeMeet(S);
  else if (S.kind === "effect") R = engine.computeEffect(S);
  else R = engine.computeOne(S);
}

function render() {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const scale = (rect.width * dpr) / PW;
  canvas.width = Math.round(PW * scale);
  canvas.height = Math.round(PH * scale);
  ({ view } = drawPoster(canvas.getContext("2d"), scale, net, S, R));
}

function update(recompute = true) {
  if (!net) return;
  if (stopAnimation) stopAnimation();
  const t0 = performance.now();
  if (recompute || !R) compute();
  render();
  statusEl.textContent = `Routed and drawn in ${Math.round(performance.now() - t0)} ms`;
  if (R.kind === "meet") showMeetResult();
}

function showMeetResult() {
  const sp = R.spot;
  const el = $("meet-result");
  el.textContent = "";
  const add = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    el.appendChild(node);
    return node;
  };
  add("strong", sp.title);
  const detail = [sp.where === sp.title ? "" : sp.where, sp.roadText].filter(Boolean).join(", ");
  if (detail) add("span", detail);
  if (sp.bigText) add("span", sp.bigText);
  const link = add("a", "Open the spot in Google Maps");
  link.href = `https://www.google.com/maps/search/?api=1&query=${sp.lat.toFixed(5)},${sp.lon.toFixed(5)}`;
  link.target = "_blank";
  link.rel = "noopener";
}

// ---- controls -------------------------------------------------------------

function setHash(hash) {
  try {
    history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search);
  } catch {
    // Sandboxed frames may refuse; the map still works without a shareable URL.
  }
}

function syncControls() {
  document.querySelectorAll("[data-show]").forEach((el) => (el.hidden = !el.dataset.show.split(" ").includes(S.kind)));
  document.querySelectorAll("[data-seg]").forEach((seg) => {
    seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === S[seg.dataset.seg])));
  });
  $("kind-hint").textContent = KIND_HINT[S.kind];
  $("nseeds-row").hidden = S.seeds !== "top";
  $("nseeds").value = S.nSeeds;
  $("nseeds-out").textContent = S.nSeeds;
  $("reach-row").hidden = S.scope !== "reach";
  $("reach").value = S.reach;
  $("reach-out").textContent = S.metric === "dist" && S.kind !== "effect" ? formatKm(S.reach * 60) : `${S.reach} h`;
  $("branches").value = S.branches;
  $("branches-out").textContent = S.branches;
  document.querySelectorAll("#quick .chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.slug === S.destSlug)));
  if (S.kind === "meet") renderTravellers();
  if (S.kind === "one") setHash(S.destSlug);
  else if (S.kind === "sheds") setHash(S.seeds === "capitals" ? "capitals" : KIND_HASH.sheds);
  else setHash(KIND_HASH[S.kind]);
}

function setDest(j, label, title, slug) {
  Object.assign(S, { dest: j, destLabel: label, destTitle: title, destSlug: slug });
  if (S.kind !== "effect") S.kind = "one";
  syncControls();
  update();
}
function setCity(c) {
  $("dest").value = c.label;
  setDest(nearestJunction(net, c.x, c.y), c.label, c.title, c.slug);
}

function findCity(text) {
  const q = text.trim().toLowerCase();
  if (!q) return null;
  const C = net.cities;
  return C.find((c) => c.label.toLowerCase() === q) || C.find((c) => c.label.toLowerCase().startsWith(q)) || C.find((c) => c.name.toLowerCase().includes(q)) || null;
}

function loadPreset(name) {
  S.travellers = PRESETS[name].map((slug) => net.citiesBySlug.get(slug)).filter(Boolean)
    .map((c) => ({ name: c.name, x: c.x, y: c.y, j: nearestJunction(net, c.x, c.y) }));
}

function renderTravellers() {
  const el = $("travellers");
  el.textContent = "";
  S.travellers.forEach((t, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = t.name;
    b.setAttribute("aria-label", `Remove ${t.name}`);
    const x = document.createElement("span");
    x.className = "x";
    x.setAttribute("aria-hidden", "true");
    x.textContent = "×";
    b.appendChild(x);
    b.addEventListener("click", () => {
      S.travellers.splice(i, 1);
      if (!S.travellers.length) loadPreset(DEFAULT_PRESET);
      renderTravellers();
      update();
    });
    el.appendChild(b);
  });
}

// Poster coordinates of a click, converted back to map kilometres.
function clickToMap(e) {
  const r = canvas.getBoundingClientRect();
  const lx = ((e.clientX - r.left) / r.width) * PW;
  const ly = ((e.clientY - r.top) / r.height) * PH;
  return { x: (lx - view.ox) / view.s, y: (view.oy - ly) / view.s, hitKm: 14 / view.s };
}

function onMapClick(e) {
  if (!view) return;
  const { x, y, hitKm } = clickToMap(e);
  const hits = (p) => (net.jx[p.j] - x) ** 2 + (net.jy[p.j] - y) ** 2 < hitKm ** 2;
  if (S.kind === "meet") {
    const i = S.travellers.findIndex(hits);
    if (i >= 0) {
      if (S.travellers.length > 1) S.travellers.splice(i, 1);
    } else S.travellers.push(engine.travellerAt(x, y));
    renderTravellers();
    update();
    return;
  }
  if (S.kind === "sheds") {
    const list = seeds().slice();
    const i = list.findIndex(hits);
    if (i >= 0) {
      if (list.length > 1) list.splice(i, 1);
    } else list.push(engine.travellerAt(x, y));
    S.custom = list;
    S.seeds = "custom";
    syncControls();
    update();
    return;
  }
  const j = nearestJunction(net, x, y);
  const c = nearestCity(net, net.jx[j], net.jy[j], 12);
  $("dest").value = c ? c.label : "";
  if (c) setDest(j, c.label, c.title, c.slug);
  else {
    const label = formatLatLon(...net.proj.inverse(net.jx[j], net.jy[j]));
    setDest(j, label, label, null);
  }
}

function wireControls() {
  document.querySelectorAll("[data-seg]").forEach((seg) => {
    const key = seg.dataset.seg;
    seg.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      // "My picks" starts from whatever cities are on the map now.
      if (key === "seeds" && b.dataset.v === "custom" && !S.custom.length) S.custom = seeds().slice();
      S[key] = b.dataset.v;
      if (key === "kind" && S.kind === "meet" && !S.travellers.length) loadPreset(DEFAULT_PRESET);
      syncControls();
      update(key !== "style");
    });
  });

  $("citylist").innerHTML = net.cities.map((c) => `<option value="${c.label}"></option>`).join("");
  for (const slug of QUICK) {
    const c = net.citiesBySlug.get(slug);
    if (!c) continue;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = c.name;
    b.dataset.slug = slug;
    b.addEventListener("click", () => setCity(c));
    $("quick").appendChild(b);
  }
  for (const name of [...Object.keys(PRESETS), "Clear"]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = name;
    b.addEventListener("click", () => {
      if (name === "Clear") {
        S.travellers = [];
        renderTravellers();
        $("add-traveller").focus();
        return;
      }
      loadPreset(name);
      renderTravellers();
      update();
    });
    $("presets").appendChild(b);
  }

  const onPick = (input, fn) => {
    const go = () => {
      const c = findCity(input.value);
      if (c) fn(c);
    };
    input.addEventListener("change", go);
    input.addEventListener("keydown", (e) => e.key === "Enter" && go());
  };
  onPick($("dest"), setCity);
  onPick($("add-traveller"), (c) => {
    S.travellers.push({ name: c.name, x: c.x, y: c.y, j: nearestJunction(net, c.x, c.y) });
    $("add-traveller").value = "";
    renderTravellers();
    update();
  });

  const slider = (id, key) => $(id).addEventListener("input", (e) => {
    S[key] = +e.target.value;
    syncControls();
    update();
  });
  slider("nseeds", "nSeeds");
  slider("reach", "reach");
  slider("branches", "branches");

  canvas.addEventListener("click", onMapClick);
  $("play").addEventListener("click", () => playArrival(false));
  $("record").addEventListener("click", () => playArrival(true));
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) $("record").disabled = true;
  $("save").addEventListener("click", savePoster);
  $("close-overlay").addEventListener("click", () => ($("overlay").hidden = true));

  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => update(false), 120);
  });
  window.addEventListener("hashchange", () => applyHash() && update());
}

// ---- export ---------------------------------------------------------------

function fileBase() {
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (S.kind === "sheds") return `road-catchments-${slug(shedTitle(S, R))}`;
  if (S.kind === "meet") return `meet-${slug(R.spot.title)}`;
  if (S.kind === "effect") return `four-lane-effect-${slug(S.destTitle)}`;
  return `all-roads-lead-to-${slug(S.destTitle)}`;
}

function showOverlay({ image, video, message, download }) {
  $("out-image").hidden = !image;
  $("out-video").hidden = !video;
  if (image) $("out-image").src = image;
  if (video) {
    $("out-video").src = video;
    $("out-video").play().catch(() => {});
  }
  const link = $("out-link");
  link.hidden = !download;
  if (download) {
    link.href = download.url;
    link.download = download.name;
    link.textContent = `Download ${download.name}`;
  }
  $("out-message").textContent = message;
  $("overlay").hidden = false;
}

async function savePoster() {
  const scale = 3;
  const off = document.createElement("canvas");
  off.width = PW * scale;
  off.height = PH * scale;
  drawPoster(off.getContext("2d"), scale, net, S, R);
  const blob = await new Promise((resolve) => off.toBlob(resolve, "image/png"));
  const url = URL.createObjectURL(blob);
  const name = `${fileBase()}.png`;
  showOverlay({ image: url, download: { url, name }, message: `${PW * scale} × ${PH * scale} px. Use the link, or right-click or long-press the image to save it.` });
}

// Redraws the roads in order of travel time from the destination, at 30 frames
// a second; with record = true it does so off-screen and saves a video.
function playArrival(record) {
  if (stopAnimation) stopAnimation();
  const frames = 240;
  const hold = 45;
  let target = canvas;
  let scale;
  if (record) {
    scale = 0.9; // 1080 x 1350
    target = document.createElement("canvas");
    target.width = PW * scale;
    target.height = PH * scale;
  } else {
    render();
    scale = canvas.width / PW;
  }
  const scene = drawPoster(target.getContext("2d"), scale, net, S, R, { frames });

  let recorder = null;
  if (record) {
    const chunks = [];
    const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
    recorder = new MediaRecorder(target.captureStream(30), mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : {});
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      const type = recorder.mimeType || "video/webm";
      const url = URL.createObjectURL(new Blob(chunks, { type }));
      const name = `${fileBase()}.${type.includes("mp4") ? "mp4" : "webm"}`;
      showOverlay({ video: url, download: { url, name }, message: "Video ready." });
      statusEl.textContent = "Video recorded";
    };
    recorder.start();
    statusEl.textContent = "Recording…";
  }

  let k = 0;
  let last = 0;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopAnimation = null;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  };
  const tick = (now) => {
    if (stopped) return;
    if (now - last >= 1000 / 30 - 2) {
      last = now;
      if (k < frames) scene.drawFrame(k);
      else if (k === frames) scene.finish();
      if (++k > frames + hold) return stop();
    }
    requestAnimationFrame(tick);
  };
  stopAnimation = stop;
  requestAnimationFrame(tick);
}

// ---- start ----------------------------------------------------------------

// Returns true when the hash named something and the state changed to match.
function applyHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h === "catchments" || h === "capitals") {
    const want = h === "capitals" ? "capitals" : S.seeds === "capitals" ? "top" : S.seeds;
    if (S.kind === "sheds" && S.seeds === want) return false;
    Object.assign(S, { kind: "sheds", seeds: want });
  } else if (h === "meet") {
    if (S.kind === "meet") return false;
    S.kind = "meet";
    if (!S.travellers.length) loadPreset(DEFAULT_PRESET);
  } else if (h === "four-lane") {
    if (S.kind === "effect") return false;
    S.kind = "effect";
  } else {
    const c = net.citiesBySlug.get(h);
    if (!c || (S.kind === "one" && c.slug === S.destSlug)) return false;
    S.kind = "one";
    $("dest").value = c.label;
    Object.assign(S, { dest: nearestJunction(net, c.x, c.y), destLabel: c.label, destTitle: c.title, destSlug: c.slug });
  }
  syncControls();
  return true;
}

async function init() {
  net = await loadNetwork(DATA_URL);
  engine = makeEngine(net, makeRouter(net));
  // The poster is drawn on a canvas, which will not wait for web fonts by
  // itself, so every weight it uses is requested before the first draw.
  const fonts = [300, 500, 600, 700, 800].map((w) => `${w} 20px Mukta`).concat(["400 14px 'IBM Plex Mono'", "600 14px 'IBM Plex Mono'"]);
  await Promise.all(fonts.map((f) => document.fonts.load(f))).catch(() => {});

  const kmh = net.header.speeds.kmh;
  const asOf = net.header.osm_date ? ` Road data as of ${new Date(net.header.osm_date).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}.` : "";
  $("speed-note").textContent = `Speeds are estimates by road class: expressways ${kmh[0][0]} km/h, national highways ${kmh[1][0]} (four-lane) or ${kmh[1][1]}, state highways ${kmh[2][0]} or ${kmh[2][1]}. No traffic, hills or turn costs.${asOf}`;
  $("dest").placeholder = `Search ${net.cities.length.toLocaleString("en-IN")} cities and towns`;
  wireControls();
  $("loading").hidden = true;

  // A destination is always set, so switching to a one-place map has somewhere to go.
  const home = net.citiesBySlug.get(DEFAULT_CITY) || net.cities[0];
  $("dest").value = home.label;
  Object.assign(S, { dest: nearestJunction(net, home.x, home.y), destLabel: home.label, destTitle: home.title, destSlug: home.slug });
  if (!applyHash()) syncControls();
  update();

  // For scripted exports from the console: allRoads.set({ style: "night" }), allRoads.png().
  window.allRoads = {
    state: S,
    get result() {
      return R;
    },
    net,
    set({ city, ...changes }) {
      Object.assign(S, changes);
      if (city) setCity(net.citiesBySlug.get(city));
      else {
        syncControls();
        update();
      }
    },
    png(scale = 3) {
      const off = document.createElement("canvas");
      off.width = PW * scale;
      off.height = PH * scale;
      drawPoster(off.getContext("2d"), scale, net, S, R);
      return off.toDataURL("image/png");
    },
  };
}

init().catch((err) => {
  $("loading").hidden = false;
  $("loading").textContent = `Could not load the road data: ${err.message}`;
  console.error(err);
});
