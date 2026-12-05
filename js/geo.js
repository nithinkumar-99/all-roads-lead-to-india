// Albers equal-area conic projection. Coordinates are kilometres; the constants
// come from the data file so they always match what data-build/ used.
export function makeProjection({ R, p1, p2, p0, l0 }) {
  const d = Math.PI / 180;
  const n = (Math.sin(p1 * d) + Math.sin(p2 * d)) / 2;
  const C = Math.cos(p1 * d) ** 2 + 2 * n * Math.sin(p1 * d);
  const rho0 = (R * Math.sqrt(C - 2 * n * Math.sin(p0 * d))) / n;
  return {
    forward(lon, lat) {
      const th = n * (lon - l0) * d;
      const rho = (R * Math.sqrt(C - 2 * n * Math.sin(lat * d))) / n;
      return [rho * Math.sin(th), rho0 - rho * Math.cos(th)];
    },
    inverse(x, y) {
      const yy = rho0 - y;
      const rho = Math.hypot(x, yy);
      const th = Math.atan2(x, yy);
      const lat = Math.asin((C - ((rho * n) / R) ** 2) / (2 * n)) / d;
      return [l0 + th / n / d, lat];
    },
  };
}

const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];

// Bearing in radians, 0 = north, clockwise.
export function compass(bearing) {
  const turn = 2 * Math.PI;
  return COMPASS[Math.round((((bearing % turn) + turn) % turn) / (Math.PI / 4)) % 8];
}

export function formatLatLon(lon, lat, digits = 2) {
  return `${Math.abs(lat).toFixed(digits)}°${lat < 0 ? "S" : "N"} ${Math.abs(lon).toFixed(digits)}°${lon < 0 ? "W" : "E"}`;
}

export function slugify(s) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
