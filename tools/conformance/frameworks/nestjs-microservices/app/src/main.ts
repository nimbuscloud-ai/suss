import "reflect-metadata";

import { createServer, type IncomingMessage } from "node:http";
import {
  connect as connectNet,
  createServer as createNetServer,
} from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { NestFactory } from "@nestjs/core";
import {
  ClientProxyFactory,
  ServerTCP,
  Transport,
} from "@nestjs/microservices";

import { AppModule } from "./app.module";
import { deliveredLog } from "./patterns";
import {
  emitPassIssued,
  emitPriorityPass,
  requestArchiveExhibit,
  requestFindPass,
} from "./producers";

interface CapturedPacket {
  channel: string;
  payload: string[];
}

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === "string") {
    throw new Error("Could not allocate TCP port.");
  }
  return address.port;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function serializePattern(pattern: unknown): string {
  return typeof pattern === "string" ? pattern : JSON.stringify(pattern);
}

function parseNestTcpFrames(
  buffer: string,
  onPacket: (packet: CapturedPacket) => void,
): string {
  let rest = buffer;
  while (true) {
    const hash = rest.indexOf("#");
    if (hash === -1) {
      return rest;
    }
    const len = Number(rest.slice(0, hash));
    if (!Number.isInteger(len) || len < 0) {
      return "";
    }
    const start = hash + 1;
    if (Buffer.byteLength(rest.slice(start), "utf8") < len) {
      return rest;
    }
    const rawBytes = Buffer.from(rest.slice(start), "utf8");
    const jsonText = rawBytes.subarray(0, len).toString("utf8");
    rest = rawBytes.subarray(len).toString("utf8");
    const parsed = JSON.parse(jsonText) as {
      pattern?: unknown;
      data?: unknown;
    };
    if (parsed.pattern !== undefined) {
      const payload =
        parsed.data !== null &&
        typeof parsed.data === "object" &&
        !Array.isArray(parsed.data)
          ? Object.keys(parsed.data as Record<string, unknown>).sort()
          : [];
      onPacket({
        channel: serializePattern(parsed.pattern),
        payload,
      });
    }
  }
}

async function waitUntil(
  check: () => boolean,
  description: string,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function bootstrap() {
  const tcpPort = await freePort();
  const strategy = new ServerTCP({ host: "127.0.0.1", port: tcpPort });
  const app = await NestFactory.createMicroservice(AppModule, {
    strategy,
    logger: ["error", "warn"],
  });
  await app.listen();

  const registeredChannels = new Set(strategy.getHandlers().keys());

  const capturedPackets: CapturedPacket[] = [];
  const tapPort = await freePort();
  const tapServer = createNetServer((clientSocket) => {
    const upstream = connectNet(tcpPort, "127.0.0.1");
    let pending = "";
    clientSocket.on("data", (chunk) => {
      pending = parseNestTcpFrames(pending + chunk.toString("utf8"), (packet) =>
        capturedPackets.push(packet),
      );
      upstream.write(chunk);
    });
    upstream.on("data", (chunk) => clientSocket.write(chunk));
    clientSocket.on("close", () => upstream.end());
    upstream.on("close", () => clientSocket.end());
    clientSocket.on("error", () => upstream.destroy());
    upstream.on("error", () => clientSocket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    tapServer.once("error", reject);
    tapServer.listen(tapPort, "127.0.0.1", resolve);
  });

  const client = ClientProxyFactory.create({
    transport: Transport.TCP,
    options: { host: "127.0.0.1", port: tapPort },
  });
  await client.connect();

  const producers: Record<string, (args: string[]) => Promise<unknown>> = {
    emitPassIssued: (args) =>
      emitPassIssued(client, args[0] ?? "", args[1] ?? ""),
    requestFindPass: (args) => requestFindPass(client, args[0] ?? ""),
    requestArchiveExhibit: (args) =>
      requestArchiveExhibit(client, args[0] ?? ""),
    emitPriorityPass: (args) => emitPriorityPass(client, args[0] ?? ""),
  };

  const httpServer = createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/__suss_workers") {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            broker:
              "nestjs-tcp (pattern and payload delivery only; broker queue names not checked)",
            workers: [...registeredChannels].sort().map((channel) => ({
              messageBus: "nats",
              channel,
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
        const run = producers[body.producer];
        if (run === undefined) {
          res.statusCode = 404;
          res.end(`Unknown producer: ${body.producer}`);
          return;
        }

        capturedPackets.length = 0;
        deliveredLog.length = 0;

        await run(body.args ?? []);
        await waitUntil(
          () => capturedPackets.length >= 1,
          `TCP packet from ${body.producer}`,
        );
        const expectedDeliveries = capturedPackets.filter((packet) =>
          registeredChannels.has(packet.channel),
        ).length;
        if (expectedDeliveries > 0) {
          await waitUntil(
            () => deliveredLog.length >= expectedDeliveries,
            `${expectedDeliveries} handled message(s) for ${body.producer}`,
          );
        } else {
          await sleep(100);
        }

        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            sends: capturedPackets.map((packet) => ({
              messageBus: "nats",
              producer: body.producer,
              channel: packet.channel,
              payload: packet.payload,
            })),
            delivered: [...deliveredLog],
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
    httpServer.close();
    tapServer.close();
    await client.close();
    await app.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());

  httpServer.listen(Number(process.env.PORT), "127.0.0.1");
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
