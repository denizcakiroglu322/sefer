import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./helpers.mjs";

let srv;
const logs = [];
before(async () => { srv = await startServer({ log: (l) => logs.push(l) }); });
after(() => srv.close());

const day = (body) => srv.request("POST", "/day", body);
const ok = { stops: ["Kadikoy", "Levent"] };

async function expect400(body, field, re) {
  const r = await day(body);
  assert.equal(r.status, 400, JSON.stringify(r.json));
  assert.equal(typeof r.json.error.code, "string");
  assert.equal(r.json.error.field, field);
  if (re) assert.match(r.json.error.message, re);
}

test("/day validation: stops", async () => {
  await expect400({}, "stops", /array/);
  await expect400({ stops: ["Kadikoy"] }, "stops", /at least 2/);
  await expect400({ stops: Array(13).fill("Kadikoy") }, "stops", /At most 12/);
  await expect400({ stops: ["Kadikoy", ""] }, "stops[1]", /empty/);
  await expect400({ stops: ["Kadikoy", 42] }, "stops[1]");
  await expect400({ stops: ["Kadikoy", { lat: 48.85, lng: 2.35 }] }, "stops[1]", /outside Istanbul/);
});

test("/day validation: window, mode, deadline, dwell, optimizeOrder", async () => {
  await expect400({ ...ok, window: { start: "25:00", end: "18:00" } }, "window.start", /08:30/);
  await expect400({ ...ok, window: { start: "18:00", end: "12:00" } }, "window.end", /later/);
  await expect400({ ...ok, mode: "fastest" }, "mode");
  await expect400({ ...ok, mode: "deadline" }, "arriveBy", /arriveBy/);
  await expect400({ ...ok, mode: "deadline", arriveBy: "07:00", window: { start: "08:00", end: "12:00" } }, "arriveBy");
  await expect400({ ...ok, dwell: { Levent: -5 } }, "dwell.Levent");
  await expect400({ ...ok, dwell: { Levent: "30" } }, "dwell.Levent");
  await expect400({ ...ok, dwell: { Maslak: 30 } }, "dwell.Maslak", /does not match any stop/);
  await expect400({ ...ok, optimizeOrder: "yes" }, "optimizeOrder");
});

test("/day: dwell matches the stop even when typed with Turkish characters", async () => {
  const typed = await day({ stops: ["Kadıköy", "Beşiktaş", "Kadıköy"], dwell: { "Beşiktaş": 45 }, window: { start: "12:00", end: "12:30" } });
  const ascii = await day({ stops: ["Kadikoy", "Besiktas", "Kadikoy"], dwell: { Besiktas: 45 }, window: { start: "12:00", end: "12:30" } });
  assert.equal(typed.status, 200);
  assert.equal(typed.json.totals.dwellMin, 45);
  assert.equal(typed.json.arrival, ascii.json.arrival);
});

test("/day: unknown place is a 400 naming the stop", async () => {
  // Nominatim is reachable only in production; offline the geocoder fails, which is also reported per stop.
  const r = await day({ stops: ["Kadikoy", "Zzyzx Qwerty Town"] });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, "unknown_place");
  assert.equal(r.json.error.field, "stops[1]");
});

test("errors share one shape: invalid JSON, 404, oversized body", async () => {
  const bad = await srv.request("POST", "/day", "{nope");
  assert.deepEqual(bad.json, { error: { code: "invalid_json", message: "Request body is not valid JSON" } });
  const nf = await srv.request("GET", "/nope");
  assert.equal(nf.status, 404);
  assert.equal(nf.json.error.code, "not_found");
  const big = await srv.request("POST", "/day", JSON.stringify({ stops: ["x".repeat(200 * 1024)] }));
  assert.equal(big.status, 413);
});

test("/scan rejects a zero step instead of looping forever", async () => {
  const r = await srv.request("POST", "/scan", { from: "Tuzla", to: "Maslak", stepMin: 0 });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.field, "stepMin");
});

test("access log has method, path, status and duration but no request data", async () => {
  logs.length = 0;
  await day({ stops: ["Kadikoy", "Levent"], secret: "do-not-log" });
  await srv.request("GET", "/health?token=abc");
  assert.match(logs[0], /^\S+ POST \/day 200 \d+\.\dms$/);
  assert.match(logs[1], /^\S+ GET \/health 200 \d+\.\dms$/);
  assert.ok(!logs.join("\n").match(/Kadikoy|Levent|do-not-log|token/));
});

test("GET /places lists the built-in places with their side", async () => {
  const r = await srv.request("GET", "/places");
  assert.equal(r.status, 200);
  assert.ok(r.json.places.length >= 20);
  assert.deepEqual(r.json.places.find((p) => p.name === "Kadikoy"), { name: "Kadikoy", side: "ASIA" });
});

test("/day: a geocoder hit outside Istanbul is rejected", async () => {
  const ankara = await startServer({ geocode: async (q) => (q === "Kale" ? { name: "Ankara Kalesi", lat: 39.94, lng: 32.86, side: "ASIA" } : { error: "not_found" }) });
  try {
    const r = await ankara.request("POST", "/day", { stops: [{ lat: 41.0, lng: 29.0 }, "Kale"] });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.field, "stops[1]");
    assert.match(r.json.error.message, /outside Istanbul/);
  } finally { await ankara.close(); }
});
