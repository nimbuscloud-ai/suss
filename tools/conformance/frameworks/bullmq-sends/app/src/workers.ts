import path from "node:path";

import { type Job, Worker } from "bullmq";

import { notifyQueue, redisConnection } from "./queues.js";

export interface DeliveredJob {
  messageBus: string;
  channel: string;
  handler: string;
  receives: string[];
}

export const deliveredJobs: DeliveredJob[] = [];

export async function processPack(job: Job<{ orderId: string }>) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    receives: Object.keys(job.data).sort(),
  });
  await notifyQueue.add("notify", { orderId: job.data.orderId });
  return { orderId: job.data.orderId };
}

export async function processNotify(job: Job<{ orderId: string }>) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    receives: Object.keys(job.data).sort(),
  });
  return { orderId: job.data.orderId };
}

export async function processFast(job: Job<{ orderId: string }>) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    receives: Object.keys(job.data).sort(),
  });
  return { orderId: job.data.orderId };
}

export async function processSlow(job: Job<{ orderId: string }>) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    receives: Object.keys(job.data).sort(),
  });
  return { orderId: job.data.orderId };
}

export async function processBuilt(
  job: Job<{ orderId: string; priority?: string }>,
) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel: job.queueName,
    handler: path.basename(import.meta.filename),
    receives: Object.keys(job.data).sort(),
  });
  return { orderId: job.data.orderId, priority: job.data.priority };
}

export function startWorkers(): Worker[] {
  const connection = redisConnection();
  return [
    new Worker("pack", processPack, { connection }),
    new Worker("notify", processNotify, { connection }),
    new Worker("fast", processFast, { connection }),
    new Worker("slow", processSlow, { connection }),
    new Worker("built", processBuilt, { connection }),
  ];
}
