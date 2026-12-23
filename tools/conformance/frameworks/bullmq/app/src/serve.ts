import { createServer, type IncomingMessage } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { deliveredJobs } from "./processors.js";
import {
  queueBulkDigests,
  queueFlow,
  queueReceipt,
  queueScan,
  queueWrongBucket,
} from "./producers.js";
import {
  digestQueue,
  flowProducer,
  priorityQueue,
  receiptQueue,
  scanQueue,
} from "./queues.js";
import { startWorkers } from "./workers.js";

const workers = startWorkers();
await Promise.all(workers.map((worker) => worker.waitUntilReady()));

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function waitForCount(expected: number): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (deliveredJobs.length >= expected) {
      return;
    }
    await sleep(25);
  }
}

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/__suss_workers") {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        workers: [
          { channel: "receipts", receives: ["passId", "visitor"] },
          { channel: "digests", receives: ["wing"] },
          { channel: "scans", receives: ["exhibitId"] },
        ],
      }),
    );
    return;
  }

  if (req.method === "POST" && req.url === "/__suss_trigger") {
    const body = (await readBody(req)) as { producer: string; args: string[] };
    deliveredJobs.length = 0;

    let sends: Array<{
      producer: string;
      channel: string;
      job: string;
      payload: string[];
    }> = [];
    if (body.producer === "queueReceipt") {
      await queueReceipt(body.args[0] ?? "", body.args[1] ?? "");
      await waitForCount(1);
      sends = [
        {
          producer: "queueReceipt",
          channel: "receipts",
          job: "issue",
          payload: ["passId", "visitor"],
        },
      ];
    } else if (body.producer === "queueBulkDigests") {
      await queueBulkDigests(body.args[0] ?? "");
      await waitForCount(1);
      sends = [
        {
          producer: "queueBulkDigests",
          channel: "digests",
          job: "daily",
          payload: ["wing"],
        },
      ];
    } else if (body.producer === "queueWrongBucket") {
      await queueWrongBucket(body.args[0] ?? "", body.args[1] ?? "");
      await sleep(200);
      const waiting = await priorityQueue.getWaiting();
      sends = waiting.map((job) => ({
        producer: "queueWrongBucket",
        channel: "priority-receipts",
        job: job.name,
        payload: Object.keys(job.data as Record<string, unknown>).sort(),
      }));
    } else if (body.producer === "queueScan") {
      await queueScan(body.args[0] ?? "");
      await waitForCount(1);
      sends = [
        {
          producer: "queueScan",
          channel: "scans",
          job: "scan",
          payload: ["exhibitId"],
        },
      ];
    } else if (body.producer === "queueFlow") {
      await queueFlow(
        body.args[0] ?? "",
        body.args[1] ?? "",
        body.args[2] ?? "",
      );
      await waitForCount(2);
      sends = deliveredJobs.map((one) => ({
        producer: "queueFlow",
        channel: one.channel,
        job: one.job,
        payload: one.receives,
      }));
    }

    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        sends,
        delivered: deliveredJobs.map(({ channel, receives }) => ({
          channel,
          receives,
        })),
      }),
    );
    return;
  }

  res.statusCode = 404;
  res.end();
});

const shutdown = async () => {
  server.close();
  await Promise.all([
    ...workers.map((worker) => worker.close()),
    receiptQueue.close(),
    digestQueue.close(),
    scanQueue.close(),
    priorityQueue.close(),
    flowProducer.close(),
  ]);
  process.exit(0);
};
process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());

server.listen(Number(process.env.PORT), "127.0.0.1");
