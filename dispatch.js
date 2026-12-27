import { isMainThread } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { one, all, run, atomic, distance } from "./store.js";
const radius = 5;
function nearest(job, now) {
  const dy = radius / 110,
    dx =
      dy /
      Math.max(0.0001, Math.cos(((Math.abs(job.lat) + dy) * Math.PI) / 180));
  const wrap = Math.abs(job.lng) + dx >= 180;
  const riders = all(
    `SELECT a.*,
 (SELECT max(expires) FROM offers WHERE order_id=? AND rider_id=a.id) previous
 FROM geo g JOIN actors a ON a.n=g.n
 WHERE north>=? AND south<=? AND east>=? AND west<=? AND seen>? AND role='rider'
 AND capacity > (SELECT count(*) FROM orders WHERE rider_id=a.id AND status IN ('READY','PICKED_UP'))
 + (SELECT count(*) FROM offers WHERE rider_id=a.id AND state='open' AND expires>?)`,
    job.order_id,
    job.lat - dy,
    job.lat + dy,
    wrap ? -180 : job.lng - dx,
    wrap ? 180 : job.lng + dx,
    now - 60000,
    now,
  );
  return riders
    .map((r) => ({ ...r, km: distance(r, job) }))
    .filter((r) => r.km <= radius)
    .sort((a, b) => (a.previous || 0) - (b.previous || 0) || a.km - b.km)[0];
}
export function tick(now = Date.now()) {
  if (!one("SELECT 1 FROM jobs WHERE due<=?", now)) return;
  atomic(() => {
    for (const job of all(
      `SELECT j.*,a.lat,a.lng FROM jobs j JOIN orders o ON o.id=j.order_id JOIN actors a ON a.id=o.restaurant_id WHERE due<=? ORDER BY due LIMIT 20`,
      now,
    )) {
      run(
        "UPDATE offers SET state='expired' WHERE order_id=? AND state='open' AND expires<=?",
        job.order_id,
        now,
      );
      const r = nearest(job, now);
      if (r && job.automatic) {
        run(
          "UPDATE orders SET rider_id=?,changed=? WHERE id=? AND status='READY' AND rider_id IS NULL",
          r.id,
          now,
          job.order_id,
        );
        run("DELETE FROM jobs WHERE order_id=?", job.order_id);
        continue;
      }
      if (r)
        run(
          "INSERT INTO offers VALUES(?,?,?,?,'open')",
          randomUUID(),
          job.order_id,
          r.id,
          now + 30000,
        );
      run(
        "UPDATE jobs SET due=? WHERE order_id=?",
        now + (r ? 30000 : 1000),
        job.order_id,
      );
    }
  });
}
if (!isMainThread) setInterval(() => tick(), 80);
