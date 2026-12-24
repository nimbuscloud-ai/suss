import { FlowProducer, Queue } from "bullmq";

export function redisConnection() {
  return {
    host: "127.0.0.1",
    port: Number(process.env.REDIS_PORT ?? 6379),
    maxRetriesPerRequest: null,
  };
}

export const receiptQueue = new Queue("receipts", {
  connection: redisConnection(),
});

export const digestQueue = new Queue("digests", {
  connection: redisConnection(),
});

export const scanQueue = new Queue("scans", {
  connection: redisConnection(),
});

export const priorityQueue = new Queue("priority-receipts", {
  connection: redisConnection(),
});

export const flowProducer = new FlowProducer({
  connection: redisConnection(),
});
