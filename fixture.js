import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";

export async function launch(evaluation = true, webhook = randomUUID()) {
  const dir = mkdtempSync(tmpdir() + "/tomato-");
  const secret = randomUUID();
  const child = spawn(process.execPath, ["server.js"], {
    env: {
      ...process.env,
      DATABASE_URL: "",
      VERCEL: "",
      HOST: "127.0.0.1",
      PORT: "0",
      DB_PATH: dir + "/test.sqlite",
      JWT_SECRET: secret,
      WEBHOOK_SECRET: webhook,
      EVAL_ENABLED: String(evaluation),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  async function close() {
    child.kill();
    const [code, signal] = await exited;
    rmSync(dir, { recursive: true, force: true });
    if (code !== 0)
      throw Error("Server exited abnormally: " + (signal || code));
  }
  try {
    const [chunk] = await Promise.race([
      once(child.stdout, "data", { signal: AbortSignal.timeout(10000) }),
      exited.then(() => {
        throw Error("Test server exited during startup");
      }),
    ]);
    const base = String(chunk).trim().split(" ")[1];
    if (!base?.startsWith("http://127.0.0.1:"))
      throw Error("Unexpected test address");
    return { base, secret, close };
  } catch (e) {
    await close();
    throw e;
  }
}
