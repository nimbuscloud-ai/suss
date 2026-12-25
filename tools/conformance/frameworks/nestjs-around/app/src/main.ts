// Sends one message for each request over TCP. Reports the error, and
// whether the handler ran.
import "reflect-metadata";

import { createServer } from "node:http";

import { type ArgumentsHost, Catch, type PipeTransform } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  BaseRpcExceptionFilter,
  ClientProxyFactory,
  Transport,
} from "@nestjs/microservices";

import { AppModule } from "./app.module";
import { askForBank, askForRates, askToShowRates } from "./producers";

const SENDER_OF: Record<string, typeof askForRates> = {
  "RatesController.fetchRates": askForRates,
  "RatesController.showRates": askToShowRates,
  "BanksController.findBank": askForBank,
};

const state: { ran: boolean; error: string | null } = {
  ran: false,
  error: null,
};

@Catch()
class NoteError extends BaseRpcExceptionFilter {
  override catch(error: Error, host: ArgumentsHost) {
    state.error = error.constructor.name;
    return super.catch(error as never, host);
  }
}

/** Nest runs a pipe right before the handler, inside every guard and interceptor. */
class NoteRun implements PipeTransform {
  transform(value: unknown) {
    state.ran = true;
    return value;
  }
}

async function main() {
  const options = { host: "127.0.0.1", port: Number(process.env.PORT) + 1 };
  const app = await NestFactory.createMicroservice(AppModule, {
    transport: Transport.TCP,
    options,
    logger: false,
  });
  app.useGlobalFilters(new NoteError());
  app.useGlobalPipes(new NoteRun());
  await app.listen();
  const client = ClientProxyFactory.create({
    transport: Transport.TCP,
    options,
  });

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
    state.ran = false;
    state.error = null;
    const send = SENDER_OF[producer];
    if (send === undefined) {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: `no such unit: ${producer}` }));
      return;
    }

    await send(client, args[0]).catch(() => null);
    const { error, ran } = state;
    response.end(
      JSON.stringify({
        sql: [],
        sends: [],
        error,
        skipped: error === null && !ran,
      }),
    );
  }).listen(Number(process.env.PORT), "127.0.0.1");
}

void main();
