import test from "node:test";
import assert from "node:assert/strict";
process.env.DB_PATH = ":memory:";
const { run, one, atomic } = await import("./store.js");
const { tick } = await import("./dispatch.js");
test("100 simultaneous jobs fill 100 slots with 50,000 historical orders", () => {
  const now = Date.now();
  atomic(() => {
    run("INSERT INTO actors(id,role,lat,lng) VALUES('k','restaurant',10,20)");
    run(
      "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<50000) INSERT INTO orders(id,status,rider_id) SELECT 'old'||i,'DELIVERED','r'||(i%50) FROM seq",
    );
    for (let i = 0; i < 50; i++) {
      run(
        "INSERT INTO actors(id,role,capacity,seen) VALUES(?,'rider',2,?)",
        "r" + i,
        now,
      );
      run("UPDATE actors SET lat=?,lng=20 WHERE id=?", 10 + i / 2000, "r" + i);
    }
    for (let i = 0; i < 100; i++) {
      run(
        "INSERT INTO orders(id,status,restaurant_id) VALUES(?,'READY','k')",
        "o" + i,
      );
      run(
        "INSERT INTO jobs(order_id,due,automatic) VALUES(?,?,1)",
        "o" + i,
        now,
      );
    }
  });
  for (let i = 0; i < 5; i++) tick(now + i * 80);
  assert.equal(one("SELECT count(*) n FROM jobs").n, 0);
  assert.equal(
    one(
      "SELECT count(*) n FROM (SELECT rider_id FROM orders WHERE status='READY' AND rider_id IS NOT NULL GROUP BY rider_id HAVING count(*)=2)",
    ).n,
    50,
  );
});
