/**
 * NestJS services that send and receive messages, read from source and
 * then checked. A finding that one side is missing has high confidence
 * only when the run read both sides of the bus.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { checkAll } from "@suss/checker";
import { createDecoratorFixtureProject } from "@suss/test-project";

import { resolveFramework } from "./extract.js";

let scratch: string;

beforeAll(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "suss-nestjs-messages-"));
});

afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

const IMPORTS = `
  import { Controller, Get } from "@nestjs/common";
  import { ClientProxy, MessagePattern } from "@nestjs/microservices";
`;

/** A route that sends one message on this channel. */
const route = (channel: string) => `
  ${IMPORTS}
  @Controller("orders")
  export class WebController {
    constructor(private readonly client: ClientProxy) {}

    @Get()
    one() { return this.client.send("${channel}", { id: "1" }); }
  }
`;

/** A handler for `orders.find`. */
const HANDLER = `
  ${IMPORTS}
  @Controller()
  export class OrdersController {
    @MessagePattern("orders.find")
    find(id: string) { return id; }
  }
`;

/** A job that only the scheduler calls, with the one send in the project. */
const NIGHTLY = `
  ${IMPORTS}
  declare const Cron: (when: string) => MethodDecorator;
  export class Nightly {
    constructor(private readonly client: ClientProxy) {}

    @Cron("0 0 * * *")
    run() { return this.client.send("orders.find", { id: "1" }); }
  }
`;

/** Two routes that send through one wrapper, the first to `orders.find` and the second to `second`. */
const wrapped = (second: string) => `
  ${IMPORTS}
  export class Bus {
    constructor(private readonly client: ClientProxy) {}
    publish(topic: string, data: unknown) { return this.client.send(topic, data); }
  }

  declare const topicFor: (kind: string) => string;

  @Controller("orders")
  export class WebController {
    constructor(private readonly bus: Bus) {}

    @Get()
    one() { return this.bus.publish("orders.find", { id: "1" }); }

    @Get("other")
    other() { return this.bus.publish(${second}, { id: "1" }); }
  }
`;

/** A handler for a channel that nothing here sends to. */
const ARCHIVE = `
  ${IMPORTS}
  @Controller()
  export class ArchiveController {
    @MessagePattern("orders.archive")
    archive(id: string) { return id; }
  }
`;

/** What `check` says about a project with these files: each finding's kind, unit, confidence and reasons. */
async function checked(name: string, files: Record<string, string>) {
  const root = path.join(scratch, name);
  fs.mkdirSync(root, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, file), text);
  }
  const summaries = await createTypeScriptAdapter({
    project: createDecoratorFixtureProject(root, "**/*.ts"),
    projectRoot: root,
    frameworks: await Promise.all(
      ["nestjs-rest", "nestjs-microservices"].map((pack) =>
        resolveFramework(pack, undefined, root),
      ),
    ),
    cacheDir: null,
  }).extractAll();

  return checkAll(summaries).findings.map(({ kind, provider, confidence }) => [
    kind,
    provider.summary.split("::").at(-1),
    confidence?.level,
    ...(confidence?.reasons ?? []),
  ]);
}

describe("messages between NestJS services", () => {
  it("doesn't report a message whose handler is in the project", async () => {
    expect(
      await checked("both", {
        "web.controller.ts": route("orders.find"),
        "orders.controller.ts": HANDLER,
      }),
    ).toEqual([]);
  });

  it("reports both sides of a misspelled channel at high confidence", async () => {
    expect(
      await checked("misspelled", {
        "web.controller.ts": route("orders.fnd"),
        "orders.controller.ts": HANDLER,
      }),
    ).toEqual([
      ["messageBusProducerOrphan", "WebController.one", "high"],
      ["messageBusConsumerOrphan", "OrdersController.find", "high"],
    ]);
  });

  it.each([
    ["orders.*", "orders.find"],
    ["orders/#", "orders/1/find"],
  ])(
    "doesn't report a message that a handler on %s may take",
    async (handled, sent) => {
      expect(
        await checked(`wildcard-${handled.length}`, {
          "web.controller.ts": route(sent),
          "orders.controller.ts": HANDLER.replace("orders.find", handled),
        }),
      ).toEqual([]);
    },
  );

  it("reports a message that the handler's wildcard doesn't match", async () => {
    expect(
      await checked("wildcard-missed", {
        "web.controller.ts": route("order.find"),
        "orders.controller.ts": HANDLER.replace("orders.find", "orders.*"),
      }),
    ).toEqual([
      ["messageBusProducerOrphan", "WebController.one", "high"],
      ["messageBusConsumerOrphan", "OrdersController.find", "high"],
    ]);
  });

  it("has low confidence in a service that only sends", async () => {
    expect(
      await checked("gateway", { "web.controller.ts": route("orders.find") }),
    ).toEqual([
      [
        "messageBusProducerOrphan",
        "WebController.one",
        "low",
        "this run didn't read anything that receives on nats, so it may have missed the consumer",
      ],
    ]);
  });

  it("has low confidence in a service that only receives", async () => {
    expect(
      await checked("handlers", { "orders.controller.ts": HANDLER }),
    ).toEqual([
      [
        "messageBusConsumerOrphan",
        "OrdersController.find",
        "low",
        "this run didn't read any code that sends on nats, so it may have missed the sender",
      ],
    ]);
  });

  it("pairs a wrapper with each channel its callers pass, and doesn't doubt the others", async () => {
    expect(
      await checked("wrapper", {
        "web.controller.ts": wrapped('"orders.fnd"'),
        "orders.controller.ts": HANDLER,
        "archive.controller.ts": ARCHIVE,
      }),
    ).toEqual([
      ["messageBusProducerOrphan", "publish", "high"],
      ["messageBusConsumerOrphan", "ArchiveController.archive", "high"],
    ]);
  });

  it("matches a handler's wildcard with the channels a wrapper's callers pass", async () => {
    expect(
      await checked("wrapper-wildcard", {
        "web.controller.ts": wrapped('"order.archive"'),
        "orders.controller.ts": HANDLER.replace("orders.find", "orders.*"),
      }),
    ).toEqual([["messageBusProducerOrphan", "publish", "high"]]);
  });

  it("has low confidence when one caller of a wrapper works its channel out", async () => {
    expect(
      await checked("computed", {
        "web.controller.ts": wrapped('topicFor("other")'),
        "orders.controller.ts": HANDLER,
        "archive.controller.ts": ARCHIVE,
      }),
    ).toEqual([
      [
        "messageBusProducerOrphan",
        "publish",
        "low",
        'suss couldn\'t tell which channel "{topic}" is, so it may be one this run declares',
      ],
      [
        "messageBusConsumerOrphan",
        "ArchiveController.archive",
        "low",
        'publish sends to "{topic}", and suss couldn\'t tell which channel that is, so it may be this one',
      ],
    ]);
  });

  it("has low confidence when the only send is in a job suss doesn't read", async () => {
    expect(
      await checked("nightly", {
        "nightly.ts": NIGHTLY,
        "orders.controller.ts": HANDLER,
      }),
    ).toEqual([
      [
        "messageBusConsumerOrphan",
        "OrdersController.find",
        "low",
        "this run didn't read any code that sends on nats, so it may have missed the sender",
      ],
    ]);
  });
});
