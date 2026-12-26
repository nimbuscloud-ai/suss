// The facts one file produces, read straight off the database, before
// any rule has looked at them. Everything else about extraction is
// tested through the store, which runs the rules as well.

import { Node, Project, SyntaxKind } from "ts-morph";
import { describe, expect, it, vi } from "vitest";

import { Database } from "@suss/datalog";
import { addPackWords, askResolution, callsRun } from "@suss/resolution";
import { createTestProject } from "@suss/test-project";

import { callsInUnitBody } from "../walk/descent.js";
import {
  boundInProgram,
  createNodeTable,
  emitReferenceFacts,
  environmentObjectsIn,
  extractFileFacts,
  importSpecifierOf,
} from "./extract.js";

import type { Identifier } from "ts-morph";
import type { NodeTable } from "./extract.js";

function factsFor(
  files: Record<string, string>,
  environmentObjects: readonly string[] = [],
): {
  db: Database;
  table: NodeTable;
} {
  const project = new Project({ useInMemoryFileSystem: true });
  for (const [name, source] of Object.entries(files)) {
    project.createSourceFile(name, source);
  }
  const db = new Database();
  const table = createNodeTable(environmentObjects);
  for (const sourceFile of project.getSourceFiles()) {
    extractFileFacts(db, table, sourceFile);
  }
  return { db, table };
}

/** The key the facts give the expression written as `text`. */
function keyOfText(table: NodeTable, text: string): string {
  for (const [key, node] of table.byId) {
    if (node.getText() === text) {
      return key;
    }
  }
  throw new Error(`no fact is keyed on ${text}`);
}

/** One relation's tuples, with each node id swapped for the source text it points at. */
function rows(db: Database, table: NodeTable, relation: string): string[][] {
  return db.facts(relation).map((row) =>
    row.map((value) => {
      const node = table.byId.get(String(value));
      return node === undefined
        ? String(value)
        : node.getText().replace(/\s+/g, " ");
    }),
  );
}

describe("the modules a file imports", () => {
  it("keys each import and re-export by its file, and a package nothing installs by its specifier", () => {
    const { db } = factsFor({
      "/orders.ts": "export const orders = 1;\n",
      "/accounts.ts": "export const accounts = 1;\n",
      "/mod.ts": [
        'import { orders } from "./orders";',
        'import { report } from "@acme/reports";',
        'export { accounts } from "./accounts";',
        "export const both = [orders, report];",
        "",
      ].join("\n"),
    });

    expect(db.facts("imports").map((row) => String(row[1]))).toEqual(
      expect.arrayContaining(["/orders.ts", "@acme/reports"]),
    );
    expect(db.facts("reExports").map((row) => String(row[2]))).toEqual([
      "/accounts.ts",
    ]);
  });

  it("keys a subpath import by its package too, and one of Node's own modules by itself alone", () => {
    const { db } = factsFor({
      "/mod.ts": [
        'import { report } from "@acme/reports/esm";',
        'import { setTimeout } from "node:timers/promises";',
        "export const both = [report, setTimeout];",
        "",
      ].join("\n"),
    });

    const modules = db.facts("imports").map((row) => String(row[1]));
    expect(modules).toContain("@acme/reports");
    expect(modules).toContain("node:timers/promises");
    expect(modules).not.toContain("node:timers");
  });
});

describe("the specifier an import names", () => {
  function specifiersOf(source: string): (string | null)[] {
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile("/mod.ts", source);
    return file
      .getDescendants()
      .filter(
        (node) =>
          node.getKind() === SyntaxKind.ImportSpecifier ||
          node.getKind() === SyntaxKind.ImportEqualsDeclaration,
      )
      .map(importSpecifierOf);
  }

  it("is the string the specifier holds, with its escapes read", () => {
    expect(
      specifiersOf(
        [
          'import Tracing = require("@acme/trac\\u0069ng");',
          'import { report } from "@acme/rep\\u006frts";',
          'import Quoted = require("it\\\'s");',
          "",
        ].join("\n"),
      ),
    ).toEqual(["@acme/tracing", "@acme/reports", "it's"]);
  });

  it("is nothing for a require of something that is not a string", () => {
    expect(specifiersOf("import Tracing = require(tracing);\n")).toEqual([
      null,
    ]);
  });
});

describe("a name the program binds", () => {
  it("is bound by an import or a declaration in a project file, and not by a library's global", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/timers.ts",
      [
        'import { setTimeout as later } from "node:timers";',
        "function queueMicrotask(_fn: () => void): void {}",
        "later(() => {});",
        "queueMicrotask(() => {});",
        "setInterval(() => {}, 5);",
        "",
      ].join("\n"),
    );
    const bound = file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .map((call) => [
        call.getExpression().getText(),
        boundInProgram(call.getExpression()),
      ]);
    expect(bound).toEqual([
      ["later", true],
      ["queueMicrotask", true],
      ["setInterval", false],
    ]);
  });
});

