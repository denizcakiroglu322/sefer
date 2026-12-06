// tomtom.mjs — TomTom Routing API ile secilen planin trafik-duyarli ETA'si + yol geometrisi.
//
// Hibrit tasarim: kalkis taramasi ve sira optimizasyonu YEREL modelde kalir (kota yemez).
// TomTom yalnizca NIHAI plan icin cagrilir. Her bacagin secili Bogaz gecisi
// "circle" ara-noktasi olarak verilir (circle waypoint yeni bacak acmaz, rotayi o
// kopru/tunelden gecmeye zorlar).
//
// Istek sayisi: bekleme (dwell) olmayan ardisik bacaklar TEK istekte birlesir; bekleme
// olan duraklarda yeni istek acilir, cunku sonraki bacagin kalkis saati (departAt)
// beklemeden sonra baslar. Tipik gun = (beklemeli durak sayisi + 1) istek.
//
// Sifir bagimlilik: yerlesik fetch. Anahtar: process.env.TOMTOM_API_KEY.
// Anahtar yoksa / istek basarisizsa null doner -> cagiran yerel modele duser.

const BASE = "https://api.tomtom.com/routing/1/calculateRoute/";
const TIMEOUT_MS = 4000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const ISTANBUL_OFFSET = "+03:00";   // Turkiye 2016'dan beri sabit UTC+3 (yaz saati yok)

// Gecis noktasi yaricaplari (m): kopru iki serit yonunu de kapsasin; tunel icin daha genis.
const CIRCLE_RADIUS_M = { bridge: 600, tunnel: 1200 };

export const tomtomEnabled = (env = process.env) => !!(env.TOMTOM_API_KEY && env.TOMTOM_API_KEY.trim());

const pad = (n) => String(n).padStart(2, "0");
const c5 = (x) => Math.round(x * 1e5) / 1e5;

// Gun-ici dakikayi (Istanbul saati) gelecekteki ilk ana karsilik gelen RFC 3339 zamana cevirir.
// TomTom gecmis departAt kabul etmez; saat bugun gectiyse yarin ayni saat kullanilir
// (gelecek saatler icin TomTom tarihsel trafik profilini kullanir).
export function departAtFor(minuteOfDay, now = new Date()) {
  const local = new Date(now.getTime() + 180 * 60000);   // UTC alanlari = Istanbul duvar saati
  const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
  const m = Math.round(minuteOfDay);
  const mod = ((m % 1440) + 1440) % 1440;
  // gun tasmasi (m >= 1440) + bugun gecmisse (1 dk pay ile) yarin
  const dayShift = Math.floor(m / 1440) + (m < 1440 && mod <= nowMin + 1 ? 1 : 0);
  const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + dayShift));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
         `T${pad(Math.floor(mod / 60))}:${pad(mod % 60)}:00${ISTANBUL_OFFSET}`;
}

// Bir istek icin konum dizisi: "lat,lng:circle(lat,lng,r):lat,lng:..."
// segment = { pts:[A,B,C...], crossings:[c|null per bacak] }
export function locationsPath(pts, crossings) {
  const parts = [`${c5(pts[0].lat)},${c5(pts[0].lng)}`];
  for (let i = 1; i < pts.length; i++) {
    const c = crossings[i - 1];
    if (c) parts.push(`circle(${c5(c.lat)},${c5(c.lng)},${CIRCLE_RADIUS_M[c.type] || 600})`);
    parts.push(`${c5(pts[i].lat)},${c5(pts[i].lng)}`);
  }
  return parts.join(":");
}

export function buildRouteUrl(pts, crossings, departMin, key, now = new Date()) {
  const q = new URLSearchParams({
    key,
    traffic: "true",
    travelMode: "car",
    routeType: "fastest",
    departAt: departAtFor(departMin, now),
    computeTravelTimeFor: "all",
    routeRepresentation: "polyline"
  });
  return BASE + locationsPath(pts, crossings) + "/json?" + q.toString();
}

// Cizim icin geometriyi incelt: ~minM metreden yakin ardisik noktalari at, ilk/son kalsin.
export function thinPoints(points, minM = 30) {
  if (!Array.isArray(points) || points.length <= 2) return (points || []).map((p) => [c5(p.latitude), c5(p.longitude)]);
  const out = [[c5(points[0].latitude), c5(points[0].longitude)]];
  let last = points[0];
  const kx = 111320 * Math.cos((points[0].latitude * Math.PI) / 180), ky = 110540;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const dx = (p.longitude - last.longitude) * kx, dy = (p.latitude - last.latitude) * ky;
    if (dx * dx + dy * dy >= minM * minM) { out.push([c5(p.latitude), c5(p.longitude)]); last = p; }
  }
  const z = points[points.length - 1];
  out.push([c5(z.latitude), c5(z.longitude)]);
  return out;
}

// TomTom yanitini bacak listesine cevirir. expectLegs: bu istekteki plan bacagi sayisi.
export function parseRoute(json, expectLegs) {
  const route = json && Array.isArray(json.routes) ? json.routes[0] : null;
  if (!route || !Array.isArray(route.legs) || route.legs.length !== expectLegs)
    throw new Error("beklenmeyen yanit (bacak sayisi uyusmuyor)");
  return route.legs.map((l) => {
    const s = l.summary || {};
    if (!Number.isFinite(s.travelTimeInSeconds) || !Number.isFinite(s.lengthInMeters))
      throw new Error("beklenmeyen yanit (ozet eksik)");
    return {
      durationMin: Math.round((s.travelTimeInSeconds / 60) * 10) / 10,
      distanceKm: Math.round((s.lengthInMeters / 1000) * 10) / 10,
      trafficDelayMin: Math.round(((s.trafficDelayInSeconds || 0) / 60) * 10) / 10,
      geometry: thinPoints(l.points)
    };
  });
}

