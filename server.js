import app from "./app.js";
import { Worker } from "node:worker_threads";
const worker = new Worker(new URL("./dispatch.js", import.meta.url));
worker.on("error", (e) => {
  console.error(e);
  process.exit(1);
});
await app.listen({
  port: Number(process.env.PORT || 3100),
  host: process.env.HOST || "127.0.0.1",
});
console.log("Listening");