describe("a function's declared return type", () => {
  it("records the class the annotation refers to", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "export class Router { handle() {} }",
        "export function makeRouter(): Router { throw new Error('nothing'); }",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "returnsClass")).toEqual([
      [
        "export function makeRouter(): Router { throw new Error('nothing'); }",
        "export class Router { handle() {} }",
      ],
    ]);
  });

  it("reads a promise through to the class inside it", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "export class Router { handle() {} }",
        "export async function makeRouter(): Promise<Router> { throw new Error('nothing'); }",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "returnsClass").map((row) => row[1])).toEqual([
      "export class Router { handle() {} }",
    ]);
  });

  it("says nothing about a generic that hands back a container", () => {
    const { db } = factsFor({
      "/mod.ts": [
        "export class Router { handle() {} }",
        "export function everyRouter(): Array<Router> { throw new Error('nothing'); }",
        "",
      ].join("\n"),
    });

    expect(db.size("returnsClass")).toBe(0);
  });

  it("leaves the annotation alone when the body states what it returns", () => {
    const { db } = factsFor({
      "/mod.ts": [
        "export class Router { handle() {} }",
        "declare const cached: Router;",
        "export function makeRouter(): Router { return cached; }",
        "",
      ].join("\n"),
    });

    expect(db.size("returnsValue")).toBe(1);
    expect(db.size("returnsClass")).toBe(0);
  });

  it("records no class for a type no class in the run declares", () => {
    const { db } = factsFor({
      "/mod.ts": [
        "interface Client { send(): void }",
        "export function makeClient(): Client { throw new Error('nothing'); }",
        "",
      ].join("\n"),
    });

    expect(db.size("returnsClass")).toBe(0);
  });
});

describe("what a class's bodies store on the receiver", () => {
  it("says the class itself is what runs when one of it is made", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "export class Api { items() {} }",
        "export const v1 = new Api();",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "initializes")).toEqual([
      ["export class Api { items() {} }", "export class Api { items() {} }"],
    ]);
  });

  it("keys a constructor's store to the class and a method's to the method", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare function create(): string;",
        "declare function warm(): string;",
        "export class Api {",
        "  private client!: string;",
        "  private cache!: string;",
        "  constructor() { this.client = create(); }",
        "  prime() { this.cache = warm(); }",
        "}",
        "export const v1 = new Api();",
        "",
      ].join("\n"),
    });

    const stored = rows(db, table, "storesProperty");
    expect(stored.map((row) => [row[1], row[2]])).toEqual([
      ["client", "create()"],
      ["cache", "warm()"],
    ]);
    expect(stored[0]?.[0]?.startsWith("export class Api {")).toBe(true);
    expect(stored[1]?.[0]).toBe("prime() { this.cache = warm(); }");
  });

  it("records a quoted member under its key, without the quotes", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "export class Api {",
        '  "get-user"() {}',
        '  readonly "base-url" = "/users";',
        "}",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "holdsProperty").map((row) => row[1])).toEqual([
      "get-user",
      "base-url",
    ]);
  });

  it("stores the value a local is given under a quoted field's key, without the quotes", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare function make(): string;",
        "export function mount() {",
        "  const app = make();",
        '  class Holder { "my-app" = app }',
        "  return Holder;",
        "}",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "storesProperty").map((row) => row[1])).toContain(
      "my-app",
    );
  });

  it("gives the receiver a node of its own, which is one of the class", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare function create(): string;",
        "export class Api {",
        "  private client!: string;",
        "  constructor() { this.client = create(); }",
        "  items() { return this.client; }",
        "}",
        "export const v1 = new Api();",
        "",
      ].join("\n"),
    });

    const [row] = db.facts("instanceOf");
    const [receiver, cls] = (row ?? []).map(String);
    expect(db.size("instanceOf")).toBe(1);
    expect(receiver).toBe(`${cls}#this`);
    expect(table.byId.get(cls)?.getText().startsWith("export class Api")).toBe(
      true,
    );
    expect(
      db
        .facts("readsProperty")
        .map((read) => [String(read[1]), String(read[2])]),
    ).toContainEqual([receiver, "client"]);
  });

  it("gives no receiver to `this` in a nested function or outside a class", () => {
    const { db } = factsFor({
      "/mod.ts": [
        "export class Api {",
        "  items() {",
        "    function loose(this: { a: string }) { return this.a; }",
        "    return loose;",
        "  }",
        "}",
        "export const stray = () => this;",
        "",
      ].join("\n"),
    });

    expect(db.size("instanceOf")).toBe(0);
  });

  it("says which calls are outside every method body", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare function make(): string;",
        "declare function warm(fn: () => string): string;",
        "declare function nested(): string;",
        "declare function built(): string;",
        "declare function plainCall(): string;",
        "declare function top(): string;",
        "export class Api {",
        "  private a!: string;",
        "  private b!: string;",
        "  items() { this.a = make(); }",
        "  refresh() { this.b = warm(() => nested()); }",
        "  static build() { return built(); }",
        "}",
        "export function plain() { return plainCall(); }",
        "export const started = top();",
        "",
      ].join("\n"),
    });

    expect(
      rows(db, table, "callOutsideMethod")
        .map((row) => row[0])
        .sort(),
    ).toEqual(["built()", "plainCall()", "top()"]);
  });

  it("states one store per body when the constructor and a method write one field", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare function create(): string;",
        "declare function warm(): string;",
        "export class Api {",
        "  private client!: string;",
        "  constructor() { this.client = create(); }",
        "  prime() { this.client = warm(); }",
        "}",
        "export const v1 = new Api();",
        "",
      ].join("\n"),
    });

    const stored = rows(db, table, "storesProperty");
    expect(stored.map((row) => [row[1], row[2]])).toEqual([
      ["client", "create()"],
      ["client", "warm()"],
    ]);
    expect(stored[0]?.[0]?.startsWith("export class Api {")).toBe(true);
    expect(stored[1]?.[0]).toBe("prime() { this.client = warm(); }");
  });

  it("settles two stores to one name in one body on the last of them", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare function first(): string;",
        "declare function second(): string;",
        "export class Api {",
        "  private page!: string;",
        "  constructor() { this.page = first(); this.page = second(); }",
        "}",
        "export const v1 = new Api();",
        "",
      ].join("\n"),
    });

    expect(
      rows(db, table, "storesProperty").map((row) => row.slice(2)),
    ).toEqual([
      ["first()", "unplaced"],
      ["second()", "receiver"],
    ]);
  });
});

