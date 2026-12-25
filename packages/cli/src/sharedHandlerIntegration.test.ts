/**
 * A client that passes its response to a function other clients use too,
 * next to a document that says what each route sends. The function tests
 * a 422, and neither route here sends one. That says nothing about these
 * two clients, since a third one can be what the test is for. A status
 * the client tests in its own body is still its own.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  formatCondition,
  parseSummaries,
  readWrapperMetadata,
} from "@suss/behavioral-ir";

import { quietly } from "./__fixtures__/quietly.js";

import type { BehavioralSummary, Finding } from "@suss/behavioral-ir";

const DOCUMENT = `openapi: 3.1.0
info: { title: orders, version: "1" }
paths:
  /orders/{id}:
    get:
      operationId: showOrder
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok } }
  /orders/{id}/lines:
    get:
      operationId: listLines
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok } }
`;

interface Program {
  language: "typescript" | "python" | "ruby";
  packs: string[];
  /** The server, which sends a 200 from both routes. */
  server: Record<string, string>;
  client: Record<string, string>;
  /** The client that tests a 409 in its own body. */
  loadLines: string;
  /** The file `handle` is written in. */
  handleIn: string;
  /** The test on 422 in `handle`, and what replaces it to give `handle` more paths than a client takes on. */
  manyPaths: [test: string, replacement: string];
}

/** A line for each of 17 flags. */
const perFlag = (line: (flag: string) => string): string =>
  Array.from({ length: 17 }, (_, at) => line(`f${at}`)).join("\n");

const PROGRAMS: Program[] = [
  {
    language: "typescript",
    packs: ["express", "fetch"],
    server: {
      "src/server.ts": `
import express from "express";
const app = express();
app.get("/orders/:id", (req, res) => { res.json({ id: req.params.id }); });
app.get("/orders/:id/lines", (req, res) => { res.json([]); });
`,
    },
    client: {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          lib: ["ES2022", "DOM"],
        },
        include: ["src"],
      }),
      "package.json": JSON.stringify({
        name: "shop",
        dependencies: { express: "^5.0.0" },
      }),
      "src/handle.ts": `
export async function handle(response: Response) {
  if (response.status === 422) {
    return null;
  }
  return response.json();
}
`,
      "src/client.ts": `
import { handle } from "./handle";
export async function loadOrder(id: string) {
  return handle(await fetch(\`/orders/\${id}\`));
}
export async function loadLines(id: string) {
  const response = await fetch(\`/orders/\${id}/lines\`);
  const lines = await handle(response);
  if (response.status === 409) {
    return [];
  }
  return lines;
}
`,
    },
    loadLines: "loadLines",
    handleIn: "src/handle.ts",
    manyPaths: [
      `  if (response.status === 422) {
    return null;
  }`,
      `  if (response.status === 404) {
${perFlag((flag) => `    if (flags.${flag}) { throw new Error("${flag}"); }`)}
  }`,
    ],
  },
  {
    language: "python",
    packs: ["fastapi", "requests"],
    server: {
      "server.py": `
from fastapi import FastAPI

app = FastAPI()

@app.get("/orders/{order_id}")
def show_order():
    return {"id": 1}

@app.get("/orders/{order_id}/lines")
def list_lines():
    return []
`,
    },
    client: {
      "handle.py": `
def handle(response):
    if response.status_code == 422:
        return None
    return response.json()
`,
      "client.py": `
import requests

from handle import handle

def load_order(order_id):
    return handle(requests.get(f"/orders/{order_id}"))

def load_lines(order_id):
    response = requests.get(f"/orders/{order_id}/lines")
    lines = handle(response)
    if response.status_code == 409:
        return []
    return lines
`,
    },
    loadLines: "load_lines",
    handleIn: "handle.py",
    manyPaths: [
      `    if response.status_code == 422:
        return None`,
      `    if response.status_code == 404:
${perFlag((flag) => `        if flags["${flag}"]:\n            raise RuntimeError("${flag}")`)}`,
    ],
  },
  {
    language: "ruby",
    packs: ["rails", "faraday"],
    server: {
      "config/routes.rb": `
Rails.application.routes.draw do
  get "/orders/:id", to: "orders#show"
  get "/orders/:id/lines", to: "orders#lines"
end
`,
      "app/controllers/orders_controller.rb": `
class OrdersController < ActionController::API
  def show
    render json: { id: params[:id] }, status: :ok
  end

  def lines
    render json: [], status: :ok
  end
end
`,
    },
    client: {
      "lib/orders_client.rb": `
require "faraday"

class OrdersClient
  def load_order(id)
    handle(Faraday.get("/orders/#{id}"))
  end

  def load_lines(id)
    response = Faraday.get("/orders/#{id}/lines")
    lines = handle(response)
    return [] if response.status == 409

    lines
  end

  private

  def handle(response)
    return nil if response.status == 422

    JSON.parse(response.body)
  end
end
`,
    },
    loadLines: "load_lines",
    handleIn: "lib/orders_client.rb",
    manyPaths: [
      "    return nil if response.status == 422",
      `    if response.status == 404
${perFlag((flag) => `      raise "${flag}" if flags[:${flag}]`)}
    end`,
    ],
  },
];

