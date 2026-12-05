// traffic.mjs — travel-time providers.
//
// Interface:  provider.getTravelTime(from, to, departAt, { via }) -> Promise<{ minutes, km, source, ... }>
//   from/to/via : { lat, lng }    departAt : minute of day (Istanbul local time)
//   source      : "simulated" | "tomtom"   (what actually produced the number)
//
// simulated (default): the engine's hand-tuned profile. Deterministic, offline.
// tomtom:              TomTom Routing API with live/predicted traffic. Enabled only when
//                      TOMTOM_API_KEY is set. Cached, time-limited, and falls back to the
//                      simulated provider on any error, so a plan is always returned.
//
// The departure-time search and stop ordering evaluate thousands of candidate legs, so they
// always run on the simulated profile. A live provider re-times only the final plan's legs.

import { travelMinutes, SIMULATED } from "./engine.mjs";

export function simulatedProvider({ rainBoost = 0 } = {}) {
  return {
    name: SIMULATED,
    async getTravelTime(from, to, departAt) {
      const t = travelMinutes(from, to, departAt, rainBoost);
      return { minutes: t.minutes, km: t.km, source: SIMULATED };
    }
  };
}

// Istanbul has been on fixed UTC+3 since 2016 (no DST).
const IST_OFFSET_MIN = 180;

// Next occurrence of a clock time in Istanbul, as an RFC 3339 string TomTom accepts.
// The planner has no date, so "18:00" means the next 18:00 from now.
export function nextIstanbulDeparture(minuteOfDay, now = new Date()) {
  const m = ((Math.round(minuteOfDay) % 1440) + 1440) % 1440;
  const local = new Date(now.getTime() + IST_OFFSET_MIN * 60000); // shifted clock, read with getUTC*
  let ts = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + (m - IST_OFFSET_MIN) * 60000;
  if (ts <= now.getTime() + 60000) ts += 86400000;
  const d = new Date(ts + IST_OFFSET_MIN * 60000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00+03:00`;
}

const coord = (p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

export function tomtomProvider({
  apiKey,
  fetchImpl = globalThis.fetch,
  timeoutMs = 4000,
  cacheTtlMs = 10 * 60 * 1000,
  cacheMax = 500,
  fallback = simulatedProvider(),
  now = () => new Date(),
  log = (msg) => console.warn(msg)
} = {}) {
  if (!apiKey) throw new Error("tomtomProvider: apiKey required");
  const cache = new Map(); // key -> { at, value }

  return {
    name: "tomtom",
    cacheSize: () => cache.size,
    async getTravelTime(from, to, departAt, { via = null } = {}) {
      // Cache per place pair, crossing and 15-minute departure slot.
      const slot = Math.floor(departAt / 15);
      const key = [coord(from), via ? coord(via) : "-", coord(to), slot].join("|");
      const hit = cache.get(key);
      if (hit && now().getTime() - hit.at < cacheTtlMs) return { ...hit.value, cached: true };

      const points = [from, via, to].filter(Boolean).map(coord).join(":");
      const qs = new URLSearchParams({
        key: apiKey,
        traffic: "true",
        travelMode: "car",
        routeType: "fastest",
        departAt: nextIstanbulDeparture(departAt, now())
      });
      try {
        const res = await fetchImpl(`https://api.tomtom.com/routing/1/calculateRoute/${points}/json?${qs}`, {
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const s = data?.routes?.[0]?.summary;
        if (!s || !Number.isFinite(s.travelTimeInSeconds)) throw new Error("unexpected response shape");
        const value = {
          minutes: Math.round((s.travelTimeInSeconds / 60) * 10) / 10,
          km: Math.round((s.lengthInMeters / 1000) * 10) / 10,
          trafficDelayMin: Math.round(((s.trafficDelayInSeconds || 0) / 60) * 10) / 10,
          source: "tomtom"
        };
        if (cache.size >= cacheMax) cache.delete(cache.keys().next().value);
        cache.set(key, { at: now().getTime(), value });
        return value;
      } catch (e) {
        // Message only: never the URL, which carries the key.
        const reason = e?.name === "TimeoutError" ? "timeout" : String(e?.message || e).slice(0, 80);
        log(`[traffic] tomtom unavailable (${reason}); using simulated`);
        const sim = await fallback.getTravelTime(from, to, departAt);
        return { ...sim, fallbackReason: reason };
      }
    }
  };
}

export function providerFromEnv(env = process.env, opts = {}) {
  return env.TOMTOM_API_KEY ? tomtomProvider({ apiKey: env.TOMTOM_API_KEY, ...opts }) : simulatedProvider();
}