describe("a property written through a name", () => {
  const job = [
    "declare function first(): number;",
    "declare function second(): number;",
    "declare const slow: boolean;",
    "export class ReportJob {",
    "  retries = 0;",
    "}",
    "export const job = new ReportJob();",
  ];

  /** The stores of one kind, as source text. */
  function storesOf(kind: "name" | "unplaced", source: string[]): string[][] {
    const { db, table } = factsFor({ "/mod.ts": source.join("\n") });
    return rows(db, table, "storesProperty").filter((row) => row[3] === kind);
  }

  const namedStores = (source: string[]) => storesOf("name", source);

  it("is keyed on a module-level name", () => {
    expect(namedStores([...job, "job.retries = first();"])).toEqual([
      ["job", "retries", "first()", "name"],
    ]);
  });

  it("is keyed on a function's own local", () => {
    expect(
      namedStores([
        ...job,
        "export function run() {",
        "  const local = new ReportJob();",
        "  local.retries = second();",
        "  return local;",
        "}",
      ]),
    ).toEqual([["local", "retries", "second()", "name"]]);
  });

  it("settles two writes in order on the last one", () => {
    expect(
      namedStores([
        ...job,
        "job.retries = first();",
        "job.retries = second();",
      ]),
    ).toEqual([["job", "retries", "second()", "name"]]);
  });

  it("is left out for a parameter, a name another body declares, and `this`", () => {
    expect(
      namedStores([
        ...job,
        "export function setup(other: ReportJob) {",
        "  other.retries = first();",
        "  job.retries = second();",
        "}",
        "export class Api {",
        "  retries = 0;",
        "  prime() { this.retries = first(); }",
        "}",
      ]),
    ).toEqual([]);
  });

  it("is left out when the body reads the property before writing it", () => {
    expect(
      namedStores([...job, "console.log(job.retries);", "job.retries = 3;"]),
    ).toEqual([]);
  });

  it("is left out when a branch decides which write runs", () => {
    expect(
      namedStores([
        ...job,
        "job.retries = first();",
        "if (slow) { job.retries = second(); }",
      ]),
    ).toEqual([]);
  });

  it("is unplaced through a parameter, a name another body declares, or a property", () => {
    expect(
      storesOf("unplaced", [
        ...job,
        "export function setup(other: ReportJob, app: any) {",
        "  other.retries = first();",
        "  job.retries = second();",
        "  app.locals.save = setup;",
        "}",
      ]),
    ).toEqual([
      ["other", "retries", "first()", "unplaced"],
      ["job", "retries", "second()", "unplaced"],
      ["app.locals", "save", expect.any(String), "unplaced"],
    ]);
  });

  it("is unplaced through a call, an entry, a cast, or a name written as a string", () => {
    expect(
      storesOf("unplaced", [
        ...job,
        "declare function getApp(): any;",
        "declare const handlers: any[];",
        "const box: any = {};",
        "export function setup() {",
        "  getApp().save = first();",
        "  handlers[0].save = first();",
        "  (globalThis as any).save = first();",
        '  box["save"] = first();',
        "}",
        "box.first = box.second = second();",
      ]),
    ).toEqual([
      ["getApp()", "save", "first()", "unplaced"],
      ["handlers[0]", "save", "first()", "unplaced"],
      ["globalThis", "save", "first()", "unplaced"],
      ["box", "save", "first()", "unplaced"],
    ]);
  });

  it("is unplaced through this when the class's field doesn't settle on it", () => {
    expect(
      storesOf("unplaced", [
        ...job,
        "export class Page {",
        "  total = 0;",
        "  constructor() { this.total = first(); }",
        "  turn() {",
        "    if (slow) { this.total = first(); } else { this.total = second(); }",
        "  }",
        "}",
        "export function Legacy(this: any) { this.total = second(); }",
      ]).map((row) => row.slice(1)),
    ).toEqual([
      ["total", "first()", "unplaced"],
      ["total", "second()", "unplaced"],
      ["total", "second()", "unplaced"],
    ]);
  });

  it("goes under a key when the program computes the name", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        ...job,
        "export function register(box: any, name: string) {",
        "  box[name] = first();",
        "}",
      ].join("\n"),
    });
    expect(rows(db, table, "holdsUnderKey")).toEqual([["box", "first()"]]);
  });

  it("is unplaced for each of two writes that a branch decides between", () => {
    expect(
      storesOf("unplaced", [
        ...job,
        "job.retries = first();",
        "if (slow) { job.retries = second(); }",
      ]).map((row) => row[2]),
    ).toEqual(["first()", "second()"]);
  });

  it("isn't unplaced as well when it has a place, is an export, or adds to what was there", () => {
    expect(
      storesOf("unplaced", [
        ...job,
        "job.retries = first();",
        "exports.first = first;",
        "module.exports.second = second;",
        'exports["third"] = second;',
        "module.exports = first;",
        "const next = new ReportJob();",
        "next.retries += 1;",
      ]),
    ).toEqual([]);
  });
});

