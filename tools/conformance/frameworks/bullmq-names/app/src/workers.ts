import path from "node:path";

import { type Job, Worker } from "bullmq";

import { redisConnection, SHOP_PREFIX } from "./queues.js";

export interface DeliveredJob {
  messageBus: string;
  channel: string;
  handler: string;
  job: string;
  receives: string[];
}

export const deliveredJobs: DeliveredJob[] = [];

function recordDelivery(channel: string, job: Job<{ orderId: string }>) {
  deliveredJobs.push({
    messageBus: "bullmq",
    channel,
    handler: path.basename(import.meta.filename),
    job: job.name,
    receives: Object.keys(job.data).sort(),
  });
}

async function shipOrder(job: Job<{ orderId: string }>) {
  recordDelivery(job.queueName, job);
  return { shipped: job.data.orderId };
}

async function chargeOrder(job: Job<{ orderId: string }>) {
  recordDelivery(`${SHOP_PREFIX}:${job.queueName}`, job);
  return { charged: job.data.orderId };
}

async function packOrder(job: Job<{ orderId: string }>) {
  recordDelivery(job.queueName, job);
  return { packed: job.data.orderId };
}

async function buildInvoice(job: Job<{ orderId: string }>) {
  recordDelivery(job.queueName, job);
  return { invoiced: job.data.orderId };
}

const TABLE_WORKERS: ReadonlyArray<
  readonly [string, (job: Job<{ orderId: string }>) => Promise<unknown>]
> = [
  ["pack", packOrder],
  ["invoice", buildInvoice],
];

export function startWorkers() {
  const connection = redisConnection();
  const workers: Worker[] = [
    new Worker("orders", shipOrder, { connection }),
    new Worker("billing", chargeOrder, { connection, prefix: SHOP_PREFIX }),
  ];
  for (const [name, run] of TABLE_WORKERS) {
    workers.push(new Worker(name, run, { connection }));
  }
  return workers;
}
