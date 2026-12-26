import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { emptyTally } from "@suss/extractor";

import {
  factCallOps,
  factModuleOps,
  nodesUnder,
  packRunner,
} from "./adapterOps.js";

import type {
  CallOps,
  FactSource,
  ReadOps,
  RequestClaim,
  RequestRecognizer,
} from "@suss/extractor";
import type { DeclaredPack } from "./adapterOps.js";
import type { RouteTableDeclaration } from "./routeTable.js";

/** A node of a made-up language, keyed by its text. */
interface Node {
  readonly text: string;
  readonly kind: "call" | "member" | "other";
  readonly children: readonly Node[];
}

const node = (text: string, kind: Node["kind"], ...children: Node[]): Node => ({
  text,
  kind,
  children,
});

/** `app.get("/ping", pong)` on a router made by `router()`, and a read of `cfg.port`. */
function database(): Database {
  const db = new Database();
  const add = (relation: string, ...row: string[]) => db.add(relation, row);
  add("call", "router()", "router");
  add("writtenValue", "router()");
  add("binds", "app", "router()");
  add("call", "app.get()", "app.get");
  add("readsProperty", "app.get", "app", "get");
  add("callArg", "app.get()", "0", "/ping");
  add("callArg", "app.get()", "1", "pong");
  add("readsProperty", "cfg.port", "cfg", "port");
  return db;
}

function sourceOver(db: Database): FactSource {
  return {
    db,
    read: () => undefined,
    writtenAs: (key) => (key === "app" ? "router()" : null),
    anchorCalls: (key) => (key === "app" ? ["router()"] : []),
    importedFrom: () => false,
    importedAs: () => [],
    shapeOf: () => null,
    textOf: (key) => key,
    literalOf: (key) => (key.startsWith("/") ? key : null),
    nameOf: (key) => (key.startsWith("/") ? key : null),
    evaluatedOf: (key) => (key.startsWith("/") ? key : null),
    argOf: (key) => ({ kind: "identifier", name: key }),
    extendValue: (key, ops) => Object.assign(ops, { ast: () => key }),
  };
}

/** A request hook as `httpRequests` compiles one, around the function that reads a call. */
const hook = (
  read: (ops: CallOps) => readonly RequestClaim[] | null,
): RequestRecognizer =>
  Object.assign(
    (_call: unknown, context: unknown) =>
      read((context as { ops: CallOps }).ops),
    { entries: [], response: {} as RequestRecognizer["response"] },
  );

const CALLS = ["router()", "app.get()"];

interface File {
  readonly path: string;
}

const RUNNER = packRunner<DeclaredPack, File, Node, Database>({
  moduleOps: (file, db) => {
    const source = sourceOver(db);
    return factModuleOps(file.path, source, {
      calls: () => CALLS.flatMap((call) => factCallOps(call, source) ?? []),
      exports: () => [{ name: "handler", key: "pong" }],
      classes: () => [],
      decorated: () => [],
      importedNames: () => new Map(),
      readingReceivers: () => undefined,
      mentions: () => true,
    });
  },
  source: sourceOver,
  keyOf: (_file, one) => one.text,
  lineOf: () => 3,
  isCall: (one) => one.kind === "call",
  isReadSite: (one) => one.kind !== "other",
});

const TABLE: RouteTableDeclaration = {
  roots: { kinds: { router: 0 }, children: { in: "receiver" }, in: "file" },
  joins: "asWritten",
  loops: [],
  roles: {
    get: {
      role: "serves",
      methods: ["GET"],
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
    },
  },
};

const packOf = (over: Partial<DeclaredPack>): DeclaredPack => ({
  name: "made-up",
  protocol: "http",
  ...over,
});

const FILE = { parsed: { path: "/app/main" }, displayPath: "main" };
const CALL = node("app.get()", "call");
const READ = node("cfg.port", "member");

