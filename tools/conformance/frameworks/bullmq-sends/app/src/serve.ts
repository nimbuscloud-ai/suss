import { createServer, type IncomingMessage } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { Redis } from "ioredis";

import { enqueueBuilt, enqueuePack, enqueueRoute } from "./producers.js";
import {
  builtQueue,
  fastQueue,
  notifyQueue,
  packQueue,
  redisConnection,
  slowQueue,
} from "./queues.js";
import { deliveredJobs, processPack, startWorkers } from "./workers.js";

const workers = startWorkers();
await Promise.all(workers.map((worker) => worker.waitUntilReady()));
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
  {
    run: (args: string[]) => Promise<unknown>;
    expectedDeliveries: number;
    followUp?: { channel: string; producer: string };
  }
> = {
  enqueuePack: {
    run: (args) => enqueuePack(args[0] ?? ""),
    expectedDeliveries: 2,
    followUp: { channel: "notify", producer: "worker pack" },
  },
  "worker pack": {
    run: (args) =>
      processPack({
        queueName: "pack",
        data: { orderId: args[0] ?? "" },
      } as never),
    expectedDeliveries: 2,
  },
  enqueueRoute: {
    run: (args) => enqueueRoute(args[0] ?? "", Boolean(args[1])),
    expectedDeliveries: 1,
  },
  enqueueBuilt: {
    run: (args) => enqueueBuilt(args[0] ?? "", Boolean(args[1])),
    expectedDeliveries: 1,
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
      const beforeKeys = new Set(await currentJobKeys());
      await entry.run(body.args ?? []);
      await waitForCount(entry.expectedDeliveries);
      const addedKeys = (await currentJobKeys()).filter(
        (key) => !beforeKeys.has(key),
      );
      const sends = await Promise.all(
        addedKeys.map((key) => {
          const match = JOB_KEY.exec(key);
          const channel = match?.[1] ?? "";
          const producer =
            entry.followUp !== undefined && channel === entry.followUp.channel
              ? entry.followUp.producer
              : body.producer;
          return readEnqueuedJob(producer, key);
        }),
      );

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
    packQueue.close(),
    notifyQueue.close(),
    fastQueue.close(),
    slowQueue.close(),
    builtQueue.close(),
    redisClient.quit(),
  ]);
  process.exit(0);
};
process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());

server.listen(Number(process.env.PORT), "127.0.0.1");
