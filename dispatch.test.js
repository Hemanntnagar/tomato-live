import test from "node:test";
import assert from "node:assert/strict";
process.env.DB_PATH = ":memory:";
const { run, one } = await import("./store.js");
const { tick } = await import("./dispatch.js");
test("nearest online rider in range, timeout rotation and offline cutoff", () => {
  const now = 1000000;
  for (const [id, lat, seen] of [
    ["k", 10, now],
    ["stale", 10, now - 60000],
    ["near", 10.001, now],
    ["next", 10.01, now],
    ["far", 11, now + 60000],
  ]) {
    run(
      "INSERT INTO actors(id,role,capacity,seen) VALUES(?,?,1,?)",
      id,
      id === "k" ? "restaurant" : "rider",
      seen,
    );
    run("UPDATE actors SET lat=?,lng=20 WHERE id=?", lat, id);
  }
  run("INSERT INTO orders(id,restaurant_id,status) VALUES('o','k','READY')");
  run("INSERT INTO jobs(order_id,due) VALUES('o',?)", now);
  const current = () =>
    one("SELECT rider_id FROM offers WHERE state='open'")?.rider_id;
  tick(now);
  assert.equal(current(), "near");
  tick(now + 29999);
  assert.equal(current(), "near");
  tick(now + 30000);
  assert.equal(current(), "next");
  tick(now + 60000);
  assert.equal(current(), undefined);
});
