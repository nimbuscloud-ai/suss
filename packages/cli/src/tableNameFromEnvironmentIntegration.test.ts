// biome-ignore-all lint/suspicious/noTemplateCurlyInString: every `${...}` in a plain string here is the Serverless Framework's syntax or the source of the program under test.

/**
 * A Lambda that builds its DynamoDB table's name from an environment
 * variable, with the file that deploys it, read by `extract` and
 * `contract` and compared by `check`. The table's key is `id` and the
 * code looks an item up by `orderId`, which DynamoDB refuses. So every
 * form has one error, and without it suss didn't tie the code to the
 * table.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runCli } from "./run.js";

let root = "";
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-table-name-"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const FROM_STAGE = "`orders-${process.env.STAGE}`";
const FROM_WHOLE_NAME = "process.env.ORDERS_TABLE";

function lambda(tableName: string, setup = ""): string {
  return `import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
${setup}

export async function handler(event: { pathParameters: { id: string } }) {
  const found = await db.send(
    new GetCommand({ TableName: ${tableName}, Key: { orderId: event.pathParameters.id } }),
  );
  return { statusCode: 200, body: JSON.stringify(found.Item) };
}
`;
}

interface Deployed {
  stage?: string;
  environment: string;
  tableName: string;
}

function serverless({ stage, environment, tableName }: Deployed): string {
  return `service: shop
provider:
  name: aws
  runtime: nodejs22.x
${stage === undefined ? "" : `  stage: ${stage}\n`}  environment:
    ${environment}
functions:
  order:
    handler: src/order.handler
resources:
  Resources:
    Orders:
      Type: AWS::DynamoDB::Table
      Properties:
        TableName: ${tableName}
        AttributeDefinitions:
          - { AttributeName: id, AttributeType: S }
        KeySchema:
          - { AttributeName: id, KeyType: HASH }
`;
}

const template = `AWSTemplateFormatVersion: "2010-09-09"
Transform: AWS::Serverless-2016-10-31
Parameters:
  Stage:
    Type: String
    Default: dev
Resources:
  Orders:
    Type: AWS::DynamoDB::Table
    Properties:
      TableName: !Sub "orders-\${Stage}"
      AttributeDefinitions:
        - { AttributeName: id, AttributeType: S }
      KeySchema:
        - { AttributeName: id, KeyType: HASH }
`;

/** The template with the function in it, whose environment has the table's whole name. */
const templateWithFunction = `${template}  Order:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: .
      Handler: src/order.handler
      Environment:
        Variables:
          ORDERS_TABLE: !Sub "orders-\${Stage}"
`;

const terraform = `variable "stage" {
  type    = string
  default = "dev"
}

resource "aws_dynamodb_table" "orders" {
  name         = "orders-\${var.stage}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }
}
`;

interface Form {
  /** A statement before the handler that `tableName` needs. */
  setup?: string;
  tableName: string;
  source: "serverless" | "cloudformation" | "terraform";
  file: string;
  text: string;
}

const inServerless = (tableName: string, deployed: Deployed): Form => ({
  tableName,
  source: "serverless",
  file: "serverless.yml",
  text: serverless(deployed),
});

const stageOf = "${self:provider.stage}";
const FORMS: Record<string, Form> = {
  "a stage the Serverless file gives": inServerless(FROM_STAGE, {
    stage: "dev",
    environment: `STAGE: ${stageOf}`,
    tableName: `orders-${stageOf}`,
  }),
  "a stage the Serverless command line gives": inServerless(FROM_STAGE, {
    stage: "${opt:stage, 'dev'}",
    environment: `STAGE: ${stageOf}`,
    tableName: `orders-${stageOf}`,
  }),
  "a Terraform variable": {
    tableName: FROM_STAGE,
    source: "terraform",
    file: "main.tf",
    text: terraform,
  },
  "a CloudFormation parameter": {
    tableName: FROM_STAGE,
    source: "cloudformation",
    file: "template.yaml",
    text: template,
  },
  "a whole name with a CloudFormation parameter in it": {
    tableName: FROM_WHOLE_NAME,
    source: "cloudformation",
    file: "template.yaml",
    text: templateWithFunction,
  },
  "a whole name with a stage the file gives": inServerless(FROM_WHOLE_NAME, {
    stage: "dev",
    environment: `ORDERS_TABLE: orders-${stageOf}`,
    tableName: `orders-${stageOf}`,
  }),
  "a whole name with a stage the command line gives": inServerless(
    FROM_WHOLE_NAME,
    {
      stage: "${opt:stage, 'dev'}",
      environment: `ORDERS_TABLE: orders-${stageOf}`,
      tableName: `orders-${stageOf}`,
    },
  ),
  "a whole name the command line gives": inServerless(FROM_WHOLE_NAME, {
    environment: "ORDERS_TABLE: ${opt:table}",
    tableName: "${opt:table}",
  }),
};

/** Every finding of a check over the code and the file that deploys it. */
async function findingsOf({ setup, tableName, source, file, text }: Form) {
  const app = fs.mkdtempSync(path.join(root, "app-"));
  const out = path.join(app, ".suss");
  fs.mkdirSync(path.join(app, "src"));
  fs.writeFileSync(path.join(app, "src/order.ts"), lambda(tableName, setup));
  fs.writeFileSync(path.join(app, file), text);
  fs.writeFileSync(path.join(app, "package.json"), '{ "name": "shop" }');
  fs.writeFileSync(
    path.join(app, "tsconfig.json"),
    '{ "compilerOptions": { "strict": true }, "include": ["src"] }',
  );
  const printed: string[] = [];
  const stdout = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((text) => {
      printed.push(String(text));
      return true;
    });
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const from = process.cwd();
  process.chdir(app);
  try {
    await runCli([
      "extract",
      ...["--lang", "typescript", "-p", "tsconfig.json"],
      ...["-f", "aws-dynamodb", "-f", "node", "-f", "aws-lambda"],
      ...["-o", path.join(out, "code.json")],
    ]);
    await runCli([
      "contract",
      ...["--from", source, source === "terraform" ? "." : file],
      ...["-o", path.join(out, "contract.json")],
    ]);
    printed.length = 0;
    await runCli(["check", "--dir", out, "--json"]);
  } finally {
    process.chdir(from);
    stdout.mockRestore();
    stderr.mockRestore();
  }
  return JSON.parse(printed.join("")).findings.map(
    ({ kind, severity, confidence }: Record<string, unknown>) => ({
      kind,
      severity,
      level: (confidence as { level: string } | undefined)?.level ?? "high",
    }),
  );
}

describe("a table whose name comes from the environment", () => {
  it.each(Object.entries(FORMS))(
    "is checked against the table the file deploys, for %s",
    async (_form, form) => {
      expect(await findingsOf(form)).toEqual([
        { kind: "boundarySelectorMismatch", severity: "error", level: "high" },
      ]);
    },
    60_000,
  );

  it("is checked at low confidence when suss doesn't know the variable behind a gap, and one table fits", async () => {
    const withDefault = inServerless("`orders-${stage}`", {
      stage: "dev",
      environment: `STAGE: ${stageOf}`,
      tableName: `orders-${stageOf}`,
    });

    expect(
      await findingsOf({
        ...withDefault,
        setup: 'const stage = process.env.STAGE ?? "dev";',
      }),
    ).toEqual([
      { kind: "boundarySelectorMismatch", severity: "error", level: "low" },
    ]);
  }, 60_000);
});
