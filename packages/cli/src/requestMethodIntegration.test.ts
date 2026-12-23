/**
 * One handler that serves several methods and tests the method itself,
 * with a client for each method, read and compared the way `suss check`
 * does it. Each client should be compared with the responses for the
 * method it sends, bodies included, and with nothing the handler sends to
 * the others.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { checkAll } from "@suss/checker";
import { webFetchPack } from "@suss/client-web";
import {
  awsLambdaFramework,
  clearTemplateCache,
} from "@suss/framework-aws-lambda";
import { nextjsFramework } from "@suss/framework-nextjs";

import type { PatternPack } from "@suss/extractor";

const NEXT_ROUTE = "pages/api/orders.ts";

let root = "";
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-request-method-"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** What a check over the files reports, each as its severity, its kind and the client it is about. */
async function findingsOf(
  framework: PatternPack,
  files: Record<string, string>,
): Promise<string[]> {
  const app = fs.mkdtempSync(path.join(root, "app-"));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
    fs.writeFileSync(path.join(app, file), text);
  }
  fs.writeFileSync(
    path.join(app, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
      },
      include: ["**/*.ts"],
    }),
  );
  clearTemplateCache();
  const summaries = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(app, "tsconfig.json"),
    frameworks: [framework, webFetchPack()],
    cacheDir: null,
  }).extractAll();
  return checkAll(summaries).findings.map(
    ({ severity, kind, consumer }) =>
      `${severity} ${kind} ${consumer.summary.split("::")[1]}`,
  );
}

/** A client that sends `method` and reads `field` off a success. */
function client(name: string, url: string, method: string, field: string) {
  return `
    export async function ${name}() {
      const response = await fetch(${url}, { method: "${method}" });
      if (!response.ok) {
        throw new Error("failed");
      }
      const body = await response.json();
      return body.${field};
    }
  `;
}

describe("a pages API route that serves GET and POST", () => {
  const GET = `res.status(200).json({ name: "Ada" })`;
  const POST = "res.status(201).json({ created: true })";

  const BODIES: Record<string, string> = {
    "if and else": `if (req.method === "POST") { ${POST}; } else { ${GET}; }`,
    "an early refusal": `
      if (req.method !== "GET" && req.method !== "POST") {
        return res.status(405).end();
      }
      if (req.method === "POST") {
        return ${POST};
      }
      return ${GET};`,
    "a switch": `
      switch (req.method) {
        case "GET":
          return ${GET};
        case "POST":
          return ${POST};
        default:
          return res.status(405).end();
      }`,
  };
  const TABLE = `
    const run = handlers[req.method as "GET" | "POST"];
    if (!run) {
      return res.status(405).end();
    }
    return run(req, res);`;

  const route = (body: string): string => `
    import type { NextApiRequest, NextApiResponse } from "next";

    const handlers = {
      GET: (req: NextApiRequest, res: NextApiResponse) => ${GET},
      POST: (req: NextApiRequest, res: NextApiResponse) => ${POST},
    };

    export default function handler(req: NextApiRequest, res: NextApiResponse) {
      ${body}
    }
  `;

  it.each(Object.entries(BODIES))(
    "reports nothing for a client of each method, through %s",
    async (_, body) => {
      const found = await findingsOf(nextjsFramework(), {
        [NEXT_ROUTE]: route(body),
        "lib/client.ts":
          client("load", '"/api/orders"', "GET", "name") +
          client("create", '"/api/orders"', "POST", "created"),
      });

      expect(found).toEqual([]);
    },
  );

  it("says it couldn't tell what a table of handlers sends", async () => {
    const found = await findingsOf(nextjsFramework(), {
      [NEXT_ROUTE]: route(TABLE),
      "lib/client.ts":
        client("load", '"/api/orders"', "GET", "name") +
        client("create", '"/api/orders"', "POST", "created"),
    });

    expect(found).toEqual([
      "info lowConfidence load",
      "info lowConfidence create",
    ]);
  });

  it("reports a client that reads the field another method gets", async () => {
    const found = await findingsOf(nextjsFramework(), {
      [NEXT_ROUTE]: route(BODIES["if and else"] ?? ""),
      "lib/client.ts": client("load", '"/api/orders"', "GET", "created"),
    });

    expect(found.length).toBeGreaterThan(0);
    expect(found.every((one) => one.startsWith("error "))).toBe(true);
  });
});

