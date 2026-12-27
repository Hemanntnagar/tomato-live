import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { launch } from "./fixture.js";
import assert from "node:assert/strict";
for (const dir of [".", "api", "public"])
  for (const name of readdirSync(dir))
    if (name.endsWith(".js"))
      execFileSync(process.execPath, ["--check", dir + "/" + name]);
const server = await launch(false);
try {
  for (const path of [
    "/",
    "/api/health",
    "/docs",
    "/docs/static/swagger-ui-bundle.js",
    "/openapi.json",
    "/tracker.js",
    "/tracker.css",
  ]) {
    const response = await fetch(server.base + path);
    assert.equal(response.status, 200, path);
    assert((await response.arrayBuffer()).byteLength > 0);
  }
} finally {
  await server.close();
}