let root = "";
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-shared-handler-"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

interface Run {
  /** The folder the summaries are in. */
  out: string;
  code: string;
}

async function extract(
  { language, packs }: Pick<Program, "language" | "packs">,
  files: Record<string, string>,
): Promise<Run> {
  const app = fs.mkdtempSync(path.join(root, "app-"));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
    fs.writeFileSync(path.join(app, file), text);
  }
  const out = path.join(app, ".out");
  const code = path.join(out, "code.json");
  expect(
    await quietly([
      ...["extract", "--lang", language, "--dir", app, "--no-cache"],
      ...packs.flatMap((pack) => ["-f", pack]),
      ...["-o", code],
    ]),
  ).toBe(0);
  return { out, code };
}

async function addDocument({ out }: Run): Promise<void> {
  const document = path.join(out, "..", "openapi.yaml");
  fs.writeFileSync(document, DOCUMENT);
  expect(
    await quietly([
      ...["contract", "--from", "openapi", document],
      ...["-o", path.join(out, "spec.json")],
    ]),
  ).toBe(0);
}

/** Each finding of these kinds, as the function and the status. The default is the kinds about a status the consumer tests. */
async function statusFindings(
  { out }: Run,
  ...kinds: string[]
): Promise<string[]> {
  const wanted =
    kinds.length > 0
      ? kinds
      : ["deadConsumerBranch", "consumerContractViolation"];
  const report = path.join(out, "..", "report.json");
  await quietly(["check", "--dir", out, "--json", "-o", report]);
  const { findings, pairs } = JSON.parse(fs.readFileSync(report, "utf8")) as {
    findings: Finding[];
    pairs: unknown[];
  };
  expect(pairs.length).toBeGreaterThanOrEqual(2);
  return findings
    .filter(({ kind }) => wanted.includes(kind))
    .map(
      ({ kind, consumer, description }) =>
        `${kind} ${consumer.summary.split("::").pop()} ${description.match(/\d{3}/)?.[0]}`,
    );
}

function summariesOf({ code }: Run): BehavioralSummary[] {
  return parseSummaries(JSON.parse(fs.readFileSync(code, "utf8")));
}

/** Each status that a helper tests on a path of the client, with the helper and its file. */
function testsInHelpers(run: Run, client: string): string[] {
  const tested = summariesOf(run)
    .filter(({ identity }) => identity.name === client)
    .flatMap(({ transitions }) => transitions)
    .flatMap((path) => readWrapperMetadata(path)?.tested ?? []);
  const lines = tested.flatMap(({ from, conditions }) =>
    conditions.map((condition) => {
      const status = formatCondition(condition).match(/\d{3}/)?.[0];
      return `${status ?? "others"} in ${from.name} (${from.file})`;
    }),
  );
  return [...new Set(lines)].sort();
}

/** The same summaries as an earlier version wrote them, without the note on what a helper tests. */
function withoutTheField(run: Run): void {
  const summaries = summariesOf(run).map((summary) => ({
    ...summary,
    transitions: summary.transitions.map(
      ({ metadata: _metadata, ...transition }) => transition,
    ),
  }));
  fs.writeFileSync(run.code, JSON.stringify(summaries));
}

