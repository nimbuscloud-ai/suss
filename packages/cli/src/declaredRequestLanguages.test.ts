/**
 * One HTTP client library declared once with `@suss/recognize`, called
 * the same way from TypeScript, Python and Ruby. Each adapter hands the
 * request hook the ops over its own facts and builds a client unit from
 * every request the hook reads, so the three languages have to give the
 * same requests.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { extractPythonProject } from "@suss/adapter-python";
import { extractRubyProject } from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
} from "@suss/recognize";
import { createTestProject } from "@suss/test-project";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { RequestClaim } from "@suss/extractor";

// Ruby has no imports, so the library is its own constant, which each
// origin lists beside the module. A client is built with a base URL.
const RELAY = ["relayhttp", "Relayhttp"];

const REQUESTS = httpRequests({
  client: anyOf(
    imported({ from: RELAY, named: ["*"] }),
    constructedFrom({ from: RELAY, named: ["Session", "Relayhttp"] }),
  ),
})
  .methods({
    get: { sends: "GET", url: { at: 0 } },
    request: { sends: { from: { at: 0 } }, url: { at: 1 } },
    prepare: {
      sends: { from: { at: 0 } },
      url: { at: 1 },
      sentBy: { chained: "dispatch" },
      parts: { json: "body", header: "headers" },
    },
    build: {
      sends: { from: { at: 0 } },
      url: { at: 1 },
      body: { at: 2 },
      sentBy: { passedTo: "transmit", at: 0 },
    },
    post: { sends: "POST", url: { at: 0 }, parts: { with_body: "body" } },
  })
  .baseUrl({ at: 0, joins: "appended" })
  .response({ statusCode: ["status"], body: ["body"] })
  .example('relayhttp.get("/orders")');

const HOOKS = requestRecognizersOf([REQUESTS]);

const TYPESCRIPT = `
  import * as relayhttp from "relayhttp";
  import { Session } from "relayhttp";

  export function list() {
    return relayhttp.get("/orders");
  }

  export function remove() {
    return relayhttp.request("DELETE", "/orders/1");
  }

  export function based() {
    const session = new Session("https://api.example.com/v1");
    return session.get("users");
  }

  export function unread(url: string) {
    return relayhttp.get(url);
  }

  export class Resource {
    constructor(private base: string) {}

    fetchAll() {
      return relayhttp.get(\`/v2\${this.base}\`);
    }
  }

  export const users = new Resource("/users");
  export const orders = new Resource("/orders");

  export function chained(order: object) {
    return relayhttp
      .prepare("PATCH", "/orders/3")
      .json(order)
      .header("X-Trace", "on")
      .dispatch();
  }

  export function kept(order: object) {
    const pending = relayhttp.prepare("PUT", "/orders/4");
    return pending.json(order).dispatch();
  }

  export function passed(order: object) {
    const req = relayhttp.build("POST", "/orders/5", JSON.stringify(order));
    return relayhttp.transmit(req);
  }

  export function passedInPlace() {
    return relayhttp.transmit(relayhttp.build("DELETE", "/orders/6").signed());
  }

  export function partsFirst(order: object) {
    return relayhttp.with_body(order).post("/orders/7");
  }

  export function forwarded(pending: relayhttp.Pending) {
    return relayhttp.transmit(pending);
  }

  export function checked(order: object) {
    const response = relayhttp.prepare("POST", "/orders/8").json(order).dispatch();
    if (response.status === 404) {
      return null;
    }
    return response.body;
  }
`;

const LIBRARY = `
  export declare function get(url: string): unknown;
  export declare function request(method: string, url: string): unknown;
  export declare function prepare(method: string, url: string): Pending;
  export declare function build(method: string, url: string, body?: string): Pending;
  export declare function transmit(request: Pending): unknown;
  export declare function with_body(body: object): Pending;
  export declare class Session {
    constructor(base: string);
    get(url: string): unknown;
  }
  export interface Pending {
    json(body: object): Pending;
    header(name: string, value: string): Pending;
    signed(): Pending;
    dispatch(): Reply;
    post(url: string): unknown;
  }
  export interface Reply {
    status: number;
    body: unknown;
  }
`;

const PYTHON = `
import json

import relayhttp
from relayhttp import Session


def list_orders():
    return relayhttp.get("/orders")


def remove():
    return relayhttp.request("DELETE", "/orders/1")


def based():
    session = Session("https://api.example.com/v1")
    return session.get("users")


def unread(url):
    return relayhttp.get(url)


class Resource:
    def __init__(self, base):
        self.base = base

    def fetch_all(self):
        return relayhttp.get(f"/v2{self.base}")


users = Resource("/users")
orders = Resource("/orders")


def chained(order):
    return (
        relayhttp.prepare("PATCH", "/orders/3")
        .json(order)
        .header("X-Trace", "on")
        .dispatch()
    )


def kept(order):
    pending = relayhttp.prepare("PUT", "/orders/4")
    return pending.json(order).dispatch()


def passed(order):
    req = relayhttp.build("POST", "/orders/5", json.dumps(order))
    return relayhttp.transmit(req)


def passed_in_place():
    return relayhttp.transmit(relayhttp.build("DELETE", "/orders/6").signed())


def parts_first(order):
    return relayhttp.with_body(order).post("/orders/7")


def forwarded(pending):
    return relayhttp.transmit(pending)


def checked(order):
    response = relayhttp.prepare("POST", "/orders/8").json(order).dispatch()
    if response.status == 404:
        return None
    return response.body
`;

const RUBY = `
module Store
  def self.list
    Relayhttp.get("/orders")
  end

  def self.remove
    Relayhttp.request("DELETE", "/orders/1")
  end

  def self.based
    session = Relayhttp.new("https://api.example.com/v1")
    session.get("users")
  end

  def self.unread(url)
    Relayhttp.get(url)
  end

  class Resource
    def initialize(base)
      @base = base
    end

    def fetch_all
      Relayhttp.get("/v2#{@base}")
    end
  end

  USERS = Resource.new("/users")
  ORDERS = Resource.new("/orders")

  def self.chained(order)
    Relayhttp
      .prepare("PATCH", "/orders/3")
      .json(order)
      .header("X-Trace", "on")
      .dispatch
  end

  def self.kept(order)
    pending = Relayhttp.prepare("PUT", "/orders/4")
    pending.json(order).dispatch
  end

  def self.passed(order)
    req = Relayhttp.build("POST", "/orders/5", JSON.generate(order))
    Relayhttp.transmit(req)
  end

  def self.passed_in_place
    Relayhttp.transmit(Relayhttp.build("DELETE", "/orders/6").signed)
  end

  def self.parts_first(order)
    Relayhttp.with_body(order).post("/orders/7")
  end

  def self.forwarded(pending)
    Relayhttp.transmit(pending)
  end

  def self.checked(order)
    response = Relayhttp.prepare("POST", "/orders/8").json(order).dispatch
    return nil if response.status == 404
    response.body
  end
end
`;

let root: string;

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-declared-requests-")),
  );
  fs.mkdirSync(path.join(root, "store"));
  fs.writeFileSync(path.join(root, "store/__init__.py"), PYTHON);
  fs.mkdirSync(path.join(root, "lib/store"), { recursive: true });
  fs.writeFileSync(path.join(root, "lib/store.rb"), RUBY);
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Each client unit's request as method, path and host, in one order for every language. */
function requestsOf(summaries: readonly BehavioralSummary[]): string[] {
  return summaries
    .filter((summary) => summary.kind === "client")
    .map((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? `${semantics.method} ${semantics.path ?? "-"} ${semantics.host ?? "-"}`
        : "not a request";
    })
    .sort();
}

