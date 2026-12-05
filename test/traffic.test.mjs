import { test } from "node:test";
import assert from "node:assert/strict";
import { simulatedProvider, tomtomProvider, providerFromEnv, nextIstanbulDeparture } from "../traffic.mjs";
import { planDayWithTraffic } from "../day.mjs";
import { travelMinutes } from "../engine.mjs";
import { GAZETTEER as G } from "../geo.mjs";
import { startServer } from "./helpers.mjs";

const H = (h, m = 0) => h * 60 + m;
const KEY = "test-key-123";
const NOW = new Date("2026-12-03T10:00:00Z"); // 13:00 in Istanbul

// A fetch stand-in that records URLs and answers like TomTom's calculateRoute.
function fakeTomTom({ seconds = 1800, meters = 20000, delay = 300, status = 200, body } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(new URL(url));
    return {
      ok: status >= 200 && status < 300, status,
      json: async () => body ?? { routes: [{ summary: { travelTimeInSeconds: seconds, lengthInMeters: meters, trafficDelayInSeconds: delay } }] }
    };
  };
  return { calls, fetchImpl };
}
const quiet = () => {};

test("simulated provider returns the engine's numbers and labels them", async () => {
  const r = await simulatedProvider().getTravelTime(G.kadikoy, G.maslak, H(18));
  assert.deepEqual(r, { minutes: travelMinutes(G.kadikoy, G.maslak, H(18)).minutes, km: travelMinutes(G.kadikoy, G.maslak, H(18)).km, source: "simulated" });
});

test("providerFromEnv: TomTom only when TOMTOM_API_KEY is set", () => {
  assert.equal(providerFromEnv({}).name, "simulated");
  assert.equal(providerFromEnv({ TOMTOM_API_KEY: KEY }, { fetchImpl: async () => { throw new Error("no network in tests"); } }).name, "tomtom");
});

test("nextIstanbulDeparture: same day if still ahead, otherwise tomorrow", () => {
  assert.equal(nextIstanbulDeparture(H(18), NOW), "2026-12-03T18:00:00+03:00");
  assert.equal(nextIstanbulDeparture(H(8), NOW), "2026-12-04T08:00:00+03:00");
  assert.equal(nextIstanbulDeparture(H(13), NOW), "2026-12-04T13:00:00+03:00");
});

test("tomtom: calls calculateRoute through the crossing with departAt and parses the summary", async () => {
  const { calls, fetchImpl } = fakeTomTom({ seconds: 1830, meters: 21450, delay: 420 });
  const p = tomtomProvider({ apiKey: KEY, fetchImpl, now: () => NOW, log: quiet });
  const via = { lat: 41.045, lng: 29.035 };
  const r = await p.getTravelTime(G.kadikoy, G.maslak, H(18), { via });
  assert.deepEqual(r, { minutes: 30.5, km: 21.5, trafficDelayMin: 7, source: "tomtom" });
  const u = calls[0];
  assert.equal(u.host, "api.tomtom.com");
  assert.equal(decodeURIComponent(u.pathname), "/routing/1/calculateRoute/40.99070,29.02450:41.04500,29.03500:41.11100,29.01900/json");
  assert.equal(u.searchParams.get("departAt"), "2026-12-03T18:00:00+03:00");
  assert.equal(u.searchParams.get("traffic"), "true");
  assert.equal(u.searchParams.get("key"), KEY);
});

test("tomtom: caches per place pair and 15-minute slot, and expires", async () => {
  const { calls, fetchImpl } = fakeTomTom();
  let clock = NOW.getTime();
  const p = tomtomProvider({ apiKey: KEY, fetchImpl, now: () => new Date(clock), cacheTtlMs: 60000, log: quiet });
  await p.getTravelTime(G.kadikoy, G.maslak, H(18));
  const again = await p.getTravelTime(G.kadikoy, G.maslak, H(18, 10)); // same 18:00-18:15 slot
  assert.equal(calls.length, 1);
  assert.equal(again.cached, true);
  await p.getTravelTime(G.kadikoy, G.maslak, H(18, 15)); // next slot
  assert.equal(calls.length, 2);
  clock += 61000;
  await p.getTravelTime(G.kadikoy, G.maslak, H(18));
  assert.equal(calls.length, 3);
});

test("tomtom: HTTP error falls back to simulated and never logs the key", async () => {
  const { fetchImpl } = fakeTomTom({ status: 403 });
  const logs = [];
  const p = tomtomProvider({ apiKey: KEY, fetchImpl, now: () => NOW, log: (m) => logs.push(m) });
  const r = await p.getTravelTime(G.kadikoy, G.maslak, H(18));
  assert.equal(r.source, "simulated");
  assert.equal(r.minutes, travelMinutes(G.kadikoy, G.maslak, H(18)).minutes);
  assert.equal(r.fallbackReason, "HTTP 403");
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes(KEY));
});

