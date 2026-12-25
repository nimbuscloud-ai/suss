import { Queue } from "bullmq";

export function redisConnection(): { host: string; port: number } {
  const url = new URL(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  return {
    host: url.hostname,
    port: Number(url.port || "6379"),
  };
}

export const packQueue = new Queue("pack", { connection: redisConnection() });
export const notifyQueue = new Queue("notify", {
  connection: redisConnection(),
});
export const fastQueue = new Queue("fast", { connection: redisConnection() });
export const slowQueue = new Queue("slow", { connection: redisConnection() });
export const builtQueue = new Queue("built", { connection: redisConnection() });
