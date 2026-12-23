import path from "node:path";

import { type Job, Worker } from "bullmq";

import { deliveredJobs, processReceipt } from "./processors.js";
import { redisConnection } from "./queues.js";

export function startWorkers() {
  const receipts = new Worker("receipts", processReceipt, {
    connection: redisConnection(),
  });

  const digests = new Worker(
    "digests",
    async (job: Job<{ wing: string }>) => {
      deliveredJobs.push({
        channel: "digests",
        job: job.name,
        receives: Object.keys(job.data).sort(),
      });
      return { wing: job.data.wing };
    },
    { connection: redisConnection() },
  );

  const scans = new Worker(
    "scans",
    path.resolve(import.meta.dirname, "scan-processor.mjs"),
    { connection: redisConnection() },
  );
  scans.on("completed", (job, result: { keys?: string[] } | undefined) => {
    deliveredJobs.push({
      channel: "scans",
      job: job.name,
      receives: result?.keys ?? [],
    });
  });

  return [receipts, digests, scans];
}
