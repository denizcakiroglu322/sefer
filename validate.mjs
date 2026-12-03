// validate.mjs — request validation and the API's single error type.
//
// Every error response has the shape  { error: { code, message, field? } }.

import { normalizeName } from "./geo.mjs";

export class ApiError extends Error {
  constructor(status, code, message, field) {
    super(message);
    this.status = status;
    this.code = code;
    if (field) this.field = field;
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.field ? { field: this.field } : {}) } };
  }
}

export const bad = (message, field, code = "invalid_request") => new ApiError(400, code, message, field);

export const MAX_STOPS = 12;
export const MAX_DWELL_MIN = 600;
// Generous box around greater Istanbul (Silivri to Şile, Black Sea coast to Tuzla).
export const ISTANBUL_BOUNDS = { minLat: 40.75, maxLat: 41.6, minLng: 27.95, maxLng: 29.95 };

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
export function parseClock(v, field) {
  if (typeof v !== "string" || !HHMM.test(v.trim())) throw bad(`${field} must be a time like "08:30"`, field);
  const [, h, m] = HHMM.exec(v.trim());
  return Number(h) * 60 + Number(m);
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// A location is a place name or { lat, lng, name? } inside Istanbul.
export function checkLocation(p, field) {
  if (typeof p === "string") {
    const s = p.trim();
    if (!s) throw bad(`${field} is empty`, field);
    if (s.length > 80) throw bad(`${field} is too long (max 80 characters)`, field);
    return s;
  }
  if (isObject(p) && Number.isFinite(p.lat) && Number.isFinite(p.lng)) {
    const b = ISTANBUL_BOUNDS;
    if (p.lat < b.minLat || p.lat > b.maxLat || p.lng < b.minLng || p.lng > b.maxLng)
      throw bad(`${field} is outside Istanbul`, field);
    if (p.name != null && (typeof p.name !== "string" || p.name.length > 80))
      throw bad(`${field}.name must be a string up to 80 characters`, `${field}.name`);
    return p;
  }
  throw bad(`${field} must be a place name (e.g. "Kadikoy") or { "lat": .., "lng": .. }`, field);
}

// POST /day body -> normalized options. Throws ApiError(400) with the offending field.
export function validateDayRequest(body) {
  if (!isObject(body)) throw bad("Request body must be a JSON object");

  const { stops } = body;
  if (!Array.isArray(stops)) throw bad('"stops" must be an array of at least 2 places', "stops");
  if (stops.length < 2) throw bad("Add at least 2 stops (start and destination)", "stops");
  if (stops.length > MAX_STOPS) throw bad(`At most ${MAX_STOPS} stops are supported`, "stops");
  const cleanStops = stops.map((s, i) => checkLocation(s, `stops[${i}]`));

  let dwell = {};
  if (body.dwell != null) {
    if (!isObject(body.dwell)) throw bad('"dwell" must be an object like { "Besiktas": 45 }', "dwell");
    for (const [k, v] of Object.entries(body.dwell)) {
      if (!Number.isFinite(v) || v < 0 || v > MAX_DWELL_MIN)
        throw bad(`dwell for "${k}" must be minutes between 0 and ${MAX_DWELL_MIN}`, `dwell.${k}`);
      dwell[k] = v;
    }
  }

  const w = body.window ?? {};
  if (!isObject(w)) throw bad('"window" must be { "start": "HH:MM", "end": "HH:MM" }', "window");
  const winStart = w.start != null ? parseClock(w.start, "window.start") : 8 * 60;
  const winEnd = w.end != null ? parseClock(w.end, "window.end") : 20 * 60;
  if (winEnd <= winStart) throw bad("window.end must be later than window.start", "window.end");

  const mode = body.mode ?? "shortest";
  if (mode !== "shortest" && mode !== "deadline") throw bad('"mode" must be "shortest" or "deadline"', "mode");

  let arriveBy = null;
  if (mode === "deadline") {
    if (body.arriveBy == null) throw bad('Deadline mode needs "arriveBy" ("HH:MM")', "arriveBy");
    arriveBy = parseClock(body.arriveBy, "arriveBy");
    if (arriveBy <= winStart) throw bad("arriveBy must be later than window.start", "arriveBy");
  }

  if (body.optimizeOrder != null && typeof body.optimizeOrder !== "boolean")
    throw bad('"optimizeOrder" must be true or false', "optimizeOrder");

  return { stops: cleanStops, dwell, winStart, winEnd, mode, arriveBy, optimizeOrder: body.optimizeOrder };
}

// Dwell is keyed by what the user typed ("Beşiktaş") but the planner looks it up by the
// resolved place name ("Besiktas"). Match each key to a stop by typed or resolved name.
export function dwellByResolvedName(dwell, inputs, resolved) {
  const out = {};
  for (const [key, minutes] of Object.entries(dwell)) {
    const k = normalizeName(key);
    const i = inputs.findIndex((inp, j) =>
      (typeof inp === "string" && normalizeName(inp) === k) || normalizeName(resolved[j].name) === k);
    if (i === -1) throw bad(`dwell key "${key}" does not match any stop`, `dwell.${key}`);
    out[resolved[i].name] = minutes;
  }
  return out;
}
