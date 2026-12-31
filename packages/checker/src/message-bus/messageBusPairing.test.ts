import { describe, expect, it } from "vitest";

import { checkAll } from "../index.js";
import { checkMessageBus } from "./messageBusPairing.js";

import type {
  BehavioralSummary,
  Effect,
  MessageBusTechnology,
  TypeShape,
} from "@suss/behavioral-ir";
import type { RecordedArgument } from "../calls/passedArguments.js";
import type { ComparedPair } from "../pairing/comparedPair.js";
import type { EventPattern } from "./eventPatternMatch.js";

function emptyTransition(id: string, effects: Effect[] = []) {
  return {
    id,
    conditions: [],
    output: { type: "void" } as const,
    effects,
    location: { start: 0, end: 0 },
    isDefault: true,
  };
}

function consumerSummary(opts: {
  name: string;
  /** Null is a handler whose channel suss couldn't read. */
  channel: string | null;
  codeScopePath: string;
  /** The template's `Handler` module, joined under the code scope. */
  entry?: string;
  queue?: string;
  messageBus?: MessageBusTechnology;
}): BehavioralSummary {
  return {
    kind: "consumer",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: {
        transport: opts.messageBus ?? "aws_sqs",
        semantics: {
          name: "message-bus",
          messageBus: opts.messageBus ?? "aws_sqs",
          channel: opts.channel,
        },
        recognition: "@suss/contract-cloudformation",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: {
      codeScope: {
        kind: "codeUri",
        path: opts.codeScopePath,
        ...(opts.entry !== undefined ? { entry: opts.entry } : {}),
      },
      ...(opts.queue !== undefined
        ? { messageBus: { queue: opts.queue } }
        : {}),
    },
  };
}

function producerSummary(opts: {
  name: string;
  filePath: string;
  /** Null is a send whose queue the code only works out at runtime. */
  channel: string | null;
  bodyFields?: string[] | null;
  /** A body written out in full, for a send whose fields nest. */
  bodyShape?: unknown;
  messageBus?: MessageBusTechnology;
}): BehavioralSummary {
  const body =
    opts.bodyShape !== undefined
      ? opts.bodyShape
      : opts.bodyFields === null
        ? undefined
        : opts.bodyFields !== undefined
          ? {
              kind: "object" as const,
              fields: Object.fromEntries(
                opts.bodyFields.map((f) => [
                  f,
                  { kind: "identifier" as const, name: f },
                ]),
              ),
            }
          : undefined;
  const sendEffect: Effect = {
    type: "interaction",
    binding: {
      transport: "aws_sqs",
      semantics: {
        name: "message-bus",
        messageBus: opts.messageBus ?? "aws_sqs",
        channel: opts.channel,
      },
      recognition: "@suss/framework-aws-sqs",
    },
    interaction: {
      class: "message-send",
      ...(body !== undefined ? { body } : {}),
    },
  };
  return {
    kind: "handler",
    location: {
      file: opts.filePath,
      range: { start: 0, end: 0 },
      exportName: "handler",
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: null,
    },
    inputs: [],
    transitions: [emptyTransition("t-0", [sendEffect])],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function consumerCodeSummary(opts: {
  name: string;
  filePath: string;
  bodyFields: string[];
}): BehavioralSummary {
  const receiveEffect: Effect = {
    type: "interaction",
    binding: {
      transport: "aws_sqs",
      semantics: {
        name: "message-bus",
        messageBus: "aws_sqs",
        channel: null,
      },
      recognition: "@suss/framework-aws-sqs",
    },
    interaction: {
      class: "message-receive",
      body: {
        kind: "object",
        fields: Object.fromEntries(
          opts.bodyFields.map((f) => [f, { kind: "identifier", name: f }]),
        ),
      },
    },
  };
  return {
    kind: "handler",
    location: {
      file: opts.filePath,
      range: { start: 0, end: 0 },
      exportName: "handler",
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: null,
    },
    inputs: [],
    transitions: [emptyTransition("t-0", [receiveEffect])],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function queueProvider(channel: string): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: channel,
      exportPath: null,
      boundaryBinding: {
        transport: "aws_sqs",
        semantics: {
          name: "message-bus",
          messageBus: "aws_sqs",
          channel,
        },
        recognition: "@suss/contract-cloudformation",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
  };
}

describe("body-shape pairing", () => {
  it("emits boundaryFieldUnknown (aspect: receive) when consumer reads a field producer doesn't send", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id", "total"],
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/order-consumer/",
      }),
      consumerCodeSummary({
        name: "handler",
        filePath: "src/order-consumer/index.ts",
        bodyFields: ["id", "totalAmount"],
      }),
    ];
    const findings = checkMessageBus(summaries);
    const bodyMismatches = findings.filter(
      (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "receive",
    );
    expect(bodyMismatches).toHaveLength(1);
    expect(bodyMismatches[0]?.description).toContain("totalAmount");
    expect(bodyMismatches[0]?.severity).toBe("warning");
  });

  it("emits NO body-shape finding when producer and consumer field sets agree", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id", "total"],
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/order-consumer/",
      }),
      consumerCodeSummary({
        name: "handler",
        filePath: "src/order-consumer/index.ts",
        bodyFields: ["id", "total"],
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "receive",
      ),
    ).toEqual([]);
  });

  it("skips body-shape pairing when producer's body is opaque (no extractable fields)", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: null, // opaque: `JSON.stringify(event.order)` style
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/order-consumer/",
      }),
      consumerCodeSummary({
        name: "handler",
        filePath: "src/order-consumer/index.ts",
        bodyFields: ["whatever"],
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "receive",
      ),
    ).toEqual([]);
  });

  it("skips body-shape pairing when consumer summary has no codeScope", () => {
    const consumer = consumerSummary({
      name: "OrderConsumer",
      channel: "OrdersQueue",
      codeScopePath: "src/order-consumer/",
    });
    consumer.metadata = {}; // no codeScope
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id", "total"],
      }),
      consumer,
      consumerCodeSummary({
        name: "handler",
        filePath: "src/order-consumer/index.ts",
        bodyFields: ["nonexistent"],
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "receive",
      ),
    ).toEqual([]);
  });

  it("emits NO body-shape finding when consumer code scope contains no message-receive effects", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id", "total"],
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/empty-consumer/",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "receive",
      ),
    ).toEqual([]);
  });
});

/**
 * The consumer whose framework parsed the message for it, so the
 * handler's own parameter is what the producer wrote and `inputReads`
 * is the list of fields it wants.
 */
