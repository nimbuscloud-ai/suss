import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";

import { importTargetsIn } from "../bootstrap/programImports.js";
import { NO_USES, type Uses, usesIn } from "./importUses.js";

const ORDERS = "/src/orders.ts";

/** What a file with this text does with `orders.ts`, or with the file at `target`. */
function usesOf(
  text: string,
  { filePath = "/src/app.ts", target = ORDERS } = {},
): Uses {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { allowJs: true },
  });
  project.createSourceFile(
    ORDERS,
    `export interface Order { id: string }
export class Store { load(id: string) { return this.find(id); } find(id: string) { return id; } }
export const table = new Map<string, unknown>();
export const limits = { size: 1 };
export function find(id: unknown, options?: unknown): any { return id; }
export function isOrder(value: unknown): value is Order { return true; }
`,
  );
  project.createSourceFile("/src/log.ts", "export function log(...a: any) {}");
  const sourceFile = project.createSourceFile(filePath, text);
  return (
    usesIn(sourceFile, importTargetsIn(project, sourceFile)).get(target) ??
    NO_USES
  );
}

const IMPORT =
  'import { find, isOrder, limits, Store, table, type Order } from "./orders";\nimport { log } from "./log";\n';

describe("what a file does with a file it imports", () => {
  it.each([
    ["the value is written above the call", 'const id = "1";\nfind(id);'],
    ["the value is in the call", 'find("1");'],
    ["the value is assigned later", 'let id = "";\nid = "1";\nfind(id);'],
    ["a field is assigned", 'const one: any = {};\none.id = "1";\nfind(one);'],
    ["the value is spread", 'const one = { id: "1" };\nfind({ ...one });'],
    [
      "the value is a default",
      'function run(id = "1") {\n  find(id);\n}\nrun();',
    ],
    ["a local function returns it", 'const id = () => "1";\nfind(id());'],
    ["a table has it", 'const ids = { a: "1" };\nfind(ids.a);'],
    [
      "it is pushed to a list",
      'const ids: string[] = [];\nids.push("1");\nfind(ids);',
    ],
    [
      "it is assigned into an object",
      'const one: any = {};\nObject.assign(one, { id: "1" });\nexport const found = find(one);',
    ],
    [
      "it is written under another name",
      'const one: any = {};\nconst same = one;\nsame.id = "1";\nexport const found = find(one);',
    ],
    [
      "it makes the router that calls the handler",
      'const orders = make("1");\norders.get((res: any) => res.done(find));',
    ],
    ["a call is made on what came back", 'const found = find;\nfound("1");'],
    [
      "it comes back from a promise",
      'find("0").then((one: any) => one.load("1"));',
    ],
    ["the class is constructed", 'new Store().load("1");'],
    [
      "a method overrides one of theirs",
      'class Own extends Store {\n  find(id: string) {\n    return "1";\n  }\n}\nnew Own();',
    ],
    [
      "a method of a subclass calls this",
      'class Own extends Store {\n  run() {\n    return this.load("1");\n  }\n}',
    ],
    ["a field of theirs is assigned", "limits.size = 1;"],
    ["their table is written to", 'table.set("a", "1");'],
    [
      "a name is narrowed first",
      'declare const one: any;\nif (isOrder(one)) {\n  one.send("1");\n}',
    ],
    [
      "the call is under a condition",
      'declare const kind: string;\nif (kind === "1") {\n  find(kind);\n}',
    ],
    ["JSX passes it", 'export const page = () => <Store id="1" />;'],
  ])("changes with the value when %s", (_name, text) => {
    const filePath = "/src/app.tsx";
    const before = usesOf(IMPORT + text, { filePath });
    const other = text.replace('"1"', '"2"').replace("= 1", "= 2");
    const after = usesOf(IMPORT + other, { filePath });
    expect(before.calls).not.toBe("");
    expect(after.calls).not.toBe(before.calls);
  });

  it.each([
    ["require", 'const { find } = require("./orders");\nfind("1");'],
    [
      "require, as one value",
      'const orders = require("./orders");\norders.find("1");',
    ],
    [
      "import and require",
      'import orders = require("./orders");\norders.find("1");',
    ],
    [
      "import, while the program runs",
      'const orders = await import("./orders");\norders.find("1");',
    ],
    [
      "what a compiler writes",
      'const orders_1 = __importDefault(require("./orders"));\n(0, orders_1.find)("1");',
    ],
    [
      "a require it made itself",
      'import { createRequire } from "node:module";\nimport { limits } from "./orders";\nconst load = createRequire(import.meta.url);\nload("./orders").find("1");',
    ],
  ])(
    "changes with the value when the file is loaded with %s",
    (_name, text) => {
      const before = usesOf(text);
      expect(before.calls).not.toBe("");
      expect(usesOf(text.replace('"1"', '"2"')).calls).not.toBe(before.calls);
    },
  );

  const CALL = "export function run(id: string) {\n  return find(id);\n}\n";

  it.each([
    ["a line is added above", `${IMPORT}\n\n${CALL}`],
    ["a comment is added", `${IMPORT}// Runs it.\n${CALL}`],
    [
      "another function is added",
      `${IMPORT}const size = 2;\nlog(size);\n${CALL}`,
    ],
    [
      "another name is imported from elsewhere",
      `import { inspect } from "node:util";\n${IMPORT}${CALL}`,
    ],
    [
      "a statement beside the call logs something",
      IMPORT + CALL.replace("  return", '  log("found");\n  return'),
    ],
  ])("stays the same when %s", (_name, text) => {
    expect(usesOf(text)).toEqual(usesOf(IMPORT + CALL));
  });

  it("changes when a call moves into a loop, a class or another function", () => {
    const placed = [
      'find("1");',
      'for (const one of [1]) {\n  find("1");\n}',
      'class Own {\n  run() {\n    find("1");\n  }\n}',
      'function run() {\n  find("1");\n}',
      'function start() {\n  find("1");\n}',
    ].map((text) => usesOf(IMPORT + text).calls);
    expect(new Set(placed).size).toBe(placed.length);
  });

  it("changes when two calls swap places", () => {
    expect(usesOf(`${IMPORT}find("1");\nfind("2");`).calls).not.toBe(
      usesOf(`${IMPORT}find("2");\nfind("1");`).calls,
    );
  });

  it("changes when the import takes another name, or the same one from another file", () => {
    const [found, other, elsewhere] = [
      'import { find } from "./orders";',
      'import { isOrder as find } from "./orders";',
      'import { isOrder } from "./orders";\nimport { log as find } from "./log";\nisOrder("1");',
    ].map((line) => usesOf(`${line}\nfind("1");`).calls);
    expect(other).not.toBe(found);
    expect(elsewhere).not.toBe(found);
  });

  it("is empty for an import nothing uses, and for no import", () => {
    expect(usesOf(IMPORT)).toEqual(NO_USES);
    expect(usesOf('import "./orders";')).toEqual(NO_USES);
    expect(usesOf("log();")).toEqual(NO_USES);
  });
});

