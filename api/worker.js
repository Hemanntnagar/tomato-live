import { QueueClient, send } from "@vercel/queue";
import { one } from "../database.js";
const queue = new QueueClient();
export default queue.handleNodeCallback(async ({ id }) => {
  const { delay } = await one("SELECT dispatch_job(?) delay", id);
  if (delay > 0) await send("tomato-dispatch", { id }, { delaySeconds: delay });
});