describe("what a handler reads off its parameter", () => {
  const nested = (fields: Record<string, string>): unknown => ({
    kind: "object",
    fields: {
      subject: { kind: "string", value: "billing.invoicePaid" },
      data: {
        kind: "object",
        fields: Object.fromEntries(
          Object.entries(fields).map(([name, from]) => [
            name,
            { kind: "identifier", name: from },
          ]),
        ),
      },
    },
  });

  const setup = (opts: {
    producerSends: Record<string, string>;
    reads: Array<{ input: string; path: string[] }>;
  }): BehavioralSummary[] => [
    queueProvider("PaidQueue"),
    producerSummary({
      name: "PaidProducer",
      filePath: "src/paid-producer/index.ts",
      channel: "PaidQueue",
      bodyShape: nested(opts.producerSends),
    }),
    consumerSummary({
      name: "PaidWorker.FromPaid",
      channel: "PaidQueue",
      codeScopePath: "src/paid-worker/",
    }),
    handlerReadingItsParameter({
      name: "PaidWorker.handler",
      filePath: "src/paid-worker/index.ts",
      reads: opts.reads,
    }),
  ];

  const receiveFindings = (summaries: BehavioralSummary[]) =>
    checkMessageBus(summaries).filter(
      (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "receive",
    );

  it("reports a nested field the producer renamed", () => {
    const findings = receiveFindings(
      setup({
        producerSends: { id: "invoiceId" },
        reads: [{ input: "message", path: ["data", "invoiceId"] }],
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.description).toContain('reads "data.invoiceId"');
    expect(findings[0]?.description).toContain("PaidQueue");
    expect(findings[0]?.severity).toBe("warning");
  });

  it("reports nothing when the producer sends the field", () => {
    expect(
      receiveFindings(
        setup({
          producerSends: { invoiceId: "invoiceId" },
          reads: [{ input: "message", path: ["data", "invoiceId"] }],
        }),
      ),
    ).toEqual([]);
  });

  it("reports nothing when the handler passes the message on whole", () => {
    expect(
      receiveFindings(
        setup({
          producerSends: { id: "invoiceId" },
          reads: [{ input: "message", path: [] }],
        }),
      ),
    ).toEqual([]);
  });

  it("reports nothing when the handler is reading the platform's envelope", () => {
    expect(
      receiveFindings(
        setup({
          producerSends: { id: "invoiceId" },
          reads: [{ input: "message", path: ["Records"] }],
        }),
      ),
    ).toEqual([]);
  });

  it("reports a top-level field the producer renamed when a wrapper parsed the message", () => {
    const findings = receiveFindings([
      queueProvider("PaidQueue"),
      producerSummary({
        name: "PaidProducer",
        filePath: "src/paid-producer/index.ts",
        channel: "PaidQueue",
        bodyShape: {
          kind: "object",
          fields: {
            subject: { kind: "string", value: "billing.invoicePaid" },
            id: { kind: "identifier", name: "invoiceId" },
          },
        },
      }),
      consumerSummary({
        name: "PaidWorker.FromPaid",
        channel: "PaidQueue",
        codeScopePath: "src/paid-worker/",
      }),
      handlerReadingItsParameter({
        name: "PaidWorker.handler",
        filePath: "src/paid-worker/index.ts",
        reads: [{ input: "message", path: ["invoiceId"] }],
      }),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.description).toContain('reads "invoiceId"');
  });

  it("reports a top-level rename on EventBridge when the parsed detail has an id of its own", () => {
    const channel = "OrderEventBus#InvoicePaid";
    const findings = receiveFindings([
      eventBridgeProvider(channel),
      producerSummary({
        name: "InvoiceProducer",
        filePath: "src/invoice-producer/index.ts",
        channel,
        messageBus: "eventbridge",
        bodyShape: {
          kind: "object",
          fields: { id: { kind: "identifier", name: "invoiceId" } },
        },
      }),
      consumerSummary({
        name: "InvoiceWorker#InvoicePaid",
        channel,
        codeScopePath: "src/invoice-worker/",
        messageBus: "eventbridge",
      }),
      handlerReadingItsParameter({
        name: "InvoiceWorker.handler",
        filePath: "src/invoice-worker/index.ts",
        messageBus: "eventbridge",
        reads: [
          { input: "message", path: ["id"] },
          { input: "message", path: ["invoiceId"] },
        ],
      }),
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      expect.stringContaining('reads "invoiceId"'),
    ]);
  });

  it("reports nothing when the handler reads both the envelope and a field the producer never sends", () => {
    expect(
      receiveFindings(
        setup({
          producerSends: { id: "invoiceId" },
          reads: [
            { input: "message", path: ["Records", "body"] },
            { input: "message", path: ["invoiceId"] },
          ],
        }),
      ),
    ).toEqual([]);
  });

  it("leaves a helper deployed beside the handler alone", () => {
    const summaries = setup({
      producerSends: { id: "invoiceId" },
      reads: [{ input: "message", path: ["data", "invoiceId"] }],
    });
    const handler = summaries[3] as BehavioralSummary;
    handler.identity.boundaryBinding = null;
    expect(receiveFindings(summaries)).toEqual([]);
  });

  it("prefers the destructured message over the handler's parameter", () => {
    const summaries = setup({
      producerSends: { id: "invoiceId" },
      reads: [{ input: "message", path: ["data", "invoiceId"] }],
    });
    const handler = summaries[3] as BehavioralSummary;
    handler.transitions = [
      emptyTransition("t-0", [
        {
          type: "interaction",
          binding: {
            transport: "aws_sqs",
            semantics: {
              name: "message-bus",
              messageBus: "aws_sqs",
              channel: null,
            },
            recognition: "@suss/framework-aws-sqs",
          },
          interaction: {
            class: "message-receive",
            body: {
              kind: "object",
              fields: { subject: { kind: "identifier", name: "subject" } },
            },
          },
        },
      ]),
    ];
    expect(receiveFindings(summaries)).toEqual([]);
  });

  it("skips optional fields and satisfies requiredAnyOf when message-receive carries reads", () => {
    const withReads = (
      sentFields: Record<string, unknown>,
      reads: TypeShape,
      bodyFields: string[],
    ): BehavioralSummary[] => [
      queueProvider("PaidQueue"),
      producerSummary({
        name: "PaidProducer",
        filePath: "src/paid-producer/index.ts",
        channel: "PaidQueue",
        bodyShape: { kind: "object", fields: sentFields },
      }),
      consumerSummary({
        name: "PaidWorker.FromPaid",
        channel: "PaidQueue",
        codeScopePath: "src/paid-worker/",
      }),
      {
        ...handlerReadingItsParameter({
          name: "PaidWorker.handler",
          filePath: "src/paid-worker/index.ts",
          reads: [],
        }),
        transitions: [
          emptyTransition("t-0", [
            {
              type: "interaction",
              binding: {
                transport: "aws_sqs",
                semantics: {
                  name: "message-bus",
                  messageBus: "aws_sqs",
                  channel: null,
                },
                recognition: "@suss/framework-aws-sqs",
              },
              interaction: {
                class: "message-receive",
                body: {
                  kind: "object",
                  fields: Object.fromEntries(
                    bodyFields.map((name) => [
                      name,
                      { kind: "identifier", name },
                    ]),
                  ),
                },
                reads,
              },
            },
          ]),
        ],
      },
    ];

    const optional: TypeShape = {
      type: "union",
      variants: [{ type: "unknown" }, { type: "undefined" }],
    };

    expect(
      receiveFindings(
        withReads(
          { orderId: { kind: "string", value: "1" } },
          {
            type: "record",
            properties: {
              orderId: { type: "unknown" },
              note: optional,
            },
          },
          ["orderId", "note"],
        ),
      ),
    ).toEqual([]);

    const anyOfReads: TypeShape = {
      type: "record",
      properties: {
        orderId: { type: "unknown" },
        note: optional,
        title: optional,
      },
      requiredAnyOf: [{ keys: ["note", "title"] }],
    };

    expect(
      receiveFindings(
        withReads(
          {
            orderId: { kind: "string", value: "1" },
            title: { kind: "string", value: "hi" },
          },
          anyOfReads,
          ["orderId", "note", "title"],
        ),
      ),
    ).toEqual([]);

    const neitherFindings = receiveFindings(
      withReads({ orderId: { kind: "string", value: "1" } }, anyOfReads, [
        "orderId",
        "note",
        "title",
      ]),
    );
    expect(neitherFindings.map((finding) => finding.description)).toEqual([
      expect.stringContaining(
        'reads "note" or "title" off a message on aws_sqs channel "PaidQueue" but this run has no producer that sends any of them.',
      ),
    ]);
    expect(neitherFindings[0]?.consumer.field).toBeUndefined();
    expect(neitherFindings[0]?.consumer.transitionId).toBe("t-0");
  });
});

function handlerReadingItsParameter(opts: {
  name: string;
  filePath: string;
  reads: Array<{ input: string; path: string[] }>;
  messageBus?: "aws_sqs" | "eventbridge";
}): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: opts.filePath,
      range: { start: 0, end: 0 },
      exportName: "handler",
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: {
        transport: opts.messageBus ?? "aws_sqs",
        semantics: {
          name: "message-bus",
          messageBus: opts.messageBus ?? "aws_sqs",
          channel: "billing.invoicePaid",
        },
        recognition: "aws-lambda",
      },
    },
    inputs: [
      {
        type: "parameter",
        name: "message",
        position: 0,
        role: "event",
        shape: null,
      },
    ],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    inputReads: opts.reads,
  };
}

function eventBridgeProducer(opts: {
  name: string;
  filePath: string;
  channel: string;
  /** The literal `Source` the entry states. */
  source?: string;
  bodyFields?: string[];
}): BehavioralSummary {
  const sendEffect: Effect = {
    type: "interaction",
    binding: {
      transport: "eventbridge",
      semantics: {
        name: "message-bus",
        messageBus: "eventbridge",
        channel: opts.channel,
      },
      recognition: "@suss/framework-aws-eventbridge",
    },
    interaction: {
      class: "message-send",
      ...(opts.source !== undefined ? { routingKey: opts.source } : {}),
      ...(opts.bodyFields !== undefined
        ? {
            body: {
              kind: "object",
              fields: Object.fromEntries(
                opts.bodyFields.map((f) => [
                  f,
                  { kind: "identifier", name: f },
                ]),
              ),
            },
          }
        : {}),
    },
  };
  return {
    kind: "handler",
    location: {
      file: opts.filePath,
      range: { start: 0, end: 0 },
      exportName: "handler",
    },
    identity: { name: opts.name, exportPath: null, boundaryBinding: null },
    inputs: [],
    transitions: [emptyTransition("t-0", [sendEffect])],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function eventBridgeProvider(
  channel: string,
  eventPattern?: EventPattern,
): BehavioralSummary {
  return {
    ...(eventPattern !== undefined
      ? { metadata: { messageBus: { eventPattern } } }
      : {}),
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: channel,
      exportPath: null,
      boundaryBinding: {
        transport: "eventbridge",
        semantics: {
          name: "message-bus",
          messageBus: "eventbridge",
          channel,
        },
        recognition: "cloudformation",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
  };
}

function eventBridgeConsumer(opts: {
  name: string;
  channel: string;
  patternResolution: "exact" | "pattern" | "schedule" | "unresolvable";
  rule?: string;
  eventBus?: string;
  unresolvableReason?: string;
  enabled?: boolean;
  eventPattern?: EventPattern;
  wiring?: "ruleTarget";
}): BehavioralSummary {
  return {
    kind: "consumer",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: {
        transport: "eventbridge",
        semantics: {
          name: "message-bus",
          messageBus: "eventbridge",
          channel: opts.channel,
        },
        recognition: "cloudformation",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      messageBus: {
        patternResolution: opts.patternResolution,
        ...(opts.rule !== undefined ? { rule: opts.rule } : {}),
        ...(opts.eventBus !== undefined ? { eventBus: opts.eventBus } : {}),
        ...(opts.unresolvableReason !== undefined
          ? { unresolvableReason: opts.unresolvableReason }
          : {}),
        ...(opts.enabled !== undefined ? { enabled: opts.enabled } : {}),
        ...(opts.eventPattern !== undefined
          ? { eventPattern: opts.eventPattern }
          : {}),
        ...(opts.wiring !== undefined ? { wiring: opts.wiring } : {}),
      },
    },
  };
}

/** A delivery the template declares, such as a redrive, sending to a queue. */
function deliveryWire(name: string, toQueue: string): BehavioralSummary {
  const sendEffect: Effect = {
    type: "interaction",
    binding: {
      transport: "aws_sqs",
      semantics: {
        name: "message-bus",
        messageBus: "aws_sqs",
        channel: toQueue,
      },
      recognition: "cloudformation",
    },
    interaction: { class: "message-send" },
  };
  return {
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 4, end: 4 },
      exportName: null,
    },
    identity: { name, exportPath: null, boundaryBinding: null },
    inputs: [],
    transitions: [emptyTransition(`${name}:delivers`, [sendEffect])],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: { messageBus: { wiring: "redrive" } },
  };
}

function runtimeConfigProvider(opts: {
  instanceName: string;
  codeScopePath: string;
  envVarTargets: Record<string, { kind: "ref"; logicalId: string }>;
}): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: opts.instanceName,
      exportPath: null,
      boundaryBinding: {
        transport: "runtime-config",
        semantics: {
          name: "runtime-config",
          deploymentTarget: "lambda",
          instanceName: opts.instanceName,
        },
        recognition: "cloudformation",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      codeScope: { kind: "codeUri", path: opts.codeScopePath },
      runtimeContract: {
        envVars: Object.keys(opts.envVarTargets),
        envVarTargets: opts.envVarTargets,
      },
    },
  };
}

