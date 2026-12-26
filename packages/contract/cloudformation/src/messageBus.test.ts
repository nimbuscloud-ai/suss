import { describe, expect, it } from "vitest";

import {
  readMessageBusMetadata,
  readRuntimeContractMetadata,
} from "@suss/behavioral-ir";

import { cloudFormationToSummaries } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const raise = (msg: string): never => {
  throw new Error(msg);
};

function pickProviders(summaries: BehavioralSummary[]): BehavioralSummary[] {
  return summaries.filter(
    (s) =>
      s.kind === "library" &&
      s.identity.boundaryBinding?.semantics.name === "message-bus",
  );
}

/** Consumers with code behind them, leaving out the template's own wires. */
function pickConsumers(summaries: BehavioralSummary[]): BehavioralSummary[] {
  return summaries.filter(
    (s) =>
      s.kind === "consumer" &&
      s.identity.boundaryBinding?.semantics.name === "message-bus" &&
      readMessageBusMetadata(s)?.wiring === undefined,
  );
}

function pickWires(summaries: BehavioralSummary[]): BehavioralSummary[] {
  return summaries.filter(
    (s) => readMessageBusMetadata(s)?.wiring !== undefined,
  );
}

/** The channel each wire delivers to, as `bus channel`. */
function deliveriesOf(summaries: BehavioralSummary[]): string[] {
  return summaries.flatMap((s) =>
    s.transitions.flatMap((t) =>
      t.effects.flatMap((e) =>
        e.type === "interaction" &&
        e.interaction.class === "message-send" &&
        e.binding.semantics.name === "message-bus"
          ? [`${e.binding.semantics.messageBus} ${e.binding.semantics.channel}`]
          : [],
      ),
    ),
  );
}

function channelsOf(summaries: BehavioralSummary[]): (string | null)[] {
  return summaries.map((s) => {
    const semantics = s.identity.boundaryBinding?.semantics;
    return semantics?.name === "message-bus" ? semantics.channel : null;
  });
}