describe("a local written more than once", () => {
  const HEADER = [
    "declare function first(): number;",
    "declare function second(): number;",
    "declare const slow: boolean;",
    "declare const lines: string[];",
  ];

  /** The rows that say what a name written again may be, as source text, with "join" for a point where paths meet. */
  function writesOf(source: string[]): Record<string, string[][]> {
    const { db, table } = factsFor({
      "/mod.ts": [...HEADER, ...source].join("\n"),
    });
    const texts = (relation: string): string[][] =>
      rows(db, table, relation).map((row) =>
        row.map((one) => one.replace(/^\/mod\.ts:join[\d.]+$/, "join")),
      );
    return {
      endsHolding: texts("endsHolding"),
      mayHold: texts("mayHold"),
      writesAllStated: texts("writesAllStated"),
      writesUnstated: texts("writesUnstated"),
    };
  }

  it("states each write a branch decides between, and that every write has a value", () => {
    expect(
      writesOf([
        "export function run() {",
        "  let retries = first();",
        "  if (slow) { retries = second(); }",
        "  return retries;",
        "}",
      ]),
    ).toEqual({
      endsHolding: [],
      mayHold: [
        ["join", "first()"],
        ["join", "second()"],
      ],
      writesAllStated: [["join"]],
      writesUnstated: [],
    });
  });

  it("states the writes to a `let` with no initializer, and leaves out the undefined it starts as", () => {
    expect(
      writesOf([
        "export function run() {",
        "  let retries;",
        "  if (slow) { retries = first(); } else { retries = second(); }",
        "  return retries;",
        "}",
      ]),
    ).toMatchObject({
      mayHold: [
        ["join", "first()"],
        ["join", "second()"],
      ],
      writesAllStated: [["join"]],
    });
  });

  it("says a write states no value when the source computes it, as `+=` does", () => {
    expect(
      writesOf([
        "export function run() {",
        "  let count = first();",
        "  if (slow) { count += 1; }",
        "  return count;",
        "}",
      ]),
    ).toEqual({
      endsHolding: [],
      mayHold: [["join", "first()"]],
      writesAllStated: [],
      writesUnstated: [["join"]],
    });
  });

  it("counts the element a loop variable starts as and the error a `catch` variable starts as as writes with no value", () => {
    const written = writesOf([
      "export function run() {",
      "  for (let line of lines) {",
      "    if (slow) { line = 'x'; }",
      "    console.log(line);",
      "  }",
      "  try { first(); } catch (error) {",
      "    if (slow) { error = second(); }",
      "    console.log(error);",
      "  }",
      "}",
    ]);
    expect(written.writesUnstated).toEqual([["join"], ["join"]]);
    expect(written.writesAllStated).toEqual([]);
    expect(written.endsHolding).toEqual([]);
  });

  it("binds each read to the write before it", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        ...HEADER,
        "let retries = first();",
        "export const early = retries;",
        "retries = second();",
        "export const late = retries;",
      ].join("\n"),
    });

    expect(
      rows(db, table, "binds").filter(([read]) => read === "retries"),
    ).toEqual([
      ["retries", "first()"],
      ["retries", "second()"],
    ]);
  });

  it("binds the declaration to the last write, which another module gets", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        ...HEADER,
        "let retries = first();",
        "console.log(retries);",
        "retries = second();",
        "export { retries };",
      ].join("\n"),
    });

    expect(
      rows(db, table, "binds").filter(([name]) => name === "retries = first()"),
    ).toEqual([["retries = first()", "second()"]]);
  });

  it("leads a call through the local to each function a write gives it", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "function save() { return 'saved'; }",
        "function skip() { return 'skipped'; }",
        "export function run(slow: boolean) {",
        "  let handler = save;",
        "  if (slow) { handler = skip; }",
        "  return handler();",
        "}",
        "",
      ].join("\n"),
    });

    const callee = keyOfText(table, "handler");
    askResolution(db, [callee]);
    expect(
      db
        .lookup("wantedResolves", 0, callee)
        .map((row) => table.byId.get(String(row[1]))?.getText())
        .sort(),
    ).toEqual([
      "function save() { return 'saved'; }",
      "function skip() { return 'skipped'; }",
    ]);
  });
});

