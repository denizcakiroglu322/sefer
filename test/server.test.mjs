// HTTP API uctan uca: sunucuyu ayri surecte baslatir, gercek istek atar.
// Hava servisi ag yoksa zarif duser; bu yuzden sayilara degil degismezlere bakilir.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

before(async () => {
  const server = fileURLToPath(new URL("../server.mjs", import.meta.url));
  proc = spawn(process.execPath, [server], { env: { ...process.env, PORT: String(PORT), TOMTOM_API_KEY: "" }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("sunucu baslamadi")), 5000);
    proc.stdout.on("data", (d) => { if (String(d).includes("sefer api")) { clearTimeout(t); resolve(); } });
    proc.on("exit", (c) => reject(new Error("sunucu cikti: " + c)));
  });
});

after(() => proc?.kill());

const post = (path, body) =>
  fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("GET /health", async () => {
  const r = await fetch(BASE + "/health");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
});

test("POST /day: README ornegi, ucler sabit, gidis-donus kopru tek ucret", async () => {
  const r = await post("/day", {
    stops: ["Kadikoy", "Besiktas", "Levent", "Maslak", "Kadikoy"],
    dwell: { Besiktas: 45, Levent: 30, Maslak: 60 },
    window: { start: "12:00", end: "18:00" }
  });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.order[0], "Kadikoy");
  assert.equal(d.order.at(-1), "Kadikoy");
  assert.equal(d.legs.length, 4);
  assert.ok(d.savedByOrdering >= 0);
  const crossings = d.legs.filter((l) => l.crossing);
  assert.equal(crossings.length, 2);
  assert.deepEqual(crossings.map((l) => l.crossing.direction).sort(), ["A2E", "E2A"]);
  if (crossings.every((l) => l.crossing.id === "15temmuz")) assert.equal(d.totals.tollTRY, 59);
  assert.equal(d.totals.totalTRY, d.totals.fuelTRY + d.totals.tollTRY);
  assert.equal(d.totals.doorToDoorMin, Math.round((d.totals.drivingMin + d.totals.dwellMin) * 10) / 10);
  assert.ok(d.modes.car && d.modes.transit);
  // anahtarsiz: model'e zarif dusus + harita icin cozulmus koordinatlar
  assert.equal(d.traffic.source, "model");
  assert.equal(d.stops.length, 5);
  assert.ok(Number.isFinite(d.stops[0].lat));
});

test("POST /day deadline: varis arriveBy'i gecmez", async () => {
  const r = await post("/day", {
    stops: ["Kadikoy", "Levent", "Kadikoy"], dwell: { Levent: 30 },
    window: { start: "08:00", end: "17:00" }, mode: "deadline", arriveBy: "17:30"
  });
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.ok(d.arrival <= "17:30", `varis ${d.arrival}`);
});

test("POST /day: eksik durakta 4xx ve aciklayici hata", async () => {
  const r = await post("/day", { stops: ["Kadikoy"] });
  assert.ok(r.status >= 400 && r.status < 500);
  assert.ok((await r.json()).error);
});

test("POST /scan: tek yolculuk taramasi", async () => {
  const r = await post("/scan", { from: "Tuzla", to: "Maslak" });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.ok(d.best?.depart);
});