describe("buildMessageBusSummaries", () => {
  it("emits one provider summary per AWS::SQS::Queue", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        DeadLetterQueue: { Type: "AWS::SQS::Queue", Properties: {} },
      },
    });
    const providers = pickProviders(out);
    expect(providers).toHaveLength(2);
    expect(providers.map((p) => p.identity.name).sort()).toEqual([
      "DeadLetterQueue",
      "OrdersQueue",
    ]);
  });

  it("captures FifoQueue + QueueName in metadata", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: {
          Type: "AWS::SQS::Queue",
          Properties: {
            FifoQueue: true,
            QueueName: "orders.fifo",
          },
        },
      },
    });
    const provider = pickProviders(out)[0] ?? raise("no provider");
    expect(provider.metadata?.messageBus).toMatchObject({
      fifoQueue: true,
      physicalName: "orders.fifo",
    });
  });

  it("emits a consumer summary per Lambda Events:SQS event source (SAM)", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrders: {
                Type: "SQS",
                Properties: { Queue: { "Fn::GetAtt": ["OrdersQueue", "Arn"] } },
              },
            },
          },
        },
      },
    });
    const consumers = pickConsumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("OrderProcessor.FromOrders");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      name: "message-bus",
      messageBus: "aws_sqs",
      channel: "OrdersQueue",
    });
    // The Lambda this subscription belongs to, so pairing keeps it
    // away from another Lambda's handler on the same subject.
    expect(consumer.identity.deployableUnit).toEqual({
      deploymentTarget: "lambda",
      instanceName: "OrderProcessor",
    });
  });

  it("threads Lambda CodeUri into consumer's metadata.codeScope", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrders: {
                Type: "SQS",
                Properties: { Queue: { Ref: "OrdersQueue" } },
              },
            },
          },
        },
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.metadata?.codeScope).toEqual({
      kind: "codeUri",
      path: "src/order-processor",
    });
  });

  it("states the consumer's handler entry the way its runtime does", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrdersWorker: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "./",
            Handler: "src/handlers/orders.handler",
            Events: {
              FromOrders: {
                Type: "SQS",
                Properties: { Queue: { Ref: "OrdersQueue" } },
              },
            },
          },
        },
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    const runtime =
      out.find(
        (s) => s.identity.boundaryBinding?.semantics.name === "runtime-config",
      ) ?? raise("no runtime");
    expect(consumer.metadata?.codeScope).toEqual({
      kind: "codeUri",
      path: "",
      entry: "src/handlers/orders",
      entryExport: "handler",
    });
    expect(consumer.metadata?.codeScope).toEqual(runtime.metadata?.codeScope);
  });

  it("emits a consumer summary for AWS::Lambda::EventSourceMapping (raw CFN)", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/order-processor/" },
        },
        OrderEventMapping: {
          Type: "AWS::Lambda::EventSourceMapping",
          Properties: {
            EventSourceArn: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
            FunctionName: { Ref: "OrderProcessor" },
          },
        },
      },
    });
    const consumers = pickConsumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("OrderProcessor.EventSourceMapping");
  });

  it("resolves an EventSourceMapping FunctionName given as Fn::GetAtt", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/order-processor/" },
        },
        OrderEventMapping: {
          Type: "AWS::Lambda::EventSourceMapping",
          Properties: {
            EventSourceArn: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
            FunctionName: { "Fn::GetAtt": ["OrderProcessor", "Arn"] },
          },
        },
      },
    });
    const consumers = pickConsumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("OrderProcessor.EventSourceMapping");
    expect(channelsOf(consumers)).toEqual(["OrdersQueue"]);
  });

  it("resolves an EventSourceMapping FunctionName given as a dotted Fn::GetAtt string", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/order-processor/" },
        },
        OrderEventMapping: {
          Type: "AWS::Lambda::EventSourceMapping",
          Properties: {
            EventSourceArn: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
            FunctionName: { "Fn::GetAtt": "OrderProcessor.Arn" },
          },
        },
      },
    });
    const consumers = pickConsumers(out);
    expect(consumers).toHaveLength(1);
    expect(channelsOf(consumers)).toEqual(["OrdersQueue"]);
  });

  it("resolves a plain SQS ARN string to the queue's logical id segment", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrders: {
                Type: "SQS",
                Properties: {
                  Queue:
                    "arn:aws:sqs:us-east-1:123456789012:external-orders-queue",
                },
              },
            },
          },
        },
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "external-orders-queue",
    });
  });

  it("does not resolve a malformed SQS ARN with an empty account segment", () => {
    // A dropped account segment must not fall through to the bare
    // queue name: that name can coincidentally collide with an
    // unrelated logical id elsewhere in the template.
    const out = cloudFormationToSummaries({
      Resources: {
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrders: {
                Type: "SQS",
                Properties: {
                  Queue: "arn:aws:sqs:us-east-1::external-orders-queue",
                },
              },
            },
          },
        },
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "arn:aws:sqs:us-east-1::external-orders-queue",
    });
  });

  it("does not resolve an ARN naming a different service", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrders: {
                Type: "SQS",
                Properties: {
                  Queue: "arn:aws:sns:us-east-1:123456789012:not-a-queue",
                },
              },
            },
          },
        },
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "arn:aws:sns:us-east-1:123456789012:not-a-queue",
    });
  });

  it("ignores non-SQS event sources", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        ApiHandler: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/api/",
            Events: {
              GetUsers: {
                Type: "Api",
                Properties: { Path: "/users", Method: "GET" },
              },
            },
          },
        },
      },
    });
    expect(pickConsumers(out)).toEqual([]);
  });

  it("ignores Lambdas with no Events block", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        StandaloneFn: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/standalone/" },
        },
      },
    });
    expect(pickConsumers(out)).toEqual([]);
  });

  it("captures envVarTargets on Lambda runtime-config metadata for !Ref env vars", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrderProducer: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-producer/",
            Environment: {
              Variables: {
                ORDERS_QUEUE_URL: { Ref: "OrdersQueue" },
                STATIC_CONFIG: "literal-value",
                ORDERS_ARN: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
              },
            },
          },
        },
      },
    });
    const runtime =
      out.find(
        (s) =>
          s.identity.boundaryBinding?.semantics.name === "runtime-config" &&
          s.identity.name === "OrderProducer",
      ) ?? raise("no runtime");
    const targets = readRuntimeContractMetadata(runtime)?.envVarTargets;
    expect(targets).toMatchObject({
      ORDERS_QUEUE_URL: { kind: "ref", logicalId: "OrdersQueue" },
      ORDERS_ARN: { kind: "ref", logicalId: "OrdersQueue" },
    });
    // STATIC_CONFIG is a string literal, no entry expected.
    expect(targets).not.toHaveProperty("STATIC_CONFIG");
  });

  it("captures what the template sets a variable to, in plain text", () => {
    // A store the code addresses through a variable reaches the name
    // this records, so a drafted document says which table.
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        Rotator: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/rotator/",
            Environment: {
              Variables: {
                API_KEY_SECRET_ID: "prod/app/api-key",
                // `!Sub "orders-${Stage}"` parses to this string.
                ORDERS_TABLE: "orders-${Stage}",
                GREETING: "hello ${!name}",
                ORDERS_QUEUE_URL: { Ref: "OrdersQueue" },
              },
            },
          },
        },
      },
    });
    const runtime =
      out.find(
        (s) =>
          s.identity.boundaryBinding?.semantics.name === "runtime-config" &&
          s.identity.name === "Rotator",
      ) ?? raise("no runtime");

    expect(readRuntimeContractMetadata(runtime)?.envVarValues).toEqual({
      API_KEY_SECRET_ID: "prod/app/api-key",
      ORDERS_TABLE: "orders-{Stage}",
      GREETING: "hello ${!name}",
    });
  });

  it("reads nothing out of an environment block that is not a map", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Malformed: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/malformed/",
            Environment: { Variables: "not-a-map" },
          },
        },
      },
    });
    const runtime =
      out.find(
        (s) => s.identity.boundaryBinding?.semantics.name === "runtime-config",
      ) ?? raise("no runtime");
    const contract = readRuntimeContractMetadata(runtime);

    expect(contract?.envVarValues).toBeUndefined();
    expect(contract?.envVarTargets).toBeUndefined();
  });

  it("records no values for a function whose environment is empty", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Bare: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/bare/" },
        },
      },
    });
    const runtime =
      out.find(
        (s) => s.identity.boundaryBinding?.semantics.name === "runtime-config",
      ) ?? raise("no runtime");

    expect(readRuntimeContractMetadata(runtime)?.envVarValues).toBeUndefined();
  });

  it("skips event sources whose Queue ref can't be resolved", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrders: {
                Type: "SQS",
                Properties: { Queue: null },
              },
            },
          },
        },
      },
    });
    expect(pickConsumers(out)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// EventBridge
// ---------------------------------------------------------------------------

function isEventBridge(summary: BehavioralSummary): boolean {
  const sem = summary.identity.boundaryBinding?.semantics;
  return sem?.name === "message-bus" && sem.messageBus === "eventbridge";
}

function eventBridgeProviders(
  summaries: BehavioralSummary[],
): BehavioralSummary[] {
  return pickProviders(summaries).filter(isEventBridge);
}

function eventBridgeConsumers(
  summaries: BehavioralSummary[],
): BehavioralSummary[] {
  return pickConsumers(summaries).filter(isEventBridge);
}

function resolutionOf(summary: BehavioralSummary): string | undefined {
  return readMessageBusMetadata(summary)?.patternResolution;
}

describe("buildMessageBusSummaries — EventBridge", () => {
  it("emits a provider per (bus, detailType) a raw AWS::Events::Rule routes", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEventBus: { Type: "AWS::Events::EventBus", Properties: {} },
        OrderConsumer: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/order-consumer/" },
        },
        OrderEventsRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventBusName: { Ref: "OrderEventBus" },
            EventPattern: { "detail-type": ["OrderPlaced", "OrderShipped"] },
            Targets: [
              { Arn: { "Fn::GetAtt": ["OrderConsumer", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    expect(
      eventBridgeProviders(out)
        .map((p) => p.identity.name)
        .sort(),
    ).toEqual(["OrderEventBus#OrderPlaced", "OrderEventBus#OrderShipped"]);
  });

  it("emits a consumer per (target, detailType) with the shared channel + codeScope", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEventBus: { Type: "AWS::Events::EventBus", Properties: {} },
        OrderConsumer: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/order-consumer/" },
        },
        OrderEventsRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventBusName: { Ref: "OrderEventBus" },
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [
              { Arn: { "Fn::GetAtt": ["OrderConsumer", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    const consumers = eventBridgeConsumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("OrderConsumer#OrderPlaced");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      name: "message-bus",
      messageBus: "eventbridge",
      channel: "OrderEventBus#OrderPlaced",
    });
    expect(consumer.metadata?.codeScope).toEqual({
      kind: "codeUri",
      path: "src/order-consumer",
    });
    expect(consumer.identity.deployableUnit).toEqual({
      deploymentTarget: "lambda",
      instanceName: "OrderConsumer",
    });
    expect(resolutionOf(consumer)).toBe("exact");
  });

  it('defaults the bus to "default" when EventBusName is omitted', () => {
    const out = cloudFormationToSummaries({
      Resources: {
        DefaultConsumer: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/default-consumer/" },
        },
        DefaultRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [
              { Arn: { "Fn::GetAtt": ["DefaultConsumer", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    expect(eventBridgeProviders(out).map((p) => p.identity.name)).toEqual([
      "default#OrderPlaced",
    ]);
  });

  it("handles SAM Events Type: EventBridgeRule targeting the owning Lambda", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEventBus: { Type: "AWS::Events::EventBus", Properties: {} },
        AuditConsumer: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/audit-consumer/",
            Events: {
              OnOrderPlaced: {
                Type: "EventBridgeRule",
                Properties: {
                  EventBusName: { Ref: "OrderEventBus" },
                  Pattern: { "detail-type": ["OrderPlaced"] },
                },
              },
            },
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("AuditConsumer#OrderPlaced");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrderEventBus#OrderPlaced",
    });
  });

  it("matches a rule with no detail-type by its pattern", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEventBus: { Type: "AWS::Events::EventBus", Properties: {} },
        AuditConsumer: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/audit-consumer/" },
        },
        SourceOnlyRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventBusName: { Ref: "OrderEventBus" },
            EventPattern: { source: ["orders.service"] },
            Targets: [
              { Arn: { "Fn::GetAtt": ["AuditConsumer", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    const consumers = eventBridgeConsumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(resolutionOf(consumer)).toBe("pattern");
    expect(channelsOf([consumer])).toEqual(["OrderEventBus#<pattern>"]);
    expect(readMessageBusMetadata(consumer)?.eventPattern).toEqual({
      sources: ["orders.service"],
    });
    // A provider is for one detail-type, and this pattern lists none.
    expect(eventBridgeProviders(out)).toEqual([]);
  });

  it("marks a rule with no EventPattern at all as unresolvable", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        AuditConsumer: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/audit-consumer/" },
        },
        NoPatternRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            Targets: [
              { Arn: { "Fn::GetAtt": ["AuditConsumer", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");
    expect(resolutionOf(consumer)).toBe("unresolvable");
    expect(readMessageBusMetadata(consumer)?.unresolvableReason).toContain(
      "no EventPattern",
    );
  });

  it("records a content-filter detail-type as unsettled", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEventBus: { Type: "AWS::Events::EventBus", Properties: {} },
        AuditConsumer: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/audit-consumer/",
            Events: {
              OnAnyOrderChange: {
                Type: "EventBridgeRule",
                Properties: {
                  EventBusName: { Ref: "OrderEventBus" },
                  Pattern: { "detail-type": [{ prefix: "Order" }] },
                },
              },
            },
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");
    expect(resolutionOf(consumer)).toBe("pattern");
    expect(readMessageBusMetadata(consumer)?.eventPattern).toEqual({
      unsettled: ["detail-type"],
    });
  });

  it("marks a raw AWS::Events::Rule ScheduleExpression as a schedule", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        ReportGenerator: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/report/" },
        },
        ReportSchedule: {
          Type: "AWS::Events::Rule",
          Properties: {
            ScheduleExpression: "rate(1 day)",
            Targets: [
              { Arn: { "Fn::GetAtt": ["ReportGenerator", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");
    expect(resolutionOf(consumer)).toBe("schedule");
    // A schedule declares no message channel, so no provider.
    expect(eventBridgeProviders(out)).toEqual([]);
  });

  it("marks SAM Events Type: Schedule as a schedule", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        DigestFunction: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/digest/",
            Events: {
              DailyDigest: {
                Type: "Schedule",
                Properties: { Schedule: "rate(1 day)" },
              },
            },
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("DigestFunction.DailyDigest");
    expect(resolutionOf(consumer)).toBe("schedule");
  });

  it("says a rule deployed DISABLED, which invokes nothing until someone turns it on", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        ReportGenerator: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/report/" },
        },
        ReportSchedule: {
          Type: "AWS::Events::Rule",
          Properties: {
            ScheduleExpression: "rate(1 day)",
            State: "DISABLED",
            Targets: [
              { Arn: { "Fn::GetAtt": ["ReportGenerator", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");

    expect(readMessageBusMetadata(consumer)?.enabled).toBe(false);
  });

  it("says a pattern-routed rule deployed DISABLED, the same way a schedule says it", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderHandler: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/orders/" },
        },
        OrderPlacedRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": ["OrderPlaced"] },
            State: "DISABLED",
            Targets: [
              { Arn: { "Fn::GetAtt": ["OrderHandler", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");

    expect(resolutionOf(consumer)).toBe("exact");
    expect(readMessageBusMetadata(consumer)?.enabled).toBe(false);
  });

  it("says a SAM EventBridgeRule event deployed DISABLED", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderHandler: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/orders/",
            Events: {
              OnOrderPlaced: {
                Type: "EventBridgeRule",
                Properties: {
                  Pattern: { "detail-type": ["OrderPlaced"] },
                  State: "DISABLED",
                },
              },
            },
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");

    expect(readMessageBusMetadata(consumer)?.enabled).toBe(false);
  });

  it("says nothing about a pattern-routed rule's enablement when the template says nothing", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderHandler: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/orders/" },
        },
        OrderPlacedRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [
              { Arn: { "Fn::GetAtt": ["OrderHandler", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");

    expect(readMessageBusMetadata(consumer)?.enabled).toBeUndefined();
  });

  it("says nothing about enablement when the template says nothing", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        DigestFunction: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/digest/",
            Events: {
              DailyDigest: {
                Type: "Schedule",
                Properties: { Schedule: "rate(1 day)" },
              },
            },
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");

    expect(readMessageBusMetadata(consumer)?.enabled).toBeUndefined();
  });

  it("says a SAM Schedule event deployed with Enabled false", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        DigestFunction: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/digest/",
            Events: {
              DailyDigest: {
                Type: "Schedule",
                Properties: { Schedule: "rate(1 day)", Enabled: false },
              },
            },
          },
        },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");

    expect(readMessageBusMetadata(consumer)?.enabled).toBe(false);
  });

  it("gives a rule's queue target a wire that takes the channel and delivers to the queue", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEventBus: { Type: "AWS::Events::EventBus", Properties: {} },
        DeadLetter: { Type: "AWS::SQS::Queue", Properties: {} },
        ToQueueRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventBusName: { Ref: "OrderEventBus" },
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [
              { Arn: { "Fn::GetAtt": ["DeadLetter", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    expect(eventBridgeConsumers(out)).toEqual([]);
    expect(channelsOf(eventBridgeProviders(out))).toEqual([
      "OrderEventBus#OrderPlaced",
    ]);
    const wires = pickWires(out);
    expect(wires.map((w) => w.identity.name)).toEqual([
      "ToQueueRule.t1#OrderPlaced",
    ]);
    expect(channelsOf(wires)).toEqual(["OrderEventBus#OrderPlaced"]);
    expect(deliveriesOf(wires)).toEqual(["aws_sqs DeadLetter"]);
    expect(readMessageBusMetadata(wires[0] as BehavioralSummary)).toMatchObject(
      { wiring: "ruleTarget", rule: "ToQueueRule" },
    );
  });

  it("delivers a rule's events to a topic, or forwards them to another bus", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Alerts: { Type: "AWS::SNS::Topic", Properties: {} },
        Archive: { Type: "AWS::Events::EventBus", Properties: {} },
        Machine: { Type: "AWS::StepFunctions::StateMachine", Properties: {} },
        Rule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: {
              source: ["orders"],
              "detail-type": ["OrderPlaced"],
            },
            Targets: [
              { Arn: { Ref: "Alerts" }, Id: "toTopic" },
              { Arn: { "Fn::GetAtt": ["Archive", "Arn"] }, Id: "toBus" },
              { Arn: { Ref: "Machine" } },
            ],
          },
        },
      },
    });
    const wires = pickWires(out);
    expect(wires.map((w) => w.identity.name)).toEqual([
      "Rule.toTopic#OrderPlaced",
      "Rule.toBus#OrderPlaced",
      "Rule.Target2#OrderPlaced",
    ]);
    expect(deliveriesOf(wires)).toEqual([
      "aws.sns Alerts",
      "eventbridge Archive#OrderPlaced",
    ]);
    const forward = wires[1]?.transitions[0]?.effects[0];
    expect(
      forward?.type === "interaction" &&
        forward.interaction.class === "message-send"
        ? forward.interaction.routingKey
        : null,
    ).toBe("orders");
  });

  it("records no forward when the pattern lists no detail-type", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Archive: { Type: "AWS::Events::EventBus", Properties: {} },
        Rule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { source: ["orders"] },
            Targets: [{ Arn: { "Fn::GetAtt": ["Archive", "Arn"] }, Id: "b" }],
          },
        },
      },
    });
    const wires = pickWires(out);
    expect(channelsOf(wires)).toEqual(["default#<pattern>"]);
    expect(deliveriesOf(wires)).toEqual([]);
  });

  it("gives a target's DeadLetterConfig queue a delivery from the rule", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Consumer: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/c/",
            Events: {
              OnOrder: {
                Type: "EventBridgeRule",
                Properties: {
                  Pattern: { "detail-type": ["OrderPlaced"] },
                  DeadLetterConfig: {
                    Arn: { "Fn::GetAtt": ["SamDlq", "Arn"] },
                  },
                },
              },
            },
          },
        },
        SamDlq: { Type: "AWS::SQS::Queue", Properties: {} },
        RuleDlq: { Type: "AWS::SQS::Queue", Properties: {} },
        Rule: {
          Type: "AWS::Events::Rule",
          Properties: {
            ScheduleExpression: "rate(1 hour)",
            Targets: [
              {
                Arn: { "Fn::GetAtt": ["Consumer", "Arn"] },
                Id: "t",
                DeadLetterConfig: { Arn: { "Fn::GetAtt": ["RuleDlq", "Arn"] } },
              },
            ],
          },
        },
      },
    });
    const wires = pickWires(out);
    expect(wires.map((w) => w.identity.name).sort()).toEqual([
      "Consumer.OnOrder.DeadLetterConfig",
      "Rule.t.DeadLetterConfig",
    ]);
    expect(wires.every((w) => w.kind === "library")).toBe(true);
    expect(deliveriesOf(wires).sort()).toEqual([
      "aws_sqs RuleDlq",
      "aws_sqs SamDlq",
    ]);
  });

  it("emits no provider for a rule with no targets at all", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEventBus: { Type: "AWS::Events::EventBus", Properties: {} },
        NoTargetRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventBusName: { Ref: "OrderEventBus" },
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [],
          },
        },
      },
    });
    expect(eventBridgeProviders(out)).toEqual([]);
  });

  it("dedupes provider summaries when two rules route the same channel", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEventBus: { Type: "AWS::Events::EventBus", Properties: {} },
        ConsumerA: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/a/" },
        },
        ConsumerB: {
          Type: "AWS::Serverless::Function",
          Properties: { CodeUri: "src/b/" },
        },
        RuleA: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventBusName: { Ref: "OrderEventBus" },
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [
              { Arn: { "Fn::GetAtt": ["ConsumerA", "Arn"] }, Id: "t1" },
            ],
          },
        },
        RuleB: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventBusName: { Ref: "OrderEventBus" },
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [
              { Arn: { "Fn::GetAtt": ["ConsumerB", "Arn"] }, Id: "t1" },
            ],
          },
        },
      },
    });
    // One provider (deduped by channel), two consumers (one per target).
    expect(eventBridgeProviders(out)).toHaveLength(1);
    expect(eventBridgeConsumers(out)).toHaveLength(2);
  });
});

