import path from "node:path";

import { type Job, Worker } from "bullmq";

import { deliveredJobs, processReceipt } from "./processors.js";
import { redisConnection } from "./queues.js";

async function processDigest(job: Job<{ wing: string }>) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    job: job.name,
    receives: Object.keys(job.data).sort(),
  });
  return { wing: job.data.wing };
}

export function startWorkers() {
  const receipts = new Worker("receipts", processReceipt, {
    connection: redisConnection(),
  });

  const digests = new Worker("digests", processDigest, {
    connection: redisConnection(),
  });

  const scans = new Worker(
    "scans",
    path.resolve(import.meta.dirname, "scan-processor.mjs"),
    { connection: redisConnection() },
  );
  scans.on(
    "completed",
    (job, result: { handler?: string; keys?: string[] } | undefined) => {
      deliveredJobs.push({
        messageBus: "bullmq",
        channel: job.queueName,
        handler: result?.handler ?? "",
        job: job.name,
        receives: result?.keys ?? [],
      });
    },
  );

  return [receipts, digests, scans];
}