test("tomtom: timeout falls back to simulated", async () => {
  // Never answers on its own; the ref'd timer keeps the event loop alive until the abort fires.
  const hang = (url, { signal }) => new Promise((_, reject) => {
    const keepAlive = setTimeout(() => reject(new Error("fake fetch was not aborted")), 2000);
    signal.addEventListener("abort", () => { clearTimeout(keepAlive); reject(signal.reason); });
  });
  const p = tomtomProvider({ apiKey: KEY, fetchImpl: hang, timeoutMs: 20, now: () => NOW, log: quiet });
  const r = await p.getTravelTime(G.kadikoy, G.maslak, H(18));
  assert.equal(r.source, "simulated");
  assert.equal(r.fallbackReason, "timeout");
});

test("tomtom: unexpected response shape falls back to simulated", async () => {
  const { fetchImpl } = fakeTomTom({ body: { error: "nope" } });
  const r = await tomtomProvider({ apiKey: KEY, fetchImpl, now: () => NOW, log: quiet }).getTravelTime(G.kadikoy, G.maslak, H(18));
  assert.equal(r.source, "simulated");
});

const README_DAY = {
  pts: [G.kadikoy, G.besiktas, G.levent, G.maslak, G.kadikoy],
  opts: { mode: "shortest", winStart: H(12), winEnd: H(18), dwell: { Besiktas: 45, Levent: 30, Maslak: 60 } }
};

test("planDayWithTraffic: simulated provider keeps the plan and labels every leg", async () => {
  const r = await planDayWithTraffic(README_DAY.pts, README_DAY.opts, simulatedProvider());
  assert.equal(r.trafficSource, "simulated");
  assert.ok(r.legs.every((l) => l.trafficSource === "simulated"));
  assert.equal(r.arrival, "15:06");
});

test("planDayWithTraffic: live provider re-times legs, routes via the chosen crossing, keeps tolls", async () => {
  const seen = [];
  const live = { name: "tomtom", async getTravelTime(a, b, t, { via }) { seen.push({ a: a.name, b: b.name, t, via: via && via.id }); return { minutes: 30, km: 10, source: "tomtom", trafficDelayMin: 5 }; } };
  const r = await planDayWithTraffic(README_DAY.pts, README_DAY.opts, live);
  assert.equal(r.trafficSource, "tomtom");
  assert.deepEqual(seen.map((s) => s.via), ["15temmuz", null, null, "15temmuz"]);
  // order Kadikoy → Maslak (60) → Levent (30) → Besiktas (45) → Kadikoy, 30 min per leg
  assert.deepEqual(seen.map((s) => s.t), [H(12), H(13, 30), H(14, 30), H(15, 45)]);
  assert.equal(r.recommendedDeparture, "12:00");
  assert.equal(r.arrival, "16:15"); // 4 × 30 min driving + 135 min dwell
  assert.equal(r.totals.drivingMin, 120);
  assert.equal(r.totals.distanceKm, 40);
  assert.equal(r.totals.tollTRY, 59);
  assert.equal(r.totals.totalTRY, r.totals.fuelTRY + 59);
  assert.equal(r.modes.car.totalTRY, r.modes.car.fuelTRY + 59 + r.modes.car.parkingTRY);
});

test("planDayWithTraffic: after one failure the provider is not called again", async () => {
  let calls = 0;
  const flaky = { name: "tomtom", async getTravelTime(a, b, t) { calls++; return { ...(await simulatedProvider().getTravelTime(a, b, t)), fallbackReason: "timeout" }; } };
  const r = await planDayWithTraffic(README_DAY.pts, README_DAY.opts, flaky);
  assert.equal(calls, 1);
  assert.equal(r.trafficSource, "simulated");
  assert.equal(r.legs[0].fallbackReason, "timeout");
});

test("planDayWithTraffic: flags a deadline that live traffic breaks", async () => {
  const slow = { name: "tomtom", async getTravelTime() { return { minutes: 90, km: 10, source: "tomtom" }; } };
  const r = await planDayWithTraffic(README_DAY.pts, { ...README_DAY.opts, mode: "deadline", arriveBy: H(17, 30) }, slow);
  assert.equal(r.deadlineMet, false);
  assert.match(r.deadlineNote, /after 17:30/);
});

test("POST /day reports trafficSource, with the simulated default and an injected live provider", async () => {
  const body = { stops: ["Kadikoy", "Maslak"], window: { start: "12:00", end: "13:00" } };
  const sim = await startServer();
  const live = await startServer({ traffic: { name: "tomtom", async getTravelTime() { return { minutes: 40, km: 15, source: "tomtom" }; } } });
  try {
    const a = (await sim.request("POST", "/day", body)).json, b = (await live.request("POST", "/day", body)).json;
    assert.equal(a.trafficSource, "simulated");
    assert.equal(b.trafficSource, "tomtom");
    assert.equal(b.legs[0].durationMin, 40);
  } finally { await sim.close(); await live.close(); }
});