describe("buildMessageBusSummaries — EventBridge edge shapes", () => {
  const consumerFn = {
    Type: "AWS::Serverless::Function",
    Properties: { CodeUri: "src/consumer/" },
  };

  function ruleTemplate(ruleProps: Record<string, unknown>) {
    return cloudFormationToSummaries({
      Resources: {
        Consumer: consumerFn,
        Rule: {
          Type: "AWS::Events::Rule",
          Properties: {
            Targets: [{ Arn: { "Fn::GetAtt": ["Consumer", "Arn"] }, Id: "t" }],
            ...ruleProps,
          },
        },
      },
    });
  }

  it("resolves an event-bus ARN string to its bus name segment", () => {
    const out = ruleTemplate({
      EventBusName:
        "arn:aws:events:us-east-1:123456789012:event-bus/orders-bus",
      EventPattern: { "detail-type": ["OrderPlaced"] },
    });
    expect(eventBridgeProviders(out)[0]?.identity.name).toBe(
      "orders-bus#OrderPlaced",
    );
  });

  it("uses a literal bus name string as the bus token", () => {
    const out = ruleTemplate({
      EventBusName: "orders-bus",
      EventPattern: { "detail-type": ["OrderPlaced"] },
    });
    expect(eventBridgeProviders(out)[0]?.identity.name).toBe(
      "orders-bus#OrderPlaced",
    );
  });

  it("records a pattern that also filters on detail", () => {
    const out = ruleTemplate({
      EventPattern: {
        "detail-type": ["OrderPlaced"],
        detail: { status: ["paid"] },
      },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");
    expect(
      readMessageBusMetadata(consumer)?.eventPattern?.filtersOtherFields,
    ).toBe(true);
  });

  it("records a non-array detail-type as unsettled", () => {
    const out = ruleTemplate({
      EventPattern: { "detail-type": "OrderPlaced" },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");
    expect(readMessageBusMetadata(consumer)?.eventPattern?.unsettled).toEqual([
      "detail-type",
    ]);
  });

  it("records an empty detail-type array as unsettled", () => {
    const out = ruleTemplate({
      EventPattern: { "detail-type": [] },
    });
    const consumer = eventBridgeConsumers(out)[0] ?? raise("no consumer");
    expect(resolutionOf(consumer)).toBe("pattern");
  });

  it("resolves a target Arn given as short-form GetAtt string", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Consumer: consumerFn,
        Rule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [{ Arn: { "Fn::GetAtt": "Consumer.Arn" }, Id: "t" }],
          },
        },
      },
    });
    expect(eventBridgeConsumers(out)).toHaveLength(1);
  });

  it("gives a target missing from the template a wire that delivers nowhere suss reads", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Rule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [{ Arn: { "Fn::GetAtt": ["Ghost", "Arn"] }, Id: "t" }],
          },
        },
      },
    });
    expect(eventBridgeConsumers(out)).toHaveLength(0);
    const wires = pickWires(out);
    expect(channelsOf(wires)).toEqual(["default#OrderPlaced"]);
    expect(deliveriesOf(wires)).toEqual([]);
  });

  it("skips malformed target entries without an Arn", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Consumer: consumerFn,
        Rule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": ["OrderPlaced"] },
            Targets: [null, { Id: "no-arn" }, "bogus"],
          },
        },
      },
    });
    expect(eventBridgeConsumers(out)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Subject channels on rule-fed SQS consumers
// ---------------------------------------------------------------------------

function sqsConsumerTemplate(rules: Record<string, unknown>) {
  return {
    Resources: {
      OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
      OrderProcessor: {
        Type: "AWS::Serverless::Function",
        Properties: {
          CodeUri: "src/order-processor/",
          Events: {
            FromOrders: {
              Type: "SQS",
              Properties: { Queue: { "Fn::GetAtt": ["OrdersQueue", "Arn"] } },
            },
          },
        },
      },
      ...rules,
    },
  };
}

function singleSubjectRule(detailTypes: string[], eventBusName?: unknown) {
  return {
    Type: "AWS::Events::Rule",
    Properties: {
      ...(eventBusName !== undefined ? { EventBusName: eventBusName } : {}),
      EventPattern: { "detail-type": detailTypes },
      Targets: [
        { Id: "orders", Arn: { "Fn::GetAtt": ["OrdersQueue", "Arn"] } },
      ],
    },
  };
}

describe("buildMessageBusSummaries: subject channels", () => {
  it("names the consumer channel after the one detail-type routed into its queue", () => {
    const out = cloudFormationToSummaries(
      sqsConsumerTemplate({ OrdersRule: singleSubjectRule(["order.placed"]) }),
    );
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      name: "message-bus",
      messageBus: "aws_sqs",
      channel: "default#order.placed",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      queue: "OrdersQueue",
      subject: "order.placed",
      eventBus: "default",
    });
  });

  it("keeps the queue-id channel on the provider even when its consumer takes the subject", () => {
    const out = cloudFormationToSummaries(
      sqsConsumerTemplate({ OrdersRule: singleSubjectRule(["order.placed"]) }),
    );
    const provider = pickProviders(out)[0] ?? raise("no provider");
    expect(provider.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrdersQueue",
    });
  });

  it("keeps the queue-id channel when one rule routes several detail-types", () => {
    const out = cloudFormationToSummaries(
      sqsConsumerTemplate({
        OrdersRule: singleSubjectRule(["order.placed", "order.canceled"]),
      }),
    );
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrdersQueue",
    });
    expect(consumer.metadata?.messageBus).not.toHaveProperty("subject");
  });

  it("keeps the queue-id channel when two rules route different subjects into the queue", () => {
    const out = cloudFormationToSummaries(
      sqsConsumerTemplate({
        PlacedRule: singleSubjectRule(["order.placed"]),
        CanceledRule: singleSubjectRule(["order.canceled"]),
      }),
    );
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrdersQueue",
    });
  });

  it("takes the subject when two rules route the same detail-type", () => {
    const out = cloudFormationToSummaries(
      sqsConsumerTemplate({
        PlacedRule: singleSubjectRule(["order.placed"]),
        MirrorRule: singleSubjectRule(["order.placed"]),
      }),
    );
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "default#order.placed",
    });
  });

  it("ignores rules whose pattern does not reduce to exact detail-types", () => {
    const out = cloudFormationToSummaries(
      sqsConsumerTemplate({
        FilterRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": [{ prefix: "order." }] },
            Targets: [
              { Id: "orders", Arn: { "Fn::GetAtt": ["OrdersQueue", "Arn"] } },
            ],
          },
        },
      }),
    );
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrdersQueue",
    });
  });

  it("ignores scheduled rules when collecting queue subjects", () => {
    const out = cloudFormationToSummaries(
      sqsConsumerTemplate({
        Nightly: {
          Type: "AWS::Events::Rule",
          Properties: {
            ScheduleExpression: "rate(1 day)",
            EventPattern: { "detail-type": ["order.placed"] },
            Targets: [
              { Id: "orders", Arn: { "Fn::GetAtt": ["OrdersQueue", "Arn"] } },
            ],
          },
        },
      }),
    );
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrdersQueue",
    });
  });

  it("names the EventSourceMapping consumer channel after the routed subject", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Lambda::Function",
          Properties: { Code: {} },
        },
        Mapping: {
          Type: "AWS::Lambda::EventSourceMapping",
          Properties: {
            EventSourceArn: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
            FunctionName: { Ref: "OrderProcessor" },
          },
        },
        OrdersRule: singleSubjectRule(["order.placed"]),
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "default#order.placed",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      queue: "OrdersQueue",
      subject: "order.placed",
    });
  });

  it("carries the routing bus in the consumer channel so an EventBridge producer pairs", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        AppBus: { Type: "AWS::Events::EventBus", Properties: {} },
        ...sqsConsumerTemplate({
          OrdersRule: singleSubjectRule(["order.placed"], { Ref: "AppBus" }),
        }).Resources,
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "AppBus#order.placed",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      queue: "OrdersQueue",
      subject: "order.placed",
      eventBus: "AppBus",
    });
  });

  it("keeps the queue-id channel when two buses route the same detail-type into the queue", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        AppBus: { Type: "AWS::Events::EventBus", Properties: {} },
        ...sqsConsumerTemplate({
          AppRule: singleSubjectRule(["order.placed"], { Ref: "AppBus" }),
          DefaultRule: singleSubjectRule(["order.placed"]),
        }).Resources,
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrdersQueue",
    });
    expect(consumer.metadata?.messageBus).not.toHaveProperty("subject");
  });

  it("resolves a queue target given as a plain SQS ARN", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        ...sqsConsumerTemplate({}).Resources,
        OrdersRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": ["order.placed"] },
            Targets: [
              {
                Id: "orders",
                Arn: "arn:aws:sqs:us-east-1:111122223333:OrdersQueue",
              },
            ],
          },
        },
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "default#order.placed",
    });
  });

  it("declares the routed subject as a provider when the rule's only target is a queue", () => {
    const out = cloudFormationToSummaries(
      sqsConsumerTemplate({ OrdersRule: singleSubjectRule(["order.placed"]) }),
    );
    const channels = channelsOf(pickProviders(out));
    expect(channels).toContain("default#order.placed");
    expect(channels).toContain("OrdersQueue");
  });

  it("does not lend a rule target's dead-letter queue the routed subject", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrdersDlq: { Type: "AWS::SQS::Queue", Properties: {} },
        DlqProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/dlq-processor/",
            Events: {
              FromDlq: {
                Type: "SQS",
                Properties: { Queue: { "Fn::GetAtt": ["OrdersDlq", "Arn"] } },
              },
            },
          },
        },
        OrdersRule: {
          Type: "AWS::Events::Rule",
          Properties: {
            EventPattern: { "detail-type": ["order.placed"] },
            Targets: [
              {
                Id: "orders",
                Arn: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
                DeadLetterConfig: {
                  Arn: { "Fn::GetAtt": ["OrdersDlq", "Arn"] },
                },
              },
            ],
          },
        },
      },
    });
    const consumer = pickConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrdersDlq",
    });
    expect(consumer.metadata?.messageBus).not.toHaveProperty("subject");
  });
});