/**
 * Each part a claim read, as its request, the part, the call that set
 * it, the encoding and what was passed, the way every language writes it.
 */
function partsOf(claims: readonly RequestClaim[]): string[] {
  const read = claims.flatMap(({ method, path, read: { parts } }) =>
    (parts ?? []).map(({ part, setBy, encoding, value }) =>
      [
        `${method} ${path}:`,
        part,
        setBy ?? "argument",
        encoding ?? "-",
        value?.evaluated?.() ?? value?.source?.() ?? "-",
      ].join(" "),
    ),
  );
  return [...new Set(read)].sort();
}

/** What one language read: each client unit's request, and the parts its claims read. */
interface Read {
  readonly requests: string[];
  readonly parts: string[];
}

/** The pack, with its request hooks keeping every claim they read in `claims`. */
function packKeeping(claims: RequestClaim[]) {
  return {
    name: "relay",
    protocol: "http",
    discovery: [],
    requestRecognizers: HOOKS.map((hook) =>
      Object.assign((call: unknown, ctx: unknown) => {
        const read = hook(call, ctx);
        claims.push(...(read ?? []));
        return read;
      }, hook),
    ),
  };
}

async function typescriptRequests(): Promise<Read> {
  const claims: RequestClaim[] = [];
  const project = createTestProject();
  project.createSourceFile(
    "/node_modules/relayhttp/package.json",
    JSON.stringify({ name: "relayhttp", types: "index.d.ts" }),
  );
  project.createSourceFile("/node_modules/relayhttp/index.d.ts", LIBRARY);
  project.createSourceFile("/store.ts", TYPESCRIPT);
  const adapter = createTypeScriptAdapter({
    project,
    frameworks: [
      {
        ...packKeeping(claims),
        languages: ["typescript"],
        terminals: [
          {
            kind: "return",
            match: { type: "returnStatement" },
            extraction: {},
          },
        ],
        inputMapping: { type: "positionalParams", params: [] },
      },
    ],
  });
  const requests = requestsOf(await adapter.extractAll());
  return { requests, parts: partsOf(claims) };
}

