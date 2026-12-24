import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readMessageBusMetadata } from "@suss/behavioral-ir";
import { interactionsOf, packUnderTest } from "@suss/pack-harness";
import { createTestProject } from "@suss/test-project";

import { nestjsMicroservicesFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { NestjsMicroservicesPackOptions } from "./index.js";

/** The clients as the library declares them, with the parts these tests call. */
const CLIENT_TYPES = `
  export declare abstract class ClientProxy {
    send<TResult = any, TInput = any>(pattern: any, data: TInput): Promise<TResult>;
    emit<TResult = any, TInput = any>(pattern: any, data: TInput): Promise<TResult>;
  }
  export declare class ClientKafka extends ClientProxy {}
  export declare class ClientNats extends ClientProxy {}
  export declare class ClientTCP extends ClientProxy {
    constructor(options: unknown);
  }
  export interface ClientKafkaProxy extends Omit<ClientProxy, "on"> {
    producer: unknown;
  }
  export declare class ClientProxyFactory {
    static create(options: unknown): ClientProxy;
  }
  export declare function Client(options?: unknown): PropertyDecorator;
`;

const NEST_TYPES: Readonly<Record<string, string>> = {
  "/node_modules/@nestjs/common/package.json": JSON.stringify({
    name: "@nestjs/common",
    types: "index.d.ts",
  }),
  "/node_modules/@nestjs/common/index.d.ts": `
    export declare function Controller(prefix?: string): ClassDecorator;
  `,
  "/node_modules/@nestjs/microservices/package.json": JSON.stringify({
    name: "@nestjs/microservices",
    types: "index.d.ts",
  }),
  "/node_modules/@nestjs/microservices/index.d.ts": `
    export declare function EventPattern(pattern?: string): MethodDecorator;
    export declare function MessagePattern(pattern?: string): MethodDecorator;
    export declare function Payload(field?: string): ParameterDecorator;
    export declare function Ctx(): ParameterDecorator;
    ${CLIENT_TYPES}
  `,
};

async function extract(
  source: string,
  options?: NestjsMicroservicesPackOptions,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  for (const [file, text] of Object.entries(NEST_TYPES)) {
    project.createSourceFile(file, text);
  }
  project.createSourceFile("/app/orders.controller.ts", source);
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [nestjsMicroservicesFramework(options)],
  });
  return await adapter.extractAll();
}

function channelsOf(summaries: BehavioralSummary[]): (string | null)[] {
  return summaries.map((one) => {
    const semantics = one.identity.boundaryBinding?.semantics;
    return semantics?.name === "message-bus" ? semantics.channel : null;
  });
}

const HANDLER = `
  import { Controller } from "@nestjs/common";
  import { EventPattern, Payload } from "@nestjs/microservices";

  @Controller()
  export class OrdersController {
    @EventPattern("order.placed")
    async handleOrderPlaced(@Payload() data: { id: string }) {
      return data.id;
    }
  }
`;

