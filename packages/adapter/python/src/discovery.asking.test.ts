/**
 * How often discovery puts a question to the resolution rules, and about
 * how many values.
 *
 * Each question runs the rules over the whole project's facts, so a file
 * with three client calls on three receivers has to settle all three in
 * one question. Each value in it adds work of its own, so a receiver no
 * pack can read a request on has to be left out.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { Database } from "@suss/datalog";
import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
} from "@suss/recognize";

import { discoverUnits } from "./discovery.js";
import { emitValueFacts } from "./facts/values.js";
import { emitModuleImportFacts } from "./facts.js";
import { parsePython } from "./parser.js";
import { bindModule } from "./scope.js";
import { bindEvaluator } from "./values/evaluator.js";

import type { PythonPack } from "./pack.js";

const asked: string[][] = [];

vi.mock("@suss/resolution", async (importOriginal) => {
  const original = await importOriginal<typeof import("@suss/resolution")>();
  return {
    ...original,
    askResolution: (
      db: Parameters<typeof original.askResolution>[0],
      keys: Iterable<string>,
      ...rest: unknown[]
    ) => {
      const listed = [...keys];
      asked.push(listed);
      return (
        original.askResolution as (
          ...args: [typeof db, string[], ...unknown[]]
        ) => void
      )(db, listed, ...rest);
    },
  };
});

const REQUEST_CALLS = httpRequests({
  client: anyOf(
    imported({ from: ["httpclient"], named: ["*", "get"] }),
    constructedFrom({ from: ["httpclient"], named: ["Session"] }),
  ),
}).methods({ get: { sends: "GET", url: { at: 0, keyword: "url" } } });

const PACK: PythonPack = {
  name: "httpclient",
  protocol: "http",
  discovery: [],
  requestRecognizers: requestRecognizersOf([REQUEST_CALLS]),
};

const FILE = "app/orders.py";

const SOURCE = [
  "import httpclient",
  "",
  "",
  "def load_orders():",
  "    orders = httpclient.Session()",
  '    return orders.get("/orders")',
  "",
  "",
  "def load_carts():",
  "    carts = httpclient.Session()",
  '    return carts.get("/carts")',
  "",
  "",
  "def load_tags():",
  "    tags = httpclient.Session()",
  '    return tags.get("/tags")',
  "",
].join("\n");

/** An ordinary module: one request among calls to methods no pack reads. */
const ORDINARY = [
  "import httpclient",
  "",
  "",
  "def close_order(repository, order, mailer):",
  "    lines = order.lines()",
  "    total = lines.total()",
  "    invoice = repository.invoice(total)",
  "    invoice.save()",
  "    mailer.deliver(invoice)",
  "",
  "",
  "def cancel_order(repository, order, stock):",
  "    stock.release(order)",
  "    order.cancel()",
  "    repository.save(order)",
  "",
  "",
  "def load_order(order_id):",
  "    session = httpclient.Session()",
  '    return session.get("/orders").json()',
  "",
].join("\n");

async function discover(source = SOURCE) {
  const tree = await parsePython(source);
  const binding = bindModule(tree.rootNode);
  const db = new Database();
  emitModuleImportFacts(db, FILE, binding, { roots: [] });
  emitValueFacts(db, FILE, tree.rootNode);
  bindEvaluator(db, {
    files: [{ file: FILE, root: tree.rootNode, module: binding }],
    definitions: new Map(),
  });
  return discoverUnits(tree.rootNode, binding, {
    packs: [PACK],
    filePath: FILE,
    facts: db,
  });
}

/** The first line of the source that a key is about. A receiver here has the key of the call its local was given. */
function lineAt(source: string, key: string): string {
  const [, start, end] = /:(\d+)-(\d+)$/.exec(key) ?? [];
  const [line = ""] = source.slice(Number(start), Number(end)).split("\n");
  return line;
}

const SESSION = "httpclient.Session()";

const receiversIn = (keys: readonly string[]): string[] => [
  ...new Set(keys.filter((key) => lineAt(SOURCE, key) === SESSION)),
];

describe("discovery over a file with three client calls", () => {
  beforeEach(() => {
    asked.length = 0;
  });

  it("asks about all three receivers in one question", async () => {
    const units = await discover();
    expect(units.map((unit) => unit.identity.name)).toEqual([
      "load_orders",
      "load_carts",
      "load_tags",
    ]);

    expect(receiversIn(asked[0] ?? [])).toHaveLength(3);
  });

  it("asks nothing per call site that the one question did not settle", async () => {
    await discover();
    const [first = [], ...rest] = asked;
    const settled = new Set(receiversIn(first));
    expect(receiversIn(rest.flat()).filter((key) => !settled.has(key))).toEqual(
      [],
    );
  });
});

describe("discovery over a module with one request among other calls", () => {
  beforeEach(() => {
    asked.length = 0;
  });

  it("asks about the request's receiver and no other call's", async () => {
    const units = await discover(ORDINARY);
    expect(units.map((unit) => unit.identity.name)).toEqual(["load_order"]);

    const values = [...new Set(asked.flat())];
    expect(values.map((key) => lineAt(ORDINARY, key)).sort()).toEqual([
      '"/orders"',
      "def load_order(order_id):",
      SESSION,
    ]);
  });
});
