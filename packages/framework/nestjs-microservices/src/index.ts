/**
 * Reads both sides of a NestJS microservice. A decorated handler becomes
 * a consumer, found by decorator the way the REST pack finds a route, and
 * each `emit` or `send` on a client records a message send. The channel is
 * the first argument on both sides, so the two pair.
 *
 * The broker comes from pack options, because bootstrap wires the
 * transport, and neither the handler's file nor the client's use mentions
 * it. The README lists what the pack does not read.
 */

import { z } from "zod";

import {
  anyOf,
  constructedFrom,
  imported,
  messageSends,
  pack,
  returnedBy,
  typed,
} from "@suss/recognize";

import type { DeclaredBinding, PatternPack } from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";

const MICROSERVICES = "@nestjs/microservices";

/** The NestJS transports that suss has a message bus name for. */
export type NestjsTransport = Extract<
  DeclaredBinding["messageBus"],
  "nats" | "kafka" | "bullmq"
>;

const TRANSPORTS = [
  "nats",
  "kafka",
  "bullmq",
] as const satisfies readonly NestjsTransport[];

/**
 * The CLI checks a `-f nestjs-microservices=config.json` file against this
 * schema. A config file may not set a key that only a dependency stub
 * fills.
 */
export const optionsSchema = z
  .object({
    /**
     * The broker the project connects at bootstrap. The handler's file
     * never mentions it. Defaults to NATS, except that a wildcard in a
     * handler's pattern is then read by every transport's rules.
     */
    transport: z.enum(TRANSPORTS).optional(),
    /**
     * Class decorators that wrap `@Controller()` in a package outside the
     * project, as in the REST pack. A dependency stub fills this.
     */
    classDecorators: z.array(z.string()).optional(),
  })
  .strict();

export type NestjsMicroservicesPackOptions = z.infer<typeof optionsSchema>;

/**
 * What NestJS subscribes to for a handler whose pattern has a wildcard,
 * by transport. RabbitMQ and Redis read one only with `wildcards: true`
 * in the transport's options. TCP, gRPC and Kafka never do, and a Kafka
 * handler can take a regular expression, whose channel stays unread.
 */
const NATS = { separator: ".", matches: { "*": "word", ">": "rest" } } as const;
const MQTT = {
  separator: "/",
  matches: { "+": "word", "#": "anything" },
  sharedPrefix: "$share",
} as const;
const RABBITMQ = {
  separator: ".",
  matches: { "*": "word", "#": "anything" },
} as const;
const REDIS = {
  separator: "",
  matches: { "*": "anything", "?": "word" },
} as const;

type Wildcards = Pick<DeclaredBinding, "wildcards">;

const WILDCARDS: Record<NestjsTransport, Wildcards> = {
  nats: { wildcards: { rules: [NATS] } },
  kafka: {},
  bullmq: {},
};

/** Without the option, the project may use any transport, including those suss has no bus name for. */
const ANY_WILDCARDS: Wildcards = {
  wildcards: { rules: [NATS, MQTT, RABBITMQ, REDIS], transportUnknown: true },
};

/**
 * The clients that `emit` and `send` work on. They all extend
 * `ClientProxy`, and each one is listed because the name written in the
 * code is all there is to go on when the library isn't installed.
 * `ClientKafkaProxy` is a type from version 10 on, and the rest are
 * classes in every version since 7.
 */
const CLIENTS = [
  "ClientProxy",
  "ClientKafka",
  "ClientKafkaProxy",
  "ClientMqtt",
  "ClientNats",
  "ClientRMQ",
  "ClientRedis",
  "ClientTCP",
];

/** Nest usually injects a client, so the type written on it is what says it is one. */
const CLIENT = anyOf(
  typed({ from: [MICROSERVICES], named: CLIENTS }),
  constructedFrom({ from: [MICROSERVICES], named: CLIENTS }),
  returnedBy(
    "create",
    imported({ from: [MICROSERVICES], named: ["ClientProxyFactory"] }),
  ),
);

export function nestjsMicroservicesFramework(
  options: NestjsMicroservicesPackOptions = {},
): PatternPack {
  const messageBus = options.transport ?? "nats";
  const sends = pack(
    "nestjs-microservices",
    [
      messageSends({
        wire: messageBus,
        client: CLIENT,
        messages: { each: "theCall" },
        channel: [{ argument: { at: 0 } }],
        body: { argument: { at: 1 } },
        unsettledName: "nothing",
      })
        .methods({ emit: {}, send: {} })
        .example('client.emit("order.placed", { orderId })'),
    ],
    {
      languages: ["typescript"],
      recognizedAs: "@suss/framework-nestjs-microservices",
      protocol: "message-bus",
    },
  );
  const binding: DeclaredBinding = {
    semantics: "message-bus",
    messageBus,
    channel: { from: "decoratorArgument", position: 0 },
    ...(options.transport === undefined
      ? ANY_WILDCARDS
      : WILDCARDS[options.transport]),
  };
  return {
    ...sends,

    discovery: [
      {
        kind: "consumer",
        match: {
          type: "decoratedRoute",
          importModule: [MICROSERVICES, "@nestjs/common"],
          classDecorators: ["Controller", ...(options.classDecorators ?? [])],
          // These values only label the handler. The boundary comes from
          // the declared binding.
          methodDecoratorRouteMap: {
            EventPattern: "event",
            MessagePattern: "message",
          },
        },
        binding,
        requiresImport: [MICROSERVICES],
      },
    ],

    terminals: [
      // An `@MessagePattern` handler's return value is the reply, and
      // NestJS drops an `@EventPattern` handler's. Both are recorded as
      // returns, and nothing pairs the reply yet.
      {
        kind: "return",
        match: { type: "returnStatement", excludeCallReturns: false },
        extraction: {},
      },
      {
        kind: "throw",
        match: { type: "throwExpression" },
        extraction: {},
      },
    ],

    inputMapping: {
      type: "decoratedParams",
      decoratorRoleMap: {
        Payload: "message",
        Ctx: "context",
      },
    },
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-nestjs-microservices",
  sides: [
    { semantics: "message-bus", role: "provider" },
    { semantics: "message-bus", role: "consumer" },
  ],
  dependencies: [{ ecosystem: "npm", name: "@nestjs/microservices" }],
  reads:
    "NestJS microservices: each `@EventPattern` and `@MessagePattern` handler is a consumer on the channel its decorator states, and each `emit` and `send` on a client is a message send on the channel it's called with.",
};

export default nestjsMicroservicesFramework;
