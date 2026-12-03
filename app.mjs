// app.mjs — sefer HTTP API (sifir bagimlilik, sadece node: yerlesikleri)
// createServer(deps) bir http.Server dondurur; dinlemeyi server.mjs yapar.
//
// Uclar (hepsi JSON):
//   GET  /health
//   GET  /                       -> kisa kullanim metni
//   POST /geocode    {q}
//   POST /scan       {from,to,startMin?,endMin?,stepMin?}
//   POST /deadline   {from,to,arriveBy("HH:MM" | dakika)}
//   POST /optimize   {stops:[{name,lat,lng}|"isim"], start?("HH:MM" referans saat), origin?({lat,lng}|"isim" sabit baslangic)}
//   POST /plan       {from,to,depart?}      -> rota+kopru+maliyet+hava
//   POST /day        {stops,dwell?,window?,mode?,arriveBy?,optimizeOrder?} -> tum gun, COK-MODLU (araç vs toplu): sira+kalkis+ETA+maliyet+modes
//   GET  /tours                             -> kayitli turlar
//   POST /tours      {name, stops}          -> tur kaydet
//   POST /notify     {title, body}          -> bildirim (stub: loglar)
//
// from/to/stops: ya {lat,lng} ya da gazetteer/Nominatim ile cozulen "isim".

import http from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { geocode } from "./geo.mjs";
import { scanDeparture, latestDeparture, optimizeSequence, travelMinutes, fmt, SIMULATED } from "./engine.mjs";
import { chooseCrossing } from "./bridges.mjs";
import { tripCost } from "./cost.mjs";
import { getWeather } from "./weather.mjs";
import { planDayWithTraffic } from "./day.mjs";
import { providerFromEnv } from "./traffic.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TOURS_FILE = join(__dirname, "tours.json");
const PORT = process.env.PORT || 3000;

// ---- yardimcilar -------------------------------------------------
const toMinute = (v) => {
  if (typeof v === "number") return v;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v).trim());
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
};

// "isim" | {lat,lng} -> {name,lat,lng,...}
async function resolvePoint(p) {
  if (p && typeof p === "object" && typeof p.lat === "number" && typeof p.lng === "number") {
    return { name: p.name || `${p.lat},${p.lng}`, ...p };
  }
  if (typeof p === "string") {
    const g = await geocode(p);
    if (g.error) throw new Error(`Konum cozulemedi: "${p}" (${g.note || g.error})`);
    return g;
  }
  throw new Error("Gecersiz konum: " + JSON.stringify(p));
}

async function loadTours() {
  try { return JSON.parse(await readFile(TOURS_FILE, "utf8")); }
  catch { return []; }
}
async function saveTours(list) {
  await writeFile(TOURS_FILE, JSON.stringify(list, null, 2));
}

const send = (res, code, obj) => {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(body);
};
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let d = "";
    req.on("data", (c) => (d += c));
    req.on("end", () => {
      if (!d) return resolve({});
      try { resolve(JSON.parse(d)); } catch (e) { reject(new Error("Gecersiz JSON govdesi")); }
    });
    req.on("error", reject);
  });

const HELP = `sefer api

POST /scan      {from,to}                 en kisa suren kalkis saati
POST /deadline  {from,to,arriveBy}        deadline icin en gec kalkis
POST /optimize  {stops:[...]}             durak sirasini optimize et
POST /plan      {from,to,depart?}         rota + kopru + maliyet + hava
POST /day       {stops,dwell?,window?,mode?}  tum gun cok-modlu: araç vs toplu (sira+kalkis+ETA+maliyet)
GET  /tours  |  POST /tours {name,stops}  kayitli turlar
POST /geocode   {q}                       konum cozumle
POST /notify    {title,body}              bildirim (stub)

from/to/stops: "Tuzla" gibi isim ya da {lat,lng}.
ornek: curl -s localhost:${PORT}/scan -H 'content-type: application/json' \\
  -d '{"from":"Tuzla","to":"Maslak"}'
`;

