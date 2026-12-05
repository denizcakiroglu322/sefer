# Sefer

[![CI](https://github.com/denizcakiroglu322/sefer/actions/workflows/ci.yml/badge.svg)](https://github.com/denizcakiroglu322/sefer/actions/workflows/ci.yml)
![Node 22](https://img.shields.io/badge/node-22-339933)
![Zero runtime dependencies](https://img.shields.io/badge/runtime%20deps-0-0b8a5f)
[![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Sefer plans a multi-stop day in Istanbul: when to leave, in what order to visit your stops, and which Bosphorus bridge or tunnel to take, toll rules included.**

**Live demo:** https://sefer-h98a.onrender.com · [plan the example day](https://sefer-h98a.onrender.com/#example)
*(Free hosting: the first request after an idle spell takes ~30–50 s while the server wakes up.)*

![Sefer web UI: stop list, recommended departure, stops in order with crossing explanations, and the route map](docs/screenshot.jpg)

## What it does

- **Picks the departure time.** Scans your window in 5-minute steps and recommends the departure with the least driving, or, in deadline mode, the latest departure that still arrives on time.
- **Orders your stops.** Start and end stay fixed and the middle stops are reordered for the shortest drive (exhaustive up to 8 middle stops).
- **Chooses the crossing with Istanbul's toll rules.** 15 Temmuz and FSM charge Asia → Europe only, YSS charges both ways, and the Eurasia Tunnel is fastest but dearest. A Kadıköy round trip over 15 Temmuz costs ₺59, not ₺118.
- **Compares car and transit.** Per-leg ETAs and fuel, toll and parking cost, against a transit alternative on Marmaray, M2, M4 and two ferry lines with İstanbulkart transfer fares.

## How it works

```
 POST /day ─► validate.mjs ─► geo.mjs (built-in districts, Nominatim fallback)
                 │
                 ▼
             day.mjs ── for each candidate order × departure (simulated profile) ──┐
                 │        engine.mjs   distance × detour × simulated traffic curve │
                 │        bridges.mjs  score = minutes × ₺5/min + directional toll │
                 │        cost.mjs     fuel, tolls (one-way rules), parking        │
                 │        transit.mjs  timetabled lines, 90-min fare ladder        │
                 ▼                                                                 │
             best plan ◄───────────────────────────────────────────────────────────┘
                 │
                 ▼
             traffic.mjs ─ simulated (default) or TomTom Routing API re-times the final legs
                 │          through the chosen crossing; falls back to simulated on error
                 ▼
             JSON: order, departure, legs with ETA/crossing/why, totals, car vs transit, trafficSource

 Map (web UI):  POST /geometry ─► OSRM road route per leg, forced over the chosen bridge/tunnel
                GET /traffic-tiles/… ─► TomTom live flow tiles via the server (key never sent to the browser)
```

The search evaluates thousands of candidate legs, so it always runs on the fast, deterministic **simulated profile**: a base level plus morning (08:30) and evening (18:00) peaks. In it, Kadıköy → Maslak takes 24 min at noon and 53 min at 18:00. When `TOMTOM_API_KEY` is set, only the chosen plan's legs are re-measured with live traffic. Every response says which source produced its times (`trafficSource`: `simulated`, `tomtom` or `mixed`).

Crossings are scored by `minutes × value of time + toll`. With the default ₺5/min, Kadıköy → Bakırköy takes 15 Temmuz (about 38 min, ₺59) over the Eurasia Tunnel, which is about 15 min faster but costs ₺285. The tunnel wins once your time is worth ₺15/min or more. These cases are covered by tests in [`test/bridges.test.mjs`](test/bridges.test.mjs).

## Run locally

```bash
git clone https://github.com/denizcakiroglu322/sefer.git
cd sefer
npm start            # http://localhost:3000
```

Node 22, nothing to install. `npm test` runs the suite (node:test, fully offline). To use live traffic, copy `.env.example` to `.env` and set `TOMTOM_API_KEY`.

## API

```bash
curl -s localhost:3000/day -H 'content-type: application/json' -d '{
  "stops":  ["Kadikoy", "Besiktas", "Levent", "Maslak", "Kadikoy"],
  "dwell":  { "Besiktas": 45, "Levent": 30, "Maslak": 60 },
  "window": { "start": "12:00", "end": "18:00" }
}'
```

Response (trimmed, real output):

```json
{
  "order": ["Kadikoy", "Maslak", "Levent", "Besiktas", "Kadikoy"],
  "recommendedDeparture": "12:00",
  "arrival": "15:06",
  "trafficSource": "simulated",
  "legs": [
    { "from": "Kadikoy", "to": "Maslak", "depart": "12:00", "arrive": "12:24", "durationMin": 23.9,
      "crossing": { "id": "15temmuz", "direction": "A2E", "why": { "options": ["…all four crossings with minutes, toll, score…"] } },
      "tollTRY": 59 },
    "… two legs on the European side …",
    { "from": "Besiktas", "to": "Kadikoy", "depart": "14:53", "arrive": "15:06", "durationMin": 12.6,
      "crossing": { "id": "15temmuz", "direction": "E2A" }, "tollTRY": 0 }
  ],
  "totals": { "drivingMin": 50.6, "dwellMin": 135, "doorToDoorMin": 185.6, "distanceKm": 36.5, "fuelTRY": 181, "tollTRY": 59, "totalTRY": 240 },
  "modes": {
    "car":     { "doorToDoorMin": 185.6, "parkingTRY": 150, "totalTRY": 390 },
    "transit": { "doorToDoorMin": 275.9, "fareTRY": 131.29, "feasibleLegs": 3, "totalLegs": 4 }
  }
}
```

Add `"mode": "deadline", "arriveBy": "17:30"` for the latest departure that still arrives in time (here 14:05). Stops are district names or `{ "lat": …, "lng": … }`. Bad input gets a 400 that names the field:

```json
{ "error": { "code": "invalid_request", "message": "Add at least 2 stops (start and destination)", "field": "stops" } }
```

Other endpoints: `GET /health`, `GET /places`, `POST /plan` (single trip), `POST /scan`, `POST /deadline`, `POST /optimize`, `POST /geocode`, `POST /geometry` (road shapes for the map), `GET /traffic-tiles/{z}/{x}/{y}.png` (TomTom key only), `GET|POST /tours`. `GET /help` lists them.

## Limitations

- **Traffic is simulated by default.** The curve is hand-tuned to a typical weekday shape, not fitted to measured data. With a TomTom key, only the final legs use live data. The departure and order are still chosen on the simulated profile.
- **Leg times ignore the chosen bridge's detour.** The simulated leg time is a straight line times a detour factor. The crossing changes the toll, not that time: the crossing comparison uses each crossing's own approach-and-exit estimate. TomTom legs are routed through the chosen crossing.
- **District-level geocoding.** 21 built-in places; other names go to OpenStreetMap Nominatim.
- **The map's road shapes come from OSRM, not from the planner.** OSRM draws the street route through the chosen crossing; the planner's times and distances are still its own estimate (or TomTom's). The public OSRM server has no uptime guarantee; when it is down the map falls back to straight lines and says so. The live traffic layer appears only when the server has a TomTom key.
- **No live incidents or roadworks**, no day-of-week effect, and rain uses *current* weather (Open-Meteo), not the forecast for your departure.
- **Sample prices.** Tolls, fuel (₺62/L, 8 L/100 km) and parking (₺50 per stop) are configurable constants in [`cost.mjs`](cost.mjs). Transit covers four lines with approximate headways.
- **Saved tours** live in a local JSON file, which the free host resets on restart.

## Roadmap

1. Fit the simulated profile to İBB open traffic-index data and publish the fit error.
2. Feed the bridge approach/exit time into leg durations, with tests showing the before/after change.
3. Load İBB GTFS for full transit coverage instead of the four hand-coded lines.

## License

[MIT](LICENSE)