describe("nestjsMicroservicesFramework", () => {
  it("binds a handler to the channel its decorator states", async () => {
    const summaries = await extract(HANDLER);

    expect(summaries).toHaveLength(1);
    const semantics = summaries[0]?.identity.boundaryBinding?.semantics;
    expect(semantics).toMatchObject({
      name: "message-bus",
      messageBus: "nats",
      channel: "order.placed",
    });
    expect(summaries[0]?.kind).toBe("consumer");
  });

  it("says which broker through pack config, since the file never does", async () => {
    const summaries = await extract(HANDLER, { transport: "kafka" });

    const semantics = summaries[0]?.identity.boundaryBinding?.semantics;
    expect(semantics).toMatchObject({
      messageBus: "kafka",
      channel: "order.placed",
    });
  });

  describe("a wildcard in a handler's pattern", () => {
    const wildcardsOf = async (
      pattern: string,
      options?: NestjsMicroservicesPackOptions,
    ) => {
      const [handler] = await extract(
        HANDLER.replace("order.placed", pattern),
        options,
      );
      return handler === undefined
        ? undefined
        : readMessageBusMetadata(handler)?.wildcards;
    };

    it("records the rule of the configured transport", async () => {
      expect(await wildcardsOf("order.*", { transport: "nats" })).toEqual({
        rules: [{ separator: ".", matches: { "*": "word", ">": "rest" } }],
      });
    });

    it.each(["order.*", "order/#", "order.>", "$share/workers/order"])(
      "records every transport's rule for %s when none is configured",
      async (pattern) => {
        const wildcards = await wildcardsOf(pattern);

        expect(wildcards?.transportUnknown).toBe(true);
        expect(wildcards?.rules).toHaveLength(4);
      },
    );

    it("doesn't record a rule for Kafka, or for a pattern without a wildcard", async () => {
      expect(await wildcardsOf("order.*", { transport: "kafka" })).toBe(
        undefined,
      );
      expect(await wildcardsOf("order.pl*", { transport: "nats" })).toBe(
        undefined,
      );
      expect(await wildcardsOf("order.placed")).toBe(undefined);
    });
  });

  it("follows a channel passed as a constant", async () => {
    const summaries = await extract(`
      import { Controller } from "@nestjs/common";
      import { MessagePattern } from "@nestjs/microservices";

      const GET_ORDER = "get.order";

      @Controller()
      export class OrdersController {
        @MessagePattern(GET_ORDER)
        async getOrder() {
          return {};
        }
      }
    `);

    expect(channelsOf(summaries)).toEqual(["get.order"]);
  });

  it("leaves the channel unnamed when the pattern is not a string", async () => {
    // An object-form pattern is a structured key v0 does not read. The
    // handler is still a consumer on the wire; it pairs the way a null
    // channel always has, rather than as a channel spelled wrong.
    const summaries = await extract(`
      import { Controller } from "@nestjs/common";
      import { MessagePattern } from "@nestjs/microservices";

      @Controller()
      export class OrdersController {
        @MessagePattern({ cmd: "sum" })
        async sum() {
          return 0;
        }
      }
    `);

    expect(channelsOf(summaries)).toEqual([null]);
  });

  it("finds nothing in a file without the microservice decorators", async () => {
    const summaries = await extract(`
      import { Controller } from "@nestjs/common";

      @Controller("orders")
      export class OrdersController {
        async list() {
          return [];
        }
      }
    `);

    expect(summaries).toEqual([]);
  });

  it("records one consumer per decorated method", async () => {
    const summaries = await extract(`
      import { Controller } from "@nestjs/common";
      import { EventPattern, MessagePattern } from "@nestjs/microservices";

      @Controller()
      export class OrdersController {
        @EventPattern("order.placed")
        async placed() {}

        @MessagePattern("get.order")
        async get() { return {}; }
      }
    `);

    expect(channelsOf(summaries).sort()).toEqual(["get.order", "order.placed"]);
  });
});

/** Each message a source sends, with its bus, its channel and its body. */
function sendsIn(
  source: string,
  options?: NestjsMicroservicesPackOptions,
  library: Record<string, string> = { "@nestjs/microservices": CLIENT_TYPES },
) {
  const { effectsIn } = packUnderTest(nestjsMicroservicesFramework(options), {
    library,
  });
  return interactionsOf(effectsIn(source), "message-send").map((sent) => {
    const { messageBus, channel } = sent.binding.semantics as {
      messageBus?: string;
      channel?: string | null;
    };
    return { messageBus, channel, body: sent.interaction.body };
  });
}

/** A class with a client on a field, and one method that sends with it. */
const sendingWith = (imports: string, field: string, call: string) => `
  import { ${imports} } from "@nestjs/microservices";
  export class Orders {
    ${field}
    place(orderId: string) {
      ${call}
    }
  }
`;

