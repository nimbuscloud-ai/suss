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

function raiseFor(kind: string): never {
  if (kind === "order") {
    throw new OrderConflictError();
  }
  throw new UserMissingError();
}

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