describe("the class a class extends", () => {
  it("states the base as written and the name it is written as", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare namespace events { class EventEmitter {} }",
        "declare function withLogging<T>(base: T): T;",
        "class User { save() {} }",
        "export class Admin extends User {}",
        "export class AuditLog extends events.EventEmitter {}",
        "export class Tracked extends withLogging(User) {}",
        "",
      ].join("\n"),
    });

    expect(
      rows(db, table, "extends").map((row) => [
        row[0]?.split(" extends")[0],
        row[1],
      ]),
    ).toEqual([
      ["export class Admin", "User"],
      ["export class AuditLog", "events.EventEmitter"],
      ["export class Tracked", "withLogging(User)"],
    ]);
    expect(rows(db, table, "extendsNamed").map((row) => row[1])).toEqual([
      "User",
      "events.EventEmitter",
    ]);
  });

  it("leads a method read off a subclass to the one its base declares", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "class User { save() { return 'saved'; } }",
        "class Admin extends User {}",
        "// biome-ignore lint: the receiver is untyped on purpose",
        "function persist(account) { return account.save(); }",
        "export function promote() { return persist(new Admin()); }",
        "",
      ].join("\n"),
    });

    const read = keyOfText(table, "account.save");
    askResolution(db, [read]);
    expect(
      db
        .lookup("wantedResolves", 0, read)
        .map((row) => table.byId.get(String(row[1]))?.getText()),
    ).toEqual(["save() { return 'saved'; }"]);
  });

  it("matches a library base a pack names, so the finder it declares gives back the class", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        'import { Model } from "orm-lib";',
        "class Account extends Model { close() { return 'closed'; } }",
        "export function closeFirst() {",
        "  const found = Account.findOne();",
        "  return found.close();",
        "}",
        "",
      ].join("\n"),
    });
    addPackWords(db, { givesBackOne: [{ base: "Model", method: "findOne" }] });

    const read = keyOfText(table, "found.close");
    askResolution(db, [read]);
    expect(
      db
        .lookup("wantedResolves", 0, read)
        .map((row) => table.byId.get(String(row[1]))?.getText()),
    ).toEqual(["close() { return 'closed'; }"]);
  });

  it("walks an ancestry through a base another file declares", () => {
    const { db, table } = factsFor({
      "/record.ts": [
        'import { Model } from "orm-lib";',
        "export class AppRecord extends Model {}",
        "",
      ].join("\n"),
      "/account.ts": [
        'import { AppRecord } from "./record";',
        "export class Account extends AppRecord {}",
        "",
      ].join("\n"),
    });

    const account = keyOfText(
      table,
      "export class Account extends AppRecord {}",
    );
    askResolution(db, [account], "wantedAncestry");
    expect(
      db
        .lookup("wantedBaseName", 0, account)
        .map((row) => String(row[1]))
        .sort(),
    ).toEqual(["AppRecord", "Model"]);
  });
});

describe("a read whose key the source computes", () => {
  it("states the container and the expression the key comes from", () => {
    const { db, table } = factsFor(
      {
        "/mod.ts": [
          "export function requireEnv(name: string): string {",
          "  return process.env[name] ?? '';",
          "}",
          "",
        ].join("\n"),
      },
      ["process.env"],
    );

    expect(rows(db, table, "readsKeyed")).toEqual([
      ["process.env[name]", "process.env", "name"],
    ]);
    expect(rows(db, table, "environmentObject")).toEqual([["process.env"]]);
  });

  it("states a read off any container, environment or not", () => {
    const { db, table } = factsFor(
      {
        "/mod.ts": [
          "declare const settings: Record<string, string>;",
          "export function get(name: string): string {",
          "  return settings[name] ?? '';",
          "}",
          "",
        ].join("\n"),
      },
      ["process.env"],
    );

    expect(rows(db, table, "readsKeyed")).toEqual([
      ["settings[name]", "settings", "name"],
    ]);
    expect(rows(db, table, "environmentObject")).toEqual([]);
  });

  it("states a destructured key the source computes as a keyed read, and no read for the rest", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const settings: Record<string, string>;",
        "declare function use(...values: unknown[]): void;",
        "export function get(name: string): void {",
        "  const { [name]: chosen, 'full-name': label, ...rest } = settings;",
        "  use(chosen, label, rest);",
        "}",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "readsKeyed")).toEqual([
      ["[name]: chosen", "settings", "name"],
    ]);
    expect(rows(db, table, "readsProperty")).toEqual([
      ["'full-name': label", "settings", "full-name"],
    ]);
  });

  it("states nothing for a literal index, which stays a property read", () => {
    const { db, table } = factsFor(
      {
        "/mod.ts": [
          "export function table(): string {",
          "  return process.env['TABLE_NAME'] ?? '';",
          "}",
          "",
        ].join("\n"),
      },
      ["process.env"],
    );

    expect(rows(db, table, "readsKeyed")).toEqual([]);
  });

  it("calls no object the environment until a pack says which one is", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "export function requireEnv(name: string): string {",
        "  return process.env[name] ?? '';",
        "}",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "environmentObject")).toEqual([]);
  });

  it("states the environment object where a factory is handed it", () => {
    const { db, table } = factsFor(
      {
        "/mod.ts": [
          "import { makeReader } from './reader.js';",
          "export const requireEnv = makeReader(process.env);",
          "",
        ].join("\n"),
        "/reader.ts": [
          "export function makeReader(env: NodeJS.ProcessEnv) {",
          "  return (name: string) => env[name];",
          "}",
          "",
        ].join("\n"),
      },
      ["process.env"],
    );

    expect(rows(db, table, "environmentObject")).toEqual([["process.env"]]);
    expect(rows(db, table, "readsKeyed")).toEqual([
      ["env[name]", "env", "name"],
    ]);
  });
});

