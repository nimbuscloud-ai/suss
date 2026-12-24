// Runs one controller method for each request, and reports the SQL that
// TypeORM sent and the error the caller got.
import "reflect-metadata";

import http from "node:http";

import { NestFactory } from "@nestjs/core";
import { DataSource } from "typeorm";

import { AppModule } from "./src/app.module.js";
import { BasketsController } from "./src/baskets.controller.js";
import { BookingsController } from "./src/bookings.controller.js";
import { Invoice, Member } from "./src/entities.js";
import { InvoicesController } from "./src/invoices.controller.js";
import { MembersController } from "./src/members.controller.js";
import { OrdersController } from "./src/orders.controller.js";
import { RefundsController } from "./src/refunds.controller.js";
import { statements } from "./src/sqlLog.js";

const CONTROLLERS = [
  BasketsController,
  BookingsController,
  InvoicesController,
  MembersController,
  OrdersController,
  RefundsController,
];

type Method = (...args: unknown[]) => Promise<unknown>;

async function errorFrom(call: () => Promise<unknown>) {
  try {
    await call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.constructor.name : String(error);
  }
}

async function bodyOf(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const source = app.get(DataSource);
  await source.getRepository(Member).insert({ name: "Ada" });
  await source.getRepository(Invoice).insert({ status: "new" });

  const tables = Object.fromEntries(
    source.entityMetadatas.map((entity) => [
      entity.tableName,
      {
        name: entity.tableName,
        columns: entity.columns.map((column) => column.databaseName),
      },
    ]),
  );

  async function run(producer: string, args: unknown[]) {
    const [controllerName, methodName = ""] = producer.split(".");
    const type = CONTROLLERS.find((one) => one.name === controllerName);
    if (type === undefined) {
      throw new Error(`No controller for ${producer}.`);
    }

    const controller = app.get<Record<string, Method>>(type);
    statements.length = 0;
    const error = await errorFrom(() => controller[methodName](...args));
    return { sql: [...statements], sends: [], error };
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/__suss_tables") {
      res.end(JSON.stringify({ tables }));
      return;
    }

    const { producer, args } = JSON.parse(await bodyOf(req));
    res.end(JSON.stringify(await run(producer, args)));
  });
  server.listen(Number(process.env.PORT), "127.0.0.1");
}

void main();
