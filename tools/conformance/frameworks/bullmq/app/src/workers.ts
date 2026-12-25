import path from "node:path";

import { type Job, Worker } from "bullmq";

import { deliveredJobs, processReceipt, resultsRead } from "./processors.js";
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

async function weighPass(job: Job<{ passId: string }>) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    job: job.name,
    receives: Object.keys(job.data).sort(),
  });
  return { passId: job.data.passId, grams: 12 };
}

async function printLabel(job: Job<{ passId: string }>) {
  const children = await job.getChildrenValues<{ grams: number }>();
  const [weighed = { grams: 0 }] = Object.values(children);
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    job: job.name,
    receives: Object.keys(job.data).sort(),
  });
  // BullMQ keys each result by the job it came from, `bull:<queue>:<id>`.
  for (const [key, result] of Object.entries(children)) {
    resultsRead.push({
      messageBus: "bullmq",
      channel: job.queueName,
      from: key.split(":")[1] ?? "",
      fields: Object.keys(result).sort(),
    });
  }
  return `${job.data.passId}: ${weighed.grams} g`;
}

export function startWorkers() {
  const receipts = new Worker("receipts", processReceipt, {
    connection: redisConnection(),
  });

  const digests = new Worker("digests", processDigest, {
    connection: redisConnection(),
  });

  const scales = new Worker("scales", weighPass, {
    connection: redisConnection(),
  });

  const labels = new Worker("labels", printLabel, {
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

  return [receipts, digests, scales, labels, scans];
}
