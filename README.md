# Sefer

[![test](https://github.com/denizcakiroglu322/sefer/actions/workflows/test.yml/badge.svg)](https://github.com/denizcakiroglu322/sefer/actions/workflows/test.yml)
![node](https://img.shields.io/badge/node-%E2%89%A518-339933)
![dependencies](https://img.shields.io/badge/runtime%20dependencies-0-blue)

**A multi-stop day planner for Istanbul that decides _when_ to leave, _in what order_ to visit your stops, _which_ Bosphorus crossing to take, and whether the car or public transport wins.**

**Live demo:** https://sefer-h98a.onrender.com (web UI) · [`/health`](https://sefer-h98a.onrender.com/health)
_Free tier: the first request after a few idle minutes can take ~30 s to wake the instance._

![Sefer planning a Kadıköy → Maslak → Levent → Beşiktaş day](docs/demo.gif)

Pure Node.js built-ins. Nothing to install.

---

## Why this isn't just "sort the stops"

Map apps optimize stop order for a **fixed** start time. The parts that actually bite in Istanbul are the ones Sefer focuses on:

- **Departure-time optimization.** It scans a time window and recommends _when to leave_. Kadıköy → Maslak is ~24 min at midday and over twice that in the 18:00 peak, so timing matters as much as ordering.
- **Directional bridge tolls.** 15 Temmuz and FSM are tolled **one way only** (Asia → Europe); the return is free. YSS and the Avrasya Tunnel charge both ways. A there-and-back trip over 15 Temmuz costs **₺59, not ₺118**, and the planner gets this right per leg.
- **Time + toll crossing selection.** Each crossing is scored by `drive_time × value_of_time + toll`, so it won't pay ₺285 for the Avrasya Tunnel to save a minute, nor send you an hour out of the way to a cheaper bridge.
- **Car vs. public transport, per day.** Every plan is costed both ways: fuel + toll + parking against Marmaray, M2, M4 and ferries, including the İstanbulkart 90-minute transfer discount and last-departure cut-offs.
- **Deadline mode.** "Be back by 17:30" returns the _latest_ departure that still makes it, for the car and for transit.

---

## Live example: `POST /day`

```bash
curl -s https://sefer-h98a.onrender.com/day \
  -H 'content-type: application/json' \
  -d '{
    "stops": ["Kadikoy", "Besiktas", "Levent", "Maslak", "Kadikoy"],
    "dwell": { "Besiktas": 45, "Levent": 30, "Maslak": 60 },
    "window": { "start": "12:00", "end": "18:00" }
  }'
```

Trimmed response (real output):

```json
{
  "order": ["Kadikoy", "Maslak", "Levent", "Besiktas", "Kadikoy"],
  "recommendedDeparture": "12:00",
  "arrival": "15:06",
  "savedByOrdering": 1.5,
  "legs": [
    { "from": "Kadikoy", "to": "Maslak", "durationMin": 23.9,
      "crossing": { "id": "15temmuz", "direction": "A2E" }, "tollTRY": 59,
      "transit": { "totalMin": 69.3, "fareTRY": 65.27, "summary": "Marmaray→M2 (aktarma: Yenikapı)" } },
    "… Maslak → Levent → Beşiktaş: same side, no crossing …",
    { "from": "Besiktas", "to": "Kadikoy", "durationMin": 12.6,
      "crossing": { "id": "15temmuz", "direction": "E2A" }, "tollTRY": 0,
      "transit": { "totalMin": 47, "fareTRY": 42, "summary": "Vapur (Beşiktaş→Kadıköy)" } }
  ],
  "totals": { "drivingMin": 50.6, "dwellMin": 135, "doorToDoorMin": 185.6, "fuelTRY": 181, "tollTRY": 59, "totalTRY": 240 },
  "modes": {
    "car":     { "doorToDoorMin": 185.6, "totalTRY": 390 },
    "transit": { "doorToDoorMin": 275.9, "fareTRY": 131.29, "feasibleLegs": 3, "totalLegs": 4 }
  }
}
```

Reading it: leave at 12:00, go to Maslak first, and you are home by 15:06. The return over 15 Temmuz (`E2A`) is ₺0, so the bridge costs ₺59 for the day. By car the day is ~3 h and ₺390 with parking; by transit it is ~4.6 h and ₺131, and one leg (Levent → Beşiktaş) has no direct line in the modeled network, which the response says instead of inventing one.

Add `"mode": "deadline", "arriveBy": "17:30"` to get the latest departure that still arrives in time.

---

## Endpoints

| Method & path | Purpose |
|---|---|
| `GET /health` | liveness check |
| `POST /day` | **the full flow**: order + departure + per-leg ETA, crossing, toll + car vs. transit totals |
| `POST /plan` | one trip: route + crossing + cost + live weather |
| `POST /scan` | best departure within a window (single trip) |
| `POST /deadline` | latest departure to arrive by a given time |
| `POST /optimize` | best stop order at a reference time |
| `POST /geocode` | resolve a place name |
| `GET` / `POST /tours` | list / save named tours |

Locations are a name (`"Kadikoy"`, resolved via a built-in gazetteer with a Nominatim fallback) or `{lat, lng}`.

---

## Architecture

```mermaid
flowchart LR
  UI["web/index.html<br/>map + planner UI"] -->|POST /day| S["server.mjs<br/>node:http, JSON API"]
  S --> G["geo.mjs<br/>gazetteer → Nominatim"]
  S --> W["weather.mjs<br/>Open-Meteo, rain boost"]
  S --> E["engine.mjs<br/>traffic curve, departure scan,<br/>deadline, stop ordering"]
  S --> B["bridges.mjs<br/>crossing choice: time × VOT + toll"]
  S --> T["transit.mjs<br/>Marmaray · M2 · M4 · ferry,<br/>İstanbulkart fare ladder"]
  B --> C["cost.mjs<br/>directional tolls, fuel, parking"]
  S --> R["tomtom.mjs<br/>live traffic ETA + road geometry<br/>(chosen plan only)"]
  B -.->|provider seam| X["congestion.mjs<br/>community signals (no-op by default)"]
  X -.-> P["platform/schema.prisma<br/>moderated community layer (designed)"]
```

- **Engine** (`engine.mjs`): deterministic and parametric. Haversine distance × a city detour factor, scaled by a traffic curve with Gaussian morning (08:30) and evening (18:00) peaks. Same input, same output.
- **Day planner** (`server.mjs`): first and last stop fixed, middle stops searched exhaustively (Heap's algorithm, up to 8) or by nearest-neighbour beyond that; departures scanned in 5-minute steps.
- **Crossings** (`bridges.mjs`): four crossings scored by time × value of time (default ₺5/min) + directional toll. A `congestion` provider can inflate a single crossing, so a reported jam on one bridge reroutes the plan.
- **Transit** (`transit.mjs`): a curated, hand-entered subset of Marmaray, M2, M4 and ferry routes with headways, first/last departures and Feb 2026 fares. Infeasible pairs are reported, never guessed.
- **Live traffic** (`tomtom.mjs`): the scan and ordering stay local, so they cost no API calls. Only the chosen plan goes to the TomTom Routing API, with each leg's chosen crossing passed as a `circle` waypoint so the route really goes over that bridge or through the tunnel. Legs without a dwell between them share one request; a stop with a dwell starts a new one, because the next leg departs later. TomTom's per-leg times and distances replace the model's, the map draws the returned road geometry, and responses are cached for 10 minutes. With no key, or if the call fails or times out (4 s), the plan falls back to the model and says so in `traffic`.
- **Community layer** (`platform/`): a separate Fastify + Prisma + Supabase design with role-based moderation and a `CongestionSignal` table that feeds the provider seam above. Schema only; not deployed.

---

## Run locally

```bash
git clone https://github.com/denizcakiroglu322/sefer.git
cd sefer
node server.mjs   # -> "sefer api :3000", UI at http://localhost:3000
node demo.mjs     # engine only, no HTTP, no network
npm test          # 45 tests, node:test, no dependencies
```

Node 18+ (developed on 22). `PORT` is read from the environment. Set `TOMTOM_API_KEY` to use live traffic (free tier: 20,000 routing requests a month); without it everything runs on the local model.

---

## Tests

`node --test` runs the suite under `test/`, with no test framework:

- **engine**: distance, traffic peaks and wrap-around, departure scan, deadline edge (5 minutes later must miss), 2-opt ordering
- **crossings & cost**: one-way vs. two-way tolls, round trip = one toll, crossing ranking, a jam on the winning bridge changes the winner
- **transit**: peak windows, İstanbulkart transfer ladder, no invented routes, last-departure cut-off
- **TomTom**: URL building (circle waypoints, future `departAt` in +03:00), request splitting at dwells, response parsing, cache, key never leaking into errors, and fallback, all with a fake `fetch` and no network
- **API**: boots the real server and checks `/day` invariants (fixed ends, A2E + E2A pair, totals add up, deadline respected)

CI runs the suite and the demo on Node 20 and 22 for every push and pull request.

---

## Current limitations & roadmap

- **Traffic is measured only for the chosen plan.** The departure scan and stop ordering still use the synthetic curve; TomTom corrects the final plan. Next step: calibrate `CONFIG.traffic` from the model-vs-TomTom difference (`modelMin` vs `durationMin` per leg). A first comparison with TomTom's public 2025 Istanbul figures suggests the model's evening peak is too steep.
- **Crossing choice is still model-based.** TomTom is told which bridge to use; it does not pick one.
- **Transit is a curated subset.** Swappable for İBB GTFS data with the same interface.
- **No persistence on the live demo.** Saved tours live in `tours.json`, which resets on the free tier.
