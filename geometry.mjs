// geometry.mjs — road geometry for the map, and the live-traffic tile proxy.
//
// The planner's times come from traffic.mjs. This module only answers "what does the road
// route look like?" so the map can draw real streets instead of straight lines.
//
// roadGeometry: OSRM (OpenStreetMap road graph, no key). Each crossing leg is forced over
//   its bridge or tunnel with a waypoint on the deck and a heading, so the drawn route uses
//   the crossing the planner chose. Cached; on any error the leg comes back { ok: false }
//   and the UI keeps its straight line.
// trafficTiles: TomTom Traffic Flow raster tiles, proxied so the API key never reaches the
//   browser. Only when TOMTOM_API_KEY is set; only tiles over Istanbul; cached briefly.

import { ISTANBUL_BOUNDS } from "./validate.mjs";

// A point on each crossing's carriageway (checked with OSRM /nearest) and the heading of
// the Asia → Europe direction in degrees. The reverse direction is that heading + 180.
export const ROAD_VIA = {
  "15temmuz": { lat: 41.045895, lng: 29.034092, a2e: 308 },
  fsm:        { lat: 41.091229, lng: 29.06119,  a2e: 300 },
  yss:        { lat: 41.202678, lng: 29.112283, a2e: 285 },
  avrasya:    { lat: 41.006018, lng: 29.000424, a2e: 275 }
};

const ll = (p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`;

// One leg -> the OSRM coordinate string and matching bearings parameter.
export function osrmLegQuery(leg) {
  const via = leg.crossing && ROAD_VIA[leg.crossing.id];
  if (!via) return { coords: `${ll(leg.from)};${ll(leg.to)}`, bearings: null };
  const heading = leg.crossing.direction === "E2A" ? (via.a2e + 180) % 360 : via.a2e;
  return { coords: `${ll(leg.from)};${ll(via)};${ll(leg.to)}`, bearings: `;${heading},60;` };
}

export function osrmGeometry({
  fetchImpl = globalThis.fetch,
  baseUrl = "https://router.project-osrm.org",
  timeoutMs = 6000,
  cacheMax = 300,
  log = (msg) => console.warn(msg)
} = {}) {
  const cache = new Map();
  async function leg(l) {
    const { coords, bearings } = osrmLegQuery(l);
    const key = coords + (bearings || "");
    if (cache.has(key)) return cache.get(key);
    const qs = new URLSearchParams({ overview: "full", geometries: "geojson" });
    if (bearings) qs.set("bearings", bearings);
    const res = await fetchImpl(`${baseUrl}/route/v1/driving/${coords}?${qs}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "sefer-route-planner" }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const r = data?.routes?.[0];
    if (data?.code !== "Ok" || !Array.isArray(r?.geometry?.coordinates)) throw new Error("unexpected response shape");
    const value = {
      ok: true,
      coordinates: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
      roadKm: Math.round(r.distance / 100) / 10
    };
    if (cache.size >= cacheMax) cache.delete(cache.keys().next().value);
    cache.set(key, value);
    return value;
  }
  return {
    name: "osrm",
    cacheSize: () => cache.size,
    // Sequential on purpose: the public OSRM server asks for a gentle request rate.
    async legs(list) {
      const out = [];
      for (const l of list) {
        try { out.push(await leg(l)); }
        catch (e) {
          log(`[geometry] osrm unavailable (${e?.name === "TimeoutError" ? "timeout" : String(e?.message || e).slice(0, 80)})`);
          out.push({ ok: false });
        }
      }
      return { source: "osrm", legs: out };
    }
  };
}

// Slippy-map tile -> its north-west corner, to keep the proxy to Istanbul.
function tileCorner(z, x, y) {
  const n = 2 ** z;
  const lng = (x / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return { lat, lng };
}

export function tileOverIstanbul(z, x, y) {
  if (z < 9 || z > 18) return false;
  const nw = tileCorner(z, x, y), se = tileCorner(z, x + 1, y + 1);
  const b = ISTANBUL_BOUNDS;
  return se.lat <= b.maxLat && nw.lat >= b.minLat && se.lng >= b.minLng && nw.lng <= b.maxLng;
}

export function tomtomTrafficTiles({
  apiKey,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
  cacheTtlMs = 2 * 60 * 1000,
  cacheMax = 400,
  now = () => Date.now()
} = {}) {
  if (!apiKey) return null;
  const cache = new Map();
  return {
    name: "tomtom",
    // -> { status, body: Buffer, contentType }
    async tile(z, x, y) {
      const key = `${z}/${x}/${y}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < cacheTtlMs) return hit.value;
      const url = `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/${z}/${x}/${y}.png?key=${encodeURIComponent(apiKey)}&tileSize=256`;
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const value = { status: 200, body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") || "image/png" };
      if (cache.size >= cacheMax) cache.delete(cache.keys().next().value);
      cache.set(key, { at: now(), value });
      return value;
    }
  };
}
