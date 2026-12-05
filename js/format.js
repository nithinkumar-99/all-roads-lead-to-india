const NUM = new Intl.NumberFormat("en-IN");

export function formatMinutes(min) {
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const m = total - h * 60;
  return h ? `${h} h ${String(m).padStart(2, "0")} m` : `${m} min`;
}

export function formatKm(km) {
  return `${NUM.format(km >= 100 ? Math.round(km / 10) * 10 : Math.round(km))} km`;
}

// Route costs are minutes when routing by time and kilometres by distance.
export function formatCost(value, metric) {
  return metric === "dist" ? formatKm(value) : formatMinutes(value);
}

export function formatShare(share) {
  const pct = share * 100;
  return `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
}

// Labels for a ladder of thresholds: "under 15 min", "15–60 min", ..., "12 h +".
export function stepLabels(steps, metric) {
  const unit = (v) => {
    if (metric === "dist") return [String(v), "km"];
    return v >= 60 ? [String(v / 60), "h"] : [String(v), "min"];
  };
  const out = [`under ${unit(steps[0]).join(" ")}`];
  for (let i = 1; i < steps.length; i++) {
    const [a, ua] = unit(steps[i - 1]);
    const [b, ub] = unit(steps[i]);
    out.push(ua === ub ? `${a}–${b} ${ub}` : `${a} ${ua}–${b} ${ub}`);
  }
  out.push(`${unit(steps[steps.length - 1]).join(" ")} +`);
  return out;
}
