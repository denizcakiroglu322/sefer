// Bogaz gecisi secimi, yon-duyarli kopru ucreti, yakit ve geocoder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseCrossing, CROSSINGS } from "../bridges.mjs";
import { tollFor, fuelCost, tripCost, TOLLS_TRY } from "../cost.mjs";
import { GAZETTEER, sideOf, geocode } from "../geo.mjs";

const P = (k) => GAZETTEER[k];

test("tollFor: 15 Temmuz ve FSM yalniz Anadolu->Avrupa ucretli", () => {
  for (const id of ["15temmuz", "fsm"]) {
    assert.equal(tollFor(id, "A2E"), TOLLS_TRY[id]);
    assert.equal(tollFor(id, "E2A"), 0);
  }
});

test("tollFor: YSS ve Avrasya her iki yonde ucretli", () => {
  for (const id of ["yss", "avrasya"]) {
    assert.equal(tollFor(id, "A2E"), TOLLS_TRY[id]);
    assert.equal(tollFor(id, "E2A"), TOLLS_TRY[id]);
  }
});

test("tollFor: yon bilinmiyorsa tam ucret, bilinmeyen gecis 0", () => {
  assert.equal(tollFor("15temmuz", null), TOLLS_TRY["15temmuz"]);
  assert.equal(tollFor("yok-boyle-kopru", "A2E"), 0);
});

test("gidis-donus 15 Temmuz: tek ucret, cift degil", () => {
  const roundTrip = tollFor("15temmuz", "A2E") + tollFor("15temmuz", "E2A");
  assert.equal(roundTrip, TOLLS_TRY["15temmuz"]);
});

test("fuelCost ve tripCost tutarli", () => {
  assert.equal(fuelCost(0), 0);
  assert.equal(fuelCost(100, { pricePerLiterTRY: 50, litersPer100km: 8 }), 400);
  const t = tripCost({ km: 100, crossingId: "fsm", direction: "A2E", fuel: { pricePerLiterTRY: 50, litersPer100km: 8 } });
  assert.equal(t.totalTRY, 400 + TOLLS_TRY.fsm);
});

test("sideOf: gazetteer alani oncelikli, yoksa boylam esigi", () => {
  assert.equal(sideOf(P("kadikoy")), "ASIA");
  assert.equal(sideOf(P("levent")), "EU");
  assert.equal(sideOf({ lat: 41, lng: 28.9 }), "EU");
  assert.equal(sideOf({ lat: 41, lng: 29.2 }), "ASIA");
});

test("chooseCrossing: ayni yakada gecis gerekmez", () => {
  const r = chooseCrossing(P("levent"), P("besiktas"));
  assert.equal(r.needed, false);
});

test("chooseCrossing: yon dogru ve tum adaylar siralanir", () => {
  const r = chooseCrossing(P("kadikoy"), P("maslak"), { refMin: 12 * 60 });
  assert.equal(r.needed, true);
  assert.equal(r.direction, "A2E");
  assert.equal(1 + r.alternatives.length, CROSSINGS.length);
  const scores = [r.best, ...r.alternatives].map((c) => c.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => a - b));
});

test("chooseCrossing: bir dakika icin Avrasya'ya 285 TL odemez", () => {
  const r = chooseCrossing(P("kadikoy"), P("besiktas"), { refMin: 12 * 60 });
  assert.notEqual(r.best.id, "avrasya");
});

test("chooseCrossing: topluluk tikanikligi kazanani degistirebilir", () => {
  const base = chooseCrossing(P("kadikoy"), P("maslak"), { refMin: 12 * 60 });
  const jam = (id) => (id === base.best.id ? 3 : 0); // kazanan kopruye +%300
  const r = chooseCrossing(P("kadikoy"), P("maslak"), { refMin: 12 * 60, congestion: jam });
  assert.notEqual(r.best.id, base.best.id);
});

test("geocode: gazetteer Turkce karakter ve buyuk harf toleransli (ag gerekmez)", async () => {
  const a = await geocode("KADIKÖY");
  const b = await geocode("Beşiktaş");
  assert.equal(a.name, "Kadikoy");
  assert.equal(a.source, "gazetteer");
  assert.equal(b.name, "Besiktas");
});
