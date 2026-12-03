// Shared test helpers: start the real HTTP server on a random port, offline.
import { createServer } from "../app.mjs";
import { simulatedProvider } from "../traffic.mjs";

export const offlineWeather = async () => ({ available: false, rainRisk: false, suggestedRainBoost: 0, note: "test: offline" });

export async function startServer(deps = {}) {
  // Pin the simulated provider so a TOMTOM_API_KEY in the environment can never reach the network.
  const server = createServer({ getWeather: offlineWeather, traffic: simulatedProvider(), ...deps });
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