describe("where each piece of a value written out goes", () => {
  it("states each entry of an array and an object in order, with a spread as the collection it unpacks", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const first: unknown, rest: unknown[];",
        "export const items = [first, ...rest];",
        "export const options = { a: first, ...rest, run() {} };",
        "",
      ].join("\n"),
    });

    const object = "{ a: first, ...rest, run() {} }";
    expect(rows(db, table, "writtenEntryAt")).toEqual([
      ["[first, ...rest]", "0", "first", "value"],
      ["[first, ...rest]", "1", "rest", "spread"],
      [object, "0", "first", "value"],
      [object, "1", "rest", "spread"],
      [object, "2", "run() {}", "value"],
    ]);
  });

  it("states the text and the holes of a template literal in order, leaving out text that writes nothing", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const id: string, kind: string;",
        "export const path = `/users/${id}${kind}/posts`;",
        "",
      ].join("\n"),
    });

    const template = "`/users/${id}${kind}/posts`";
    expect(rows(db, table, "partAt")).toEqual([
      [template, "0", "/users/"],
      [template, "3", "/posts"],
    ]);
    expect(rows(db, table, "holeAt")).toEqual([
      [template, "1", "id"],
      [template, "2", "kind"],
    ]);
  });

  it("gives a callback written into map one element of the array and its position", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const users: { name: string }[];",
        "declare function describe(user: unknown): string;",
        "export const names = users.map((user, at) => user.name);",
        "export const each = users.forEach(function (user) {});",
        "export const described = users.map(describe);",
        "export const sorted = users.sort((a, b) => 0);",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "elementOf")).toEqual([
      ["user", "users"],
      ["user", "users"],
    ]);
    expect(rows(db, table, "positionOf")).toEqual([["at", "user"]]);
  });

  it("builds every element of a mapped list from the callback map is handed, written in place or named", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const users: { name: string }[];",
        "declare function describe(user: unknown): string;",
        "export const names = users.map((user) => user.name);",
        "export const described = users.map(describe);",
        "export const each = users.forEach((user) => user.name);",
        "export const none = users.map();",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "eachElement")).toEqual([
      ["users.map((user) => user.name)", "(user) => user.name"],
      ["users.map(describe)", "describe"],
    ]);
  });

  it("states the expression that computes a key at the position of its entry", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const table: string, rows: unknown[];",
        "export const batch = { first: rows, [table]: rows, [`${table}_x`]: 1, [Symbol.iterator]() {} };",
        "",
      ].join("\n"),
    });

    const object =
      "{ first: rows, [table]: rows, [`${table}_x`]: 1, [Symbol.iterator]() {} }";
    expect(rows(db, table, "computedKeyAt")).toEqual([
      [object, "1", "table"],
      [object, "2", "`${table}_x`"],
      [object, "3", "Symbol.iterator"],
    ]);
  });

  it("gives each name a callback's parameter takes the element apart into its part, by position or by property", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const sizes: Record<string, number>;",
        "declare const users: { id: string; 'full-name': string }[];",
        "export const each = Object.entries(sizes).forEach(([name, , size, ...rest]) => name);",
        "export const ids = users.map(({ id, 'full-name': label, ...others }, at) => id);",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "elementPartOf")).toEqual([
      ["name", "Object.entries(sizes)", "0"],
      ["size", "Object.entries(sizes)", "2"],
      ["id", "users", "id"],
      ["'full-name': label", "users", "full-name"],
    ]);
    expect(rows(db, table, "positionOf")).toEqual([
      ["at", "{ id, 'full-name': label, ...others }"],
    ]);
  });

  it("gives the variable a for...of or a for await...of declares one element of what it runs over", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const event: { Records: { body: string }[] };",
        "declare const pages: AsyncIterable<string>;",
        "declare function use(value: unknown): void;",
        "export async function handler() {",
        "  for (const record of event.Records) use(record.body);",
        "  for await (const page of pages) use(page);",
        "  let index = 0;",
        "  for (index of [1, 2]) use(index);",
        "}",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "elementOf")).toEqual([
      ["record", "event.Records"],
      ["page", "pages"],
    ]);
    // The body's read of the variable binds to the declaration elementOf keys.
    expect(rows(db, table, "binds")).toContainEqual(["record", "record"]);
  });

  it("gives each name a for...of takes the element apart into its part, by property or by position", () => {
    const { db, table } = factsFor({
      "/mod.ts": [
        "declare const users: { id: string; 'full-name': string }[];",
        "declare const sizes: Record<string, number>;",
        "declare function use(...values: unknown[]): void;",
        "export function handler() {",
        "  for (const { id, 'full-name': label, ...others } of users) use(id, label, others);",
        "  for (const [name, size] of Object.entries(sizes)) use(name, size);",
        "}",
        "",
      ].join("\n"),
    });

    expect(rows(db, table, "elementPartOf")).toEqual([
      ["id", "users", "id"],
      ["'full-name': label", "users", "full-name"],
      ["name", "Object.entries(sizes)", "0"],
      ["size", "Object.entries(sizes)", "1"],
    ]);
    expect(db.size("elementOf")).toBe(0);
  });
});