describe("a file that only takes types from another", () => {
  it.each([
    ["a field", "export interface Basket {\n  first: Order;\n}"],
    ["a parameter", "export function run(one: Order) {}"],
    ["a type argument", "export type Orders = Map<string, Order>;"],
  ])("calls nothing there for %s", (_name, text) => {
    const { calls, passesOn } = usesOf(IMPORT + text);
    expect(calls).toBe("");
    expect(passesOn).not.toBe("");
  });

  it("still calls through a parameter that has the type", () => {
    const text = 'export function run(one: Store) {\n  one.load("1");\n}';
    expect(usesOf(IMPORT + text).calls).not.toBe("");
    expect(usesOf(IMPORT + text).calls).not.toBe(
      usesOf(IMPORT + text.replace("1", "2")).calls,
    );
  });

  it("counts the types a decorated class's constructor takes, since a framework passes them in", () => {
    const injected = "class Own {\n  constructor(private store: Store) {}\n}";
    expect(usesOf(IMPORT + injected).calls).toBe("");
    expect(usesOf(`${IMPORT}@Injectable()\n${injected}`).calls).not.toBe("");
  });
});

describe("whether a file hands on what it imports", () => {
  it.each([
    ["it exports the name again", 'export { find } from "./orders";'],
    ["it exports a table with it", `${IMPORT}export const shop = { find };`],
    [
      "a function returns what one of theirs gave",
      `${IMPORT}export function run() {\n  return find("1");\n}`,
    ],
    ["the default export returns it", `${IMPORT}export default () => find;`],
    [
      "it passes it to a function it was given",
      `${IMPORT}export function run(use: any) {\n  use(find);\n}`,
    ],
    [
      "a local function it is passed to puts it in an exported table",
      `${IMPORT}export const shop = new Map();\nfunction add(run: any) {\n  shop.set("a", run);\n}\nadd(find);`,
    ],
    ["CommonJS exports it", `${IMPORT}module.exports = { find };`],
  ])("says so when %s", (_name, text) => {
    expect(usesOf(text).handsOut).toBe(true);
  });

  it.each([
    ["it keeps the result", `${IMPORT}const one = find("1");\nlog(one);`],
    [
      "it puts the result in a string",
      `${IMPORT}export const url = () => "/" + find("1");`,
    ],
    [
      "it compares the result",
      `${IMPORT}export const same = () => find("1") === "1";`,
    ],
    ["it returns nothing", `${IMPORT}export function run() {\n  find("1");\n}`],
  ])("doesn't when %s", (_name, text) => {
    expect(usesOf(text).handsOut).toBe(false);
  });
});

describe("files whose text can't be followed", () => {
  const JAVASCRIPT = "/src/app.js";

  it("counts all of a JavaScript file that gives types in comments", () => {
    const text = `import { find } from "./orders";\n/** @type {"1"} */\nconst id = read();\nfind(id);`;
    expect(usesOf(text, { filePath: JAVASCRIPT }).calls).not.toBe(
      usesOf(text.replace("1", "2"), { filePath: JAVASCRIPT }).calls,
    );
  });

  it("counts all of a file that refers to the other with a path", () => {
    const text = '/// <reference path="./orders.ts" />\nconst size = 1;\n';
    expect(usesOf(text).calls).not.toBe("");
    expect(usesOf(text).calls).not.toBe(usesOf(text.replace("1", "2")).calls);
  });
});

describe("what a file does with its own functions", () => {
  const own = { target: "/src/app.ts" };

  it("changes with what they are passed", () => {
    const text = 'function run(id: string) {}\nrun("1");';
    expect(usesOf(text, own).calls).not.toBe(
      usesOf(text.replace("1", "2"), own).calls,
    );
  });

  it("stays the same when the body of one that calls nothing here changes", () => {
    const text = "export function run(id: string) {\n  return 1;\n}";
    expect(usesOf(text, own)).toEqual(usesOf(text.replace("1", "2"), own));
  });
});
