// Toplu tasima: zaman dilimi, Istanbulkart aktarma merdiveni, hat secimi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { daypart, applyFareLadder, transitLeg } from "../transit.mjs";
import { GAZETTEER } from "../geo.mjs";

const P = (k) => GAZETTEER[k];

test("daypart: hafta ici zirve pencereleri", () => {
  assert.equal(daypart(8 * 60), "PEAK");
  assert.equal(daypart(18 * 60), "PEAK");
  assert.equal(daypart(12 * 60), "OFFPEAK");
  assert.equal(daypart(10 * 60), "OFFPEAK");
  assert.equal(daypart(20 * 60), "OFFPEAK");
});

test("applyFareLadder: 90 dk icinde aktarma indirimli, sonra sifirlanir", () => {
  const two = applyFareLadder([{ fullFare: 42, boardMin: 600 }, { fullFare: 42, boardMin: 630 }]);
  assert.equal(two, 73.27); // 42 + 31.27
  const three = applyFareLadder([
    { fullFare: 42, boardMin: 600 }, { fullFare: 42, boardMin: 620 }, { fullFare: 42, boardMin: 640 }
  ]);
  assert.equal(three, 97.29); // 42 + 31.27 + 24.02
  const apart = applyFareLadder([{ fullFare: 42, boardMin: 600 }, { fullFare: 42, boardMin: 700 }]);
  assert.equal(apart, 84);
});

test("applyFareLadder: siralama girdi sirasindan bagimsiz", () => {
  const a = [{ fullFare: 34, boardMin: 650 }, { fullFare: 42, boardMin: 600 }];
  assert.equal(applyFareLadder(a), 42 + 31.27);
});

test("transitLeg: Besiktas -> Kadikoy vapur", () => {
  const r = transitLeg(P("besiktas"), P("kadikoy"), 15 * 60);
  assert.equal(r.feasible, true);
  assert.match(r.summary, /Ferry/); // user-facing text is English since ac278dc
});

test("transitLeg: Kadikoy -> Maslak aktarmali ve iki binisli", () => {
  const r = transitLeg(P("kadikoy"), P("maslak"), 12 * 60);
  assert.equal(r.feasible, true);
  assert.equal(r.boardings.length, 2);
  assert.ok(r.totalMin > r.rideMin);
});

test("transitLeg: hat yoksa uydurmaz", () => {
  const r = transitLeg(P("silivri"), P("tuzla"), 12 * 60);
  assert.equal(r.feasible, false);
  assert.ok(r.note);
});

test("transitLeg: son seferden sonra bloklanir", () => {
  const r = transitLeg(P("besiktas"), P("kadikoy"), 23 * 60 + 59);
  assert.equal(r.feasible, false);
});
