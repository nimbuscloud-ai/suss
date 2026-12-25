import { Worker } from "bullmq";

const connection = {
  host: "127.0.0.1",
  port: Number(process.env.REDIS_PORT ?? "6379"),
};

export class OrderConflictError extends Error {
  constructor() {
    super("order conflict");
    this.name = "OrderConflictError";
  }
}

export class UserMissingError extends Error {
  constructor() {
    super("user missing");
    this.name = "UserMissingError";
  }
}

function check(ok: boolean, failure: Error): void {
  if (!ok) {
    throw failure;
  }
}

export const ordersWorker = new Worker(
  "process-orders",
  async (job) => {
    check(!job.data.fail, new OrderConflictError());
  },
  { connection },
);

export const usersWorker = new Worker(
  "process-users",
  async (job) => {
    check(!job.data.fail, new UserMissingError());
  },
  { connection },
);
