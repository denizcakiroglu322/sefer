// server.mjs — entry point: node server.mjs  ->  "sefer api :3000"
import { createServer } from "./app.mjs";

// Optional local .env (Node built-in, no dependency). Real environment variables win.
try { process.loadEnvFile(); } catch {}

const PORT = process.env.PORT || 3000;
createServer().listen(PORT, () => {
  console.log(`sefer api :${PORT}`);
  console.log(`traffic provider: ${process.env.TOMTOM_API_KEY ? "tomtom (simulated fallback)" : "simulated"}`);
});
