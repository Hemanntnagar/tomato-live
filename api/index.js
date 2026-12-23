import app from "../app.js";
await app.ready();
export default function handler(req, res) {
  app.server.emit("request", req, res);
}
