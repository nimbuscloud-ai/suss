import { Queue } from "bullmq";

import { redisConnection, SHOP_PREFIX } from "./queues.js";

export async function queueOrder(orderId: string) {
  const queue = new Queue("orders", { connection: redisConnection() });
  try {
    return await queue.add("ship", { orderId });
  } finally {
    await queue.close();
  }
}

export async function queueBilling(orderId: string) {
  const queue = new Queue("billing", {
    connection: redisConnection(),
    prefix: SHOP_PREFIX,
  });
  try {
    return await queue.add("charge", { orderId });
  } finally {
    await queue.close();
  }
}

export async function queuePack(orderId: string) {
  const queue = new Queue("pack", { connection: redisConnection() });
  try {
    return await queue.add("run", { orderId });
  } finally {
    await queue.close();
  }
}

export async function queueInvoice(orderId: string) {
  const queue = new Queue("invoice", { connection: redisConnection() });
  try {
    return await queue.add("run", { orderId });
  } finally {
    await queue.close();
  }
}