describe.each(PROGRAMS)("a handler that $language clients share", (program) => {
  it("gives a finding for the status a client tests itself, next to a server", async () => {
    const run = await extract(program, {
      ...program.server,
      ...program.client,
    });

    expect(await statusFindings(run)).toEqual([
      `deadConsumerBranch ${program.loadLines} 409`,
    ]);
  });

  it("gives a finding for the status a client tests itself, next to a document", async () => {
    const run = await extract(program, program.client);
    await addDocument(run);

    expect(new Set(await statusFindings(run))).toEqual(
      new Set([
        `consumerContractViolation ${program.loadLines} 409`,
        `deadConsumerBranch ${program.loadLines} 409`,
      ]),
    );
  });

  it("reads a summary without the field the way it always did", async () => {
    const run = await extract(program, {
      ...program.server,
      ...program.client,
    });
    withoutTheField(run);

    expect(await statusFindings(run)).toHaveLength(3);
  });

  it("says in the summary which test the handler makes, and in which file", async () => {
    const run = await extract(program, program.client);

    expect(testsInHelpers(run, program.loadLines)).toEqual([
      `422 in handle (${program.handleIn})`,
    ]);
  });
});

/** A TypeScript client that gives `.then` the handler's name and nothing else. */
const BY_NAME = `
import { handle } from "./handle";
export function loadOrder(id: string) {
  return fetch(\`/orders/\${id}\`).then(handle);
}
export function loadLines(id: string) {
  return fetch(\`/orders/\${id}/lines\`).then(handle);
}
`;

describe("a handler that .then gets by its name", () => {
  it("is what makes the test, so no route is blamed for a status it doesn't send", async () => {
    const program = PROGRAMS[0] as Program;
    const run = await extract(program, {
      ...program.server,
      ...program.client,
      "src/client.ts": BY_NAME,
    });

    expect(testsInHelpers(run, "loadOrder")).toEqual([
      "422 in handle (src/handle.ts)",
    ]);
    expect(await statusFindings(run)).toEqual([]);
  });
});

/** The program's client, with more paths through `handle` than a client takes on. */
function withManyPaths({ client, handleIn, manyPaths }: Program) {
  const written = client[handleIn] as string;
  expect(written).toContain(manyPaths[0]);
  return { ...client, [handleIn]: written.replace(...manyPaths) };
}

describe.each(PROGRAMS)(
  "a $language handler with more paths than a client takes on",
  (program) => {
    it("keeps the status the handler tests, and says that other tests are left out", async () => {
      const run = await extract(program, withManyPaths(program));

      expect(testsInHelpers(run, program.loadLines)).toEqual([
        `404 in handle (${program.handleIn})`,
        `others in handle (${program.handleIn})`,
      ]);
    });
  },
);

describe("more paths than a client takes on, next to a server", () => {
  const program = PROGRAMS[0] as Program;
  const requestHelper = `
async function get(path: string) {
  const response = await fetch(path);
${program.manyPaths[1]}
  return response.json();
}
export async function loadOrder(id: string) {
  return get(\`/orders/\${id}\`);
}
`;

  it.each([
    ["a handler", withManyPaths(program), ["loadOrder"]],
    [
      "a handler that .then gets",
      { ...withManyPaths(program), "src/client.ts": BY_NAME },
      ["loadOrder"],
    ],
    [
      "a request helper",
      { ...program.client, "src/client.ts": requestHelper },
      ["get", "loadOrder"],
    ],
  ])(
    "gives a finding for the status %s doesn't handle, and none for the one it does",
    async (_what, client, inFunctions) => {
      const run = await extract(program, {
        ...client,
        "src/server.ts": `
import express from "express";
const app = express();
app.get("/orders/:id", (req, res) => {
  if (req.query.gone) { return res.status(404).json({}); }
  if (req.query.busy) { return res.status(503).json({}); }
  res.json({ id: req.params.id });
});
app.get("/orders/:id/lines", (req, res) => { res.json([]); });
`,
      });

      expect(await statusFindings(run, "unhandledProviderCase")).toEqual(
        inFunctions.map((name) => `unhandledProviderCase ${name} 503`),
      );
    },
  );
});

describe("a request helper that passes the response to a handler", () => {
  const client = {
    ...PROGRAMS[0]?.client,
    "src/client.ts": `
import { handle } from "./handle";
async function get(path: string) {
  const response = await fetch(path);
  if (response.status === 410) {
    return null;
  }
  return handle(response);
}
export async function loadOrder(id: string) {
  return get(\`/orders/\${id}\`);
}
export async function loadLines(id: string) {
  return get(\`/orders/\${id}/lines\`);
}
`,
  };

  it("says which of the two makes each test, and gives no finding for either", async () => {
    const program = { language: "typescript" as const, packs: ["fetch"] };
    const run = await extract(program, client);
    await addDocument(run);

    expect(testsInHelpers(run, "loadOrder")).toEqual([
      "410 in get (src/client.ts)",
      "422 in handle (src/handle.ts)",
    ]);
    expect(await statusFindings(run)).toEqual([]);
  });
});