// ---------------------------------------------------------------------------
// SNS
// ---------------------------------------------------------------------------

function isSns(summary: BehavioralSummary): boolean {
  const sem = summary.identity.boundaryBinding?.semantics;
  return sem?.name === "message-bus" && sem.messageBus === "aws.sns";
}

function snsProviders(summaries: BehavioralSummary[]): BehavioralSummary[] {
  return pickProviders(summaries).filter(isSns);
}

function snsConsumers(summaries: BehavioralSummary[]): BehavioralSummary[] {
  return pickConsumers(summaries).filter(isSns);
}

const orderProcessor = {
  Type: "AWS::Serverless::Function",
  Properties: { CodeUri: "src/order-processor/" },
};

describe("buildMessageBusSummaries — SNS", () => {
  it("emits one provider summary per AWS::SNS::Topic", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        Alerts: { Type: "AWS::SNS::Topic", Properties: {} },
      },
    });
    const providers = snsProviders(out);
    expect(providers).toHaveLength(2);
    expect(providers.map((p) => p.identity.name).sort()).toEqual([
      "Alerts",
      "OrderEvents",
    ]);
  });

  it("captures FifoTopic + TopicName in metadata", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: {
          Type: "AWS::SNS::Topic",
          Properties: { FifoTopic: true, TopicName: "order-events.fifo" },
        },
      },
    });
    const provider = snsProviders(out)[0] ?? raise("no provider");
    expect(provider.metadata?.messageBus).toMatchObject({
      fifoTopic: true,
      physicalName: "order-events.fifo",
    });
  });

  it("emits a consumer for a standalone Protocol lambda Subscription, channelled on the topic", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        OrderProcessor: orderProcessor,
        ToOrderProcessor: {
          Type: "AWS::SNS::Subscription",
          Properties: {
            TopicArn: { Ref: "OrderEvents" },
            Protocol: "lambda",
            Endpoint: { "Fn::GetAtt": ["OrderProcessor", "Arn"] },
          },
        },
      },
    });
    const consumers = snsConsumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("OrderProcessor.ToOrderProcessor");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      name: "message-bus",
      messageBus: "aws.sns",
      channel: "OrderEvents",
    });
    expect(consumer.identity.deployableUnit).toEqual({
      deploymentTarget: "lambda",
      instanceName: "OrderProcessor",
    });
    expect(consumer.metadata?.codeScope).toEqual({
      kind: "codeUri",
      path: "src/order-processor",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      subscription: "ToOrderProcessor",
      patternResolution: "exact",
    });
  });

  it("emits an equivalent consumer for an inline Protocol lambda Subscription on the topic", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: {
          Type: "AWS::SNS::Topic",
          Properties: {
            Subscription: [
              {
                Protocol: "lambda",
                Endpoint: { "Fn::GetAtt": ["OrderProcessor", "Arn"] },
              },
            ],
          },
        },
        OrderProcessor: orderProcessor,
      },
    });
    const consumers = snsConsumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      name: "message-bus",
      messageBus: "aws.sns",
      channel: "OrderEvents",
    });
    expect(consumer.identity.deployableUnit).toEqual({
      deploymentTarget: "lambda",
      instanceName: "OrderProcessor",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      patternResolution: "exact",
    });
  });

  it("subscribes the function for a SAM Events Type: SNS entry", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrderEvents: {
                Type: "SNS",
                Properties: { Topic: { Ref: "OrderEvents" } },
              },
            },
          },
        },
      },
    });
    const consumers = snsConsumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("OrderProcessor.FromOrderEvents");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrderEvents",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      patternResolution: "exact",
    });
  });

  it("says a SqsSubscription: true event consumes through a queue SAM manages", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrderEvents: {
                Type: "SNS",
                Properties: {
                  Topic: { Ref: "OrderEvents" },
                  SqsSubscription: true,
                },
              },
            },
          },
        },
      },
    });
    const consumer = snsConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "OrderEvents",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      deliveredThrough: "aws_sqs",
      queue: "<sam-managed>",
    });
  });

  it("says which declared queue a map-form SqsSubscription routes through", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        OrderQueue: { Type: "AWS::SQS::Queue", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrderEvents: {
                Type: "SNS",
                Properties: {
                  Topic: { Ref: "OrderEvents" },
                  SqsSubscription: {
                    QueueArn: { "Fn::GetAtt": ["OrderQueue", "Arn"] },
                    QueueUrl: { Ref: "OrderQueue" },
                  },
                },
              },
            },
          },
        },
      },
    });
    const consumer = snsConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.metadata?.messageBus).toMatchObject({
      deliveredThrough: "aws_sqs",
      queue: "OrderQueue",
    });
  });

  it("adds no delivery keys to a direct SNS subscription", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrderEvents: {
                Type: "SNS",
                Properties: { Topic: { Ref: "OrderEvents" } },
              },
            },
          },
        },
      },
    });
    const consumer = snsConsumers(out)[0] ?? raise("no consumer");
    const metadata = consumer.metadata?.messageBus as Record<string, unknown>;
    expect(metadata.deliveredThrough).toBeUndefined();
    expect(metadata.queue).toBeUndefined();
  });

  it("does not resolve a malformed SNS ARN with an empty region segment", () => {
    // A dropped region segment must not fall through to the bare
    // topic name: that name can coincidentally collide with an
    // unrelated logical id elsewhere in the template.
    const out = cloudFormationToSummaries({
      Resources: {
        OrderProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/order-processor/",
            Events: {
              FromOrderEvents: {
                Type: "SNS",
                Properties: { Topic: "arn:aws:sns::123456789012:order-events" },
              },
            },
          },
        },
      },
    });
    const consumer = snsConsumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "arn:aws:sns::123456789012:order-events",
    });
  });

  it("marks a Protocol lambda subscription with a FilterPolicy as unresolvable, naming the policy", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        OrderProcessor: orderProcessor,
        ToOrderProcessor: {
          Type: "AWS::SNS::Subscription",
          Properties: {
            TopicArn: { Ref: "OrderEvents" },
            Protocol: "lambda",
            Endpoint: { "Fn::GetAtt": ["OrderProcessor", "Arn"] },
            FilterPolicy: { eventType: ["order.placed"] },
          },
        },
      },
    });
    const consumer = snsConsumers(out)[0] ?? raise("no consumer");
    expect(readMessageBusMetadata(consumer)?.patternResolution).toBe(
      "unresolvable",
    );
    expect(readMessageBusMetadata(consumer)?.unresolvableReason).toContain(
      "FilterPolicy",
    );
  });

  it("skips a subscription protocol that isn't lambda or sqs", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        ToOncall: {
          Type: "AWS::SNS::Subscription",
          Properties: {
            TopicArn: { Ref: "OrderEvents" },
            Protocol: "email",
            Endpoint: "oncall@example.com",
          },
        },
      },
    });
    expect(pickConsumers(out)).toEqual([]);
  });

  it("skips a Protocol lambda subscription whose Endpoint can't be resolved", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        OrderProcessor: orderProcessor,
        ToOrderProcessor: {
          Type: "AWS::SNS::Subscription",
          Properties: {
            TopicArn: { Ref: "OrderEvents" },
            Protocol: "lambda",
            Endpoint: null,
          },
        },
      },
    });
    expect(snsConsumers(out)).toEqual([]);
  });

  it("skips a Protocol lambda subscription whose Endpoint names a resource missing from the template", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        ToGhost: {
          Type: "AWS::SNS::Subscription",
          Properties: {
            TopicArn: { Ref: "OrderEvents" },
            Protocol: "lambda",
            Endpoint: { "Fn::GetAtt": ["Ghost", "Arn"] },
          },
        },
      },
    });
    expect(snsConsumers(out)).toEqual([]);
  });

  describe("Protocol sqs bridges into the queue's own consumer", () => {
    function snsFedQueueTemplate(subscriptionProps: Record<string, unknown>) {
      return {
        Resources: {
          OrderEvents: { Type: "AWS::SNS::Topic", Properties: {} },
          OrdersQueue: { Type: "AWS::SQS::Queue", Properties: {} },
          OrderProcessor: {
            Type: "AWS::Serverless::Function",
            Properties: {
              CodeUri: "src/order-processor/",
              Events: {
                FromOrders: {
                  Type: "SQS",
                  Properties: {
                    Queue: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
                  },
                },
              },
            },
          },
          ToOrdersQueue: {
            Type: "AWS::SNS::Subscription",
            Properties: {
              TopicArn: { Ref: "OrderEvents" },
              Protocol: "sqs",
              Endpoint: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
              ...subscriptionProps,
            },
          },
        },
      };
    }

    it("gives a Protocol sqs subscription a wire from the topic to the queue, not a consumer", () => {
      const out = cloudFormationToSummaries(snsFedQueueTemplate({}));
      expect(snsConsumers(out)).toEqual([]);
      const wires = pickWires(out);
      expect(channelsOf(wires)).toEqual(["OrderEvents"]);
      expect(deliveriesOf(wires)).toEqual(["aws_sqs OrdersQueue"]);
    });

    it("routes the queue's Lambda consumer onto the topic's channel", () => {
      const out = cloudFormationToSummaries(snsFedQueueTemplate({}));
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        name: "message-bus",
        messageBus: "aws_sqs",
        channel: "OrderEvents",
      });
      expect(consumer.metadata?.messageBus).toMatchObject({
        queue: "OrdersQueue",
      });
    });

    it("keeps the queue's own channel when the subscription declares a FilterPolicy", () => {
      const out = cloudFormationToSummaries(
        snsFedQueueTemplate({ FilterPolicy: { eventType: ["order.placed"] } }),
      );
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        channel: "OrdersQueue",
      });
    });

    it("keeps the queue's own channel when two subscriptions feed different topics into it", () => {
      const template = snsFedQueueTemplate({});
      const out = cloudFormationToSummaries({
        Resources: {
          ...template.Resources,
          OtherEvents: { Type: "AWS::SNS::Topic", Properties: {} },
          AlsoToOrdersQueue: {
            Type: "AWS::SNS::Subscription",
            Properties: {
              TopicArn: { Ref: "OtherEvents" },
              Protocol: "sqs",
              Endpoint: { "Fn::GetAtt": ["OrdersQueue", "Arn"] },
            },
          },
        },
      });
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        channel: "OrdersQueue",
      });
    });

    it("keeps the queue's own channel when a rule and a subscription both route into it", () => {
      const template = snsFedQueueTemplate({});
      const out = cloudFormationToSummaries({
        Resources: {
          ...template.Resources,
          OrdersRule: singleSubjectRule(["order.placed"]),
        },
      });
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        channel: "OrdersQueue",
      });
    });
  });
});

