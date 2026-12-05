// day.mjs — cok-duraklin gun plani: sira + kalkis taramasi + bacak ETA + arac/toplu maliyet.
// HTTP'den bagimsiz (saf); app.mjs noktalari cozer, hava verisini alir ve planDay'i cagirir.

import { travelMinutes, fmt, SIMULATED } from "./engine.mjs";
import { chooseCrossing, CROSSINGS } from "./bridges.mjs";
import { sideOf } from "./geo.mjs";
import { tollFor, fuelCost, PARKING_TRY_PER_STOP } from "./cost.mjs";
import { transitLeg, applyFareLadder } from "./transit.mjs";

// ---- /day yardimcilari: cok-duraklin gun plani (mevcut motoru birlestirir) -----
// Tum noktalar arasi surus suresi (dk) matrisi — referans saatte.
function driveMatrix(pts, refMin, rainBoost) {
  const n = pts.length;
  const D = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++)
      if (i !== j) D[i][j] = travelMinutes(pts[i], pts[j], refMin, rainBoost).minutes;
  return D;
}

// Ilk ve son durak SABIT; ortadaki duraklarin en kisa suren sirasini bulur.
// (optimizeSequence yalnizca baslangici sabitler; eve-donus turunda son da sabit
//  olmali, o yuzden ortayi dogrudan tariyoruz — yine travelMinutes'i kullanir.)
export function orderFixedEnds(pts, refMin, rainBoost) {
  const n = pts.length;
  if (n <= 3) return pts.slice();
  const D = driveMatrix(pts, refMin, rainBoost);
  const cost = (perm) => {
    let s = D[0][perm[0]] + D[perm[perm.length - 1]][n - 1];
    for (let i = 0; i < perm.length - 1; i++) s += D[perm[i]][perm[i + 1]];
    return s;
  };
  const mid = [];
  for (let i = 1; i < n - 1; i++) mid.push(i);
  let bestPerm = mid.slice(), bestCost = cost(mid);
  if (mid.length <= 8) {
    // Heap's algoritmasi: ortanin tum permutasyonlari (<=40320)
    const a = mid.slice(), c = new Array(a.length).fill(0);
    let i = 0;
    while (i < a.length) {
      if (c[i] < i) {
        const sw = i % 2 === 0 ? 0 : c[i];
        [a[sw], a[i]] = [a[i], a[sw]];
        const cc = cost(a);
        if (cc < bestCost) { bestCost = cc; bestPerm = a.slice(); }
        c[i]++; i = 0;
      } else { c[i] = 0; i++; }
    }
  } else {
    // cok fazla durak: F'den nearest-neighbor (yaklasik)
    const seen = new Set(); let last = 0; bestPerm = [];
    while (bestPerm.length < mid.length) {
      let nx = -1, bd = Infinity;
      for (const j of mid) if (!seen.has(j) && D[last][j] < bd) { bd = D[last][j]; nx = j; }
      bestPerm.push(nx); seen.add(nx); last = nx;
    }
  }
  return [pts[0], ...bestPerm.map((i) => pts[i]), pts[n - 1]];
}

// Verilen sira + kalkis icin gunu bacak bacak simule et; saat dwell'lerle ilerler.
// withTransit=true ise her bacaga transit secenegi eklenir (yalniz nihai planda; tarama hizli kalsin).
// Every crossing that was compared, best first: what the UI uses to explain the choice.
const crossingWhy = (cr) => ({
  valueOfTimeTRYPerMin: cr.valueOfTimeTRYPerMin,
  options: [cr.best, ...cr.alternatives].map((c) => ({ id: c.id, name: c.name, minutes: c.totalMin, tollTRY: c.toll, score: c.score }))
});

const crossingLocation = (id) => { const c = CROSSINGS.find((x) => x.id === id); return { lat: c.lat, lng: c.lng }; };

const pointsOf = (pts) => pts.map((p) => ({ name: p.name, lat: p.lat, lng: p.lng, side: sideOf(p) }));

