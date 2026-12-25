import { createServer, type IncomingMessage } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { Redis } from "ioredis";

import {
  queueBilling,
  queueInvoice,
  queueOrder,
  queuePack,
} from "./producers.js";
import { redisConnection, SHOP_PREFIX } from "./queues.js";
import { deliveredJobs, startWorkers } from "./workers.js";

const workers = startWorkers();
await Promise.all(workers.map((worker) => worker.waitUntilReady()));
const redisClient = new Redis(redisConnection());

const JOB_KEY = /^([^:]+):([^:]+):([^:]+)$/;

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function currentJobKeys(): Promise<string[]> {
  const keys = [
    ...(await redisClient.keys("bull:*:*")),
    ...(await redisClient.keys(`${SHOP_PREFIX}:*:*`)),
  ];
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
): Promise<string[]> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const added = (await currentJobKeys()).filter((key) => !before.has(key));
    if (added.length >= 1) {
      return added;
    }
    await sleep(25);
  }
  throw new Error("Timed out waiting for enqueued BullMQ job in Redis.");
}

async function waitForDelivery(): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (deliveredJobs.length >= 1) {
      return;
    }
    await sleep(25);
  }
  throw new Error("Timed out waiting for delivered BullMQ job.");
}

async function readEnqueuedJob(producer: string, key: string) {
  const match = JOB_KEY.exec(key);
  if (match === null) {
    throw new Error(`Unexpected BullMQ job key: ${key}`);
  }
  const prefix = match[1] ?? "bull";
  const queueName = match[2] ?? "";
  const channel = prefix === "bull" ? queueName : `${prefix}:${queueName}`;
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

const PRODUCERS: Record<string, (orderId: string) => Promise<unknown>> = {
  queueOrder,
  queueBilling,
  queuePack,
  queueInvoice,
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  res.setHeader("content-type", "application/json");

  if (req.method === "GET" && url.pathname === "/__suss_workers") {
    res.end(
      JSON.stringify({
        broker: "redis",
        workers: workers.map((worker) => {
          const prefix = worker.opts.prefix ?? "bull";
          const channel =
            prefix === "bull" ? worker.name : `${prefix}:${worker.name}`;
          return {
            messageBus: "bullmq",
            channel,
            handler: "workers.ts",
            receives: ["orderId"],
          };
        }),
      }),
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/__suss_trigger") {
    const body = (await readBody(req)) as {
      producer: string;
      args?: [string];
    };
    const fn = PRODUCERS[body.producer];
    if (fn === undefined) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: `Unknown producer ${body.producer}` }));
      return;
    }
    deliveredJobs.length = 0;
    const before = new Set(await currentJobKeys());
    await fn(body.args?.[0] ?? "ord-1");
    const added = await waitForNewJobKeys(before);
    const sends = await Promise.all(
      added.map((key) => readEnqueuedJob(body.producer, key)),
    );
    await waitForDelivery();
    res.end(
      JSON.stringify({
        broker: "redis",
        sends,
        delivered: [...deliveredJobs],
      }),
    );
    return;
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not found" }));
});

const shutdown = async () => {
  server.close();
  await Promise.all(workers.map((worker) => worker.close()));
  await redisClient.quit();
  process.exit(0);
};

process.once("SIGTERM", () => {
  void shutdown();
});
process.once("SIGINT", () => {
  void shutdown();
});

server.listen(Number(process.env.PORT), "127.0.0.1");