describe("a Lambda function with an event for each method", () => {
  const LOGIN = `return { statusCode: 401, body: JSON.stringify({ error: "login" }) };`;
  const GET = `
    const id = event.pathParameters?.id;
    if (id === "0") {
      return { statusCode: 404, body: JSON.stringify({ error: "missing" }) };
    }
    return { statusCode: 200, body: JSON.stringify({ id }) };`;
  const POST =
    "return { statusCode: 201, body: JSON.stringify({ created: true }) };";

  const template = (event: string): string => `
AWSTemplateFormatVersion: "2010-09-09"
Transform: AWS::Serverless-2016-10-31
Resources:
  OrdersFunction:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: .
      Handler: orders.handler
      Events:
        GetOrder:
          Type: ${event}
          Properties: { Path: "/orders/{id}", Method: GET }
        CreateOrder:
          Type: ${event}
          Properties: { Path: /orders, Method: POST }
`;

  const handler = (body: string): string => `
    export const handler = async (event: any) => {
      if (!event.headers.authorization) { ${LOGIN} }
      ${body}
    };
  `;

  const CLIENTS = `
    export async function loadOrder(id: string) {
      const response = await fetch(\`/orders/\${id}\`);
      if (response.status === 401) {
        throw new Error("login");
      }
      if (response.status === 404) {
        return null;
      }
      const body = await response.json();
      return body.id;
    }

    export async function createOrder() {
      const response = await fetch("/orders", { method: "POST" });
      if (response.status === 401) {
        throw new Error("login");
      }
      const body = await response.json();
      return body.created;
    }
  `;

  const HTTP = "event.requestContext.http.method";

  it.each([
    [
      "an HTTP API's method",
      "HttpApi",
      `if (${HTTP} === "POST") { ${POST} } ${GET}`,
    ],
    [
      "a REST API's method",
      "Api",
      `if (event.httpMethod === "POST") { ${POST} } ${GET}`,
    ],
    [
      "a switch",
      "HttpApi",
      `switch (${HTTP}) { case "POST": { ${POST} } case "GET": { ${GET} } default: return { statusCode: 405, body: "" }; }`,
    ],
    [
      "an early refusal",
      "Api",
      `if (event.httpMethod !== "GET" && event.httpMethod !== "POST") { return { statusCode: 405, body: "" }; }
       if (event.httpMethod === "POST") { ${POST} } ${GET}`,
    ],
    [
      "the route key",
      "HttpApi",
      `switch (event.routeKey) { case "POST /orders": { ${POST} } case "GET /orders/{id}": { ${GET} } default: return { statusCode: 400, body: "" }; }`,
    ],
    [
      "the route's own path",
      "Api",
      `if (event.resource === "/orders") { ${POST} } ${GET}`,
    ],
    [
      "the path the request used",
      "HttpApi",
      `const { rawPath } = event; if (rawPath === "/orders") { ${POST} } ${GET}`,
    ],
  ])(
    "reports nothing for a client of each event, through %s",
    async (_, event, body) => {
      const found = await findingsOf(awsLambdaFramework(), {
        "template.yaml": template(event),
        "orders.ts": handler(body),
        "web/client.ts": CLIENTS,
      });

      expect(found).toEqual([]);
    },
  );

  it("reports a client that reads the field another event gets", async () => {
    const found = await findingsOf(awsLambdaFramework(), {
      "template.yaml": template("HttpApi"),
      "orders.ts": handler(`if (${HTTP} === "POST") { ${POST} } ${GET}`),
      "web/client.ts": client("create", '"/orders"', "POST", "id"),
    });

    expect(found).toContain("error misreadProviderResponse create");
  });
});
