import { builtQueue, fastQueue, packQueue, slowQueue } from "./queues.js";

export async function enqueuePack(orderId: string) {
  return packQueue.add("pack", { orderId });
}

export async function enqueueRoute(orderId: string, urgent: boolean) {
  return (urgent ? fastQueue : slowQueue).add("route", { orderId });
}

export async function enqueueBuilt(orderId: string, vip: boolean) {
  const payload: { orderId: string; priority?: string } = { orderId };
  if (vip) {
    payload.priority = "high";
  }
  return builtQueue.add("record", payload);
}
