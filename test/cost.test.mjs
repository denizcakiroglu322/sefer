import { test } from "node:test";
import assert from "node:assert/strict";
import { tollFor, fuelCost, tripCost, TOLLS_TRY, FUEL } from "../cost.mjs";

test("tollFor: one-way bridges are free Europe→Asia, others charge both ways", () => {
  assert.equal(tollFor("15temmuz", "A2E"), 59);
  assert.equal(tollFor("15temmuz", "E2A"), 0);
  assert.equal(tollFor("fsm", "A2E"), 59);
  assert.equal(tollFor("fsm", "E2A"), 0);
  assert.equal(tollFor("yss", "A2E"), 95);
  assert.equal(tollFor("yss", "E2A"), 95);
  assert.equal(tollFor("avrasya", "A2E"), 285);
  assert.equal(tollFor("avrasya", "E2A"), 285);
});

test("tollFor: unknown direction charges the full toll; unknown crossing costs nothing", () => {
  assert.equal(tollFor("15temmuz"), TOLLS_TRY["15temmuz"]);
  assert.equal(tollFor("nope", "A2E"), 0);
});

test("fuelCost: litres per 100 km × price, rounded to whole lira", () => {
  assert.equal(fuelCost(100), Math.round(FUEL.litersPer100km * FUEL.pricePerLiterTRY));
  assert.equal(fuelCost(0), 0);
  assert.equal(fuelCost(50, { litersPer100km: 10, pricePerLiterTRY: 40 }), 200);
});

test("tripCost: fuel + direction-aware toll", () => {
  const out = tripCost({ km: 20, crossingId: "15temmuz", direction: "A2E" });
  assert.equal(out.tollTRY, 59);
  assert.equal(out.totalTRY, out.fuelTRY + 59);
  assert.equal(tripCost({ km: 20, crossingId: "15temmuz", direction: "E2A" }).tollTRY, 0);
  assert.equal(tripCost({ km: 20 }).tollTRY, 0);
});