export function simulateDay(pts, departMin, dwellOf, rainBoost, withTransit = false) {
  let clock = departMin, drivingMin = 0, dwellMin = 0, totalKm = 0, tollTRY = 0;
  const legs = [];
  let tRide = 0, tWait = 0, tWalk = 0, tTotal = 0, tFeasible = 0, tFailNote = null;
  const tBoardings = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const legDepartMin = clock;
    const leg = travelMinutes(a, b, clock, rainBoost);
    const cr = chooseCrossing(a, b, { refMin: clock, rainBoost });
    const crossingId = cr.needed ? cr.best.id : null;
    const direction = cr.needed
      ? (cr.from === "ASIA" && cr.to === "EU" ? "A2E"
         : cr.from === "EU" && cr.to === "ASIA" ? "E2A" : null)
      : null;
    const legMin = leg.minutes;
    const toll = crossingId ? tollFor(crossingId, direction) : 0;
    const legObj = {
      from: a.name, to: b.name,
      depart: fmt.hhmm(legDepartMin), arrive: fmt.hhmm(legDepartMin + legMin),
      durationMin: legMin, distanceKm: leg.km,
      crossing: crossingId ? { id: crossingId, name: cr.best.name, direction, location: crossingLocation(crossingId), why: crossingWhy(cr) } : null,
      tollTRY: toll
    };
    if (withTransit) {
      const t = transitLeg(a, b, legDepartMin);
      if (t.feasible) {
        legObj.transit = { feasible: true, totalMin: t.totalMin, fareTRY: t.fareTRY, departBoard: t.departBoard, summary: t.summary };
        tRide += t.rideMin; tWait += t.waitMin; tWalk += t.walkMin; tTotal += t.totalMin; tFeasible++;
        tBoardings.push(...t.boardings);
      } else {
        legObj.transit = { feasible: false, note: t.note };
        if (!tFailNote) tFailNote = `${a.name}→${b.name}: ${t.note}`;
      }
    }
    legs.push(legObj);
    clock = legDepartMin + legMin;
    drivingMin += legMin; totalKm += leg.km; tollTRY += toll;
    // ara durakta (son degilse) bekleme/toplanti suresi ekle
    if (i + 1 < pts.length - 1) { const d = dwellOf(b.name); clock += d; dwellMin += d; }
  }
  const out = {
    legs,
    drivingMin: fmt.round1(drivingMin), dwellMin,
    arrivalMin: clock, doorToDoorMin: fmt.round1(clock - departMin),
    totalKm: fmt.round1(totalKm), tollTRY
  };
  if (withTransit) {
    out.transit = {
      rideMin: fmt.round1(tRide), waitMin: fmt.round1(tWait), walkMin: fmt.round1(tWalk),
      totalMin: fmt.round1(tTotal), boardings: tBoardings,
      feasibleLegs: tFeasible, totalLegs: pts.length - 1, failNote: tFailNote
    };
  }
  return out;
}

// Transit gunu: her bacak transitLeg ile; saat transit varislariyla ilerler.
// Bir bacak bile infeasible -> tum gun infeasible (deadline modunda son-tren farkindaligi icin).
export function simulateTransitDay(pts, departMin, dwellOf) {
  let clock = departMin;
  for (let i = 0; i < pts.length - 1; i++) {
    const t = transitLeg(pts[i], pts[i + 1], clock);
    if (!t.feasible) return { feasible: false, failAt: `${pts[i].name}→${pts[i + 1].name}`, note: t.note };
    clock = t.arriveMin;
    if (i + 1 < pts.length - 1) clock += dwellOf(pts[i + 1].name);
  }
  return { feasible: true, arrivalMin: clock };
}

// pts: cozulmus noktalar. opts: {mode, winStart, winEnd, arriveBy, dwell, optimizeOrder, rainBoost}
export function planDay(pts, opts) {
  return planDayDetailed(pts, opts).out;
}

