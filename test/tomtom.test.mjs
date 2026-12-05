// TomTom entegrasyonu — ag YOK: fetch sahte (enjekte) fonksiyonla degistirilir.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  departAtFor, locationsPath, buildRouteUrl, parseRoute, splitSegments,
  thinPoints, routeLegs, applyTraffic, tomtomEnabled, _clearCache
} from "../tomtom.mjs";
import { CROSSINGS } from "../bridges.mjs";
import { GAZETTEER } from "../geo.mjs";

const BY_ID = Object.fromEntries(CROSSINGS.map((c) => [c.id, c]));
const K = GAZETTEER.kadikoy, B = GAZETTEER.besiktas, L = GAZETTEER.levent;
const ENV = { TOMTOM_API_KEY: "test-key-123" };
// 2026-12-05 10:00 Istanbul = 07:00 UTC
const NOW = new Date("2026-12-05T07:00:00Z");

beforeEach(() => _clearCache());

// Sahte TomTom yaniti: her bacak icin verilen sure/mesafe
const fakeRoute = (legs) => ({
  routes: [{
    summary: {},
    legs: legs.map(([sec, m, delay = 0]) => ({
      summary: { travelTimeInSeconds: sec, lengthInMeters: m, trafficDelayInSeconds: delay },
      points: [{ latitude: 41, longitude: 29 }, { latitude: 41.001, longitude: 29.001 }, { latitude: 41.01, longitude: 29.01 }]
    }))
  }]
});
const okRes = (json) => ({ ok: true, status: 200, json: async () => json });

test("tomtomEnabled: bos/eksik anahtar kapali", () => {
  assert.equal(tomtomEnabled({}), false);
  assert.equal(tomtomEnabled({ TOMTOM_API_KEY: "  " }), false);
  assert.equal(tomtomEnabled(ENV), true);
});

test("departAtFor: gelecek saat bugun, gecmis saat yarin, +03:00", () => {
  assert.equal(departAtFor(14 * 60, NOW), "2026-12-05T14:00:00+03:00");
  assert.equal(departAtFor(8 * 60 + 5, NOW), "2026-12-06T08:05:00+03:00");
  assert.equal(departAtFor(1440 + 30, NOW), "2026-12-06T00:30:00+03:00"); // gece yarisi tasmasi
  // ay sonu
  assert.equal(departAtFor(9 * 60, new Date("2026-12-31T20:00:00Z")), "2027-01-01T09:00:00+03:00");
});

test("locationsPath: kopru circle ara-noktasi olarak eklenir", () => {
  const p = locationsPath([K, B, L], [BY_ID["15temmuz"], null]);
  assert.equal(p, "40.9907,29.0245:circle(41.045,29.035,600):41.043,29.009:41.082,29.01");
  const t = locationsPath([K, B], [BY_ID.avrasya]);
  assert.match(t, /circle\(40\.995,29,1200\)/);
});

test("buildRouteUrl: trafik + kalkis parametreleri", () => {
  const u = new URL(buildRouteUrl([K, B], [null], 14 * 60, "abc", NOW));
  assert.equal(u.searchParams.get("traffic"), "true");
  assert.equal(u.searchParams.get("travelMode"), "car");
  assert.equal(u.searchParams.get("departAt"), "2026-12-05T14:00:00+03:00");
  assert.equal(u.searchParams.get("key"), "abc");
  assert.ok(u.pathname.endsWith("/json"));
});

test("splitSegments: beklemesiz bacaklar tek istekte, beklemeli durakta yeni istek", () => {
  const legs = [
    { a: K, b: B, departMin: 600, dwellAfter: 0 },
    { a: B, b: L, departMin: 615, dwellAfter: 30 },
    { a: L, b: K, departMin: 660, dwellAfter: 0 }
  ];
  const s = splitSegments(legs);
  assert.equal(s.length, 2);
  assert.deepEqual(s.map((x) => [x.start, x.pts.length, x.departMin]), [[0, 3, 600], [2, 2, 660]]);
});

test("parseRoute: sure/mesafe/gecikme ve bacak sayisi kontrolu", () => {
  const r = parseRoute(fakeRoute([[1500, 12345, 300]]), 1);
  assert.deepEqual([r[0].durationMin, r[0].distanceKm, r[0].trafficDelayMin], [25, 12.3, 5]);
  assert.throws(() => parseRoute(fakeRoute([[1, 1]]), 2), /bacak sayisi/);
  assert.throws(() => parseRoute({}, 1));
});

test("thinPoints: yakin noktalar atilir, uclar kalir", () => {
  const pts = [{ latitude: 41, longitude: 29 }, { latitude: 41.00001, longitude: 29 }, { latitude: 41.01, longitude: 29 }];
  assert.deepEqual(thinPoints(pts), [[41, 29], [41.01, 29]]);
});

