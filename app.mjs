// app.mjs — Sefer HTTP API (zero dependencies, node: built-ins only).
// createServer(deps) returns an http.Server; server.mjs does the listening.
//
// Endpoints (JSON):
//   GET  /                 web UI
//   GET  /health           liveness + active traffic provider
//   GET  /places           built-in place list (UI autocomplete)
//   POST /day              {stops, dwell?, window?, mode?, arriveBy?, optimizeOrder?}  full day plan
//   POST /plan             {from, to, depart?}       one trip: route + crossing + cost + weather
//   POST /scan             {from, to}                fastest departure in a window
//   POST /deadline         {from, to, arriveBy}      latest departure for a deadline
//   POST /optimize         {stops, start?, origin?}  stop order at a reference time
//   POST /geocode          {q}
//   POST /geometry         {legs:[{from,to,crossing?}]}  road shape for the map (OSRM)
//   GET  /traffic-tiles/{z}/{x}/{y}.png                 live traffic map tiles (TomTom key only)
//   GET  /tours | POST /tours {name, stops}         saved tours (local JSON file)
// Locations: a place name ("Kadikoy") or {lat, lng}. Errors: { error: { code, message, field? } }.

import http from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { geocode, PLACES } from "./geo.mjs";
import { scanDeparture, latestDeparture, optimizeSequence, travelMinutes, fmt, SIMULATED } from "./engine.mjs";
import { chooseCrossing } from "./bridges.mjs";
import { tripCost } from "./cost.mjs";
import { getWeather } from "./weather.mjs";
import { planDayWithTraffic } from "./day.mjs";
import { providerFromEnv } from "./traffic.mjs";
import { osrmGeometry, tomtomTrafficTiles, tileOverIstanbul, ROAD_VIA } from "./geometry.mjs";
import { ApiError, bad, checkLocation, parseClock, validateDayRequest, dwellByResolvedName, MAX_STOPS, ISTANBUL_BOUNDS } from "./validate.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TOURS_FILE = join(__dirname, "tours.json");
const MAX_BODY_BYTES = 100 * 1024;
const MAX_TOURS = 100;

// /scan and /deadline accept optional numeric search bounds; a zero step would loop forever.
function scanOpts(body) {
  const out = {};
  for (const [k, min, max] of [["startMin", 0, 1439], ["endMin", 0, 1439], ["stepMin", 1, 120]]) {
    if (body[k] == null) continue;
    if (!Number.isInteger(body[k]) || body[k] < min || body[k] > max) throw bad(`${k} must be an integer from ${min} to ${max}`, k);
    out[k] = body[k];
  }
  return out;
}

// Legacy endpoints also accept minutes since midnight as a number.
const clockOrMinutes = (v, field) => (typeof v === "number" && Number.isFinite(v) ? v : parseClock(v, field));

// "name" | {lat,lng} -> {name, lat, lng, side?, source?}
async function resolvePoint(p, field, geocodeFn = geocode) {
  const loc = checkLocation(p, field);
  if (typeof loc !== "string") return { name: loc.name || `${loc.lat},${loc.lng}`, ...loc };
  const g = await geocodeFn(loc);
  if (g.error === "not_found") throw bad(`Unknown place "${loc}". Try a district name such as Kadikoy or Levent.`, field, "unknown_place");
  if (g.error) throw bad(`Could not look up "${loc}" (geocoder unreachable). Try a district name from the list.`, field, "unknown_place");
  const b = ISTANBUL_BOUNDS;
  if (g.lat < b.minLat || g.lat > b.maxLat || g.lng < b.minLng || g.lng > b.maxLng)
    throw bad(`"${loc}" was found outside Istanbul (${g.name}). Try a more specific name.`, field, "unknown_place");
  return g;
}
const resolveAll = (list, field, geocodeFn) => Promise.all(list.map((p, i) => resolvePoint(p, `${field}[${i}]`, geocodeFn)));

