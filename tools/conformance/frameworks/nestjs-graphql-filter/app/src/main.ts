import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { GraphQLSchemaHost } from "@nestjs/graphql";

import { AppModule } from "./app.module";

import type { Response } from "express";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: false });
  // Every field of Query has a resolver in this app.
  app
    .getHttpAdapter()
    .get("/__suss_resolvers", (_request: unknown, response: Response) => {
      const query = app.get(GraphQLSchemaHost).schema.getQueryType();
      const fields = Object.keys(query?.getFields() ?? {});
      response.json({ resolvers: fields.map((field) => `Query.${field}`) });
    });
  await app.listen(Number(process.env.PORT), "127.0.0.1");
}

bootstrap();
