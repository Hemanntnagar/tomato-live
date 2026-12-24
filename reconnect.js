import { setTimeout as sleep } from "node:timers/promises";

export function transient(e) {
  return (
    [
      "08000",
      "08001",
      "08003",
      "08006",
      "53300",
      "57P01",
      "57P03",
      "ECONNRESET",
      "ETIMEDOUT",
      "EAI_AGAIN",
    ].includes(e.code) ||
    /too many connections? attempts|server_login_retry|connection terminated unexpectedly|timeout exceeded when trying to connect/i.test(
      e.message,
    )
  );
}

// Only repeat connection acquisition. Never replay a submitted mutation.
export async function acquire(pool, wait = sleep) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await pool.connect();
    } catch (error) {
      if (!transient(error) || attempt >= 5) throw error;
      await wait(100 * 2 ** attempt + Math.random() * 100);
    }
  }
}