// ---- yonlendirme -------------------------------------------------
const routes = {
  "GET /health": async () => ({ ok: true, service: "sefer", port: PORT }),
  "GET /help": async () => HELP,

  "POST /geocode": async (body) => {
    if (!body.q) throw new Error("q gerekli");
    return geocode(body.q);
  },

  "POST /scan": async (body) => {
    const from = await resolvePoint(body.from);
    const to = await resolvePoint(body.to);
    const r = scanDeparture(from, to, body);
    return { from: from.name, to: to.name, best: r.best, sampleCount: r.sampleCount, trafficSource: SIMULATED };
  },

  "POST /deadline": async (body) => {
    const from = await resolvePoint(body.from);
    const to = await resolvePoint(body.to);
    const arr = toMinute(body.arriveBy);
    if (arr == null) throw new Error('arriveBy gerekli ("HH:MM" ya da dakika)');
    return { from: from.name, to: to.name, ...latestDeparture(from, to, arr, body), trafficSource: SIMULATED };
  },

  "POST /optimize": async (body) => {
    if (!Array.isArray(body.stops) || body.stops.length < 2)
      throw new Error("stops: en az 2 durak gerekli");
    const stops = await Promise.all(body.stops.map(resolvePoint));
    const refMin = body.start != null ? toMinute(body.start) : 12 * 60;
    const origin = body.origin ? await resolvePoint(body.origin) : null;
    return { ...optimizeSequence(stops, { refMin, rainBoost: body.rainBoost ?? 0, start: origin }), trafficSource: SIMULATED };
  },

  "POST /day": async (body, deps) => {
    if (!Array.isArray(body.stops) || body.stops.length < 2)
      throw new Error("stops: en az 2 durak gerekli");
    const mode = body.mode === "deadline" ? "deadline" : "shortest";
    const winStart = body.window?.start != null ? toMinute(body.window.start) : 8 * 60;
    const winEnd = body.window?.end != null ? toMinute(body.window.end) : 20 * 60;
    if (winStart == null || winEnd == null || winEnd <= winStart)
      throw new Error('window: gecerli "start"/"end" (HH:MM) gerekli (end > start)');
    const arriveBy = body.arriveBy != null ? toMinute(body.arriveBy) : null;
    if (mode === "deadline" && arriveBy == null)
      throw new Error('mode=deadline icin gecerli "arriveBy" (HH:MM) gerekli');

    // 1) tum duraklari coz (hayalet yok — cozulemezse hata firlatir)
    const pts = await Promise.all(body.stops.map(resolvePoint));

    // hava: gunluk tek rainBoost (ilk durak konumu), cevrimdisi ise zarif dusus
    const wx = await deps.getWeather(pts[0].lat, pts[0].lng);
    const rainBoost = wx.suggestedRainBoost || 0;

    const day = await planDayWithTraffic(pts, { mode, winStart, winEnd, arriveBy, dwell: body.dwell, optimizeOrder: body.optimizeOrder, rainBoost }, deps.traffic);
    return { ...day, weather: wx };
  },

  "POST /plan": async (body, deps) => {
    const from = await resolvePoint(body.from);
    const to = await resolvePoint(body.to);
    const depart = body.depart != null ? toMinute(body.depart) : null;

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
      departureScanUsed: scan ? { best: scan.best } : "verilen kalkis kullanildi",
      crossing,
      cost,
      trafficSource: SIMULATED,
      weather: wx
    };
  },

  "GET /tours": async () => ({ tours: await loadTours() }),

  "POST /tours": async (body) => {
    if (!body.name || !Array.isArray(body.stops))
      throw new Error("name ve stops[] gerekli");
    const tours = await loadTours();
    const tour = { id: Date.now().toString(36), name: body.name, stops: body.stops, savedAt: new Date().toISOString() };
    tours.push(tour);
    await saveTours(tours);
    return { saved: tour, count: tours.length };
  },

  "POST /notify": async (body) => {
    // Stub: gercek entegrasyon (push/WhatsApp/Telegram) buraya baglanir.
    console.log(`[notify] ${body.title || "(baslik yok)"} — ${body.body || ""}`);
    return { delivered: true, channel: "console-stub", title: body.title || null };
  }
};

// Dis bagimliliklar sunucu basina enjekte edilir (testler agsiz calissin diye).
export function createServer(overrides = {}) {
  const deps = { getWeather, traffic: providerFromEnv(), ...overrides };
  return http.createServer((req, res) => handle(req, res, deps));
}

async function handle(req, res, deps) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const key = `${req.method} ${url.pathname}`;
  // tarayici icin: kok yol (/) interaktif frontend'i sunar; ayni-origin oldugu icin /day'e CORS gerekmez.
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
  const handler = routes[key];
  if (!handler) return send(res, 404, { error: "bulunamadi", path: key, hint: "GET /help kullanim metni" });
  try {
    const body = req.method === "POST" ? await readBody(req) : {};
    const out = await handler(body, deps);
    if (typeof out === "string") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(out);
    }
    send(res, 200, out);
  } catch (e) {
    send(res, 400, { error: e.message });
  }
}
