import { test } from "node:test";
import assert from "node:assert/strict";
import { orderFixedEnds, simulateDay, planDay } from "../day.mjs";
import { travelMinutes } from "../engine.mjs";
import { GAZETTEER as G } from "../geo.mjs";

const H = (h, m = 0) => h * 60 + m;
const names = (pts) => pts.map((p) => p.name);

function permutations(a) {
  if (a.length <= 1) return [a];
  return a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p]));
}
const pathMin = (pts, ref) => pts.slice(1).reduce((s, p, i) => s + travelMinutes(pts[i], p, ref).minutes, 0);

test("stop ordering: first and last stay fixed and the middle is the true optimum", () => {
  const pts = [G.kadikoy, G.besiktas, G.levent, G.maslak, G.sisli, G.kadikoy];
  const out = orderFixedEnds(pts, H(15));
  assert.equal(out[0], G.kadikoy);
  assert.equal(out.at(-1), G.kadikoy);
  const best = Math.min(...permutations(pts.slice(1, -1)).map((m) => pathMin([pts[0], ...m, pts.at(-1)], H(15))));
  assert.ok(Math.abs(pathMin(out, H(15)) - best) < 1e-9);
});

test("stop ordering: 3 or fewer stops are returned unchanged", () => {
  const pts = [G.kadikoy, G.maslak, G.levent];
  assert.deepEqual(names(orderFixedEnds(pts, H(12))), names(pts));
});

test("day simulation: the clock advances by drive time plus dwell; no dwell at the last stop", () => {
  const pts = [G.kadikoy, G.besiktas, G.kadikoy];
  const sim = simulateDay(pts, H(12), (n) => (n === "Besiktas" ? 45 : 999), 0);
  assert.equal(sim.dwellMin, 45);
  assert.equal(sim.legs[1].depart, (() => { const m = H(12) + sim.legs[0].durationMin + 45; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(Math.round(m % 60)).padStart(2, "0")}`; })());
  assert.ok(Math.abs(sim.arrivalMin - (H(12) + sim.drivingMin + 45)) < 1e-9);
});

test("day: round trip over 15 Temmuz pays the toll once (₺59, not ₺118)", () => {
  const r = planDay([G.kadikoy, G.besiktas, G.kadikoy], { mode: "shortest", winStart: H(12), winEnd: H(13) });
  assert.deepEqual(r.legs.map((l) => l.crossing && [l.crossing.id, l.crossing.direction]), [["15temmuz", "A2E"], ["15temmuz", "E2A"]]);
  assert.deepEqual(r.legs.map((l) => l.tollTRY), [59, 0]);
  assert.equal(r.totals.tollTRY, 59);
});

test("departure scan: shortest mode never recommends a slower departure inside the window", () => {
  const pts = [G.tuzla, G.maslak];
  const r = planDay(pts, { mode: "shortest", winStart: H(16), winEnd: H(20) });
  const chosen = r.totals.drivingMin;
  for (let d = H(16); d <= H(20); d += 5) assert.ok(simulateDay(pts, d, () => 0, 0).drivingMin >= chosen);
});

test("deadline mode: latest departure that still arrives in time", () => {
  const pts = [G.kadikoy, G.besiktas, G.levent, G.maslak, G.kadikoy];
  const dwell = { Besiktas: 45, Levent: 30, Maslak: 60 };
  const r = planDay(pts, { mode: "deadline", winStart: H(12), winEnd: H(18), arriveBy: H(17, 30), dwell });
  assert.equal(r.recommendedDeparture, "14:05");
  const ordered = r.order.map((n) => Object.values(G).find((p) => p.name === n));
  const dwellOf = (n) => dwell[n] || 0;
  assert.ok(simulateDay(ordered, H(14, 5), dwellOf, 0).arrivalMin <= H(17, 30));
  assert.ok(simulateDay(ordered, H(14, 10), dwellOf, 0).arrivalMin > H(17, 30));
});

test("deadline mode: impossible deadline returns feasible:false", () => {
  const r = planDay([G.tuzla, G.maslak], { mode: "deadline", winStart: H(12), winEnd: H(18), arriveBy: H(12, 10) });
  assert.equal(r.feasible, false);
});