describe("eventbridge pairing", () => {
  it("chain-collapses an env-derived bus so the producer pairs against the rule provider", () => {
    const summaries = [
      eventBridgeProvider("OrderEventBus#OrderPlaced"),
      eventBridgeConsumer({
        name: "OrderConsumer#OrderPlaced",
        channel: "OrderEventBus#OrderPlaced",
        patternResolution: "exact",
      }),
      eventBridgeProducer({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "ORDER_EVENT_BUS_NAME#OrderPlaced",
      }),
      runtimeConfigProvider({
        instanceName: "OrderProducer",
        codeScopePath: "src/order-producer/",
        envVarTargets: {
          ORDER_EVENT_BUS_NAME: { kind: "ref", logicalId: "OrderEventBus" },
        },
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toEqual([]);
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toEqual([]);
  });

  it("resolves a bus spelled as a kept reference the same as a bare env name", () => {
    // A recognizer that keeps the reference spells the bus
    // `{ORDER_EVENT_BUS_NAME}`, and an older one spells it bare. Both
    // resolve against the same Environment block, so migrating a pack
    // does not orphan its producers.
    const summaries = [
      eventBridgeProvider("OrderEventBus#OrderPlaced"),
      eventBridgeConsumer({
        name: "OrderConsumer#OrderPlaced",
        channel: "OrderEventBus#OrderPlaced",
        patternResolution: "exact",
      }),
      eventBridgeProducer({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "{ORDER_EVENT_BUS_NAME}#OrderPlaced",
      }),
      runtimeConfigProvider({
        instanceName: "OrderProducer",
        codeScopePath: "src/order-producer/",
        envVarTargets: {
          ORDER_EVENT_BUS_NAME: { kind: "ref", logicalId: "OrderEventBus" },
        },
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toEqual([]);
  });

  it("splits an EventBridge channel on the first hash, keeping a detail-type that carries a hash of its own", () => {
    const summaries = [
      eventBridgeProvider("OrderEventBus#Order#Placed"),
      eventBridgeConsumer({
        name: "OrderConsumer#Order#Placed",
        channel: "OrderEventBus#Order#Placed",
        patternResolution: "exact",
      }),
      eventBridgeProducer({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "ORDER_EVENT_BUS_NAME#Order#Placed",
      }),
      runtimeConfigProvider({
        instanceName: "OrderProducer",
        codeScopePath: "src/order-producer/",
        envVarTargets: {
          ORDER_EVENT_BUS_NAME: { kind: "ref", logicalId: "OrderEventBus" },
        },
      }),
    ];

    const findings = checkMessageBus(summaries);

    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toEqual([]);
  });

  it("leaves a hash inside an SQS queue name alone, since only EventBridge splits a channel", () => {
    const summaries = [
      consumerSummary({
        name: "OrdersQueue",
        channel: "Orders#Queue",
        codeScopePath: "src/order-producer/",
      }),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "ORDERS#QUEUE_URL",
      }),
      runtimeConfigProvider({
        instanceName: "OrderProducer",
        codeScopePath: "src/order-producer/",
        envVarTargets: {
          "ORDERS#QUEUE_URL": { kind: "ref", logicalId: "Orders#Queue" },
        },
      }),
    ];

    const findings = checkMessageBus(summaries);

    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toEqual([]);
  });

  it("flags an orphan producer when no runtime-config provider resolves the env var naming the bus", () => {
    const summaries = [
      eventBridgeProvider("OrderEventBus#OrderPlaced"),
      eventBridgeProducer({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "ORDER_EVENT_BUS_NAME#OrderPlaced",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const orphan = findings.find((f) => f.kind === "messageBusProducerOrphan");
    expect(orphan).toBeDefined();
    expect(orphan?.description).toContain("ORDER_EVENT_BUS_NAME");
  });

  it("doubts only the rule whose detail-type the send has, when the bus is a variable nothing sets", () => {
    const rule = (detailType: string) =>
      eventBridgeConsumer({
        name: `Consumer#${detailType}`,
        channel: `OrderEventBus#${detailType}`,
        patternResolution: "exact",
      });
    const findings = checkMessageBus([
      rule("OrderPlaced"),
      rule("OrderShipped"),
      eventBridgeProducer({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "{ORDER_EVENT_BUS_NAME}#OrderPlaced",
      }),
    ]);

    expect(
      findings.map((f) => [f.kind, f.consumer.summary, f.confidence?.level]),
    ).toEqual([
      [
        "messageBusProducerOrphan",
        expect.stringContaining("OrderProducer"),
        "low",
      ],
      [
        "messageBusConsumerOrphan",
        expect.stringContaining("OrderPlaced"),
        "low",
      ],
      [
        "messageBusConsumerOrphan",
        expect.stringContaining("OrderShipped"),
        undefined,
      ],
    ]);
  });

  it("flags a consumer orphan for a routed detailType no producer sends", () => {
    const summaries = [
      eventBridgeProvider("OrderEventBus#OrderShipped"),
      eventBridgeConsumer({
        name: "OrderConsumer#OrderShipped",
        channel: "OrderEventBus#OrderShipped",
        patternResolution: "exact",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const orphan = findings.find((f) => f.kind === "messageBusConsumerOrphan");
    expect(orphan).toBeDefined();
    expect(orphan?.boundary.semantics.name).toBe("message-bus");
    if (orphan?.boundary.semantics.name === "message-bus") {
      expect(orphan.boundary.semantics.channel).toBe(
        "OrderEventBus#OrderShipped",
      );
    }
  });

  it("surfaces an unresolvable rule as unsupportedSemantics (info) and reports no consumer orphan for it", () => {
    const summaries = [
      eventBridgeConsumer({
        name: "AuditConsumer.OnAnyOrderChange",
        channel: "OrderEventBus#<unresolved>",
        patternResolution: "unresolvable",
        rule: "AuditConsumer.OnAnyOrderChange",
        eventBus: "OrderEventBus",
        unresolvableReason: "detail-type contains a content filter",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const unresolvable = findings.find(
      (f) => f.kind === "unsupportedSemantics",
    );
    expect(unresolvable).toBeDefined();
    expect(unresolvable?.severity).toBe("info");
    expect(unresolvable?.description).toContain(
      "AuditConsumer.OnAnyOrderChange",
    );
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toEqual([]);
  });

  it("does not flag a scheduled consumer as an orphan", () => {
    const summaries = [
      eventBridgeConsumer({
        name: "DigestFunction.DailyDigest",
        channel: "schedule:DigestFunction.DailyDigest",
        patternResolution: "schedule",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toEqual([]);
    expect(findings.filter((f) => f.kind === "unsupportedSemantics")).toEqual(
      [],
    );
  });
});

describe("disabled subscriptions", () => {
  it("reports a disabled rule as disabled (info), not as a waiting consumer orphan", () => {
    const summaries = [
      eventBridgeProvider("OrderEventBus#OrderCancelled"),
      eventBridgeConsumer({
        name: "IdleConsumer#OrderCancelled",
        channel: "OrderEventBus#OrderCancelled",
        patternResolution: "exact",
        rule: "IdleRule",
        enabled: false,
      }),
    ];
    const findings = checkMessageBus(summaries);
    const disabled = findings.find(
      (f) => f.kind === "messageBusConsumerDisabled",
    );
    expect(disabled).toBeDefined();
    expect(disabled?.severity).toBe("info");
    expect(disabled?.description).toContain("IdleRule");
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toEqual([]);
  });

  it("orphans a producer whose only subscriber is disabled, and says the subscription is off", () => {
    const summaries = [
      eventBridgeProvider("OrderEventBus#OrderCancelled"),
      eventBridgeConsumer({
        name: "IdleConsumer#OrderCancelled",
        channel: "OrderEventBus#OrderCancelled",
        patternResolution: "exact",
        rule: "IdleRule",
        enabled: false,
      }),
      eventBridgeProducer({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrderEventBus#OrderCancelled",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const orphan = findings.find((f) => f.kind === "messageBusProducerOrphan");
    expect(orphan).toBeDefined();
    expect(orphan?.description).toContain("deployed disabled");
  });

  it("does not report a channel routed only by a disabled rule as unused", () => {
    const summaries = [
      eventBridgeProvider("OrderEventBus#OrderCancelled"),
      eventBridgeConsumer({
        name: "IdleConsumer#OrderCancelled",
        channel: "OrderEventBus#OrderCancelled",
        patternResolution: "exact",
        rule: "IdleRule",
        enabled: false,
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(findings.filter((f) => f.kind === "messageBusUnused")).toEqual([]);
  });

  it("keeps pairing a channel that an enabled rule routes beside a disabled one", () => {
    const summaries = [
      eventBridgeProvider("OrderEventBus#OrderPlaced"),
      eventBridgeConsumer({
        name: "IdleConsumer#OrderPlaced",
        channel: "OrderEventBus#OrderPlaced",
        patternResolution: "exact",
        rule: "IdleRule",
        enabled: false,
      }),
      eventBridgeConsumer({
        name: "OrderConsumer#OrderPlaced",
        channel: "OrderEventBus#OrderPlaced",
        patternResolution: "exact",
        rule: "OrderEventsRule",
      }),
      eventBridgeProducer({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrderEventBus#OrderPlaced",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toEqual([]);
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerDisabled"),
    ).toHaveLength(1);
  });
});

function snsConsumer(opts: {
  name: string;
  channel: string;
  patternResolution: "exact" | "unresolvable";
  subscription?: string;
  unresolvableReason?: string;
}): BehavioralSummary {
  return {
    kind: "consumer",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: {
        transport: "sns",
        semantics: {
          name: "message-bus",
          messageBus: "aws.sns",
          channel: opts.channel,
        },
        recognition: "cloudformation",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      messageBus: {
        patternResolution: opts.patternResolution,
        ...(opts.subscription !== undefined
          ? { subscription: opts.subscription }
          : {}),
        ...(opts.unresolvableReason !== undefined
          ? { unresolvableReason: opts.unresolvableReason }
          : {}),
      },
    },
  };
}

describe("deliveries the template declares", () => {
  it("does not report a dead-letter queue unused when a queue redrives into it", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      queueProvider("OrdersDlq"),
      deliveryWire("OrdersQueue.RedrivePolicy", "OrdersDlq"),
      producerSummary({
        name: "placeOrder",
        filePath: "src/place/index.ts",
        channel: "OrdersQueue",
      }),
      consumerSummary({
        name: "Worker.FromOrders",
        channel: "OrdersQueue",
        codeScopePath: "src/worker/",
      }),
    ]);
    expect(findings.map((f) => f.kind)).toEqual([]);
  });

  it("does not orphan a consumer whose only producer is a redrive", () => {
    const compared: ComparedPair[] = [];
    const findings = checkMessageBus(
      [
        queueProvider("OrdersDlq"),
        deliveryWire("OrdersQueue.RedrivePolicy", "OrdersDlq"),
        consumerSummary({
          name: "DlqReplayer.FromDlq",
          channel: "OrdersDlq",
          codeScopePath: "src/replayer/",
        }),
      ],
      undefined,
      compared,
    );
    expect(findings).toEqual([]);
    expect(compared.map((p) => p.consumer)).toContain(
      "template.yaml::OrdersQueue.RedrivePolicy",
    );
  });

  it("does not orphan a queue consumer whose subject a rule routes, when the rule delivers into the queue", () => {
    const findings = checkMessageBus([
      deliveryWire("Rule.ToQueue#OrderPlaced", "OrdersQueue"),
      queueProvider("OrdersQueue"),
      consumerSummary({
        name: "Worker.FromOrders",
        channel: "OrderBus#OrderPlaced",
        codeScopePath: "src/worker/",
        queue: "OrdersQueue",
      }),
    ]);
    expect(findings).toEqual([]);
  });

  it("counts a rule's queue target as a receiver, so the rule's channel is not unused", () => {
    const findings = checkMessageBus([
      eventBridgeProvider("OrderBus#OrderPlaced", {
        detailTypes: ["OrderPlaced"],
      }),
      eventBridgeConsumer({
        name: "Rule.ToQueue#OrderPlaced",
        channel: "OrderBus#OrderPlaced",
        patternResolution: "exact",
        eventPattern: { detailTypes: ["OrderPlaced"] },
        wiring: "ruleTarget",
      }),
    ]);
    expect(findings).toEqual([]);
  });

  it("does not report a delivery nothing in the run reads as an orphan producer", () => {
    expect(checkMessageBus([deliveryWire("Pipe", "ElsewhereQueue")])).toEqual(
      [],
    );
  });

  it("still reports a dead-letter queue nothing redrives into as unused", () => {
    const findings = checkMessageBus([queueProvider("OrdersDlq")]);
    expect(findings.map((f) => f.kind)).toEqual(["messageBusUnused"]);
  });
});

describe("rules matched by their pattern", () => {
  const orderPlaced = (opts: { source?: string; name?: string } = {}) =>
    eventBridgeProducer({
      name: opts.name ?? "placeOrder",
      filePath: "src/place/index.ts",
      channel: "OrderBus#OrderPlaced",
      ...(opts.source !== undefined ? { source: opts.source } : {}),
    });

  const rule = (eventPattern: EventPattern, channel = "OrderBus#OrderPlaced") =>
    eventBridgeConsumer({
      name: "Consumer#OrderPlaced",
      channel,
      patternResolution:
        eventPattern.detailTypes === undefined ? "pattern" : "exact",
      rule: "OrdersRule",
      eventBus: "OrderBus",
      eventPattern,
    });

  it("pairs a send whose source the pattern lists", () => {
    const compared: ComparedPair[] = [];
    const findings = checkMessageBus(
      [
        orderPlaced({ source: "orders" }),
        rule({ detailTypes: ["OrderPlaced"], sources: ["orders"] }),
      ],
      undefined,
      compared,
    );
    expect(findings).toEqual([]);
    expect(compared).toHaveLength(1);
  });

  it("orphans both sides when the send states a source the pattern does not list", () => {
    const findings = checkMessageBus([
      orderPlaced({ source: "billing" }),
      rule({ detailTypes: ["OrderPlaced"], sources: ["orders"] }),
    ]);
    expect(findings.map((f) => f.kind).sort()).toEqual([
      "messageBusConsumerOrphan",
      "messageBusProducerOrphan",
    ]);
  });

  it("keeps orphans away but records no pair when the send's source is unknown", () => {
    const compared: ComparedPair[] = [];
    const findings = checkMessageBus(
      [
        orderPlaced(),
        rule({ detailTypes: ["OrderPlaced"], sources: ["orders"] }),
      ],
      undefined,
      compared,
    );
    expect(findings).toEqual([]);
    expect(compared).toEqual([]);
  });

  it("keeps orphans away but records no pair when the rule also filters on detail", () => {
    const compared: ComparedPair[] = [];
    const findings = checkMessageBus(
      [
        orderPlaced({ source: "orders" }),
        rule({
          detailTypes: ["OrderPlaced"],
          sources: ["orders"],
          filtersOtherFields: true,
        }),
      ],
      undefined,
      compared,
    );
    expect(findings).toEqual([]);
    expect(compared).toEqual([]);
  });

  it("matches a rule that lists only a source by that source", () => {
    const compared: ComparedPair[] = [];
    const findings = checkMessageBus(
      [
        orderPlaced({ source: "orders" }),
        rule({ sources: ["orders"] }, "OrderBus#<pattern>"),
      ],
      undefined,
      compared,
    );
    expect(findings).toEqual([]);
    expect(compared.map((p) => p.key)).toEqual(["bus:eventbridge OrderPlaced"]);
  });

  it("does not report a rule that lists no detail-type as an orphan", () => {
    const findings = checkMessageBus([
      rule({ sources: ["orders"] }, "OrderBus#<pattern>"),
    ]);
    expect(findings).toEqual([]);
  });

  it("does not orphan a rule AWS services send to", () => {
    const findings = checkMessageBus([
      eventBridgeProvider("default#Object Created", {
        detailTypes: ["Object Created"],
        sources: ["aws.s3"],
        emittedByAws: true,
      }),
      eventBridgeConsumer({
        name: "Indexer#Object Created",
        channel: "default#Object Created",
        patternResolution: "exact",
        eventPattern: {
          detailTypes: ["Object Created"],
          sources: ["aws.s3"],
          emittedByAws: true,
        },
      }),
    ]);
    expect(findings).toEqual([]);
  });

  it("reports a pattern it cannot settle as info and counts every send on the bus as a possible match", () => {
    const findings = checkMessageBus([
      orderPlaced({ source: "orders" }),
      rule({ detailTypes: ["OrderPlaced"], unsettled: ["source"] }),
    ]);
    expect(findings.map((f) => [f.kind, f.severity])).toEqual([
      ["unsupportedSemantics", "info"],
    ]);
    expect(findings[0]?.description).toContain("filters source");
  });

  it("compares a rule's handler only with sends that match it for certain", () => {
    const handler = (name: string, scope: string) => ({
      ...rule({ detailTypes: ["OrderPlaced"], sources: ["orders"] }),
      identity: {
        ...rule({ detailTypes: ["OrderPlaced"] }).identity,
        name,
        deployableUnit: {
          deploymentTarget: "lambda" as const,
          instanceName: name,
        },
      },
      metadata: {
        codeScope: { kind: "codeUri", path: scope },
        messageBus: {
          patternResolution: "exact",
          eventPattern: { detailTypes: ["OrderPlaced"], sources: ["orders"] },
        },
      },
    });
    const reader = consumerCodeSummary({
      name: "handler",
      filePath: "src/consumer/index.ts",
      bodyFields: ["orderId"],
    });
    const possibleOnly = checkMessageBus([
      handler("Consumer", "src/consumer/"),
      reader,
      eventBridgeProducer({
        name: "placeOrder",
        filePath: "src/place/index.ts",
        channel: "OrderBus#OrderPlaced",
        bodyFields: ["id"],
      }),
    ]);
    expect(
      possibleOnly.filter((f) => f.kind === "boundaryFieldUnknown"),
    ).toEqual([]);
    const certain = checkMessageBus([
      handler("Consumer", "src/consumer/"),
      reader,
      eventBridgeProducer({
        name: "placeOrder",
        filePath: "src/place/index.ts",
        channel: "OrderBus#OrderPlaced",
        source: "orders",
        bodyFields: ["id"],
      }),
    ]);
    expect(
      certain.filter((f) => f.kind === "boundaryFieldUnknown"),
    ).toHaveLength(1);
  });
});

describe("sns pairing", () => {
  it("flags a consumer orphan for a topic no producer sends to", () => {
    const summaries = [
      snsConsumer({
        name: "OrderProcessor.ToOrderProcessor",
        channel: "OrderEvents",
        patternResolution: "exact",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const orphan = findings.find((f) => f.kind === "messageBusConsumerOrphan");
    expect(orphan).toBeDefined();
    if (orphan?.boundary.semantics.name === "message-bus") {
      expect(orphan.boundary.semantics.channel).toBe("OrderEvents");
    }
  });

  it("surfaces a FilterPolicy subscription as unsupportedSemantics naming the subscription rather than an EventBridge rule, and reports no consumer orphan for it", () => {
    const summaries = [
      snsConsumer({
        name: "OrderProcessor.ToOrderProcessor",
        channel: "OrderEvents",
        patternResolution: "unresolvable",
        subscription: "ToOrderProcessor",
        unresolvableReason: "subscription declares a FilterPolicy",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const unresolvable = findings.find(
      (f) => f.kind === "unsupportedSemantics",
    );
    expect(unresolvable).toBeDefined();
    expect(unresolvable?.severity).toBe("info");
    expect(unresolvable?.description).toContain("SNS subscription");
    expect(unresolvable?.description).toContain("ToOrderProcessor");
    expect(unresolvable?.description).not.toContain("EventBridge rule");
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toEqual([]);
  });
});

function s3Consumer(opts: {
  name: string;
  channel: string;
  patternResolution: "exact" | "unresolvable";
  notification?: string;
  unresolvableReason?: string;
}): BehavioralSummary {
  return {
    kind: "consumer",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: {
        transport: "s3",
        semantics: {
          name: "message-bus",
          messageBus: "s3",
          channel: opts.channel,
        },
        recognition: "cloudformation",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      messageBus: {
        patternResolution: opts.patternResolution,
        ...(opts.notification !== undefined
          ? { notification: opts.notification }
          : {}),
        ...(opts.unresolvableReason !== undefined
          ? { unresolvableReason: opts.unresolvableReason }
          : {}),
      },
    },
  };
}

describe("s3 pairing", () => {
  it("flags a consumer orphan for a bucket no producer sends to", () => {
    const summaries = [
      s3Consumer({
        name: "ImageProcessor.Uploads.LambdaConfiguration0",
        channel: "Uploads",
        patternResolution: "exact",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const orphan = findings.find((f) => f.kind === "messageBusConsumerOrphan");
    expect(orphan).toBeDefined();
    if (orphan?.boundary.semantics.name === "message-bus") {
      expect(orphan.boundary.semantics.channel).toBe("Uploads");
    }
  });

  it("surfaces a Filter notification as unsupportedSemantics naming the notification rather than an EventBridge rule, and reports no consumer orphan for it", () => {
    const summaries = [
      s3Consumer({
        name: "ImageProcessor.Uploads.LambdaConfiguration0",
        channel: "Uploads",
        patternResolution: "unresolvable",
        notification: "Uploads.LambdaConfiguration0",
        unresolvableReason: "notification declares a Filter",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const unresolvable = findings.find(
      (f) => f.kind === "unsupportedSemantics",
    );
    expect(unresolvable).toBeDefined();
    expect(unresolvable?.severity).toBe("info");
    expect(unresolvable?.description).toContain("S3 notification");
    expect(unresolvable?.description).toContain("Uploads.LambdaConfiguration0");
    expect(unresolvable?.description).not.toContain("EventBridge rule");
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toEqual([]);
  });

  it("falls back to a default reason when an unresolvable S3 consumer names none of its own", () => {
    const summaries = [
      s3Consumer({
        name: "ImageProcessor.Uploads.LambdaConfiguration0",
        channel: "Uploads",
        patternResolution: "unresolvable",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const unresolvable = findings.find(
      (f) => f.kind === "unsupportedSemantics",
    );
    expect(unresolvable?.description).toContain(
      "the Filter couldn't be reduced to the whole bucket",
    );
  });
});

function codeReceiver(opts: {
  name: string;
  filePath: string;
  channel: string;
}): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: opts.filePath,
      range: { start: 0, end: 0 },
      exportName: "handler",
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: {
        transport: "aws_sqs",
        semantics: {
          name: "message-bus",
          messageBus: "aws_sqs",
          channel: opts.channel,
        },
        recognition: "@suss/framework-aws-lambda",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("code-side receivers", () => {
  it("stops a declared channel a handler answers being reported unused", () => {
    const summaries = [
      eventBridgeProvider("default#order.placed"),
      codeReceiver({
        name: "OrderProcessor.handler",
        filePath: "src/order-processor/index.ts",
        channel: "order.placed",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(findings.filter((f) => f.kind === "messageBusUnused")).toHaveLength(
      0,
    );
  });

  it("still reports a declared channel no handler answers as unused", () => {
    const summaries = [
      eventBridgeProvider("default#order.placed"),
      codeReceiver({
        name: "ShipmentProcessor.handler",
        filePath: "src/shipment-processor/index.ts",
        channel: "shipment.created",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(findings.filter((f) => f.kind === "messageBusUnused")).toHaveLength(
      1,
    );
  });

  it("does not orphan-check a code receiver that no producer sends to", () => {
    const summaries = [
      codeReceiver({
        name: "OrderProcessor.handler",
        filePath: "src/order-processor/index.ts",
        channel: "order.placed",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(findings).toHaveLength(0);
  });
});

describe("subject-channelled consumers", () => {
  it("does not report the drained queue as unused when the consumer's channel is a subject", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      consumerSummary({
        name: "OrderProcessor.FromOrders",
        channel: "order.placed",
        codeScopePath: "src/order-processor/",
        queue: "OrdersQueue",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(findings.filter((f) => f.kind === "messageBusUnused")).toHaveLength(
      0,
    );
  });

  it("does not orphan a rule-fed consumer when a producer publishes its subject", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: "AppBus#order.placed",
      }),
      consumerSummary({
        name: "OrderProcessor.FromOrders",
        channel: "AppBus#order.placed",
        codeScopePath: "src/order-processor/",
        queue: "OrdersQueue",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) =>
          f.kind === "messageBusConsumerOrphan" ||
          f.kind === "messageBusUnused",
      ),
    ).toHaveLength(0);
  });

  it("does not orphan a producer whose subject a consumer answers, even though no provider declares that subject", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: "order.placed",
      }),
      consumerSummary({
        name: "OrderProcessor.FromOrders",
        channel: "order.placed",
        codeScopePath: "src/order-processor/",
        queue: "OrdersQueue",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toHaveLength(0);
  });

  it("still orphans a producer nothing declares and nothing answers", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: "order.misspelled",
      }),
      consumerSummary({
        name: "OrderProcessor.FromOrders",
        channel: "order.placed",
        codeScopePath: "src/order-processor/",
        queue: "OrdersQueue",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const orphans = findings.filter(
      (f) => f.kind === "messageBusProducerOrphan",
    );
    expect(orphans).toHaveLength(1);
    expect(orphans[0].description).toContain("order.misspelled");
  });

  it("pairs a consumer that knows only its subject with a producer that names a bus", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: "default#order.placed",
      }),
      consumerSummary({
        name: "OrderProcessor.FromOrders",
        channel: "order.placed",
        codeScopePath: "src/order-processor/",
        queue: "OrdersQueue",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) =>
          f.kind === "messageBusConsumerOrphan" ||
          f.kind === "messageBusUnused",
      ),
    ).toHaveLength(0);
  });

  it("orphans a consumer whose bus disagrees with the producer's", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: "default#order.placed",
      }),
      consumerSummary({
        name: "OrderProcessor.FromOrders",
        channel: "staging#order.placed",
        codeScopePath: "src/order-processor/",
        queue: "OrdersQueue",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const orphan = findings.find((f) => f.kind === "messageBusConsumerOrphan");
    expect(orphan?.description).toContain("staging#order.placed");
  });

  it("keeps pairing a queue-id channel that carries no subject", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: "OrdersQueue",
      }),
      consumerSummary({
        name: "OrderProcessor.FromOrders",
        channel: "OrdersQueue",
        codeScopePath: "src/order-processor/",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) =>
          f.kind === "messageBusConsumerOrphan" ||
          f.kind === "messageBusUnused" ||
          f.kind === "messageBusProducerOrphan",
      ),
    ).toHaveLength(0);
  });

  it("pairs a subject that contains the bus separator without splitting it twice", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: "AppBus#order#placed",
      }),
      consumerSummary({
        name: "OrderProcessor.FromOrders",
        channel: "AppBus#order#placed",
        codeScopePath: "src/order-processor/",
        queue: "OrdersQueue",
      }),
      consumerSummary({
        name: "PrefixProcessor.FromPrefix",
        channel: "AppBus#order",
        codeScopePath: "src/prefix-processor/",
        queue: "PrefixQueue",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const orphans = findings.filter(
      (f) => f.kind === "messageBusConsumerOrphan",
    );
    expect(orphans).toHaveLength(1);
    expect(orphans[0]?.description).toContain('AppBus#order"');
  });

  it("still reports a queue no consumer drains as unused", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      consumerSummary({
        name: "OtherProcessor.FromOther",
        channel: "other.subject",
        codeScopePath: "src/other/",
        queue: "OtherQueue",
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) =>
          f.kind === "messageBusUnused" &&
          f.description.includes("OrdersQueue"),
      ),
    ).toHaveLength(1);
  });
});

describe("sends whose queue the code names at runtime, recorded with a null channel", () => {
  it("does not orphan a send with no channel", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: null,
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toHaveLength(0);
  });

  it("counts unnamed sends into the unused caveat only on the queue's own technology", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "EventPublisher",
        filePath: "src/events/index.ts",
        channel: null,
        messageBus: "eventbridge",
      }),
    ];
    const findings = checkMessageBus(summaries);
    const unused = findings.find((f) => f.kind === "messageBusUnused");
    expect(unused?.description).not.toContain("name the queue at runtime");
  });

  it("does not count a send with no channel as producing to a declared queue", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderPublisher",
        filePath: "src/api/index.ts",
        channel: null,
      }),
    ];
    const findings = checkMessageBus(summaries);
    expect(
      findings.filter(
        (f) =>
          f.kind === "messageBusUnused" &&
          f.description.includes("OrdersQueue"),
      ),
    ).toHaveLength(1);
  });
});

describe("a missing side the run may not have read", () => {
  const sendTo = (
    name: string,
    channel: string | null,
    messageBus: MessageBusTechnology = "nats",
  ) =>
    producerSummary({
      name,
      filePath: "src/orders.service.ts",
      channel,
      messageBus,
    });
  const receiveFrom = (
    name: string,
    channel: string | null,
    messageBus: MessageBusTechnology = "nats",
  ) =>
    consumerSummary({
      name,
      channel,
      codeScopePath: "src/orders/",
      messageBus,
    });
  const found = (summaries: BehavioralSummary[]) =>
    checkMessageBus(summaries).map(({ kind, confidence }) => ({
      kind,
      confidence: confidence ?? "high",
    }));

  const lowBecause = (...reasons: string[]) => ({ level: "low", reasons });

  it("lowers a consumer orphan for a send with no channel on the same bus", () => {
    expect(
      found([receiveFrom("onPlaced", "order.placed"), sendTo("publish", null)]),
    ).toEqual([
      {
        kind: "messageBusConsumerOrphan",
        confidence: lowBecause(
          "publish sends on nats to a channel suss couldn't read, so it may be this one",
        ),
      },
    ]);
  });

  it("lowers a producer orphan for a consumer with no channel on the same bus", () => {
    expect(
      found([sendTo("find", "orders.find"), receiveFrom("onAny", null)]),
    ).toEqual([
      {
        kind: "messageBusProducerOrphan",
        confidence: lowBecause(
          "onAny receives on nats from a channel suss couldn't read, so it may be this one",
        ),
      },
    ]);
  });

  describe.each(["nats", "aws_sqs"] as const)("on %s", (bus) => {
    it("lowers a producer orphan when the run read nothing that receives there", () => {
      expect(
        found([
          sendTo("place", "orders", bus),
          receiveFrom("onAudit", "audit", "kafka"),
        ]),
      ).toContainEqual({
        kind: "messageBusProducerOrphan",
        confidence: lowBecause(
          `this run didn't read anything that receives on ${bus}, so it may have missed the consumer`,
        ),
      });
    });

    it("lowers a consumer orphan when the run read no code that sends there", () => {
      expect(
        found([
          receiveFrom("onPlaced", "orders", bus),
          sendTo("audit", "audit", "kafka"),
        ]),
      ).toContainEqual({
        kind: "messageBusConsumerOrphan",
        confidence: lowBecause(
          `this run didn't read any code that sends on ${bus}, so it may have missed the sender`,
        ),
      });
    });

    it("leaves both orphans high for a misspelled channel", () => {
      expect(
        found([
          sendTo("place", "ordrs", bus),
          receiveFrom("onPlaced", "orders", bus),
        ]),
      ).toEqual([
        { kind: "messageBusProducerOrphan", confidence: "high" },
        { kind: "messageBusConsumerOrphan", confidence: "high" },
      ]);
    });
  });

  describe("a handler whose channel has a wildcard", () => {
    const subscribe = (
      name: string,
      channel: string,
      transport: { transportUnknown?: true } = {},
    ): BehavioralSummary => ({
      ...receiveFrom(name, channel),
      metadata: {
        messageBus: {
          wildcards: {
            rules: [{ separator: ".", matches: { "*": "word" } }],
            ...transport,
          },
        },
      },
    });

    it("pairs with a send that the wildcard matches", () => {
      const compared: ComparedPair[] = [];
      const findings = checkMessageBus(
        [subscribe("onMath", "math.*"), sendTo("add", "math.sum")],
        undefined,
        compared,
      );

      expect(findings).toEqual([]);
      expect(compared).toHaveLength(1);
    });

    it("reports neither side, and compares nothing, when the transport is unknown", () => {
      const compared: ComparedPair[] = [];
      const findings = checkMessageBus(
        [
          subscribe("onMath", "math.*", { transportUnknown: true }),
          sendTo("add", "math.sum"),
        ],
        undefined,
        compared,
      );

      expect(findings).toEqual([]);
      expect(compared).toEqual([]);
    });

    it("reports both sides at high confidence when the wildcard doesn't match", () => {
      expect(
        found([
          subscribe("onMath", "math.*", { transportUnknown: true }),
          sendTo("add", "maths.sum"),
        ]),
      ).toEqual([
        { kind: "messageBusProducerOrphan", confidence: "high" },
        { kind: "messageBusConsumerOrphan", confidence: "high" },
      ]);
    });

    it("doesn't match a send on another bus", () => {
      expect(
        found([
          subscribe("onMath", "math.*"),
          sendTo("add", "math.sum", "kafka"),
        ]).map(({ kind }) => kind),
      ).toEqual(["messageBusProducerOrphan", "messageBusConsumerOrphan"]);
    });

    it("still lowers another handler that a send read in part may be for", () => {
      expect(
        found([
          subscribe("onOrder", "orders.*"),
          receiveFrom("onAudit", "audit"),
          sendTo("place", "orders.{id}"),
        ]),
      ).toEqual([
        {
          kind: "messageBusConsumerOrphan",
          confidence: lowBecause(
            'place sends to "orders.{id}", and suss couldn\'t tell which channel that is, so it may be this one',
          ),
        },
      ]);
    });
  });

  it("leaves a producer orphan high when a template declares another queue on the bus", () => {
    expect(
      found([
        queueProvider("OrdersQueue"),
        sendTo("place", "OrdersQueue", "aws_sqs"),
        sendTo("audit", "AuditQueue", "aws_sqs"),
      ]),
    ).toEqual([{ kind: "messageBusProducerOrphan", confidence: "high" }]);
  });

  it("doesn't count a delivery the template declares as code that sends", () => {
    expect(
      found([
        deliveryWire("OrdersQueue.RedrivePolicy", "OrdersDlq"),
        receiveFrom("onPlaced", "OrdersQueue", "aws_sqs"),
      ]),
    ).toEqual([
      {
        kind: "messageBusConsumerOrphan",
        confidence: lowBecause(
          "this run didn't read any code that sends on aws_sqs, so it may have missed the sender",
        ),
      },
    ]);
  });

  it("doesn't count a schedule as something that receives events", () => {
    expect(
      found([
        sendTo("place", "default#OrderPlaced", "eventbridge"),
        eventBridgeConsumer({
          name: "Digest.Daily",
          channel: "schedule:Digest.Daily",
          patternResolution: "schedule",
        }),
      ]),
    ).toEqual([
      {
        kind: "messageBusProducerOrphan",
        confidence: lowBecause(
          "this run didn't read anything that receives on eventbridge, so it may have missed the consumer",
        ),
      },
    ]);
  });

  describe("an unused queue", () => {
    const NO_SENDER =
      "this run didn't read any code that sends on aws_sqs, so it may have missed the sender";
    const NO_CONSUMER =
      "this run didn't read anything that receives on aws_sqs, so it may have missed the consumer";
    const confidenceOfUnused = (...others: BehavioralSummary[]) =>
      checkAll([
        queueProvider("LeftoverQueue"),
        queueProvider("OrdersQueue"),
        ...others,
      ])
        .findings.filter(
          ({ kind, description }) =>
            kind === "messageBusUnused" &&
            description.includes("LeftoverQueue"),
        )
        .map(({ confidence }) => confidence);

    it("has low confidence with both reasons when the run read only templates", () => {
      expect(confidenceOfUnused()).toEqual([
        lowBecause(NO_SENDER, NO_CONSUMER),
      ]);
    });

    it("has low confidence when the run read only the senders", () => {
      expect(
        confidenceOfUnused(sendTo("place", "OrdersQueue", "aws_sqs")),
      ).toEqual([lowBecause(NO_CONSUMER)]);
    });

    it("has low confidence when the run read only the consumers", () => {
      expect(
        confidenceOfUnused(receiveFrom("onPlaced", "OrdersQueue", "aws_sqs")),
      ).toEqual([lowBecause(NO_SENDER)]);
    });

    it("has high confidence when the run read both sides of the bus", () => {
      expect(
        confidenceOfUnused(
          sendTo("place", "OrdersQueue", "aws_sqs"),
          receiveFrom("onPlaced", "OrdersQueue", "aws_sqs"),
        ),
      ).toEqual([{ level: "high", reasons: [] }]);
    });

    it("doesn't count a delivery the template declares for either side", () => {
      expect(
        confidenceOfUnused(
          deliveryWire("OrdersQueue.RedrivePolicy", "OrdersDlq"),
        ),
      ).toEqual([lowBecause(NO_SENDER, NO_CONSUMER)]);
    });
  });

  it("leaves both orphans high for a channel unread on another bus", () => {
    expect(
      found([
        receiveFrom("onPlaced", "order.placed"),
        sendTo("find", "orders.find"),
        sendTo("publish", null, "kafka"),
        receiveFrom("onAny", null, "kafka"),
      ]),
    ).toEqual([
      { kind: "messageBusProducerOrphan", confidence: "high" },
      { kind: "messageBusConsumerOrphan", confidence: "high" },
    ]);
  });

  it("leaves both orphans high when each side's channels were read", () => {
    expect(
      found([
        receiveFrom("onArchive", "orders.archive"),
        sendTo("find", "orders.fnd"),
      ]),
    ).toEqual([
      { kind: "messageBusProducerOrphan", confidence: "high" },
      { kind: "messageBusConsumerOrphan", confidence: "high" },
    ]);
  });

  it("lowers an unused queue with a reason for each side that wasn't read", () => {
    expect(
      found([
        queueProvider("OrdersQueue"),
        sendTo("publish", null, "aws_sqs"),
        receiveFrom("onAny", null, "aws_sqs"),
      ]),
    ).toEqual([
      {
        kind: "messageBusUnused",
        confidence: lowBecause(
          "publish sends on aws_sqs to a channel suss couldn't read, so it may be this one",
          "onAny receives on aws_sqs from a channel suss couldn't read, so it may be this one",
        ),
      },
    ]);
  });
});

/** `publish(queue, body)`, which sends to whichever queue it is given. */
function publishWrapper(channel = "{queue}"): BehavioralSummary {
  const send = producerSummary({
    name: "publish",
    filePath: "src/publish.ts",
    channel,
    ...(channel.includes("#") ? { messageBus: "eventbridge" } : {}),
  });
  return {
    ...send,
    identity: { ...send.identity, id: "shop::src/publish.ts::publish" },
    inputs: [
      {
        type: "parameter",
        name: "queue",
        position: 0,
        role: null,
        shape: null,
      },
    ],
  };
}

/** A function that calls `publish` once with each of these for its queue. */
function publishCaller(...queues: RecordedArgument[]): BehavioralSummary {
  const caller = producerSummary({
    name: "placeOrder",
    filePath: "src/orders.ts",
    channel: null,
  });
  return {
    ...caller,
    transitions: [
      emptyTransition(
        "t-0",
        queues.map((queue) => ({
          type: "invocation",
          callee: "publish",
          summary: "shop::src/publish.ts::publish",
          args: [queue],
          async: false,
        })),
      ),
    ],
  };
}

describe("a wrapper that takes its queue as an argument", () => {
  const written = (value: string): RecordedArgument => ({
    kind: "string",
    value,
  });

  it("counts as a producer for each queue its callers pass", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      queueProvider("RefundsQueue"),
      queueProvider("ArchiveQueue"),
      publishWrapper(),
      publishCaller(written("OrdersQueue"), written("RefundsQueue")),
    ]);

    expect(findings.map((f) => [f.kind, f.boundary?.semantics])).toEqual([
      [
        "messageBusUnused",
        { name: "message-bus", messageBus: "aws_sqs", channel: "ArchiveQueue" },
      ],
    ]);
  });

  it("reports a queue a caller passes that isn't declared, and says where the name is from", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      publishWrapper(),
      publishCaller(written("OrdersQueue"), written("OrderQueue")),
    ]);

    expect(findings.map((f) => f.kind)).toEqual(["messageBusProducerOrphan"]);
    expect(findings[0]?.description).toContain(
      'publish sends to aws_sqs channel "OrderQueue" (passed by a caller as "{queue}")',
    );
  });

  it("keeps the send whose queue one caller works out", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      publishWrapper(),
      publishCaller(written("OrdersQueue"), {
        kind: "identifier",
        name: "queueFor(kind)",
      }),
    ]);

    expect(findings.map((f) => f.kind)).toEqual(["messageBusProducerOrphan"]);
    expect(findings[0]?.description).toContain('channel "{queue}"');
  });

  it("puts the bus a caller passes in front of the subject", () => {
    const findings = checkMessageBus([
      eventBridgeProvider("OrderEvents#order.placed"),
      publishWrapper("{queue}#order.placed"),
      publishCaller(written("OrderEvents")),
    ]);

    expect(findings).toEqual([]);
  });

  const unusedArchive = (...queues: RecordedArgument[]) =>
    checkAll([
      queueProvider("OrdersQueue"),
      queueProvider("ArchiveQueue"),
      consumerSummary({
        name: "onOrder",
        channel: "OrdersQueue",
        codeScopePath: "src/orders/",
      }),
      publishWrapper(),
      publishCaller(...queues),
    ]).findings.filter(
      ({ kind, description }) =>
        kind === "messageBusUnused" && description.includes("ArchiveQueue"),
    );

  it("doesn't put the bus in doubt when every caller passes a name", () => {
    expect(
      unusedArchive(written("OrdersQueue"), written("OrdersQueue")),
    ).toEqual([
      expect.objectContaining({ confidence: { level: "high", reasons: [] } }),
    ]);
  });

  it("puts the bus in doubt when one caller passes something suss can't read", () => {
    expect(
      unusedArchive(written("OrdersQueue"), {
        kind: "identifier",
        name: "queueFor(kind)",
      }),
    ).toEqual([
      expect.objectContaining({
        confidence: {
          level: "low",
          reasons: [
            `publish sends to "{queue}", and suss couldn't tell which channel that is, so it may be this one`,
          ],
        },
      }),
    ]);
  });
});

function handlerSummary(name: string, channel: string): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: "src/orders/placed.ts",
      range: { start: 0, end: 0 },
      exportName: "handler",
    },
    identity: {
      name,
      exportPath: null,
      boundaryBinding: {
        transport: "aws_sqs",
        semantics: { name: "message-bus", messageBus: "aws_sqs", channel },
        recognition: "@suss/framework-aws-lambda",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("what the message-bus pass records as compared", () => {
  it("names the queue and the code that sends to it", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id"],
      }),
    ];
    const compared: ComparedPair[] = [];
    checkMessageBus(summaries, undefined, compared);

    expect(compared).toEqual([
      {
        key: "bus:aws_sqs OrdersQueue",
        provider: "template.yaml::OrdersQueue",
        consumer: "src/order-producer/index.ts::OrderProducer",
      },
    ]);
  });

  it("records a queue a subscriber drains even with nobody sending to it", () => {
    const summaries = [
      queueProvider("OrdersQueue"),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/order-consumer/",
      }),
    ];
    const compared: ComparedPair[] = [];
    checkMessageBus(summaries, undefined, compared);

    expect(compared).toEqual([
      {
        key: "bus:aws_sqs OrdersQueue",
        provider: "template.yaml::OrdersQueue",
        consumer: "template.yaml::OrderConsumer",
      },
    ]);
  });

  it("records nothing for a send whose queue nothing declares", () => {
    const summaries = [
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id"],
      }),
    ];
    const compared: ComparedPair[] = [];
    checkMessageBus(summaries, undefined, compared);

    expect(compared).toEqual([]);
  });
});

describe("checkAll, message-bus pairing integration", () => {
  it("surfaces which handler answers a declared subscriber", () => {
    const handler = handlerSummary(
      "OrderPlacedFunction.handler",
      "order.placed",
    );
    const subscriber = consumerSummary({
      name: "OrderPlacedFunction.QueueEvent",
      channel: "default#order.placed",
      codeScopePath: "src/orders/",
    });

    const result = checkAll([handler, subscriber]);

    expect(result.pairs).toEqual([
      {
        key: "bus:aws_sqs order.placed",
        provider: "src/orders/placed.ts::OrderPlacedFunction.handler",
        consumer: "template.yaml::OrderPlacedFunction.QueueEvent",
      },
    ]);
  });

  it("does not run the REST per-pair checks against a message-bus pair", () => {
    const handler = handlerSummary(
      "OrderPlacedFunction.handler",
      "order.placed",
    );
    const subscriber = consumerSummary({
      name: "OrderPlacedFunction.QueueEvent",
      channel: "default#order.placed",
      codeScopePath: "src/orders/",
    });

    const result = checkAll([handler, subscriber]);
    const restKinds = result.findings.filter(
      (f) => !f.kind.startsWith("messageBus"),
    );
    expect(restKinds).toEqual([]);
  });

  it("leaves every judgement about an unpaired channel to checkMessageBus", () => {
    const queue = consumerSummary({
      name: "OrdersQueue",
      channel: "OrdersQueue",
      codeScopePath: "src/orders/",
    });

    const result = checkAll([queue]);

    expect(result.unmatched.providers).toEqual([]);
    expect(result.unmatched.consumers).toEqual([]);
    expect(result.unmatched.unpairable).toEqual([]);
    expect(result.findings.map((f) => f.kind)).toContain(
      "messageBusConsumerOrphan",
    );
  });
});

describe("what message-bus pairing takes for granted", () => {
  it("compares a channel's subject letter for letter", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "ordersqueue",
      }),
    ]);

    expect(findings.map((f) => f.kind).sort()).toEqual([
      "messageBusProducerOrphan",
      "messageBusUnused",
    ]);
  });

  it("lets every producer on a channel account for what any consumer receives", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id"],
      }),
      producerSummary({
        name: "RefundProducer",
        filePath: "src/refund-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["refundId"],
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/order-consumer/",
      }),
      consumerCodeSummary({
        name: "handler",
        filePath: "src/order-consumer/index.ts",
        bodyFields: ["id", "refundId"],
      }),
    ]);

    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "receive",
      ),
    ).toEqual([]);
  });

  /** The consumer's handler, with one outbound call in its body. */
  function callingCodeSummary(opts: {
    name: string;
    filePath: string;
    method: string;
    path: string;
  }): BehavioralSummary {
    const call: Effect = {
      type: "interaction",
      binding: {
        transport: "http",
        semantics: {
          name: "rest",
          method: opts.method,
          path: opts.path,
        },
        recognition: "@suss/client-axios",
      },
      callee: "stripe.charges.create",
      interaction: { class: "service-call", method: opts.method },
    };
    return {
      ...consumerCodeSummary({
        name: opts.name,
        filePath: opts.filePath,
        bodyFields: ["id"],
      }),
      transitions: [emptyTransition("t-0", [call])],
    };
  }

  it("reports a POST from a consumer on a queue that redelivers", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id"],
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/order-consumer/",
      }),
      callingCodeSummary({
        name: "handler",
        filePath: "src/order-consumer/index.ts",
        method: "POST",
        path: "/v1/charges",
      }),
    ]);

    const repeat = findings.filter((f) => f.kind === "repeatUnsafeConsumer");
    expect(repeat).toHaveLength(1);
    expect(repeat[0]?.severity).toBe("warning");
    expect(repeat[0]?.description).toContain(
      "handler makes POST /v1/charges through stripe.charges.create while handling it",
    );
  });

  it("says nothing when the queue is FIFO", () => {
    const fifo = queueProvider("OrdersQueue.fifo");
    const findings = checkMessageBus([
      {
        ...fifo,
        metadata: { messageBus: { fifoQueue: true } },
      },
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue.fifo",
        bodyFields: ["id"],
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue.fifo",
        codeScopePath: "src/order-consumer/",
      }),
      callingCodeSummary({
        name: "handler",
        filePath: "src/order-consumer/index.ts",
        method: "POST",
        path: "/v1/charges",
      }),
    ]);

    expect(findings.filter((f) => f.kind === "repeatUnsafeConsumer")).toEqual(
      [],
    );
  });

  it("reports the same call when a Python or Ruby pack made it a unit", () => {
    // The client packs for those two languages bind the calling
    // function to the route it calls rather than recording an effect
    // inside the body.
    const pythonClient: BehavioralSummary = {
      ...consumerCodeSummary({
        name: "charge_order",
        filePath: "src/order-consumer/worker.py",
        bodyFields: ["id"],
      }),
      kind: "client",
      identity: {
        name: "charge_order",
        exportPath: ["charge_order"],
        boundaryBinding: {
          transport: "http",
          semantics: { name: "rest", method: "POST", path: "/v1/charges" },
          recognition: "requests",
        },
      },
      transitions: [emptyTransition("t-0", [])],
    };

    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id"],
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/order-consumer/",
      }),
      pythonClient,
    ]);

    const repeat = findings.filter((f) => f.kind === "repeatUnsafeConsumer");
    expect(repeat).toHaveLength(1);
    expect(repeat[0]?.description).toContain(
      "charge_order makes POST /v1/charges while handling it",
    );
  });

  it("says nothing about a method that lands on the same resource twice", () => {
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const findings = checkMessageBus([
        queueProvider("OrdersQueue"),
        producerSummary({
          name: "OrderProducer",
          filePath: "src/order-producer/index.ts",
          channel: "OrdersQueue",
          bodyFields: ["id"],
        }),
        consumerSummary({
          name: "OrderConsumer",
          channel: "OrdersQueue",
          codeScopePath: "src/order-consumer/",
        }),
        callingCodeSummary({
          name: "handler",
          filePath: "src/order-consumer/index.ts",
          method,
          path: "/v1/orders/{id}",
        }),
      ]);

      expect(
        findings.filter((f) => f.kind === "repeatUnsafeConsumer"),
        method,
      ).toEqual([]);
    }
  });

  it("says nothing about a storage write, which needs the key's provenance", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/order-producer/index.ts",
        channel: "OrdersQueue",
        bodyFields: ["id"],
      }),
      consumerSummary({
        name: "OrderConsumer",
        channel: "OrdersQueue",
        codeScopePath: "src/order-consumer/",
      }),
      consumerCodeSummary({
        name: "handler",
        filePath: "src/order-consumer/index.ts",
        bodyFields: ["id"],
      }),
    ]);

    expect(findings).toEqual([]);
  });
});