test("routeLegs: anahtar yoksa fetch hic cagrilmaz", async () => {
  let called = 0;
  const r = await routeLegs([{ a: K, b: B, departMin: 600, dwellAfter: 0 }], { env: {}, fetch: () => { called++; } });
  assert.deepEqual(r, { ok: false, reason: "no_key" });
  assert.equal(called, 0);
});

test("routeLegs: HTTP hatasi -> ok:false, mesajda anahtar sizmaz", async () => {
  const r = await routeLegs([{ a: K, b: B, departMin: 600, dwellAfter: 0 }],
    { env: ENV, now: NOW, fetch: async () => ({ ok: false, status: 403 }) });
  assert.equal(r.ok, false);
  assert.equal(r.note, "http 403");
  const r2 = await routeLegs([{ a: K, b: B, departMin: 600, dwellAfter: 0 }],
    { env: ENV, now: NOW, fetch: async (url) => { throw new Error("fail " + url); } });
  assert.equal(r2.ok, false);
  assert.ok(!r2.note.includes("test-key-123"));
});

test("routeLegs: ayni istek onbellekten gelir (kota korunur)", async () => {
  let calls = 0;
  const f = async () => { calls++; return okRes(fakeRoute([[600, 5000]])); };
  const legs = [{ a: K, b: B, departMin: 900, dwellAfter: 0 }];
  const a = await routeLegs(legs, { env: ENV, now: NOW, fetch: f });
  const b = await routeLegs(legs, { env: ENV, now: NOW, fetch: f });
  assert.equal(calls, 1);
  assert.equal(a.requests, 1);
  assert.equal(b.cached, 1);
});

// simulateDay benzeri model cikti
const modelSim = () => ({
  legs: [
    { from: "Kadikoy", to: "Besiktas", durationMin: 15, distanceKm: 8, crossing: { id: "15temmuz", name: "x", direction: "A2E" }, tollTRY: 59 },
    { from: "Besiktas", to: "Levent", durationMin: 10, distanceKm: 5, crossing: null, tollTRY: 0 },
    { from: "Levent", to: "Kadikoy", durationMin: 20, distanceKm: 14, crossing: { id: "15temmuz", name: "x", direction: "E2A" }, tollTRY: 0 }
  ],
  drivingMin: 45, dwellMin: 30, arrivalMin: 600 + 75, doorToDoorMin: 75, totalKm: 27, tollTRY: 59
});
const dwellOf = (n) => (n === "Levent" ? 30 : 0);
const PTS = [{ ...K, name: "Kadikoy" }, { ...B, name: "Besiktas" }, { ...L, name: "Levent" }, { ...K, name: "Kadikoy" }];

test("applyTraffic: TomTom sureleriyle zaman cizelgesi yeniden kurulur", async () => {
  const urls = [];
  const f = async (url) => {
    urls.push(url);
    // 1. istek: Kadikoy->Besiktas->Levent (2 bacak), 2. istek: Levent->Kadikoy
    return okRes(url.includes("departAt=2026-12-05T14%3A00") ? fakeRoute([[1200, 9000, 240], [900, 6000]]) : fakeRoute([[1800, 15000]]));
  };
  const { sim, traffic } = await applyTraffic(PTS, modelSim(), 14 * 60, dwellOf, BY_ID, { env: ENV, now: NOW, fetch: f });
  assert.equal(traffic.source, "tomtom");
  assert.equal(urls.length, 2);
  assert.equal((urls[0].match(/circle\(/g) || []).length, 1);      // ilk istekte yalniz 15 Temmuz
  assert.ok(urls[1].includes("departAt=2026-12-05T14%3A55"));        // 14:00 + 15 + 10 + 30 bekleme
  assert.deepEqual(sim.legs.map((l) => l.durationMin), [20, 15, 30]);
  assert.deepEqual(sim.legs.map((l) => l.modelMin), [15, 10, 20]);
  assert.equal(sim.legs[0].trafficDelayMin, 4);
  assert.deepEqual(sim.legs.map((l) => [l.depart, l.arrive]), [["14:00", "14:20"], ["14:20", "14:35"], ["15:05", "15:35"]]);
  assert.equal(sim.drivingMin, 65);
  assert.equal(sim.totalKm, 30);
  assert.equal(sim.doorToDoorMin, 95);
  assert.equal(sim.tollTRY, 59);                                       // ucret modelden korunur
  assert.ok(Array.isArray(sim.legs[0].geometry) && sim.legs[0].geometry.length >= 2);
});

test("applyTraffic: hata/anahtarsiz -> model aynen, aciklayici not", async () => {
  const m = modelSim();
  const a = await applyTraffic(PTS, m, 600, dwellOf, BY_ID, { env: {} });
  assert.equal(a.sim, m);
  assert.equal(a.traffic.source, "model");
  assert.equal(a.traffic.reason, "no_key");
  const b = await applyTraffic(PTS, m, 600, dwellOf, BY_ID, { env: ENV, now: NOW, fetch: async () => okRes({ routes: [] }) });
  assert.equal(b.sim, m);
  assert.equal(b.traffic.reason, "error");
});
