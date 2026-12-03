// Characterization tests: outputs recorded from the original code (commit 32b4ce6, network off)
// must stay identical through refactors. A deliberate behaviour change must update the fixture
// in the same commit, so the diff shows exactly what moved.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startServer } from "./helpers.mjs";

const baseline = JSON.parse(readFileSync(new URL("./fixtures/baseline.json", import.meta.url), "utf8"));

// Fields added after the baseline was recorded; they are not part of the original contract.
const ADDED_FIELDS = ["trafficSource", "points", "why", "location"];
// Fields deliberately removed since: "sev" was the community-congestion seam, always 0.
const REMOVED_FIELDS = ["sev"];
const strip = (o, drop = ADDED_FIELDS) => {
  if (Array.isArray(o)) return o.map((x) => strip(x, drop));
  if (o && typeof o === "object") {
    const out = {};
    for (const [k, v] of Object.entries(o)) if (!drop.includes(k)) out[k] = strip(v, drop);
    return out;
  }
  return o;
};

// User-facing strings translated to English after recording. Applied to the recorded
// expectations so the fixture stays exactly as captured.
const TRANSLATED = [
  [/Bu pencerede (\d\d:\d\d) deadline'ina yetisen kalkis yok\./g, "No departure in this window arrives by $1."],
  [/(\d\d:\d\d) deadline bağlayıcı \(son tren değil\)/g, "the $1 deadline is the limit (not the last train)"],
  [/son sefer\/uygunluk sınırı: /g, "last service is the limit: "],
  [/\(aktarma: /g, "(change at "],
  [/\bVapur\b/g, "Ferry"],
  [/son sefer geçti/g, "last service has left"],
  [/bu çift için uygun hat\/vapur yok \(en yakın duraklar yürüme mesafesinde değil\)/g, "no rail or ferry line within walking distance of both stops"],
  [/Toll\/yakit degerleri ornektir — gercek tarifeyle guncelle\./g, "Toll and fuel prices are sample values; update them to current tariffs."],
  [/Ayni yaka — Bogaz gecisi gerekmiyor\./g, "Same side of the Bosphorus; no crossing needed."],
  [/15 Temmuz Sehitler Koprusu/g, "15 Temmuz Şehitler Bridge"],
  [/Fatih Sultan Mehmet Koprusu/g, "Fatih Sultan Mehmet Bridge"],
  [/Yavuz Sultan Selim Koprusu/g, "Yavuz Sultan Selim Bridge"],
  [/Avrasya Tuneli/g, "Eurasia Tunnel (Avrasya)"],
  [/^verilen kalkis kullanildi$/g, "given departure used"]
];
const translate = (o) => {
  if (typeof o === "string") return TRANSLATED.reduce((s, [re, to]) => s.replace(re, to), o);
  if (Array.isArray(o)) return o.map(translate);
  if (o && typeof o === "object") return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, translate(v)]));
  return o;
};

let srv;
before(async () => { srv = await startServer(); });
after(() => srv.close());

for (const c of baseline.cases) {
  test(`baseline: ${c.path} ${c.name}`, async () => {
    const r = await srv.request("POST", c.path, c.request);
    assert.equal(r.status, 200);
    const { weather, ...rest } = r.json;
    assert.deepEqual(strip(rest), translate(strip(c.response, REMOVED_FIELDS)));
  });
}
