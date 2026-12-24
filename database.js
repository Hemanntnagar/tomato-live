import { acquire } from "./reconnect.js";
import pg from "pg";
import { neon, types } from "@neondatabase/serverless";
import { AsyncLocalStorage } from "node:async_hooks";
import { attachDatabasePool } from "@vercel/functions";
export const hosted = !!process.env.DATABASE_URL;
if (process.env.VERCEL && !hosted) throw Error("Missing Neon configuration");
const local = hosted ? null : await import("./store.js");
pg.types.setTypeParser(20, Number);
types.setTypeParser(20, Number);
// Short, independent queries (including all dispatch callbacks and tracking
// polls) use Neon's HTTP gateway. Reserve sockets for interactive transactions.
const http =
  hosted && process.env.VERCEL
    ? neon(process.env.DATABASE_URL, { fullResults: true })
    : null;
const pool = hosted
  ? new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: 4,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 5000,
    })
  : null;
if (pool && process.env.VERCEL) attachDatabasePool(pool);
pool?.on("error", (e) =>
  console.warn("Idle database connection closed", e.code),
);
const context = new AsyncLocalStorage();
async function query(sql, params) {
  let i = 0;
  const statement = sql.replaceAll("?", () => "$" + ++i);
  const current = context.getStore();
  if (current) return current.query(statement, params);
  if (http) return http.query(statement, params);
  const client = await acquire(pool);
  try {
    const result = await client.query(statement, params);
    client.release();
    return result;
  } catch (error) {
    client.release(error);
    throw error;
  }
}
export const all = async (sql, ...args) =>
  hosted ? (await query(sql, args)).rows : local.all(sql, ...args);
export const one = async (...args) => (await all(...args))[0];
export const run = async (sql, ...args) =>
  hosted
    ? { changes: (await query(sql, args)).rowCount }
    : local.run(sql, ...args);
export const order = (id) =>
  one(
    "SELECT * FROM orders WHERE id=?" +
      (context.getStore() ? " FOR UPDATE" : ""),
    id,
  );
export const actor = (id) => one("SELECT * FROM actors WHERE id=?", id);
export const load = async (id) =>
  (
    await one(
      "SELECT count(*) n FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')",
      id,
    )
  ).n;
let tail = Promise.resolve();
export async function atomic(fn) {
  if (!hosted) {
    const work = tail.then(async () => {
      local.db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn();
        local.db.exec("COMMIT");
        return result;
      } catch (e) {
        local.db.exec("ROLLBACK");
        throw e;
      }
    });
    tail = work.catch(() => {});
    return work;
  }
  const client = await acquire(pool);
  try {
    await client.query("BEGIN");
    const result = await context.run(client, fn);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    if (e.code === "23505")
      throw Object.assign(Error("Duplicate record"), { statusCode: 409 });
    throw e;
  } finally {
    client.release();
  }
}