async function loadTours() {
  try { return JSON.parse(await readFile(TOURS_FILE, "utf8")); }
  catch { return []; }
}
async function saveTours(list) {
  await writeFile(TOURS_FILE, JSON.stringify(list, null, 2));
}

const send = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj, null, 2));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, tooBig = false;
    req.on("data", (c) => {
      size += c.length;
      if (tooBig) return; // keep draining so the 413 can still be delivered
      if (size > MAX_BODY_BYTES) { tooBig = true; chunks.length = 0; reject(new ApiError(413, "payload_too_large", "Request body is larger than 100 KB")); }
      else chunks.push(c);
    });
    req.on("end", () => {
      if (tooBig) return;
      const d = Buffer.concat(chunks).toString("utf8");
      if (!d) return resolve({});
      try { resolve(JSON.parse(d)); } catch { reject(new ApiError(400, "invalid_json", "Request body is not valid JSON")); }
    });
    req.on("error", reject);
  });

const HELP = `Sefer API — see README for details

GET  /health                      liveness
GET  /places                      built-in place names
POST /day       {stops, dwell?, window?, mode?, arriveBy?}   full day plan
POST /plan      {from, to, depart?}                         one trip
POST /scan      {from, to}                                  fastest departure
POST /deadline  {from, to, arriveBy}                        latest departure
POST /optimize  {stops}                                     stop order
POST /geocode   {q}
POST /geometry  {legs:[{from,to,crossing?}]}                road shape for the map
GET  /traffic-tiles/{z}/{x}/{y}.png                         live traffic tiles (TomTom key)
GET  /tours  |  POST /tours {name, stops}

Example:
curl -s localhost:3000/day -H 'content-type: application/json' \\
  -d '{"stops":["Kadikoy","Levent","Kadikoy"],"dwell":{"Levent":60}}'
`;

