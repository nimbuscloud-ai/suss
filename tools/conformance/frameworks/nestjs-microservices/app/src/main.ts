import "reflect-metadata";

import { createServer, type IncomingMessage } from "node:http";
import { createServer as createNetServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { NestFactory } from "@nestjs/core";
import { ClientProxyFactory, Transport } from "@nestjs/microservices";

import { AppModule } from "./app.module";
import { deliveredLog, FIND_PASS_PATTERN } from "./patterns";
import {
  emitPassIssued,
  emitPriorityPass,
  requestArchiveExhibit,
  requestFindPass,
} from "./producers";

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

async function bootstrap() {
  const tcpPort = await freePort();
  const app = await NestFactory.createMicroservice(AppModule, {
    transport: Transport.TCP,
    options: { host: "127.0.0.1", port: tcpPort },
    logger: ["error", "warn"],
  });
  await app.listen();

  const client = ClientProxyFactory.create({
    transport: Transport.TCP,
    options: { host: "127.0.0.1", port: tcpPort },
  });
  await client.connect();

  const httpServer = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/__suss_workers") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          broker:
            "nestjs-tcp (pattern and payload delivery only; broker queue names not checked)",
          workers: [
            { channel: "pass.issued", receives: ["passId", "visitor"] },
            { channel: FIND_PASS_PATTERN, receives: ["passId"] },
            {
              channel: JSON.stringify({ cmd: "archive_exhibit" }),
              receives: ["exhibitId"],
            },
          ],
        }),
      );
      return;
    }

    if (req.method === "POST" && req.url === "/__suss_trigger") {
      const body = (await readBody(req)) as {
        producer: string;
        args: string[];
      };
      deliveredLog.length = 0;
      const sends: Array<{
        producer: string;
        channel: string;
        payload: string[];
      }> = [];

      if (body.producer === "emitPassIssued") {
        await emitPassIssued(client, body.args[0] ?? "", body.args[1] ?? "");
        sends.push({
          producer: "emitPassIssued",
          channel: "pass.issued",
          payload: ["passId", "visitor"],
        });
      } else if (body.producer === "requestFindPass") {
        await requestFindPass(client, body.args[0] ?? "");
        sends.push({
          producer: "requestFindPass",
          channel: FIND_PASS_PATTERN,
          payload: ["passId"],
        });
      } else if (body.producer === "requestArchiveExhibit") {
        await requestArchiveExhibit(client, body.args[0] ?? "");
        sends.push({
          producer: "requestArchiveExhibit",
          channel: JSON.stringify({ cmd: "archive_exhibit" }),
          payload: ["exhibitId"],
        });
      } else if (body.producer === "emitPriorityPass") {
        await emitPriorityPass(client, body.args[0] ?? "");
        sends.push({
          producer: "emitPriorityPass",
          channel: "pass.priority",
          payload: ["passId"],
        });
      }

      await sleep(100);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          sends,
          delivered: [...deliveredLog],
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  const shutdown = async () => {
    httpServer.close();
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
