// server.mjs — entry point: node server.mjs  ->  "sefer api :3000"
import { createServer } from "./app.mjs";

const PORT = process.env.PORT || 3000;
createServer().listen(PORT, () => {
  console.log(`sefer api :${PORT}`);
  console.log(`dene:  curl -s localhost:${PORT}/health`);
});