describe("the pack runner", () => {
  it("reads each pack's route table over the files, and nothing when no pack has one", () => {
    const [read, ...more] = RUNNER.routeSets(
      [FILE],
      [packOf({}), packOf({ name: "routes", routes: [{ table: TABLE }] })],
      database(),
    );

    expect(more).toEqual([]);
    expect(read?.pack.name).toBe("routes");
    expect(
      read?.set.outcomes.map((one) =>
        one.kind === "route"
          ? `${one.method} ${one.path} ${one.handler.source?.()}`
          : one.reason,
      ),
    ).toEqual(["GET /ping pong"]);
    expect(RUNNER.routeSets([FILE], [packOf({})], database())).toEqual([]);
  });

  it("puts a route table that throws on its pack's tally, and still reads the next pack's", () => {
    const tally = emptyTally();
    const broken: RouteTableDeclaration = {
      ...TABLE,
      get roles(): RouteTableDeclaration["roles"] {
        throw new Error("made-up failure");
      },
    };
    const read = RUNNER.routeSets(
      [FILE],
      [
        packOf({
          name: "throws",
          routes: [{ table: broken }],
        }),
        packOf({ name: "routes", routes: [{ table: TABLE }] }),
      ],
      database(),
      new Map([["throws", tally]]),
    );

    expect(read.map(({ pack }) => pack.name)).toEqual(["routes"]);
    expect(tally.failures).toMatchObject([{ hook: "routes" }]);
  });

  it("finds the units a discovery pattern declares, and puts one that throws on its pack's tally", () => {
    const db = database();
    db.add("func", ["pong"]);
    const tally = emptyTally();
    const units = RUNNER.declaredUnits(
      FILE,
      [
        packOf({
          name: "exports",
          declaredDiscovery: [
            {
              kind: "handler",
              match: { type: "namedExport", pattern: "^handler$" },
            },
          ],
        }),
        packOf({
          name: "throws",
          declaredDiscovery: [
            {
              kind: "handler",
              match: {
                type: "manifest",
                entries: () => {
                  throw new Error("made-up failure");
                },
              },
            },
          ],
        }),
      ],
      db,
      new Map([["throws", tally]]),
    );

    expect(units.map(({ pack, unit }) => `${pack.name} ${unit.name}`)).toEqual([
      "exports handler",
    ]);
    expect(tally.failures).toHaveLength(1);
    expect(RUNNER.declaredUnits(FILE, [packOf({})], db)).toEqual([]);
  });

  it("runs a request hook at a call alone, and drops one that claims nothing", () => {
    const seen: string[] = [];
    const pack = packOf({
      requestRecognizers: [
        hook((ops) => {
          seen.push(ops.calleeText());
          return [{ method: "GET", path: "/ping" } as RequestClaim];
        }),
        hook(() => []),
        hook(() => null),
      ],
    });
    const db = database();

    expect(
      RUNNER.requestsAt(CALL, "main", [pack], db).map((read) => read.claims),
    ).toEqual([[{ method: "GET", path: "/ping" }]]);
    expect(RUNNER.requestsAt(READ, "main", [pack], db)).toEqual([]);
    expect(RUNNER.requestsAt(CALL, "main", [packOf({})], db)).toEqual([]);
    expect(seen).toEqual(["app.get"]);
  });

  it("runs an invocation hook at calls and an access hook at every read, with the ops of each site", () => {
    const seen: string[] = [];
    const pack = packOf({
      invocationRecognizers: [
        (_site, context) => {
          const { ops } = context as { ops: { method(): string | null } };
          seen.push(`call ${ops.method()}`);
          return null;
        },
      ],
      accessRecognizers: [
        (_site, context) => {
          const { read, ops } = context as { read: ReadOps; ops: unknown };
          seen.push(`read ${read.source?.()}, ${ops === null}`);
          return [];
        },
      ],
    });
    const db = database();
    for (const site of [CALL, READ, node("1", "other")]) {
      expect(RUNNER.effectsAt(site, "main", [pack], db)).toEqual([]);
    }

    expect(seen).toEqual([
      "call get",
      "read app.get(), false",
      "read cfg.port, true",
    ]);
    expect(RUNNER.effectsAt(CALL, "main", [packOf({})], db)).toEqual([]);
  });
});

describe("the nodes under a root", () => {
  it("come in source order, the root included, without the children a caller leaves out", () => {
    const root = node(
      "outer",
      "call",
      node("a", "other", node("b", "call")),
      node("nested", "other", node("c", "call")),
    );

    expect(
      nodesUnder<Node>(
        root,
        (one) => one.kind === "call",
        (one) => one.children.filter((child) => child.text !== "nested"),
      ).map((one) => one.text),
    ).toEqual(["outer", "b"]);
  });
});
