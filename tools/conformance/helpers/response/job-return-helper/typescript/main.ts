import { Worker } from "bullmq";

const connection = {
  host: "127.0.0.1",
  port: Number(process.env.REDIS_PORT ?? "6379"),
};

function buildResult(kind: string) {
  return { kind, ok: true };
}

export const ordersWorker = new Worker(
  "process-orders",
  async () => {
    return buildResult("order");
  },
  { connection },
);

export const usersWorker = new Worker(
  "process-users",
  async () => {
    return buildResult("user");
  },
  { connection },
);
