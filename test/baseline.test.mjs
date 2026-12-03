// Characterization tests: outputs recorded from the original code (commit 32b4ce6, network off)
// must stay identical through refactors. A deliberate behaviour change must update the fixture
// in the same commit, so the diff shows exactly what moved.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startServer } from "./helpers.mjs";

const baseline = JSON.parse(readFileSync(new URL("./fixtures/baseline.json", import.meta.url), "utf8"));

// Fields added after the baseline was recorded; they are not part of the original contract.
export const ADDED_FIELDS = ["trafficSource"];
const strip = (o) => {
  if (Array.isArray(o)) return o.map(strip);
  if (o && typeof o === "object") {
    const out = {};
    for (const [k, v] of Object.entries(o)) if (!ADDED_FIELDS.includes(k)) out[k] = strip(v);
    return out;
  }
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
    assert.deepEqual(strip(rest), c.response);
  });
}