function planDayDetailed(pts, { mode, winStart, winEnd, arriveBy, dwell, optimizeOrder, rainBoost = 0 }) {
  const dwellOf = (name) => {
    const d = dwell && dwell[name];
    return Number.isFinite(d) && d > 0 ? d : 0;
  };

  // 2) sira: ilk/son sabit, ortayi pencere ortasindaki referans saatte optimize et
  const refMid = Math.round((winStart + winEnd) / 2);
  const doOptimize = optimizeOrder !== false;
  const orderedPts = doOptimize ? orderFixedEnds(pts, refMid, rainBoost) : pts.slice();

  // 3) kalkis taramasi (pencere icinde 5 dk adim) — scanDeparture mantigi, cok bacakli
  const STEP = 5;
  let best = null;
  if (mode === "shortest") {
    for (let d = winStart; d <= winEnd; d += STEP) {
      const sim = simulateDay(orderedPts, d, dwellOf, rainBoost);
      if (!best || sim.drivingMin < best.sim.drivingMin) best = { depart: d, sim };
    }
  } else {
    // deadline: arriveBy'a yetisen EN GEC kalkis (artan tarama → son yetisen = en gec)
    for (let d = winStart; d <= winEnd; d += STEP) {
      const sim = simulateDay(orderedPts, d, dwellOf, rainBoost);
      if (sim.arrivalMin <= arriveBy) best = { depart: d, sim };
    }
    if (!best)
      return {
        out: {
          mode, feasible: false, order: orderedPts.map((p) => p.name), points: pointsOf(orderedPts),
          note: `No departure in this window arrives by ${fmt.hhmm(arriveBy)}.`
        },
        orderedPts, dwellOf
      };
  }

  // Nihai plan icin transit-li yeniden simule et (tarama hizli kalsin diye yalniz burada).
  const finalSim = simulateDay(orderedPts, best.depart, dwellOf, rainBoost, true);

  // savedByOrdering: ayni kalkista girdi sirasi vs optimize sira (surus dk farki)
  const baseSim = simulateDay(pts, best.depart, dwellOf, rainBoost);
  const savedByOrdering = fmt.round1(baseSim.drivingMin - finalSim.drivingMin);

  // 5) ARAÇ maliyeti: yakit (toplam mesafe) + yon-duyarli toll. (Ust-seviye totals DEGISMEZ.)
  const fuelTRY = fuelCost(finalSim.totalKm);
  const tollTRY = finalSim.tollTRY;

  // otopark: ilk durak (cikis) ve eve-donus haric, durulan duraklar
  const lastIsOrigin = orderedPts.length > 1 && orderedPts[0].name === orderedPts[orderedPts.length - 1].name;
  const parkingStops = Math.max(0, (orderedPts.length - 1) - (lastIsOrigin ? 1 : 0));
  const parkingTRY = PARKING_TRY_PER_STOP * parkingStops;

  // gun-seviye transit: 90-dk aktarma merdiveniyle ucret + feasibility
  const ts = finalSim.transit;
  const transitFareDay = applyFareLadder(ts.boardings);
  const transitFeasible = ts.feasibleLegs === ts.totalLegs;
  const modes = {
    car: {
      doorToDoorMin: finalSim.doorToDoorMin, drivingMin: finalSim.drivingMin,
      fuelTRY, tollTRY, parkingTRY, totalTRY: fuelTRY + tollTRY + parkingTRY
    },
    transit: {
      doorToDoorMin: fmt.round1(ts.totalMin + finalSim.dwellMin),
      rideMin: ts.rideMin, waitMin: ts.waitMin, walkMin: ts.walkMin,
      fareTRY: transitFareDay, feasibleLegs: ts.feasibleLegs, totalLegs: ts.totalLegs,
      totalTRY: transitFareDay, feasible: transitFeasible,
      note: transitFeasible ? null : ts.failNote
    }
  };

  // PART 3 — deadline modunda transit son-tren / deadline farkindaligi
  let transitDeadline = null;
  if (mode === "deadline") {
    let tBest = null, firstFail = null;
    for (let d = winStart; d <= winEnd; d += STEP) {
      const sim = simulateTransitDay(orderedPts, d, dwellOf);
      if (sim.feasible && sim.arrivalMin <= arriveBy) tBest = d;
      else if (!sim.feasible && !firstFail) firstFail = sim;
    }
    if (tBest != null) {
      const probe = simulateTransitDay(orderedPts, tBest + STEP, dwellOf);
      let limitingLine = "deadline", note = `the ${fmt.hhmm(arriveBy)} deadline is the limit (not the last train)`;
      if (!probe.feasible) { limitingLine = probe.failAt; note = `last service is the limit: ${probe.note}`; }
      transitDeadline = { feasible: true, lastFeasibleDeparture: fmt.hhmm(tBest), limitingLine, note };
    } else {
      transitDeadline = {
        feasible: false,
        note: firstFail ? `${firstFail.failAt}: ${firstFail.note}` : `transit cannot arrive by ${fmt.hhmm(arriveBy)}`
      };
    }
  }

  const out = {
    mode,
    order: orderedPts.map((p) => p.name),
    points: pointsOf(orderedPts),
    recommendedDeparture: fmt.hhmm(best.depart),
    arrival: fmt.hhmm(finalSim.arrivalMin),
    savedByOrdering,
    legs: finalSim.legs,
    totals: {
      drivingMin: finalSim.drivingMin,
      dwellMin: finalSim.dwellMin,
      doorToDoorMin: finalSim.doorToDoorMin,
      distanceKm: finalSim.totalKm,
      fuelTRY,
      tollTRY,
      totalTRY: fuelTRY + tollTRY
    },
    modes
  };
  if (transitDeadline) out.transitDeadline = transitDeadline;
  return { out, orderedPts, dwellOf };
}

