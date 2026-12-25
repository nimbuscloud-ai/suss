import { createServer, type IncomingMessage } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { Redis } from "ioredis";

import { deliveredJobs, resultsRead } from "./processors.js";
import {
  queueBulkDigests,
  queueFlow,
  queueLabel,
  queueReceipt,
  queueScan,
  queueWrongBucket,
} from "./producers.js";
import {
  digestQueue,
  flowProducer,
  priorityQueue,
  receiptQueue,
  redisConnection,
  scanQueue,
} from "./queues.js";
import { startWorkers } from "./workers.js";

const workers = startWorkers();
await Promise.all(workers.map((worker) => worker.waitUntilReady()));
const activeWorkerChannels = new Set(workers.map((worker) => worker.name));
const redisClient = new Redis(redisConnection());

const JOB_KEY = /^bull:([^:]+):([^:]+)$/;

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function currentJobKeys(): Promise<string[]> {
  const keys = await redisClient.keys("bull:*:*");
  const matched: string[] = [];
  for (const key of keys) {
    if (!JOB_KEY.test(key)) {
      continue;
    }
    const kind = await redisClient.type(key);
    if (kind !== "hash") {
      continue;
    }
    const hasName = await redisClient.hexists(key, "name");
    const hasData = await redisClient.hexists(key, "data");
    if (hasName === 1 && hasData === 1) {
      matched.push(key);
    }
  }
  return matched.sort();
}

async function waitForNewJobKeys(
  before: ReadonlySet<string>,
  minCount: number,
): Promise<string[]> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const added = (await currentJobKeys()).filter((key) => !before.has(key));
    if (added.length >= minCount) {
      return added;
    }
    await sleep(25);
  }
  const added = (await currentJobKeys()).filter((key) => !before.has(key));
  throw new Error(
    `Timed out waiting for ${minCount} enqueued BullMQ job(s) in Redis (got ${added.length}).`,
  );
}

async function waitForCount(expected: number): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (deliveredJobs.length >= expected) {
      return;
    }
    await sleep(25);
  }
  throw new Error(
    `Timed out waiting for ${expected} delivered BullMQ job(s) (got ${deliveredJobs.length}).`,
  );
}

async function readEnqueuedJob(
  producer: string,
  key: string,
): Promise<{
  messageBus: string;
  producer: string;
  channel: string;
  job: string;
  payload: string[];
}> {
  const match = JOB_KEY.exec(key);
  if (match === null) {
    throw new Error(`Unexpected BullMQ job key: ${key}`);
  }
  const channel = match[1] ?? "";
  const [name, rawData] = await redisClient.hmget(key, "name", "data");
  const parsed =
    rawData !== null && rawData !== ""
      ? (JSON.parse(rawData) as Record<string, unknown>)
      : {};
  return {
    messageBus: "bullmq",
    producer,
    channel,
    job: name ?? "",
    payload: Object.keys(parsed).sort(),
  };
}

const PRODUCERS: Record<
  string,
  { run: (args: string[]) => Promise<unknown>; minJobs: number }
> = {
  queueReceipt: {
    run: (args) => queueReceipt(args[0] ?? "", args[1] ?? ""),
    minJobs: 1,
  },
  queueBulkDigests: {
    run: (args) => queueBulkDigests(args[0] ?? ""),
    minJobs: 1,
  },
  queueWrongBucket: {
    run: (args) => queueWrongBucket(args[0] ?? "", args[1] ?? ""),
    minJobs: 1,
  },
  queueScan: {
    run: (args) => queueScan(args[0] ?? ""),
    minJobs: 1,
  },
  queueFlow: {
    run: (args) => queueFlow(args[0] ?? "", args[1] ?? "", args[2] ?? ""),
    minJobs: 2,
  },
  queueLabel: {
    run: (args) => queueLabel(args[0] ?? ""),
    minJobs: 2,
  },
};

const server = createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/__suss_workers") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          workers: workers.map((worker) => ({
            messageBus: "bullmq",
            channel: worker.name,
            handler: "",
            receives: [],
          })),
        }),
      );
      return;
    }

    if (req.method === "POST" && req.url === "/__suss_trigger") {
      const body = (await readBody(req)) as {
        producer: string;
        args: string[];
      };
      const entry = PRODUCERS[body.producer];
      if (entry === undefined) {
        res.statusCode = 404;
        res.end(`Unknown producer: ${body.producer}`);
        return;
      }

      deliveredJobs.length = 0;
      resultsRead.length = 0;
      const beforeKeys = new Set(await currentJobKeys());
      await entry.run(body.args ?? []);
      const addedKeys = await waitForNewJobKeys(beforeKeys, entry.minJobs);
      const sends = await Promise.all(
        addedKeys.map((key) => readEnqueuedJob(body.producer, key)),
      );
      const expectedDeliveries = sends.filter((send) =>
        activeWorkerChannels.has(send.channel),
      ).length;
      if (expectedDeliveries > 0) {
        await waitForCount(expectedDeliveries);
      } else {
        await sleep(150);
      }

      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          sends,
          delivered: deliveredJobs.map(
            ({ messageBus, channel, handler, receives }) => ({
              messageBus,
              channel,
              handler,
              receives,
            }),
          ),
          results: resultsRead,
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end();
  } catch (err) {
    res.statusCode = 500;
    res.end(err instanceof Error ? err.message : String(err));
  }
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
    redisClient.quit(),
  ]);
  process.exit(0);
};
process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());

server.listen(Number(process.env.PORT), "127.0.0.1");
