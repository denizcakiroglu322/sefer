import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers.mjs";

let srv;
before(async () => { srv = await startServer(); });
after(() => srv.close());

test("GET /health", async () => {
  const r = await srv.request("GET", "/health");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.service, "sefer");
});

test("POST /day returns order, departure, legs, totals and modes", async () => {
  const r = await srv.request("POST", "/day", {
    stops: ["Kadikoy", "Besiktas", "Levent", "Maslak", "Kadikoy"],
    dwell: { Besiktas: 45, Levent: 30, Maslak: 60 },
    window: { start: "12:00", end: "18:00" }
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /application\/json/);
  const d = r.json;
  assert.deepEqual(d.order, ["Kadikoy", "Maslak", "Levent", "Besiktas", "Kadikoy"]);
  assert.equal(d.recommendedDeparture, "12:00");
  assert.equal(d.legs.length, 4);
  assert.equal(d.totals.tollTRY, 59);
  assert.equal(d.totals.totalTRY, d.totals.fuelTRY + d.totals.tollTRY);
  assert.ok(d.modes.car && d.modes.transit);
  assert.deepEqual(d.points.map((p) => p.name), d.order);
  assert.ok(d.points.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && (p.side === "EU" || p.side === "ASIA")));
  const why = d.legs[0].crossing.why;
  assert.equal(why.options[0].id, d.legs[0].crossing.id);
  assert.deepEqual(why.options.map((o) => o.id).sort(), ["15temmuz", "avrasya", "fsm", "yss"]);
  assert.equal(d.legs[1].crossing, null);
});

test("POST /day uses the injected weather (rain slows the plan)", async () => {
  const rainy = await startServer({ getWeather: async () => ({ available: true, suggestedRainBoost: 0.18 }) });
  try {
    const body = { stops: ["Kadikoy", "Maslak"], window: { start: "12:00", end: "12:05" } };
    const dry = (await srv.request("POST", "/day", body)).json;
    const wet = (await rainy.request("POST", "/day", body)).json;
    assert.ok(wet.totals.drivingMin > dry.totals.drivingMin);
  } finally { await rainy.close(); }
});

test("POST /day rejects a missing stops list with 400", async () => {
  const r = await srv.request("POST", "/day", {});
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, "invalid_request");
  assert.equal(r.json.error.field, "stops");
});

test("POST /day rejects malformed JSON with 400", async () => {
  const r = await srv.request("POST", "/day", "{not json");
  assert.equal(r.status, 400);
});

test("unknown route is 404", async () => {
  const r = await srv.request("GET", "/nope");
  assert.equal(r.status, 404);
});

test("GET / serves the web UI", async () => {
  const r = await srv.request("GET", "/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/html/);
  assert.match(r.text, /<title>Sefer/);
});
