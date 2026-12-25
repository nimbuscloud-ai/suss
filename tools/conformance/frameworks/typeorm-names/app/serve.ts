import "reflect-metadata";

import http from "node:http";

import { NestFactory } from "@nestjs/core";
import { getDataSourceToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppModule } from "./src/app.module.js";
import { Basket, Order, OrderLine, Ticket } from "./src/entities.js";
import { NamesController } from "./src/names.controller.js";
import { statements } from "./src/sqlLog.js";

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
  const mainSource = app.get(DataSource);
  const shopSource = app.get<DataSource>(getDataSourceToken("shop"));

  await mainSource.getRepository(Order).insert({ title: "First" });
  const basket = await mainSource.getRepository(Basket).save({ owner: "Ada" });
  await mainSource.getRepository(OrderLine).insert({ sku: "SKU-1", basket });
  await shopSource.getRepository(Ticket).insert({ code: "T-1" });

  const tables = Object.fromEntries(
    [...mainSource.entityMetadatas, ...shopSource.entityMetadatas].map(
      (entity) => [
        entity.tableName,
        {
          name: entity.tableName,
          columns: entity.columns.map((column) => column.databaseName),
        },
      ],
    ),
  );

  async function run(producer: string, args: unknown[]) {
    const [, methodName = ""] = producer.split(".");
    const controller = app.get<Record<string, Method>>(NamesController);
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

    const { producer, args = [] } = JSON.parse(await bodyOf(req));
    res.end(JSON.stringify(await run(producer, args)));
  });
  server.listen(Number(process.env.PORT), "127.0.0.1");
}

void main();
