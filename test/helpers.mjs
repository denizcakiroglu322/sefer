// Shared test helpers: start the real HTTP server on a random port, offline.
import { createServer } from "../app.mjs";
import { simulatedProvider } from "../traffic.mjs";
import { geocode } from "../geo.mjs";

// Safety net: tests may only talk to the local test server.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1") throw new Error(`network access in tests is not allowed (${host})`);
  return realFetch(url, opts);
};

// Gazetteer only: an unknown name behaves as if Nominatim were unreachable.
export const offlineGeocode = (q) => geocode(q, { fetchImpl: async () => { throw new Error("offline"); } });

export const offlineWeather = async () => ({ available: false, rainRisk: false, suggestedRainBoost: 0, note: "test: offline" });

export async function startServer(deps = {}) {
  // Pin the simulated provider so a TOMTOM_API_KEY in the environment can never reach the network.
  const server = createServer({ getWeather: offlineWeather, geocode: offlineGeocode, traffic: simulatedProvider(), log: () => {}, ...deps });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body)
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, headers: res.headers, json, text };
  };
  return { base, request, close: () => new Promise((r) => server.close(r)) };
}
