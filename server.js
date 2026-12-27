import { closeStreams } from "./tracking.js";
import app from "./app.js";
import { Worker } from "node:worker_threads";
const worker = new Worker(new URL("./dispatch.js", import.meta.url));
worker.on("error", (e) => {
  console.error(e);
  process.exit(1);
});
const address = await app.listen({
  port: Number(process.env.PORT || 3100),
  host: process.env.HOST || "127.0.0.1",
});
console.log("Listening", address);
async function shutdown() {
  const timeout = setTimeout(() => process.exit(1), 10000);
  // Allow active requests to drain before closing lingering HTTP sockets.
  const force = setTimeout(() => app.server.closeAllConnections(), 3000);
  closeStreams();
  await app.close();
  await worker.terminate();
  clearTimeout(force);
  clearTimeout(timeout);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
