import { test } from "node:test";
import assert from "node:assert/strict";
import { osrmGeometry, osrmLegQuery, tomtomTrafficTiles, tileOverIstanbul, ROAD_VIA } from "../geometry.mjs";
import { startServer } from "./helpers.mjs";

const KADIKOY = { lat: 40.99, lng: 29.025 }, BESIKTAS = { lat: 41.043, lng: 29.008 };

const okResponse = (coords) => ({
  ok: true, status: 200,
  json: async () => ({ code: "Ok", routes: [{ distance: 13200, geometry: { coordinates: coords } }] })
});

test("a crossing leg is routed over the deck with the direction's heading", () => {
  const a2e = osrmLegQuery({ from: KADIKOY, to: BESIKTAS, crossing: { id: "15temmuz", direction: "A2E" } });
  assert.equal(a2e.coords.split(";").length, 3);
  assert.ok(a2e.coords.includes(`${ROAD_VIA["15temmuz"].lng.toFixed(6)},${ROAD_VIA["15temmuz"].lat.toFixed(6)}`));
  assert.equal(a2e.bearings, ";308,60;");
  const e2a = osrmLegQuery({ from: BESIKTAS, to: KADIKOY, crossing: { id: "15temmuz", direction: "E2A" } });
  assert.equal(e2a.bearings, ";128,60;");
  const plain = osrmLegQuery({ from: KADIKOY, to: BESIKTAS, crossing: null });
  assert.equal(plain.coords.split(";").length, 2);
  assert.equal(plain.bearings, null);
});

test("osrm geometry returns [lat, lng] points and caches per leg", async () => {
  const urls = [];
  const geo = osrmGeometry({ fetchImpl: async (url) => { urls.push(url); return okResponse([[29.025, 40.99], [29.03, 41.0], [29.008, 41.043]]); }, log: () => {} });
  const leg = { from: KADIKOY, to: BESIKTAS, crossing: { id: "fsm", direction: "A2E" } };
  const r1 = await geo.legs([leg]);
  const r2 = await geo.legs([leg]);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes("bearings=%3B300%2C60%3B"));
  assert.deepEqual(r1.legs[0].coordinates[0], [40.99, 29.025]);
  assert.equal(r1.legs[0].roadKm, 13.2);
  assert.deepEqual(r2, r1);
});

test("osrm failure marks the leg not ok instead of throwing", async () => {
  const logs = [];
  const geo = osrmGeometry({ fetchImpl: async () => ({ ok: false, status: 503 }), log: (m) => logs.push(m) });
  const r = await geo.legs([{ from: KADIKOY, to: BESIKTAS, crossing: null }]);
  assert.deepEqual(r.legs, [{ ok: false }]);
  assert.match(logs[0], /HTTP 503/);
});

test("tile proxy only covers Istanbul at street-level zooms", () => {
  // z=12 tile containing Kadıköy: x = 2378, y = 1536
  assert.equal(tileOverIstanbul(12, 2378, 1536), true);
  assert.equal(tileOverIstanbul(12, 0, 0), false);
  assert.equal(tileOverIstanbul(5, 18, 11), false);
});

test("traffic tiles: none without a key; key stays in the upstream URL only, cached", async () => {
  assert.equal(tomtomTrafficTiles({}), null);
  const urls = [];
  const tiles = tomtomTrafficTiles({
    apiKey: "secret-key",
    fetchImpl: async (url) => { urls.push(url); return { ok: true, headers: new Map([["content-type", "image/png"]]), arrayBuffer: async () => new Uint8Array([1, 2]).buffer }; }
  });
  const t = await tiles.tile(12, 2378, 1536);
  await tiles.tile(12, 2378, 1536);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /flow\/relative0\/12\/2378\/1536\.png\?key=secret-key/);
  assert.equal(t.body.length, 2);
});

test("POST /geometry validates legs and returns road shapes", async (t) => {
  const s = await startServer();
  t.after(s.close);
  const ok = await s.request("POST", "/geometry", { legs: [{ from: KADIKOY, to: BESIKTAS, crossing: { id: "15temmuz", direction: "A2E" } }] });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.legs[0].ok, true);

  const bad = await s.request("POST", "/geometry", { legs: [{ from: "Kadikoy", to: BESIKTAS }] });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.field, "legs[0].from");

  const badCross = await s.request("POST", "/geometry", { legs: [{ from: KADIKOY, to: BESIKTAS, crossing: { id: "galata", direction: "A2E" } }] });
  assert.equal(badCross.json.error.field, "legs[0].crossing");
});

test("traffic tile route: 404 without a key, proxies with one, never logs coordinates", async (t) => {
  const off = await startServer();
  t.after(off.close);
  const r = await off.request("GET", "/traffic-tiles/12/2378/1536.png");
  assert.equal(r.status, 404);
  assert.equal(r.json.error.code, "not_configured");
  assert.equal((await off.request("GET", "/health")).json.liveTrafficLayer, false);

  const logs = [];
  const on = await startServer({ log: (l) => logs.push(l), trafficTiles: { name: "fake", tile: async () => ({ status: 200, body: Buffer.from("png"), contentType: "image/png" }) } });
  t.after(on.close);
  const ok = await on.request("GET", "/traffic-tiles/12/2378/1536.png");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/png");
  assert.equal((await on.request("GET", "/traffic-tiles/12/0/0.png")).status, 400);
  assert.ok(logs.some((l) => l.includes("/traffic-tiles/…")));
  assert.ok(!logs.some((l) => l.includes("2378")));
});