// ---- routes ----------------------------------------------------------
const routes = {
  "GET /health": async (_, deps) => ({ ok: true, service: "sefer", traffic: deps.traffic.name, liveTrafficLayer: Boolean(deps.trafficTiles) }),
  "GET /help": async () => HELP,
  "GET /places": async () => ({ places: PLACES }),

  "POST /geocode": async (body, deps) => deps.geocode(checkLocation(body.q, "q")),

  "POST /scan": async (body, deps) => {
    const from = await resolvePoint(body.from, "from", deps.geocode);
    const to = await resolvePoint(body.to, "to", deps.geocode);
    const r = scanDeparture(from, to, scanOpts(body));
    return { from: from.name, to: to.name, best: r.best, sampleCount: r.sampleCount, trafficSource: SIMULATED };
  },

  "POST /deadline": async (body, deps) => {
    const from = await resolvePoint(body.from, "from", deps.geocode);
    const to = await resolvePoint(body.to, "to", deps.geocode);
    const arr = clockOrMinutes(body.arriveBy, "arriveBy");
    return { from: from.name, to: to.name, ...latestDeparture(from, to, arr, scanOpts(body)), trafficSource: SIMULATED };
  },

  "POST /optimize": async (body, deps) => {
    if (!Array.isArray(body.stops) || body.stops.length < 2 || body.stops.length > MAX_STOPS)
      throw bad(`"stops" must be an array of 2 to ${MAX_STOPS} places`, "stops");
    const stops = await resolveAll(body.stops, "stops", deps.geocode);
    const refMin = body.start != null ? clockOrMinutes(body.start, "start") : 12 * 60;
    const origin = body.origin ? await resolvePoint(body.origin, "origin", deps.geocode) : null;
    return { ...optimizeSequence(stops, { refMin, rainBoost: body.rainBoost ?? 0, start: origin }), trafficSource: SIMULATED };
  },

  "POST /geometry": async (body, deps) => {
    const { legs } = body;
    if (!Array.isArray(legs) || legs.length < 1 || legs.length > MAX_STOPS)
      throw bad(`"legs" must be an array of 1 to ${MAX_STOPS} legs`, "legs");
    const clean = legs.map((l, i) => {
      const f = `legs[${i}]`;
      if (l === null || typeof l !== "object") throw bad(`${f} must be { from, to, crossing? }`, f);
      for (const end of ["from", "to"])
        if (typeof checkLocation(l[end], `${f}.${end}`) === "string") throw bad(`${f}.${end} must be { "lat": .., "lng": .. }`, `${f}.${end}`);
      let crossing = null;
      if (l.crossing != null) {
        if (!ROAD_VIA[l.crossing.id] || !["A2E", "E2A"].includes(l.crossing.direction))
          throw bad(`${f}.crossing must be { id: ${Object.keys(ROAD_VIA).join("|")}, direction: A2E|E2A }`, `${f}.crossing`);
        crossing = { id: l.crossing.id, direction: l.crossing.direction };
      }
      return { from: { lat: l.from.lat, lng: l.from.lng }, to: { lat: l.to.lat, lng: l.to.lng }, crossing };
    });
    return deps.geometry.legs(clean);
  },

  "POST /day": async (body, deps) => {
    const req = validateDayRequest(body);
    const pts = await resolveAll(req.stops, "stops", deps.geocode);
    const dwell = dwellByResolvedName(req.dwell, req.stops, pts);

    // One rain factor for the day, from current weather at the first stop (offline -> 0).
    const wx = await deps.getWeather(pts[0].lat, pts[0].lng);
    const rainBoost = wx.suggestedRainBoost || 0;

    const { mode, winStart, winEnd, arriveBy, optimizeOrder } = req;
    const day = await planDayWithTraffic(pts, { mode, winStart, winEnd, arriveBy, dwell, optimizeOrder, rainBoost }, deps.traffic);
    return { ...day, weather: wx };
  },

  "POST /plan": async (body, deps) => {
    const from = await resolvePoint(body.from, "from", deps.geocode);
    const to = await resolvePoint(body.to, "to", deps.geocode);
    const depart = body.depart != null ? clockOrMinutes(body.depart, "depart") : null;

    // once hava (yagmur trafigi etkiler)
    const wx = await deps.getWeather(to.lat, to.lng);
    const rainBoost = wx.suggestedRainBoost || 0;

    // kalkis: verilmediyse en kisa süreni tara
    let chosenDepart = depart;
    let scan = null;
    if (chosenDepart == null) {
      scan = scanDeparture(from, to, { rainBoost });
      chosenDepart = scan.best.departMin;
    }

    const leg = travelMinutes(from, to, chosenDepart, rainBoost);
    const crossing = chooseCrossing(from, to, { refMin: chosenDepart, rainBoost });
    const crossingId = crossing.needed ? crossing.best.id : null;
    // Yon: tek-yon ucretli kopruler (15T/FSM) yalnizca Anadolu->Avrupa'da ucretli.
    const direction = crossing.needed
      ? (crossing.from === "ASIA" && crossing.to === "EU" ? "A2E"
         : crossing.from === "EU" && crossing.to === "ASIA" ? "E2A" : null)
      : null;
    const cost = tripCost({ km: leg.km, crossingId, direction });

    return {
      from: from.name, to: to.name,
      depart: fmt.hhmm(chosenDepart),
      arrive: fmt.hhmm(chosenDepart + leg.minutes),
      durationMin: leg.minutes,
      distanceKm: leg.km,
      departureScanUsed: scan ? { best: scan.best } : "given departure used",
      crossing,
      cost,
      trafficSource: SIMULATED,
      weather: wx
    };
  },

  "GET /tours": async () => ({ tours: await loadTours() }),

  "POST /tours": async (body) => {
    if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 80)
      throw bad('"name" must be a non-empty string up to 80 characters', "name");
    if (!Array.isArray(body.stops) || body.stops.length < 1 || body.stops.length > MAX_STOPS)
      throw bad(`"stops" must be an array of 1 to ${MAX_STOPS} places`, "stops");
    body.stops.forEach((p, i) => checkLocation(p, `stops[${i}]`));
    const tours = await loadTours();
    if (tours.length >= MAX_TOURS) throw new ApiError(409, "limit_reached", `At most ${MAX_TOURS} tours can be saved`);
    const tour = { id: Date.now().toString(36), name: body.name, stops: body.stops, savedAt: new Date().toISOString() };
    tours.push(tour);
    await saveTours(tours);
    return { saved: tour, count: tours.length };
  }
};

