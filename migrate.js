import pg from "pg";
import { readFileSync } from "node:fs";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  await db.query(readFileSync("schema.sql", "utf8"));
  console.log("Schema ready");
} finally {
  await db.end();
}