describe("a call that spreads a list", () => {
  const argumentsIn = (body: string) => {
    const { db } = factsFor({
      "/f.ts": `declare function send(...all: unknown[]): void;\nexport function pull(first: string, ...rest: string[]) { ${body} }\n`,
    });
    const entryOf = (key: unknown) => /\[\d+\]$/.exec(String(key))?.[0] ?? "";
    const passed = (relation: string) =>
      db
        .facts(relation)
        .map(([, position, key]) => [String(position), entryOf(key)]);
    return { placed: passed("callArg"), spread: passed("callSpreadAt") };
  };

  it("passes the arguments the function was given, each at its position", () => {
    const { placed, spread } = argumentsIn("send(first, ...rest, first);");
    expect(placed.slice(0, 3)).toEqual([
      ["0", ""],
      ["1", "[0]"],
      ["2", "[1]"],
    ]);
    expect(placed).toHaveLength(9);
    expect(spread).toEqual([]);
  });

  it("says from which position on nothing is known about any other list", () => {
    const { placed, spread } = argumentsIn(
      "rest.shift(); send(first, ...rest, first);",
    );
    expect(placed.map(([position]) => position)).toEqual(["0", "1"]);
    expect(spread.map(([position]) => position)).toEqual(["1"]);
  });
});

describe("a name taken out of a list", () => {
  it("reads the entry at its place, up to the first one that takes the others", () => {
    const { db, table } = factsFor({
      "/f.ts":
        "declare const pair: [string, string, string];\nexport const [verb, , ...more] = pair;\nexport const [, url = '/'] = pair;\n",
    });
    expect(
      rows(db, table, "readsProperty").map(([name, , place]) => [name, place]),
    ).toEqual([
      ["verb", "0"],
      ["url = '/'", "1"],
    ]);
  });
});