describe("which code a queue consumer runs", () => {
  /** A module that posts to one path and imports the given files. */
  function postingModule(opts: {
    file: string;
    path: string;
    imports: string[];
  }): BehavioralSummary {
    const call: Effect = {
      type: "interaction",
      binding: {
        transport: "http",
        semantics: { name: "rest", method: "POST", path: opts.path },
        recognition: "@suss/client-web",
      },
      callee: "fetch",
      interaction: { class: "service-call", method: "POST" },
    };
    return {
      ...consumerCodeSummary({
        name: opts.path,
        filePath: opts.file,
        bodyFields: ["id"],
      }),
      transitions: [emptyTransition("t-0", [call])],
      metadata: { moduleImports: opts.imports },
    };
  }

  /** Four modules deployed from one directory; only two load in the worker. */
  const sharedDirectory = [
    postingModule({
      file: "src/handlers/orders.ts",
      path: "/v1/orders",
      imports: ["src/lib/billing.ts"],
    }),
    postingModule({
      file: "src/lib/billing.ts",
      path: "/v1/charges",
      imports: [],
    }),
    postingModule({
      file: "src/handlers/accounts.ts",
      path: "/v1/accounts",
      imports: [],
    }),
    postingModule({
      file: "scripts/backfill.ts",
      path: "/v1/refunds",
      imports: [],
    }),
  ];

  function repeatedPaths(entry: string | undefined, codeScopePath = "") {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      consumerSummary({
        name: "OrdersWorker.FromOrders",
        channel: "OrdersQueue",
        codeScopePath,
        ...(entry !== undefined ? { entry } : {}),
      }),
      ...sharedDirectory,
    ]);
    return findings
      .filter((f) => f.kind === "repeatUnsafeConsumer")
      .map((f) => f.consumer.location.file)
      .sort();
  }

  it("pairs the consumer with every module in its directory when it states no entry", () => {
    expect(repeatedPaths(undefined)).toEqual([
      "scripts/backfill.ts",
      "src/handlers/accounts.ts",
      "src/handlers/orders.ts",
      "src/lib/billing.ts",
    ]);
  });

  it("pairs the consumer only with what its handler entry imports", () => {
    expect(repeatedPaths("src/handlers/orders")).toEqual([
      "src/handlers/orders.ts",
      "src/lib/billing.ts",
    ]);
  });

  it("falls back to the directory when the entry matches no module", () => {
    expect(repeatedPaths("src/handlers/missing", "src")).toEqual([
      "src/handlers/accounts.ts",
      "src/handlers/orders.ts",
      "src/lib/billing.ts",
    ]);
  });

  it("compares only the bodies read inside the entry's closure", () => {
    const findings = checkMessageBus([
      queueProvider("OrdersQueue"),
      producerSummary({
        name: "OrderProducer",
        filePath: "src/producers/orders.ts",
        channel: "OrdersQueue",
        bodyFields: ["id"],
      }),
      consumerSummary({
        name: "OrdersWorker.FromOrders",
        channel: "OrdersQueue",
        codeScopePath: "",
        entry: "src/handlers/orders",
      }),
      {
        ...consumerCodeSummary({
          name: "handler",
          filePath: "src/handlers/orders.ts",
          bodyFields: ["id"],
        }),
        metadata: { moduleImports: [] },
      },
      {
        ...consumerCodeSummary({
          name: "handler",
          filePath: "src/handlers/refunds.ts",
          bodyFields: ["refundId"],
        }),
        metadata: { moduleImports: [] },
      },
    ]);

    expect(
      findings.filter(
        (f) => f.kind === "boundaryFieldUnknown" && f.aspect === "receive",
      ),
    ).toEqual([]);
  });
});

