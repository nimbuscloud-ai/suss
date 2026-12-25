import { Worker } from "bullmq";

import { raiseFor } from "./helper.js";

const connection = {
  host: "127.0.0.1",
  port: Number(process.env.REDIS_PORT ?? "6379"),
};

export const ordersWorker = new Worker(
  "process-orders",
  async (job) => {
    if (job.data.fail) {
      raiseFor("order");
    }
  },
  { connection },
);

export const usersWorker = new Worker(
  "process-users",
  async (job) => {
    if (job.data.fail) {
      raiseFor("user");
    }
  },
  { connection },
);
