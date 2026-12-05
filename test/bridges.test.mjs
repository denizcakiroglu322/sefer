import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseCrossing } from "../bridges.mjs";
import { GAZETTEER as G } from "../geo.mjs";

const noon = { refMin: 12 * 60 };
const riva = { name: "Riva", lat: 41.21, lng: 29.21, side: "ASIA" };     // far north, Asian side
const garipce = { name: "Garipce", lat: 41.21, lng: 29.10, side: "EU" }; // far north, European side

test("same side: no crossing needed", () => {
  const r = chooseCrossing(G.levent, G.bakirkoy, noon);
  assert.equal(r.needed, false);
  assert.equal(r.side, "EU");
});

test("direction is A2E going Asia→Europe and E2A coming back", () => {
  assert.equal(chooseCrossing(G.kadikoy, G.maslak, noon).direction, "A2E");
  assert.equal(chooseCrossing(G.maslak, G.kadikoy, noon).direction, "E2A");
});

test("15 Temmuz and FSM: tolled Asia→Europe only, free Europe→Asia", () => {
  for (const id of ["15temmuz", "fsm"]) {
    const out = [chooseCrossing(G.kadikoy, G.maslak, noon)].flatMap((r) => [r.best, ...r.alternatives]).find((c) => c.id === id);
    const back = [chooseCrossing(G.maslak, G.kadikoy, noon)].flatMap((r) => [r.best, ...r.alternatives]).find((c) => c.id === id);
    assert.equal(out.toll, 59, `${id} A2E`);
    assert.equal(back.toll, 0, `${id} E2A`);
  }
});

test("YSS: tolled in both directions, and chosen for far-north trips", () => {
  const there = chooseCrossing(riva, garipce, noon), back = chooseCrossing(garipce, riva, noon);
  assert.equal(there.best.id, "yss");
  assert.equal(back.best.id, "yss");
  assert.equal(there.best.toll, 95);
  assert.equal(back.best.toll, 95);
});

test("Avrasya tunnel: faster for Kadıköy→Bakırköy but not worth ₺285 at the default value of time", () => {
  const r = chooseCrossing(G.kadikoy, G.bakirkoy, noon);
  const avrasya = r.alternatives.find((c) => c.id === "avrasya");
  assert.equal(r.valueOfTimeTRYPerMin, 5);
  assert.equal(r.best.id, "15temmuz");
  assert.ok(avrasya.totalMin < r.best.totalMin - 10, "tunnel saves >10 min");
  assert.equal(avrasya.toll, 285);
});

test("Avrasya tunnel wins once time is worth more (break-even ≈ 15 ₺/min)", () => {
  assert.equal(chooseCrossing(G.kadikoy, G.bakirkoy, { ...noon, valueOfTime: 14 }).best.id, "15temmuz");
  assert.equal(chooseCrossing(G.kadikoy, G.bakirkoy, { ...noon, valueOfTime: 15 }).best.id, "avrasya");
});

test("score = minutes × value of time + toll, and candidates are sorted by it", () => {
  const r = chooseCrossing(G.kadikoy, G.bakirkoy, noon);
  const all = [r.best, ...r.alternatives];
  for (const c of all) assert.equal(c.score, Math.round((c.totalMin * 5 + c.toll) * 10) / 10);
  for (let i = 1; i < all.length; i++) assert.ok(all[i - 1].score <= all[i].score);
});
