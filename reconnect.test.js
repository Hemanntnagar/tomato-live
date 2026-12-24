import test from "node:test";
import assert from "node:assert/strict";
import { acquire } from "./reconnect.js";

test("temporary pooler errors back off and recover before handing out a client", async () => {
  const delays = [];
  const client = {};
  const pool = {
    connect() {
      if (delays.length < 2) throw Error("connect failed (server_login_retry)");
      return client;
    },
  };
  assert.equal(await acquire(pool, (ms) => delays.push(ms)), client);
  assert.equal(delays.length, 2);
  assert(delays[1] > delays[0]);
});
test("persistent connection failures are bounded and configuration errors fail immediately", async () => {
  for (const [code, limit] of [
    ["ECONNRESET", 6],
    ["28P01", 1],
  ]) {
    let calls = 0;
    await assert.rejects(
      acquire(
        {
          connect() {
            calls++;
            throw Object.assign(Error(), { code });
          },
        },
        () => {},
      ),
      { code },
    );
    assert.equal(calls, limit);
  }
});