// External dependencies are injected per server, so tests run offline.
//   getWeather(lat, lng), geocode(q), traffic (provider from traffic.mjs),
//   geometry (road shapes), trafficTiles (live tile proxy or null), log(line)
export function createServer(overrides = {}) {
  const deps = {
    getWeather, geocode,
    traffic: providerFromEnv(),
    geometry: osrmGeometry(),
    trafficTiles: tomtomTrafficTiles({ apiKey: process.env.TOMTOM_API_KEY }),
    log: (line) => console.log(line),
    ...overrides
  };
  return http.createServer((req, res) => {
    const started = process.hrtime.bigint();
    // Access log: method, path (no query string), status, duration. No bodies, IPs or headers.
    res.on("finish", () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      // Tile coordinates would reveal where the user is looking; log the route only.
      const path = (req.url || "").split("?")[0].replace(/^\/traffic-tiles\/.*/, "/traffic-tiles/…");
      deps.log(`${new Date().toISOString()} ${req.method} ${path} ${res.statusCode} ${ms.toFixed(1)}ms`);
    });
    handle(req, res, deps);
  });
}

async function handle(req, res, deps) {
  const url = new URL(req.url, "http://localhost");
  const key = `${req.method} ${url.pathname}`;
  // The web UI is served from the same origin, so /day needs no CORS.
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    try {
      const html = await readFile(join(__dirname, "web", "index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(html);
    } catch {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(HELP);
    }
  }
  const tile = req.method === "GET" && /^\/traffic-tiles\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/.exec(url.pathname);
  if (tile) return serveTile(res, deps, ...tile.slice(1).map(Number));
  const handler = routes[key];
  if (!handler) return send(res, 404, new ApiError(404, "not_found", `No route for ${key}. GET /help lists the endpoints.`).toJSON());
  try {
    const body = req.method === "POST" ? await readBody(req) : {};
    const out = await handler(body, deps);
    if (typeof out === "string") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(out);
    }
    send(res, 200, out);
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 413) res.setHeader("connection", "close");
      return send(res, e.status, e.toJSON());
    }
    deps.log(`error ${key}: ${e && e.stack ? e.stack : e}`);
    send(res, 500, new ApiError(500, "internal_error", "Something went wrong on our side").toJSON());
  }
}

async function serveTile(res, deps, z, x, y) {
  if (!deps.trafficTiles) return send(res, 404, new ApiError(404, "not_configured", "Live traffic tiles need TOMTOM_API_KEY on the server").toJSON());
  if (!tileOverIstanbul(z, x, y)) return send(res, 400, bad("Only tiles over Istanbul at zoom 9–18 are served", "tile").toJSON());
  try {
    const t = await deps.trafficTiles.tile(z, x, y);
    res.writeHead(200, { "content-type": t.contentType, "cache-control": "public, max-age=120" });
    res.end(t.body);
  } catch (e) {
    // Reason only: the upstream URL carries the key.
    deps.log(`[traffic-tiles] tomtom unavailable (${e?.name === "TimeoutError" ? "timeout" : String(e?.message || e).slice(0, 80)})`);
    send(res, 502, new ApiError(502, "upstream_unavailable", "Live traffic tiles are unavailable right now").toJSON());
  }
}
