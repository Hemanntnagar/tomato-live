import { DatabaseSync } from "node:sqlite";
export const db = new DatabaseSync(process.env.DB_PATH || "tomato.sqlite");
db.exec(`
PRAGMA busy_timeout=5000;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS actors(n INTEGER PRIMARY KEY,id TEXT UNIQUE,role TEXT,capacity INTEGER,lat REAL,lng REAL,seen INTEGER);
CREATE VIRTUAL TABLE IF NOT EXISTS geo USING rtree(n,south,north,west,east);
CREATE TRIGGER IF NOT EXISTS ping AFTER UPDATE OF lat,lng ON actors BEGIN
 INSERT OR REPLACE INTO geo VALUES(new.n,new.lat,new.lat,new.lng,new.lng);
END;
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,customer_id TEXT,restaurant_id TEXT,total REAL,status TEXT,paid INTEGER DEFAULT 0,rider_id TEXT,lat REAL,lng REAL,created INTEGER,changed INTEGER,ikey TEXT,fingerprint TEXT,UNIQUE(customer_id,ikey));
CREATE INDEX IF NOT EXISTS load ON orders(rider_id,status);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,order_id TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS jobs(order_id TEXT PRIMARY KEY,due INTEGER);
CREATE INDEX IF NOT EXISTS due ON jobs(due);
CREATE TABLE IF NOT EXISTS offers(offer_id TEXT PRIMARY KEY,order_id TEXT,rider_id TEXT,expires INTEGER,state TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS exclusive ON offers(order_id) WHERE state IN ('open','accepted');
CREATE INDEX IF NOT EXISTS pending ON offers(rider_id,state,expires);
CREATE INDEX IF NOT EXISTS history ON offers(order_id,rider_id,expires);
`);
// Pending jobs from earlier versions retain rider confirmation.
if (
  !db
    .prepare("PRAGMA table_info(jobs)")
    .all()
    .some((c) => c.name === "automatic")
)
  db.exec("ALTER TABLE jobs ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0");
const cache = new Map();
function stmt(sql) {
  if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
  return cache.get(sql);
}
export const one = (sql, ...args) => stmt(sql).get(...args),
  all = (sql, ...args) => stmt(sql).all(...args),
  run = (sql, ...args) => stmt(sql).run(...args);
export function atomic(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export const actor = (id) => one("SELECT * FROM actors WHERE id=?", id);
export const order = (id) => one("SELECT * FROM orders WHERE id=?", id);
export const load = (id) =>
  one(
    "SELECT count(*) n FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')",
    id,
  ).n;
export function distance(a, b) {
  const rad = Math.PI / 180;
  return (
    12742 *
    Math.asin(
      Math.min(
        1,
        Math.sqrt(
          Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
            Math.cos(a.lat * rad) *
              Math.cos(b.lat * rad) *
              Math.sin(((a.lng - b.lng) * rad) / 2) ** 2,
        ),
      ),
    )
  );
}
