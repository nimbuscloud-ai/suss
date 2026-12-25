import { UnrecoverableError, Worker } from "bullmq";

import { connection, lateQueue } from "./queues.js";

export class Busy extends Error {}

export class TooLate extends Error {}

// Busy is tried three times. BullMQ never tries an UnrecoverableError again.
export const fetchWorker = new Worker(
  "fetch-rates",
  async (job) => {
    if (job.data.bank === "busy") {
      throw new Busy();
    }

    if (job.data.bank === "broken") {
      throw new UnrecoverableError("broken");
    }
  },
  { connection },
);

export const sendWorker = new Worker(
  "send-rates",
  async (job) => {
    if (job.data.bank === "busy") {
      throw new Busy();
    }
  },
  { connection },
);

// BullMQ runs this after every try, and the job still fails.
sendWorker.on("failed", async (job) => {
  if (job !== undefined && job.attemptsMade === job.opts.attempts) {
    await lateQueue.add("late", { bank: job.data.bank });
  }
});

export const remindWorker = new Worker(
  "remind-rates",
  async (job) => {
    if (job.data.days === null) {
      return;
    }

    if (job.data.days > 5) {
      throw new TooLate();
    }

    await lateQueue.add("late", { bank: job.data.bank });
  },
  { connection },
);

export const lateWorker = new Worker("late-rates", async () => undefined, {
  connection,
});