describe("finding the environment objects in a file", () => {
  function objectsIn(
    source: string,
    environmentObjects: readonly string[] = ["process.env"],
  ): string[] {
    const project = new Project({ useInMemoryFileSystem: true });
    const sourceFile = project.createSourceFile("/mod.ts", source);
    return environmentObjectsIn(
      createNodeTable(environmentObjects),
      sourceFile,
    ).map((node) => `${node.getStartLineNumber()}:${node.getText()}`);
  }

  it("finds the object wherever the file hands it on", () => {
    expect(
      objectsIn(
        [
          "export function requireEnv(name: string): string {",
          "  return process.env[name] ?? '';",
          "}",
          "export const reader = makeReader(process.env);",
          "export const all = { ...process.env };",
          "",
        ].join("\n"),
      ),
    ).toEqual(["2:process.env", "4:process.env", "5:process.env"]);
  });

  it("skips a file whose every read spells its own variable", () => {
    expect(
      objectsIn(
        [
          "export const port = process.env.PORT;",
          "export const host = process.env['HOST'];",
          "",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("finds nothing in a file that never writes a declared path", () => {
    expect(
      objectsIn(
        [
          "declare const settings: Record<string, string>;",
          "export const one = settings['A'];",
          "",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("finds nothing when no pack says which object is the environment", () => {
    expect(objectsIn("export const x = process.env[name];", [])).toEqual([]);
  });
});

describe("the calls a body runs", () => {
  const LOAD = [
    "export const load = () => {",
    "  fetch();",
    "  items.map((x) => save(x));",
    "  items.forEach(function (x) { touch(x); });",
    "  function helper() { log(); }",
    "};",
    "",
  ].join("\n");
  const LOAD_ARROW = LOAD.slice(
    LOAD.indexOf("() =>"),
    LOAD.lastIndexOf("}") + 1,
  );

  it("says an arrow and a function expression run inline, and a nested declaration does not", () => {
    const { db, table } = factsFor({ "/load.ts": LOAD });
    expect(rows(db, table, "inlineFn").map((row) => row[0])).toEqual([
      "(x) => save(x)",
      "function (x) { touch(x); }",
    ]);
    expect(
      rows(db, table, "containsFn")
        .filter((row) => row[0]?.startsWith("() =>"))
        .map((row) => row[1]),
    ).toEqual([
      "(x) => save(x)",
      "function (x) { touch(x); }",
      "function helper() { log(); }",
    ]);
  });

  it("lists the calls the summary walk reaches, in the order it reaches them", () => {
    const { db, table } = factsFor({ "/load.ts": LOAD });
    const load = keyOfText(table, LOAD_ARROW);
    const fromFacts = (callsRun(db, [load]).get(load) ?? []).map((key) =>
      table.byId.get(key)?.getText(),
    );
    const walked = callsInUnitBody(table.byId.get(load) as Node).map((call) =>
      call.getText(),
    );
    expect(fromFacts).toEqual(walked);
    expect(fromFacts).toContain("save(x)");
    expect(fromFacts).not.toContain("log()");
  });
});

describe("declarations that lead one to the next", () => {
  const LINKS = 2000;
  const inARow = (line: (at: number) => string): string =>
    Array.from({ length: LINKS }, (_, at) => line(at + 1)).join("\n");

  it.each([
    {
      written: "functions that each call the one before",
      source: `function f0() {}\n${inARow((at) => `function f${at}() { f${at - 1}(); }`)}\nexport default f${LINKS};`,
      relation: "bodyCalls",
      stated: LINKS,
    },
    {
      written: "arrows that each return the one before",
      source: `const f0 = () => 1;\n${inARow((at) => `const f${at} = () => f${at - 1};`)}\nexport default f${LINKS};`,
      relation: "returnsValue",
      stated: LINKS + 1,
    },
    {
      written: "names that each read the one before",
      source: `const a0 = 1;\n${inARow((at) => `const a${at} = a${at - 1};`)}\nexport default a${LINKS};`,
      relation: "binds",
      stated: 2 * LINKS + 1,
    },
    {
      written: "classes that each extend the one before",
      source: `class C0 {}\n${inARow((at) => `class C${at} extends C${at - 1} {}`)}\nexport default C${LINKS};`,
      relation: "extends",
      stated: LINKS,
    },
  ])("states every one of 2000 $written", ({ source, relation, stated }) => {
    const { db } = factsFor({ "/app.ts": source });
    expect(db.facts(relation)).toHaveLength(stated);
  });

  it("goes on with the names that wait when the checker threw on another", () => {
    const file = new Project({ useInMemoryFileSystem: true }).createSourceFile(
      "/app.ts",
      [
        "function kept() {}",
        "function broken() {}",
        "const both = [broken, kept];",
        "function other() {}",
        "const all = [both, other];",
      ].join("\n"),
    );
    const listed = (text: string): Identifier => {
      const [name] = file
        .getDescendantsOfKind(SyntaxKind.ArrayLiteralExpression)
        .flatMap((list) => list.getElements())
        .filter(Node.isIdentifier)
        .filter((element) => element.getText() === text);
      if (name === undefined) {
        throw new Error(`no list has ${text}`);
      }
      return name;
    };
    vi.spyOn(listed("broken"), "getSymbol").mockImplementation(() => {
      throw new TypeError("the checker doesn't know this file");
    });
    const db = new Database();
    const table = createNodeTable();

    expect(() => emitReferenceFacts(db, table, listed("both"))).toThrow(
      "the checker doesn't know this file",
    );
    emitReferenceFacts(db, table, listed("other"));

    expect(rows(db, table, "binds").map(([name]) => name)).toEqual([
      "both",
      "both = [broken, kept]",
      "kept",
      "other",
    ]);
  });
});

describe("the calls a body writes as statements", () => {
  const ROUTES = {
    "/routes.ts": [
      "setup();",
      "export function routes(kind: string) {",
      '  get("a");',
      "  if (dev) {",
      '    post("b");',
      '  } else put("c");',
      "  switch (kind) {",
      '    case "x":',
      '      patch("d");',
      "  }",
      "  try {",
      '    remove("e");',
      "  } catch {",
      '    head("f");',
      "  } finally {",
      '    trace("g");',
      "  }",
      "  {",
      '    scoped("h");',
      "  }",
      '  const x = build("i");',
      '  const inner = () => { skip("j"); };',
      '  for (const item of items) { loop("k"); }',
      "}",
      "run();",
    ].join("\n"),
  };

  it("places a function's and the file's calls in order through if, switch, try and a block, and not a nested function's or a loop's", () => {
    const { db, table } = factsFor(ROUTES);
    const placed: Record<string, string[]> = {};
    const sorted = [...rows(db, table, "bodyCallAt")].sort(
      (a, b) => Number(a[1]) - Number(b[1]),
    );
    for (const [owner = "", , call = ""] of sorted) {
      const owned = owner.slice(0, 22);
      placed[owned] = [...(placed[owned] ?? []), call.split("(")[0] ?? ""];
    }
    expect(placed).toEqual({
      "/routes.ts": ["setup", "run"],
      "export function routes": [
        "get",
        "post",
        "put",
        "patch",
        "remove",
        "head",
        "trace",
        "scoped",
      ],
      '() => { skip("j"); }': ["skip"],
    });
  });

  it("says which of them are written inside another statement: an if, a switch, a try and a block", () => {
    const { db, table } = factsFor(ROUTES);
    expect(
      rows(db, table, "nestedBodyCall").map(
        ([call = ""]) => call.split("(")[0],
      ),
    ).toEqual(["post", "put", "patch", "remove", "head", "trace", "scoped"]);
  });
});
