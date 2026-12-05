import { test } from "node:test";
import assert from "node:assert/strict";
import { simulatedCongestionAt, travelMinutes, scanDeparture, latestDeparture, optimizeSequence, haversineKm, fmt } from "../engine.mjs";
import { GAZETTEER as G } from "../geo.mjs";

const H = (h, m = 0) => h * 60 + m;

test("simulatedCongestionAt: ~1.0 at night, peaks at 08:30 and 18:00, evening is the worst", () => {
  assert.ok(Math.abs(simulatedCongestionAt(H(3)) - 1) < 0.001);
  const morning = simulatedCongestionAt(H(8, 30)), evening = simulatedCongestionAt(H(18)), noon = simulatedCongestionAt(H(12));
  assert.ok(morning > 2 && evening > morning, `morning ${morning}, evening ${evening}`);
  assert.ok(noon < 1.1);
  // local maxima: neighbours on both sides are lower
  for (const peak of [H(8, 30), H(18)]) {
    assert.ok(simulatedCongestionAt(peak) > simulatedCongestionAt(peak - 30));
    assert.ok(simulatedCongestionAt(peak) > simulatedCongestionAt(peak + 30));
  }
});

test("simulatedCongestionAt: wraps around midnight and never drops below 1", () => {
  assert.equal(simulatedCongestionAt(H(18) + 1440), simulatedCongestionAt(H(18)));
  assert.equal(simulatedCongestionAt(H(18) - 1440), simulatedCongestionAt(H(18)));
  for (let m = 0; m < 1440; m += 15) assert.ok(simulatedCongestionAt(m) >= 1);
});

test("simulatedCongestionAt: rain boost is multiplicative", () => {
  assert.ok(Math.abs(simulatedCongestionAt(H(12), 0.18) - simulatedCongestionAt(H(12)) * 1.18) < 1e-12);
});

test("travelMinutes: distance × detour, time grows in the peak, zero for the same point", () => {
  const t = travelMinutes(G.kadikoy, G.maslak, H(12));
  assert.equal(t.km, Math.round(haversineKm(G.kadikoy, G.maslak) * 1.35 * 10) / 10);
  assert.equal(t.minutes, 23.9);
  assert.equal(travelMinutes(G.kadikoy, G.maslak, H(18)).minutes, 52.8);
  assert.equal(travelMinutes(G.kadikoy, G.kadikoy, H(12)).minutes, 0);
});

test("scanDeparture: samples the whole window and returns the minimum", () => {
  const r = scanDeparture(G.tuzla, G.maslak, { startMin: H(6), endMin: H(21), stepMin: 10 });
  assert.equal(r.sampleCount, 91);
  assert.equal(r.best.minutes, Math.min(...r.rows.map((x) => x.minutes)));
  assert.ok(r.best.departMin >= H(6) && r.best.departMin <= H(21));
});

test("scanDeparture: inside a peak-only window it picks the edge furthest from 18:00", () => {
  const r = scanDeparture(G.tuzla, G.maslak, { startMin: H(17), endMin: H(19), stepMin: 10 });
  assert.equal(r.best.depart, "19:00");
});

test("latestDeparture: latest start that arrives in time; one step later misses", () => {
  const arriveBy = H(17, 30);
  const r = latestDeparture(G.tuzla, G.maslak, arriveBy, { stepMin: 5 });
  assert.equal(r.feasible, true);
  assert.equal(r.latest.depart, "15:30");
  assert.ok(r.latest.departMin + r.latest.minutes <= arriveBy);
  const next = travelMinutes(G.tuzla, G.maslak, r.latest.departMin + 5);
  assert.ok(r.latest.departMin + 5 + next.minutes > arriveBy);
});

test("latestDeparture: infeasible deadline says so", () => {
  const r = latestDeparture(G.tuzla, G.maslak, H(4, 30), { stepMin: 5 });
  assert.equal(r.feasible, false);
  assert.equal(r.latest, null);
});

test("optimizeSequence: keeps the start, visits every stop once, never worse than input order", () => {
  const stops = [G.levent, G.kartal, G.sisli, G.besiktas, G.maslak];
  const r = optimizeSequence(stops, { refMin: H(12) });
  assert.equal(r.optimized.order[0], "Levent");
  assert.deepEqual([...r.optimized.order].sort(), stops.map((s) => s.name).sort());
  assert.ok(r.optimized.minutes <= r.baseline.minutes);
  assert.deepEqual(r.optimized.order, ["Levent", "Maslak", "Sisli", "Besiktas", "Kartal"]);
});

// From main (PR #2).
test("haversineKm: zero for the same point, ~13.4 km Kadikoy -> Maslak, symmetric", () => {
  assert.equal(haversineKm(G.kadikoy, G.kadikoy), 0);
  const km = haversineKm(G.kadikoy, G.maslak);
  assert.ok(km > 12.5 && km < 14.5, `unexpected distance: ${km}`);
  assert.equal(km, haversineKm(G.maslak, G.kadikoy));
});

test("optimizeSequence: a single stop returns an error", () => {
  assert.ok(optimizeSequence([G.levent]).error);
});

test("fmt.hhmm: wraps around midnight and zero-pads", () => {
  assert.equal(fmt.hhmm(0), "00:00");
  assert.equal(fmt.hhmm(9 * 60 + 5), "09:05");
  assert.equal(fmt.hhmm(1440 + 75), "01:15");
  assert.equal(fmt.hhmm(-30), "23:30");
});