async function pythonRequests(): Promise<Read> {
  const claims: RequestClaim[] = [];
  const { summaries } = await extractPythonProject({
    files: [path.join(root, "store/__init__.py")],
    roots: [root],
    packs: [packKeeping(claims)],
    modules: [{ name: "store", root: path.join(root, "store") }],
    workspaceRoot: root,
    cacheDir: null,
  });
  return { requests: requestsOf(summaries), parts: partsOf(claims) };
}

async function rubyRequests(): Promise<Read> {
  const claims: RequestClaim[] = [];
  const { summaries } = await extractRubyProject({
    files: [path.join(root, "lib/store.rb")],
    packs: [packKeeping(claims)],
    modules: [{ name: "store", root: path.join(root, "lib/store") }],
    workspaceRoot: root,
    cacheDir: null,
  });
  return { requests: requestsOf(summaries), parts: partsOf(claims) };
}

describe("a request chain declared once", () => {
  it("reads the same requests in TypeScript, Python and Ruby", async () => {
    const fromTypeScript = await typescriptRequests();

    expect(fromTypeScript.requests).toEqual([
      "DELETE /orders/1 -",
      "DELETE /orders/6 -",
      "GET - -",
      "GET /orders -",
      "GET /v1/users api.example.com",
      "GET /v2/orders -",
      "GET /v2/users -",
      "PATCH /orders/3 -",
      "POST /orders/5 -",
      "POST /orders/7 -",
      "POST /orders/8 -",
      "PUT /orders/4 -",
      "null - -",
    ]);
    expect(fromTypeScript.parts).toEqual([
      "PATCH /orders/3: body json - order",
      "PATCH /orders/3: headers header - X-Trace",
      "POST /orders/5: body argument json order",
      "POST /orders/7: body with_body - order",
      "POST /orders/8: body json - order",
      "PUT /orders/4: body json - order",
    ]);
    expect(await pythonRequests()).toEqual(fromTypeScript);
    expect(await rubyRequests()).toEqual(fromTypeScript);
  });
});