const PLACED = {
  messageBus: "nats",
  channel: "order.placed",
  body: { kind: "object", fields: { orderId: expect.anything() } },
};

describe("a message a client sends", () => {
  it.each(["emit", "send"])(
    "is recorded on the channel %s is called with",
    (method) => {
      const source = sendingWith(
        "ClientProxy",
        "constructor(private readonly client: ClientProxy) {}",
        `this.client.${method}("order.placed", { orderId });`,
      );

      expect(sendsIn(source)).toEqual([PLACED]);
    },
  );

  it.each([
    [
      "a Kafka client Nest injects",
      "ClientKafka",
      "constructor(private readonly client: ClientKafka) {}",
    ],
    [
      "the Kafka client's own type",
      "ClientKafkaProxy",
      "constructor(private readonly client: ClientKafkaProxy) {}",
    ],
    [
      "a client on a decorated property",
      "Client, ClientNats",
      "@Client({}) client: ClientNats;",
    ],
    [
      "a client the factory builds",
      "ClientProxyFactory",
      "private client = ClientProxyFactory.create({});",
    ],
    [
      "a client the class builds",
      "ClientTCP",
      "private client = new ClientTCP({});",
    ],
  ])("is recorded for %s", (_which, imports, field) => {
    const source = sendingWith(
      imports,
      field,
      'this.client.emit("order.placed", { orderId });',
    );

    expect(sendsIn(source)).toEqual([PLACED]);
  });

  it("is recorded from the written type when the library isn't installed", () => {
    const source = sendingWith(
      "ClientProxy",
      "constructor(private readonly client: ClientProxy) {}",
      'this.client.emit("order.placed", { orderId });',
    );

    expect(sendsIn(source, undefined, {})).toEqual([PLACED]);
  });

  it("goes on the broker the pack's options give", () => {
    const source = sendingWith(
      "ClientKafka",
      "constructor(private readonly client: ClientKafka) {}",
      'this.client.emit("order.placed", { orderId });',
    );

    expect(sendsIn(source, { transport: "kafka" })).toEqual([
      { ...PLACED, messageBus: "kafka" },
    ]);
  });

  it.each([
    ["has no channel for an object pattern", '{ cmd: "find" }', null],
    [
      "says which field a topic only known at run time is in",
      "this.topic",
      "{topic}",
    ],
    [
      "says which parameter a wrapper takes its topic from",
      "orderId",
      "{orderId}",
    ],
  ])("%s", (_which, pattern, channel) => {
    const source = sendingWith(
      "ClientProxy",
      "constructor(private readonly client: ClientProxy, private topic: string) {}",
      `this.client.send(${pattern}, { orderId });`,
    );

    expect(sendsIn(source)).toEqual([{ ...PLACED, channel }]);
  });

  it("isn't recorded for an emit on something else in the same file", () => {
    const source = `
      import { EventEmitter } from "node:events";
      ${sendingWith(
        "ClientProxy",
        "private readonly events = new EventEmitter();",
        'this.events.emit("order.placed", { orderId });',
      )}
    `;

    expect(sendsIn(source)).toEqual([]);
  });

  it("is on the same channel as the handler that takes it", async () => {
    const summaries = await extract(`
      import { Controller } from "@nestjs/common";
      import { ClientProxy, MessagePattern, Payload } from "@nestjs/microservices";

      @Controller()
      export class OrdersController {
        constructor(private readonly client: ClientProxy) {}

        @MessagePattern("orders.find")
        find(@Payload() id: string) {
          this.client.send("orders.find", id);
          return id;
        }
      }
    `);
    const sent = interactionsOf(
      summaries.flatMap((one) => one.transitions.flatMap((t) => t.effects)),
      "message-send",
    );

    expect(channelsOf(summaries)).toEqual(["orders.find"]);
    expect(sent.map((one) => one.binding.semantics)).toMatchObject([
      { messageBus: "nats", channel: "orders.find" },
    ]);
  });
});
