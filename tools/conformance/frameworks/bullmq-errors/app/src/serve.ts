// Queues one job for each request and waits until BullMQ is done with it.
// Reports how often it ran, the last error, and the other jobs it queued.
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { fetchQueue, lateQueue, remindQueue, sendQueue } from "./queues.js";
import {
  fetchWorker,
  lateWorker,
  remindWorker,
  sendWorker,
} from "./workers.js";

import type { Job, Queue, Worker } from "bullmq";

const UNITS: Record<string, { queue: Queue; worker: Worker }> = {
  "Worker fetch-rates": { queue: fetchQueue, worker: fetchWorker },
  "Worker send-rates": { queue: sendQueue, worker: sendWorker },
  "Worker remind-rates": { queue: remindQueue, worker: remindWorker },
  "Worker late-rates": { queue: lateQueue, worker: lateWorker },
};

const queued: Array<{ channel: string; job: string; payload: string[] }> = [];
for (const { queue } of Object.values(UNITS)) {
  queue.on("waiting", (job: Job) => {
    queued.push({
      channel: queue.name,
      job: job.name,
      payload: Object.keys(job.data).sort(),
    });
  });
}

/** The error the job ended with, or null when it returned. */
function done(worker: Worker): Promise<Error | null> {
  return new Promise((resolve) => {
    const failed = (job: Job | undefined, error: Error) => {
      if (job?.finishedOn !== undefined) {
        settle(error);
      }
    };
    const completed = () => settle(null);
    const settle = (error: Error | null) => {
      worker.off("failed", failed);
      worker.off("completed", completed);
      resolve(error);
    };
    worker.on("failed", failed);
    worker.on("completed", completed);
  });
}

async function run(producer: string, data: unknown) {
  const unit = UNITS[producer];
  if (unit === undefined) {
    throw new Error(`no such unit: ${producer}`);
  }

  let runs = 0;
  const count = () => {
    runs += 1;
  };
  unit.worker.on("active", count);
  const end = done(unit.worker);
  queued.length = 0;
  await unit.queue.add("run", data);
  const error = await end;
  // The app's own "failed" listener may still be queueing a job.
  await sleep(200);
  unit.worker.off("active", count);

  const sends = queued
    .filter((send) => send.channel !== unit.queue.name)
    .map((send) => ({ messageBus: "bullmq", producer, ...send }));
  return error === null
    ? { sql: [], sends, error: null }
    : {
        sql: [],
        sends,
        error: error.constructor.name,
        failure: { runs, outcome: "fails" },
      };
}

await Promise.all(
  Object.values(UNITS).map(({ worker }) => worker.waitUntilReady()),
);

createServer(async (request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.method === "GET") {
    response.end(JSON.stringify({ tables: {} }));
    return;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  const { producer, args } = JSON.parse(Buffer.concat(chunks).toString());
  response.end(JSON.stringify(await run(producer, args[0])));
}).listen(Number(process.env.PORT), "127.0.0.1");