// ---------------------------------------------------------------------------
// S3
// ---------------------------------------------------------------------------

function isS3(summary: BehavioralSummary): boolean {
  const sem = summary.identity.boundaryBinding?.semantics;
  return sem?.name === "message-bus" && sem.messageBus === "s3";
}

function s3Providers(summaries: BehavioralSummary[]): BehavioralSummary[] {
  return pickProviders(summaries).filter(isS3);
}

function s3Consumers(summaries: BehavioralSummary[]): BehavioralSummary[] {
  return pickConsumers(summaries).filter(isS3);
}

const imageProcessor = {
  Type: "AWS::Serverless::Function",
  Properties: { CodeUri: "src/image-processor/" },
};

describe("buildMessageBusSummaries: S3", () => {
  it("does not emit a provider for a bucket with no NotificationConfiguration", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Assets: { Type: "AWS::S3::Bucket", Properties: {} },
      },
    });
    expect(s3Providers(out)).toEqual([]);
  });

  it("emits one provider summary per AWS::S3::Bucket with a notification", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            NotificationConfiguration: {
              LambdaConfigurations: [
                {
                  Event: "s3:ObjectCreated:*",
                  Function: { "Fn::GetAtt": ["ImageProcessor", "Arn"] },
                },
              ],
            },
          },
        },
        ImageProcessor: imageProcessor,
      },
    });
    const providers = s3Providers(out);
    expect(providers).toHaveLength(1);
    expect(providers[0]?.identity.name).toBe("Uploads");
  });

  it("emits a provider for a bucket whose only notification is a TopicConfiguration", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            NotificationConfiguration: {
              TopicConfigurations: [
                { Event: "s3:ObjectCreated:*", Topic: { Ref: "UploadEvents" } },
              ],
            },
          },
        },
        UploadEvents: { Type: "AWS::SNS::Topic", Properties: {} },
      },
    });
    const providers = s3Providers(out);
    expect(providers).toHaveLength(1);
    expect(providers[0]?.identity.name).toBe("Uploads");
  });

  it("emits a provider for a bucket whose only notification target never resolves", () => {
    // Gating counts the raw notification entry, not whether its target
    // resolves: the bucket really does declare the wiring, even when
    // the Function it names is missing from this template.
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            NotificationConfiguration: {
              LambdaConfigurations: [
                {
                  Event: "s3:ObjectCreated:*",
                  Function: { "Fn::GetAtt": ["Ghost", "Arn"] },
                },
              ],
            },
          },
        },
      },
    });
    const providers = s3Providers(out);
    expect(providers).toHaveLength(1);
    expect(providers[0]?.identity.name).toBe("Uploads");
    expect(s3Consumers(out)).toEqual([]);
  });

  it("captures BucketName in metadata", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            BucketName: "my-uploads",
            NotificationConfiguration: {
              LambdaConfigurations: [
                {
                  Event: "s3:ObjectCreated:*",
                  Function: { "Fn::GetAtt": ["ImageProcessor", "Arn"] },
                },
              ],
            },
          },
        },
        ImageProcessor: imageProcessor,
      },
    });
    const provider = s3Providers(out)[0] ?? raise("no provider");
    expect(provider.metadata?.messageBus).toMatchObject({
      physicalName: "my-uploads",
    });
  });

  it("emits a consumer for a LambdaConfiguration, channelled on the bucket", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            NotificationConfiguration: {
              LambdaConfigurations: [
                {
                  Event: "s3:ObjectCreated:*",
                  Function: { "Fn::GetAtt": ["ImageProcessor", "Arn"] },
                },
              ],
            },
          },
        },
        ImageProcessor: imageProcessor,
      },
    });
    const consumers = s3Consumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe(
      "ImageProcessor.Uploads.LambdaConfiguration0",
    );
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      name: "message-bus",
      messageBus: "s3",
      channel: "Uploads",
    });
    expect(consumer.identity.deployableUnit).toEqual({
      deploymentTarget: "lambda",
      instanceName: "ImageProcessor",
    });
    expect(consumer.metadata?.codeScope).toEqual({
      kind: "codeUri",
      path: "src/image-processor",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      notification: "Uploads.LambdaConfiguration0",
      events: ["s3:ObjectCreated:*"],
      patternResolution: "exact",
    });
  });

  it("subscribes the function for a SAM Events Type: S3 entry", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: { Type: "AWS::S3::Bucket", Properties: {} },
        ImageProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/image-processor/",
            Events: {
              FromUploads: {
                Type: "S3",
                Properties: {
                  Bucket: { Ref: "Uploads" },
                  Events: "s3:ObjectCreated:*",
                },
              },
            },
          },
        },
      },
    });
    const consumers = s3Consumers(out);
    expect(consumers).toHaveLength(1);
    const consumer = consumers[0] ?? raise("no consumer");
    expect(consumer.identity.name).toBe("ImageProcessor.FromUploads");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "Uploads",
    });
    expect(consumer.metadata?.messageBus).toMatchObject({
      notification: "FromUploads",
      events: ["s3:ObjectCreated:*"],
      patternResolution: "exact",
    });
    // The bucket resource itself declares no NotificationConfiguration
    // of its own (SAM injects one at transform time), but it still
    // gets a provider: the Bucket resource is right here in the
    // template, and without one every SAM-wired bucket would report a
    // producer orphan the day an S3 producer pack ships.
    const providers = s3Providers(out);
    expect(providers).toHaveLength(1);
    expect(providers[0]?.identity.name).toBe("Uploads");
  });

  it("does not emit a provider for a SAM Type: S3 event whose Bucket isn't declared in this template", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        ImageProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/image-processor/",
            Events: {
              FromUploads: {
                Type: "S3",
                Properties: {
                  Bucket: { Ref: "ExternalUploads" },
                  Events: "s3:ObjectCreated:*",
                },
              },
            },
          },
        },
      },
    });
    expect(s3Providers(out)).toEqual([]);
    expect(s3Consumers(out)).toHaveLength(1);
  });

  it("resolves a plain S3 ARN string to the bucket's logical id segment", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        ImageProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/image-processor/",
            Events: {
              FromUploads: {
                Type: "S3",
                Properties: {
                  Bucket: "arn:aws:s3:::external-uploads-bucket",
                  Events: "s3:ObjectCreated:*",
                },
              },
            },
          },
        },
      },
    });
    const consumer = s3Consumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "external-uploads-bucket",
    });
  });

  it("strips an object key from an S3 ARN, keeping the bucket as the channel", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        ImageProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/image-processor/",
            Events: {
              FromUploads: {
                Type: "S3",
                Properties: {
                  Bucket:
                    "arn:aws:s3:::external-uploads-bucket/incoming/photo.jpg",
                  Events: "s3:ObjectCreated:*",
                },
              },
            },
          },
        },
      },
    });
    const consumer = s3Consumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "external-uploads-bucket",
    });
  });

  it("does not resolve an S3 ARN carrying a region segment", () => {
    // An S3 ARN never includes a region; one that does is malformed and
    // must not fall through to a bare bucket name.
    const out = cloudFormationToSummaries({
      Resources: {
        ImageProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/image-processor/",
            Events: {
              FromUploads: {
                Type: "S3",
                Properties: {
                  Bucket: "arn:aws:s3:us-east-1::external-uploads-bucket",
                  Events: "s3:ObjectCreated:*",
                },
              },
            },
          },
        },
      },
    });
    const consumer = s3Consumers(out)[0] ?? raise("no consumer");
    expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
      channel: "arn:aws:s3:us-east-1::external-uploads-bucket",
    });
  });

  it("marks a LambdaConfiguration with a Filter as unresolvable, naming the filter", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            NotificationConfiguration: {
              LambdaConfigurations: [
                {
                  Event: "s3:ObjectCreated:*",
                  Function: { "Fn::GetAtt": ["ImageProcessor", "Arn"] },
                  Filter: {
                    S3Key: { Rules: [{ Name: "prefix", Value: "uploads/" }] },
                  },
                },
              ],
            },
          },
        },
        ImageProcessor: imageProcessor,
      },
    });
    const consumer = s3Consumers(out)[0] ?? raise("no consumer");
    expect(readMessageBusMetadata(consumer)?.patternResolution).toBe(
      "unresolvable",
    );
    expect(readMessageBusMetadata(consumer)?.unresolvableReason).toContain(
      "Filter",
    );
  });

  it("skips a LambdaConfiguration whose Function names a resource missing from the template", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            NotificationConfiguration: {
              LambdaConfigurations: [
                {
                  Event: "s3:ObjectCreated:*",
                  Function: { "Fn::GetAtt": ["Ghost", "Arn"] },
                },
              ],
            },
          },
        },
      },
    });
    expect(s3Consumers(out)).toEqual([]);
  });

  it("skips a LambdaConfiguration whose Function can't be resolved", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            NotificationConfiguration: {
              LambdaConfigurations: [
                { Event: "s3:ObjectCreated:*", Function: null },
              ],
            },
          },
        },
      },
    });
    expect(s3Consumers(out)).toEqual([]);
  });

  it("skips malformed entries in LambdaConfigurations, QueueConfigurations, and TopicConfigurations", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: {
          Type: "AWS::S3::Bucket",
          Properties: {
            NotificationConfiguration: {
              LambdaConfigurations: [null],
              QueueConfigurations: [null],
              TopicConfigurations: [null],
            },
          },
        },
      },
    });
    expect(s3Providers(out)).toEqual([]);
    expect(s3Consumers(out)).toEqual([]);
  });

  it("carries an array Events value on a SAM Type: S3 entry as a list", () => {
    const out = cloudFormationToSummaries({
      Resources: {
        Uploads: { Type: "AWS::S3::Bucket", Properties: {} },
        ImageProcessor: {
          Type: "AWS::Serverless::Function",
          Properties: {
            CodeUri: "src/image-processor/",
            Events: {
              FromUploads: {
                Type: "S3",
                Properties: {
                  Bucket: { Ref: "Uploads" },
                  Events: ["s3:ObjectCreated:Put", "s3:ObjectRemoved:*"],
                },
              },
            },
          },
        },
      },
    });
    const consumer = s3Consumers(out)[0] ?? raise("no consumer");
    expect(consumer.metadata?.messageBus).toMatchObject({
      events: ["s3:ObjectCreated:Put", "s3:ObjectRemoved:*"],
    });
  });

  describe("QueueConfiguration bridges into the queue's own consumer", () => {
    function s3FedQueueTemplate(configProps: Record<string, unknown>) {
      return {
        Resources: {
          Uploads: {
            Type: "AWS::S3::Bucket",
            Properties: {
              NotificationConfiguration: {
                QueueConfigurations: [
                  {
                    Event: "s3:ObjectCreated:*",
                    Queue: { "Fn::GetAtt": ["UploadsQueue", "Arn"] },
                    ...configProps,
                  },
                ],
              },
            },
          },
          UploadsQueue: { Type: "AWS::SQS::Queue", Properties: {} },
          ImageProcessor: {
            Type: "AWS::Serverless::Function",
            Properties: {
              CodeUri: "src/image-processor/",
              Events: {
                FromUploadsQueue: {
                  Type: "SQS",
                  Properties: {
                    Queue: { "Fn::GetAtt": ["UploadsQueue", "Arn"] },
                  },
                },
              },
            },
          },
        },
      };
    }

    it("gives a QueueConfiguration a wire from the bucket to the queue, not a consumer", () => {
      const out = cloudFormationToSummaries(s3FedQueueTemplate({}));
      expect(s3Consumers(out)).toEqual([]);
      const wires = pickWires(out);
      expect(channelsOf(wires)).toEqual(["Uploads"]);
      expect(deliveriesOf(wires)).toEqual(["aws_sqs UploadsQueue"]);
    });

    it("routes the queue's Lambda consumer onto the bucket's channel", () => {
      const out = cloudFormationToSummaries(s3FedQueueTemplate({}));
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        name: "message-bus",
        messageBus: "aws_sqs",
        channel: "Uploads",
      });
      expect(consumer.metadata?.messageBus).toMatchObject({
        queue: "UploadsQueue",
      });
    });

    it("keeps the queue's own channel when the QueueConfiguration declares a Filter", () => {
      const out = cloudFormationToSummaries(
        s3FedQueueTemplate({
          Filter: { S3Key: { Rules: [{ Name: "prefix", Value: "uploads/" }] } },
        }),
      );
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        channel: "UploadsQueue",
      });
    });

    it("keeps the queue's own channel when the QueueConfiguration's Queue can't be resolved to a declared SQS queue", () => {
      const out = cloudFormationToSummaries(
        s3FedQueueTemplate({ Queue: { Ref: "Ghost" } }),
      );
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        channel: "UploadsQueue",
      });
    });

    it("keeps the queue's own channel when a bucket QueueConfiguration and a rule both route into it", () => {
      const template = s3FedQueueTemplate({});
      const out = cloudFormationToSummaries({
        Resources: {
          ...template.Resources,
          UploadsRule: {
            Type: "AWS::Events::Rule",
            Properties: {
              EventPattern: { "detail-type": ["upload.finished"] },
              Targets: [
                {
                  Id: "uploads",
                  Arn: { "Fn::GetAtt": ["UploadsQueue", "Arn"] },
                },
              ],
            },
          },
        },
      });
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        channel: "UploadsQueue",
      });
    });

    it("keeps the queue's own channel when a rule, an SNS subscription, and a bucket all route into it", () => {
      const template = s3FedQueueTemplate({});
      const out = cloudFormationToSummaries({
        Resources: {
          ...template.Resources,
          UploadsRule: {
            Type: "AWS::Events::Rule",
            Properties: {
              EventPattern: { "detail-type": ["upload.finished"] },
              Targets: [
                {
                  Id: "uploads",
                  Arn: { "Fn::GetAtt": ["UploadsQueue", "Arn"] },
                },
              ],
            },
          },
          UploadEvents: { Type: "AWS::SNS::Topic", Properties: {} },
          ToUploadsQueue: {
            Type: "AWS::SNS::Subscription",
            Properties: {
              TopicArn: { Ref: "UploadEvents" },
              Protocol: "sqs",
              Endpoint: { "Fn::GetAtt": ["UploadsQueue", "Arn"] },
            },
          },
        },
      });
      const consumer = pickConsumers(out)[0] ?? raise("no consumer");
      expect(consumer.identity.boundaryBinding?.semantics).toMatchObject({
        channel: "UploadsQueue",
      });
    });
  });

  describe("TopicConfiguration is a wire from the bucket to the topic", () => {
    it("takes the bucket's channel and delivers to the topic", () => {
      const out = cloudFormationToSummaries({
        Resources: {
          Uploads: {
            Type: "AWS::S3::Bucket",
            Properties: {
              NotificationConfiguration: {
                TopicConfigurations: [
                  {
                    Event: "s3:ObjectCreated:*",
                    Topic: { Ref: "UploadEvents" },
                  },
                ],
              },
            },
          },
          UploadEvents: { Type: "AWS::SNS::Topic", Properties: {} },
        },
      });
      expect(s3Consumers(out)).toEqual([]);
      const wires = pickWires(out);
      expect(wires).toHaveLength(1);
      const wire = wires[0] ?? raise("no wire");
      expect(wire.kind).toBe("consumer");
      expect(wire.identity.name).toBe("Uploads.TopicConfiguration0");
      expect(wire.identity.boundaryBinding?.semantics).toMatchObject({
        name: "message-bus",
        messageBus: "s3",
        channel: "Uploads",
      });
      expect(wire.identity.deployableUnit).toBeUndefined();
      expect(deliveriesOf(wires)).toEqual(["aws.sns UploadEvents"]);
      expect(wire.metadata?.messageBus).toEqual({
        notification: "Uploads.TopicConfiguration0",
        events: ["s3:ObjectCreated:*"],
        wiring: "notification",
      });
    });

    it("skips a TopicConfiguration whose Topic names a resource missing from the template", () => {
      const out = cloudFormationToSummaries({
        Resources: {
          Uploads: {
            Type: "AWS::S3::Bucket",
            Properties: {
              NotificationConfiguration: {
                TopicConfigurations: [
                  { Event: "s3:ObjectCreated:*", Topic: { Ref: "Ghost" } },
                ],
              },
            },
          },
        },
      });
      expect(s3Consumers(out)).toEqual([]);
    });
  });
});