// Plani isteklere bol: dwell>0 olan ara duraktan sonra yeni segment baslar.
// legs: [{a,b,crossing,departMin,dwellAfter}]  ->  [{start, pts, crossings, departMin}]
export function splitSegments(legs) {
  const segs = [];
  let cur = null;
  legs.forEach((l, i) => {
    if (!cur) cur = { start: i, pts: [l.a], crossings: [], departMin: l.departMin };
    cur.pts.push(l.b);
    cur.crossings.push(l.crossing || null);
    if (l.dwellAfter > 0 || i === legs.length - 1) { segs.push(cur); cur = null; }
  });
  return segs;
}

const cache = new Map();   // url(anahtarsiz) -> {at, legs}
export const _clearCache = () => cache.clear();

// Ana giris: plan bacaklari icin TomTom sonuclari. Hata/anahtar yoksa {ok:false, reason}.
// Dondugunde: {ok:true, legs:[...ayni sirada...], requests, cached}
// opts.fetch: testlerde sahte fetch enjekte etmek icin. opts.now: sabit saat (test).
export async function routeLegs(legs, opts = {}) {
  const env = opts.env || process.env;
  if (!tomtomEnabled(env)) return { ok: false, reason: "no_key" };
  const key = env.TOMTOM_API_KEY.trim();
  const doFetch = opts.fetch || fetch;
  const now = opts.now || new Date();
  const segs = splitSegments(legs);
  let requests = 0, cached = 0;
  try {
    const results = await Promise.all(segs.map(async (s) => {
      const url = buildRouteUrl(s.pts, s.crossings, s.departMin, key, now);
      const cacheKey = url.replace(/key=[^&]*/, "");
      const hit = cache.get(cacheKey);
      if (hit && now.getTime() - hit.at < CACHE_TTL_MS) { cached++; return hit.legs; }
      requests++;
      const res = await doFetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      // Hata metnine URL'yi (anahtar icerir) asla koyma.
      if (!res.ok) throw new Error("http " + res.status);
      const parsed = parseRoute(await res.json(), s.pts.length - 1);
      cache.set(cacheKey, { at: now.getTime(), legs: parsed });
      if (cache.size > 500) cache.delete(cache.keys().next().value);
      return parsed;
    }));
    return { ok: true, legs: results.flat(), requests, cached };
  } catch (e) {
    const msg = e && e.name === "TimeoutError" ? "zaman asimi" : String((e && e.message) || e).replace(/key=[^&\s]*/g, "key=***");
    return { ok: false, reason: "error", note: msg, requests };
  }
}

// simulateDay (server.mjs) ciktisini TomTom sonuclariyla gunceller.
// pts: siradaki noktalar, sim: simulateDay sonucu, departMin: plan kalkisi, dwellOf(name)->dk.
// Doner: { sim: guncel kopya, traffic: {source, ...} }. TomTom yoksa sim aynen + source:"model".
// Not: segment kalkis saatleri (departAt) model zaman cizelgesinden alinir ve istekler paralel
// atilir; zaman cizelgesi ardindan TomTom sureleriyle yeniden kurulur (birkac dk sapma kabul).
export async function applyTraffic(pts, sim, departMin, dwellOf, crossingsById, opts = {}) {
  const n = pts.length - 1;
  const input = [];
  let clock = departMin;
  for (let i = 0; i < n; i++) {
    const leg = sim.legs[i];
    const dwellAfter = i + 1 < n ? dwellOf(pts[i + 1].name) : 0;
    input.push({ a: pts[i], b: pts[i + 1], crossing: leg.crossing ? crossingsById[leg.crossing.id] || null : null, departMin: clock, dwellAfter });
    clock += leg.durationMin + dwellAfter;
  }
  const r = await routeLegs(input, opts);
  if (!r.ok) {
    const note = r.reason === "no_key"
      ? "TOMTOM_API_KEY tanimli degil — sureler yerel trafik modelinden."
      : `TomTom'a ulasilamadi (${r.note}) — sureler yerel trafik modelinden.`;
    return { sim, traffic: { source: "model", reason: r.reason, note } };
  }
  const out = { ...sim, legs: [] };
  clock = departMin;
  let drivingMin = 0, totalKm = 0;
  for (let i = 0; i < n; i++) {
    const m = sim.legs[i], t = r.legs[i];
    const legDepart = clock;
    out.legs.push({
      ...m,
      depart: hhmm(legDepart), arrive: hhmm(legDepart + t.durationMin),
      durationMin: t.durationMin, distanceKm: t.distanceKm,
      modelMin: m.durationMin, trafficDelayMin: t.trafficDelayMin,
      geometry: t.geometry
    });
    clock = legDepart + t.durationMin;
    drivingMin += t.durationMin; totalKm += t.distanceKm;
    if (i + 1 < n) clock += input[i].dwellAfter;
  }
  out.drivingMin = r1(drivingMin);
  out.totalKm = r1(totalKm);
  out.arrivalMin = clock;
  out.doorToDoorMin = r1(clock - departMin);
  return { sim: out, traffic: { source: "tomtom", requests: r.requests, cached: r.cached } };
}

const r1 = (x) => Math.round(x * 10) / 10;
const hhmm = (m) => {
  m = Math.round(((m % 1440) + 1440) % 1440);
  return pad(Math.floor(m / 60)) + ":" + pad(m % 60);
};