describe("checkMessageBus, a background job", () => {
  const job = consumerSummary({
    name: "ReportExportJob.perform",
    channel: "exports#ReportExportJob",
    codeScopePath: "app/jobs/",
    messageBus: "activejob",
  });

  it("does not report a job no code enqueues, since a scheduler config may", () => {
    const findings = checkMessageBus([job]);
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toEqual([]);
  });

  it("pairs an enqueue that says only the job with a job that says its queue", () => {
    const compared: ComparedPair[] = [];
    const findings = checkMessageBus(
      [
        job,
        producerSummary({
          name: "createExport",
          filePath: "app/graphql/mutations/report_export_create.rb",
          channel: "ReportExportJob",
          messageBus: "activejob",
        }),
      ],
      undefined,
      compared,
    );
    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toEqual([]);
    expect(compared).toHaveLength(1);
  });

  it("does not report a job sent by name that no task in the run receives", () => {
    const findings = checkMessageBus([
      producerSummary({
        name: "make_report",
        filePath: "app/web.py",
        channel: "billing.charge_invoice",
        messageBus: "celery",
      }),
    ]);
    expect(
      findings.filter((f) => f.kind === "messageBusProducerOrphan"),
    ).toEqual([]);
  });

  it("does not report a BullMQ worker no code adds to, since its producer may be out of reach", () => {
    const findings = checkMessageBus([
      consumerSummary({
        name: "emails",
        channel: "emails",
        codeScopePath: "src/",
        messageBus: "bullmq",
      }),
    ]);
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toEqual([]);
  });

  describe("a send whose queue is a variable nothing in the run sets", () => {
    const send = (channel: string) =>
      producerSummary({
        name: "enqueueOrder",
        filePath: "src/orders.ts",
        channel,
      });
    const doubts = (summaries: BehavioralSummary[]) =>
      checkMessageBus(summaries).map((f) => [
        f.kind,
        f.confidence?.level,
        ...(f.confidence?.reasons ?? []),
      ]);
    const maybeThis =
      'enqueueOrder sends to "{ORDERS_QUEUE_URL}", and suss couldn\'t tell which channel that is, so it may be this one';

    it("keeps the finding on each side, at low confidence with the variable in the reason", () => {
      expect(
        doubts([
          send("{ORDERS_QUEUE_URL}"),
          queueProvider("OrdersQueue"),
          queueProvider("LeftoverQueue"),
          consumerSummary({
            name: "ProcessFn.Orders",
            channel: "OrdersQueue",
            codeScopePath: "src/",
          }),
        ]),
      ).toEqual([
        [
          "messageBusProducerOrphan",
          "low",
          'suss couldn\'t tell which channel "{ORDERS_QUEUE_URL}" is, so it may be one this run declares',
        ],
        ["messageBusConsumerOrphan", "low", maybeThis],
        ["messageBusUnused", "low", maybeThis],
      ]);
    });

    it("gives only the reason that nothing on the bus was read, when the run declares no queue it could be", () => {
      expect(doubts([send("{ORDERS_QUEUE_URL}")])).toEqual([
        [
          "messageBusProducerOrphan",
          "low",
          "this run didn't read anything that receives on aws_sqs, so it may have missed the consumer",
        ],
      ]);
    });

    it("doesn't doubt a consumer on another bus, or one beside a send that gives its queue", () => {
      const subscriber = consumerSummary({
        name: "Alerts.Topic",
        channel: "AlertsTopic",
        codeScopePath: "src/",
        messageBus: "aws.sns",
      });
      const publisher = producerSummary({
        name: "publishAudit",
        filePath: "src/audit.ts",
        channel: "AuditTopic",
        messageBus: "aws.sns",
      });
      const drained = consumerSummary({
        name: "ProcessFn.Orders",
        channel: "OrdersQueue",
        codeScopePath: "src/",
      });

      expect(
        doubts([send("{ORDERS_QUEUE_URL}"), publisher, subscriber]),
      ).toContainEqual(["messageBusConsumerOrphan", undefined]);
      expect(doubts([send("AuditQueue"), drained])).toEqual([
        ["messageBusProducerOrphan", undefined],
        ["messageBusConsumerOrphan", undefined],
      ]);
    });
  });

  it("still reports a queue consumer on a bus that carries no jobs", () => {
    const findings = checkMessageBus([
      consumerSummary({
        name: "OrdersQueue",
        channel: "OrdersQueue",
        codeScopePath: "src/",
        messageBus: "aws_sqs",
      }),
    ]);
    expect(
      findings.filter((f) => f.kind === "messageBusConsumerOrphan"),
    ).toHaveLength(1);
  });
});