// ---- trafik saglayicisi ile nihai plani yeniden zamanla ---------------------------
// Sira ve kalkis SIMULE profil ile secilir (binlerce aday bacak). Canli saglayici
// (orn. TomTom) yalnizca secilen planin bacaklarini, secilen kopru uzerinden yeniden olcer.
// Saglayici bir kez basarisiz olursa kalan bacaklar simule kalir (bekleme zinciri olmasin).
export async function planDayWithTraffic(pts, opts, provider) {
  const { out, orderedPts, dwellOf } = planDayDetailed(pts, opts);
  const simLegs = (day) => day.legs.map((l) => ({ ...l, trafficSource: SIMULATED }));
  if (out.feasible === false) return { ...out, trafficSource: SIMULATED };
  if (!provider || provider.name === SIMULATED) return { ...out, legs: simLegs(out), trafficSource: SIMULATED };

  const rainBoost = opts.rainBoost ?? 0;
  const departMin = out.legs.length ? hhmmToMin(out.recommendedDeparture) : 0;
  // hhmm round-trip loses nothing: departures are on a 5-minute grid.
  let clock = departMin, drivingMin = 0, km = 0, live = 0, providerDown = false;
  const legs = [];
  for (let i = 0; i < out.legs.length; i++) {
    const leg = out.legs[i], a = orderedPts[i], b = orderedPts[i + 1];
    const via = leg.crossing ? CROSSINGS.find((c) => c.id === leg.crossing.id) : null;
    let r = null;
    if (!providerDown) {
      r = await provider.getTravelTime(a, b, clock, { via });
      if (r.source !== "tomtom") providerDown = true;
    }
    const isLive = r && r.source === "tomtom";
    const sim = travelMinutes(a, b, clock, rainBoost);
    const minutes = isLive ? r.minutes : sim.minutes;
    const legKm = isLive ? r.km : sim.km;
    const next = {
      ...leg,
      depart: fmt.hhmm(clock), arrive: fmt.hhmm(clock + minutes),
      durationMin: minutes, distanceKm: legKm,
      trafficSource: isLive ? "tomtom" : SIMULATED
    };
    if (isLive && r.trafficDelayMin != null) next.trafficDelayMin = r.trafficDelayMin;
    if (r && r.fallbackReason) next.fallbackReason = r.fallbackReason;
    legs.push(next);
    if (isLive) live++;
    clock += minutes; drivingMin += minutes; km += legKm;
    if (i + 1 < out.legs.length) clock += dwellOf(b.name);
  }

  const fuelTRY = fuelCost(km);
  const res = {
    ...out,
    arrival: fmt.hhmm(clock),
    legs,
    totals: {
      ...out.totals,
      drivingMin: fmt.round1(drivingMin),
      doorToDoorMin: fmt.round1(clock - departMin),
      distanceKm: fmt.round1(km),
      fuelTRY,
      totalTRY: fuelTRY + out.totals.tollTRY
    },
    modes: {
      ...out.modes,
      car: {
        ...out.modes.car,
        doorToDoorMin: fmt.round1(clock - departMin), drivingMin: fmt.round1(drivingMin),
        fuelTRY, totalTRY: fuelTRY + out.modes.car.tollTRY + out.modes.car.parkingTRY
      }
    },
    trafficSource: live === legs.length ? "tomtom" : live === 0 ? SIMULATED : "mixed",
    trafficNote: "Departure time and stop order are chosen on the simulated profile; leg times are re-measured by the live provider where available."
  };
  if (opts.mode === "deadline" && opts.arriveBy != null && clock > opts.arriveBy) {
    res.deadlineMet = false;
    res.deadlineNote = `Live traffic puts arrival at ${fmt.hhmm(clock)}, after ${fmt.hhmm(opts.arriveBy)}. Leave earlier.`;
  }
  return res;
}

const hhmmToMin = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
