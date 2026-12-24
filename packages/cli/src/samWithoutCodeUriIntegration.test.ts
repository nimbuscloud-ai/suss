/**
 * One function that sends to a queue and one that drains it, in a SAM
 * template that doesn't give a `CodeUri`, through the pipeline a user
 * runs: extract, read the template, then check. The queue's URL is an
 * environment variable, so the two sides only pair when suss knows which
 * function the sending code is deployed as.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { checkAll } from "@suss/checker";
import { cloudFormationFileToSummaries } from "@suss/contract-cloudformation";
import {
  awsLambdaFramework,
  clearTemplateCache,
} from "@suss/framework-aws-lambda";
import { sqsFramework } from "@suss/framework-aws-sqs";
import { nodeRuntimePack } from "@suss/runtime-node";

import { relativizeSummaryPaths } from "./extract.js";

import type { CheckAllResult } from "@suss/checker";

const SQS_TYPES = `
export declare class SQSClient {
  constructor(config: unknown);
  send(command: unknown): Promise<unknown>;
}
export declare class SendMessageCommand {
  constructor(input: { QueueUrl?: string; MessageBody?: string });
}
`;

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "ES2022",
    moduleResolution: "Bundler",
    strict: true,
    noEmit: true,
  },
  include: ["*.ts"],
});

interface Variation {
  /** A line that says where both functions' code is. Empty leaves it out. */
  location?: string;
  /** The queue `ProcessFn` drains. */
  drains?: "OrdersQueue" | "RefundsQueue";
  /** The field `processOrders` reads off each message. */
  reads?: string;
  /** The handlers' own import and call of a project file. Empty leaves them out. */
  logs?: { importing: string; calling: string } | null;
}

const LOGS = {
  importing: 'import { log } from "./log.js";',
  calling: 'log("enqueue");',
};

const template = ({ location = "", drains = "OrdersQueue" }: Variation) => `
Transform: AWS::Serverless-2016-10-31
Resources:
  OrdersQueue:
    Type: AWS::SQS::Queue
  RefundsQueue:
    Type: AWS::SQS::Queue
  EnqueueFn:
    Type: AWS::Serverless::Function
    Properties:
      Runtime: nodejs20.x
      Handler: orders.enqueueOrder
      ${location}
      Environment:
        Variables:
          ORDERS_QUEUE_URL: !Ref OrdersQueue
          LOG_LEVEL: info
  ProcessFn:
    Type: AWS::Serverless::Function
    Properties:
      Runtime: nodejs20.x
      Handler: orders.processOrders
      ${location}
      Events:
        Orders:
          Type: SQS
          Properties:
            Queue: !GetAtt ${drains}.Arn
`;

const handlers = ({ reads = "orderId", logs = LOGS }: Variation) => `
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
${logs?.importing ?? ""}

const sqs = new SQSClient({});

export async function enqueueOrder(orderId: string) {
  ${logs?.calling ?? ""}
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: process.env.ORDERS_QUEUE_URL,
      MessageBody: JSON.stringify({ orderId }),
    }),
  );
}

export async function processOrders(event: { Records: { body: string }[] }) {
  for (const record of event.Records) {
    const { ${reads} } = JSON.parse(record.body);
    console.log(${reads});
  }
}
`;

const LOG = `
export function log(text: string) {
  if (process.env.LOG_LEVEL !== "silent") {
    console.log(text);
  }
}
`;

const projects: string[] = [];

afterEach(() => {
  for (const project of projects.splice(0)) {
    fs.rmSync(project, { recursive: true, force: true });
  }
  clearTemplateCache();
});

async function check(variation: Variation = {}): Promise<CheckAllResult> {
  const folder = fs.mkdtempSync(
    path.join(os.tmpdir(), "suss-sam-no-code-uri-"),
  );
  projects.push(folder);
  // Summary ids start with the folder's name, and two runs are compared.
  const root = path.join(folder, "orders");
  const files: Record<string, string> = {
    "template.yaml": template(variation),
    "orders.ts": handlers(variation),
    "log.ts": LOG,
    "tsconfig.json": TSCONFIG,
    "node_modules/@aws-sdk/client-sqs/package.json": JSON.stringify({
      name: "@aws-sdk/client-sqs",
      version: "3.0.0",
      types: "index.d.ts",
    }),
    "node_modules/@aws-sdk/client-sqs/index.d.ts": SQS_TYPES,
  };
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  const code = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(root, "tsconfig.json"),
    frameworks: [awsLambdaFramework(), sqsFramework(), nodeRuntimePack()],
    cacheDir: null,
  }).extractAll();
  for (const summary of code) {
    relativizeSummaryPaths(summary, root);
  }

  return checkAll([
    ...code,
    ...cloudFormationFileToSummaries(path.join(root, "template.yaml"), {
      projectRoot: root,
    }),
  ]);
}

/** The orphan findings, each with its queue and how sure suss is. */
const orphans = ({ findings }: CheckAllResult) =>
  findings
    .filter((f) => f.kind.endsWith("Orphan"))
    .map((f) => {
      const semantics = f.boundary.semantics;
      const channel =
        semantics.name === "message-bus" ? semantics.channel : null;
      return `${f.kind} ${channel} ${f.confidence?.level}`;
    });

const onTheQueue = ({ pairs }: CheckAllResult) =>
  pairs.filter(({ key }) => key === "bus:aws_sqs OrdersQueue");

describe("a queue between two SAM functions without a CodeUri", () => {
  it("pairs the send with the consumer, the same as with a CodeUri", async () => {
    const without = await check();
    const withOne = await check({ location: "CodeUri: ./" });

    expect(orphans(without)).toEqual([]);
    expect(onTheQueue(without)).not.toEqual([]);
    expect(onTheQueue(without)).toEqual(onTheQueue(withOne));
    expect(without.findings.map((f) => f.description)).toEqual(
      withOne.findings.map((f) => f.description),
    );
  }, 60_000);

  it("pairs them when the CodeUri is an archive in a bucket, since the handlers say which function they are", async () => {
    const result = await check({
      location: "CodeUri: { Bucket: builds, Key: orders.zip }",
    });

    expect(orphans(result)).toEqual([]);
  }, 60_000);

  it("counts a variable a helper file reads as read", async () => {
    const { findings } = await check();

    expect(findings.filter((f) => f.kind === "boundaryFieldUnused")).toEqual(
      [],
    );
  }, 60_000);

  it("still reports a consumer of a queue that nothing sends to, at high confidence", async () => {
    expect(orphans(await check({ drains: "RefundsQueue" }))).toEqual([
      "messageBusConsumerOrphan RefundsQueue high",
    ]);
  }, 60_000);

  it("still reports a field the send leaves out", async () => {
    const { findings } = await check({ reads: "orderRef" });

    expect(
      findings
        .filter((f) => f.kind === "boundaryFieldUnknown")
        .map((f) => f.description),
    ).toEqual([expect.stringContaining("orderRef")]);
  }, 60_000);

  it("reports that field when the handlers' file imports no other project file", async () => {
    const { findings } = await check({ reads: "orderRef", logs: null });

    expect(findings.map((f) => f.kind)).toContain("boundaryFieldUnknown");
    expect(findings.map((f) => f.kind)).not.toContain("runtimeScopeUnknown");
  }, 60_000);
});
