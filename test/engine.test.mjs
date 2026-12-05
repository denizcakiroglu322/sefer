// Motor cekirdegi: mesafe, trafik egrisi, cikis taramasi, deadline, sira optimizasyonu.
// Sifir bagimlilik: yalnizca node:test + node:assert.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONFIG, haversineKm, congestionAt, travelMinutes,
  scanDeparture, latestDeparture, optimizeSequence, fmt
} from "../engine.mjs";
import { GAZETTEER } from "../geo.mjs";

const P = (k) => GAZETTEER[k];

test("haversineKm: sifir mesafe ve bilinen bir mesafe", () => {
  assert.equal(haversineKm(P("kadikoy"), P("kadikoy")), 0);
  // Kadikoy -> Maslak kus ucusu ~13.4 km
  const km = haversineKm(P("kadikoy"), P("maslak"));
  assert.ok(km > 12.5 && km < 14.5, `beklenmeyen mesafe: ${km}`);
  // simetrik
  assert.equal(km, haversineKm(P("maslak"), P("kadikoy")));
});

test("congestionAt: sabah ve aksam zirveleri ogle ve geceden yuksek", () => {
  const night = congestionAt(3 * 60);
  const noon = congestionAt(12 * 60);
  const morning = congestionAt(CONFIG.traffic.morning.center);
  const evening = congestionAt(CONFIG.traffic.evening.center);
  assert.ok(night >= 1 && night < 1.01, "gece neredeyse serbest akis olmali");
  assert.ok(morning > noon * 1.8);
  assert.ok(evening > morning, "aksam zirvesi sabahtan agir");
});

test("congestionAt: gun sinirinda sarar ve yagmur carpani uygular", () => {
  assert.equal(congestionAt(-60), congestionAt(23 * 60));
  assert.equal(congestionAt(1440 + 600), congestionAt(600));
  const dry = congestionAt(12 * 60);
  assert.ok(Math.abs(congestionAt(12 * 60, 0.18) - dry * 1.18) < 1e-9);
});

test("travelMinutes: zirvede ogleden uzun, deterministik", () => {
  const a = P("kadikoy"), b = P("maslak");
  const noon = travelMinutes(a, b, 12 * 60);
  const peak = travelMinutes(a, b, 18 * 60);
  assert.ok(peak.minutes > noon.minutes * 1.8);
  assert.deepEqual(travelMinutes(a, b, 12 * 60), noon);
  assert.equal(noon.km, fmt.round1(haversineKm(a, b) * CONFIG.detour));
});

test("scanDeparture: en iyi kalkis zirve saatlerinde degil", () => {
  const r = scanDeparture(P("tuzla"), P("maslak"), { startMin: 6 * 60, endMin: 21 * 60, stepMin: 10 });
  assert.equal(r.sampleCount, 91);
  const peak = r.rows.find((x) => x.depart === "18:00");
  assert.ok(r.best.minutes < peak.minutes);
  assert.ok(r.rows.every((x) => x.minutes >= r.best.minutes));
});

test("latestDeparture: sonuc deadline'a yetisir, 5 dk sonrasi yetismez", () => {
  const from = P("tuzla"), to = P("maslak"), arriveBy = 17 * 60 + 30;
  const r = latestDeparture(from, to, arriveBy, { stepMin: 5 });
  assert.equal(r.feasible, true);
  assert.ok(r.latest.departMin + r.latest.minutes <= arriveBy);
  const next = r.latest.departMin + 5;
  assert.ok(next + travelMinutes(from, to, next).minutes > arriveBy);
});

test("latestDeparture: imkansiz pencerede feasible=false", () => {
  const r = latestDeparture(P("silivri"), P("pendik"), 4 * 60 + 10, { startMin: 4 * 60 });
  assert.equal(r.feasible, false);
  assert.equal(r.latest, null);
});

test("optimizeSequence: kotu sirali girdiyi iyilestirir, baslangic sabit", () => {
  const stops = [P("levent"), P("kartal"), P("sisli"), P("besiktas"), P("maslak")];
  const r = optimizeSequence(stops, { refMin: 12 * 60 });
  assert.equal(r.optimized.order[0], "Levent");
  assert.ok(r.optimized.minutes < r.baseline.minutes);
  assert.ok(r.savedMinutes > 0);
  assert.deepEqual([...r.optimized.order].sort(), [...r.baseline.order].sort());
});

test("optimizeSequence: tek durakla hata doner", () => {
  assert.ok(optimizeSequence([P("levent")]).error);
});

test("fmt.hhmm: sarma ve sifir dolgusu", () => {
  assert.equal(fmt.hhmm(0), "00:00");
  assert.equal(fmt.hhmm(9 * 60 + 5), "09:05");
  assert.equal(fmt.hhmm(1440 + 75), "01:15");
  assert.equal(fmt.hhmm(-30), "23:30");
});
