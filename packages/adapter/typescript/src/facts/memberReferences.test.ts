import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { nodeId } from "./extract.js";
import { MemberReferences } from "./memberReferences.js";
import { ResolutionStore } from "./store.js";

import type {
  MethodDeclaration,
  Node,
  PropertyAccessExpression,
  SourceFile,
} from "ts-morph";

const readsIn = (file: SourceFile) =>
  file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression);

/** Leaves every member read of the source, and lists the ones taken for a declaration, in the order written. */
function takenFor(
  source: string,
  declaration: (file: SourceFile) => Node | undefined,
  path = "/orders.ts",
): string[] {
  const file = createTestProject().createSourceFile(path, source);
  const unasked = new MemberReferences();
  readsIn(file).forEach((read) => {
    unasked.leave(read);
  });
  return unasked
    .takeReferencesTo(declaration(file) as Node)
    .map((read) => read.getText())
    .sort();
}

const methodOf = (file: SourceFile) =>
  file.getClassOrThrow("Orders").getMethods()[0];

const callOf = (name: string) => (file: SourceFile) =>
  file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((call) => call.getExpression().getText() === name);

/** What the calls of `run`, the first function in `/orders.ts`, pass it. */
function passedToRun(files: Record<string, string>): string[] {
  const project = createTestProject();
  for (const [path, text] of Object.entries(files)) {
    project.createSourceFile(path, text);
  }
  const store = new ResolutionStore();
  store.notePossibleCallers(project.getSourceFiles());
  const [state] = project
    .getSourceFileOrThrow("/orders.ts")
    .getFunctionOrThrow("run")
    .getParameters();
  return store
    .argumentsPassedTo(state as Node)
    .map(({ argument }) => argument.getText());
}

describe("the member reads that could refer to a declaration", () => {
  it("are the ones with its name, on any object", () => {
    expect(
      takenFor(
        `class Orders { list() {} }
         a.list(); b.c.list(); a.remove();`,
        methodOf,
      ),
    ).toEqual(["a.list", "b.c.list"]);
  });

  it("are the ones with the string in a quoted name", () => {
    expect(
      takenFor(`class Orders { "list"() {} } a.list(); a.remove();`, methodOf),
    ).toEqual(["a.list"]);
  });

  it("are all of them for a computed name, which could be any", () => {
    expect(
      takenFor("class Orders { [LIST]() {} } a.list(); a.remove();", methodOf),
    ).toEqual(["a.list", "a.remove"]);
  });

  it("include a read of the default export, which leaves the function's own name", () => {
    expect(
      takenFor(
        "export default function list() {} orders.default(); orders.remove();",
        (file) => file.getFunctionOrThrow("list"),
      ),
    ).toEqual(["orders.default"]);
  });

  it("are the reads of a field for the value that is written into it", () => {
    const source = `class Orders {
      constructor(private dao: Dao, log: Log) { this.dao = (await wrap(dao)) as Dao; log.info(); }
    }`;
    expect(takenFor(source, callOf("wrap"))).toEqual(["this.dao"]);
    // JavaScript has no parameter properties, so no read binds to the value.
    expect(
      takenFor("exports.dao = wrap(dao);", callOf("wrap"), "/orders.js"),
    ).toEqual([]);
  });

  it("are none for a value that isn't written into a name", () => {
    expect(
      takenFor("send(wrap(dao)); a.wrap(); a.dao();", callOf("wrap")),
    ).toEqual([]);
  });
});

describe("a member read left for later", () => {
  it("is taken once, by its key or by its name", () => {
    const file = createTestProject().createSourceFile(
      "/orders.ts",
      "class Orders { list() {} } a.list(); b.list();",
    );
    const [first, second] = readsIn(file) as [
      PropertyAccessExpression,
      PropertyAccessExpression,
    ];
    const unasked = new MemberReferences();
    unasked.leave(first);
    unasked.leave(second);

    expect(unasked.take(nodeId(first))).toEqual([first]);
    expect(unasked.take(nodeId(first))).toEqual([]);
    expect(unasked.takeReferencesTo(methodOf(file) as Node)).toEqual([second]);
    expect(unasked.takeReferencesTo(methodOf(file) as Node)).toEqual([]);
  });

  it.each<[string, string, (left: MemberReferences, file: SourceFile) => void]>(
    [
      [
        "it itself",
        "class Orders { list() {} }",
        (left, file) => left.take(nodeId(readsIn(file)[0] as Node)),
      ],
      [
        "a method with its name",
        "class Orders { list() {} }",
        (left, file) => left.takeReferencesTo(methodOf(file) as Node),
      ],
      [
        "a method whose name could be any",
        "class Orders { [LIST]() {} }",
        (left, file) => left.takeReferencesTo(methodOf(file) as Node),
      ],
    ],
  )("isn't left when something looked for %s before", (_, orders, lookFor) => {
    const file = createTestProject().createSourceFile(
      "/orders.ts",
      `${orders} a.list();`,
    );
    const [read] = readsIn(file) as [PropertyAccessExpression];
    const unasked = new MemberReferences();

    lookFor(unasked, file);

    expect(unasked.leave(read)).toBe(false);
    expect(new MemberReferences().leave(read)).toBe(true);
  });

  it.each([
    ["a method", "export class Orders { list(state: string) {} }", "list"],
    [
      "a quoted method",
      'export class Orders { "list"(state: string) {} }',
      "list",
    ],
    [
      "a method with a computed name",
      'const LIST = "list"; export class Orders { [LIST](state: string) {} }',
      "list",
    ],
  ])("is found from the side of %s", (_, source, name) => {
    const project = createTestProject();
    project.createSourceFile("/orders.ts", source);
    project.createSourceFile(
      "/app.ts",
      `import { Orders } from "./orders.js";
       declare const given: Orders;
       given.${name}("open");`,
    );
    const store = new ResolutionStore();
    store.notePossibleCallers(project.getSourceFiles());
    const [state] = (
      methodOf(project.getSourceFileOrThrow("/orders.ts")) as MethodDeclaration
    ).getParameters();

    expect(
      store
        .argumentsPassedTo(state as Node)
        .map(({ argument }) => argument.getText()),
    ).toEqual(['"open"']);
  });

  const READ_ORDERS =
    'import { orders } from "./orders.js"; orders.list("open");';
  const BUILDS_ORDERS =
    'import { Orders } from "./orders.js"; new Orders(null).list("open");';

  it.each([
    [
      "a constant in a namespace",
      "export namespace orders { export const list = run; }",
      READ_ORDERS,
    ],
    [
      "a default in a namespace",
      "export namespace orders { export const { list = run } = {} as any; }",
      READ_ORDERS,
    ],
    [
      "a namespace inside another",
      "export namespace all.orders { export const list = run; }",
      'import { all } from "./orders.js"; all.orders.list("open");',
    ],
    [
      "a field of a class expression",
      "export const Orders = class { constructor(given: any) {} list = run; };",
      BUILDS_ORDERS,
    ],
    [
      "a field that a class expression's constructor writes",
      "export const Orders = class { constructor(readonly list: any) { this.list = run; } };",
      BUILDS_ORDERS,
    ],
    [
      "a class expression that only a type refers to",
      "const Orders = class { list = run; }; export type Given = InstanceType<typeof Orders>;",
      'import type { Given } from "./orders.js"; declare const given: Given; given.list("open");',
    ],
  ])("is found from a function's side through %s", (_, orders, app) => {
    expect(
      passedToRun({
        "/orders.ts": `export function run(state: string) {} ${orders}`,
        "/app.ts": app,
      }),
    ).toEqual(['"open"']);
  });

  it("is found from a function's side through a script's global variable", () => {
    expect(
      passedToRun({
        "/orders.ts":
          'function run(state: string) {} var list = run; globalThis.list("open");',
      }),
    ).toEqual(['"open"']);
  });

  it("is found when another question reads its file after its method was looked for", () => {
    const project = createTestProject();
    const orders = project.createSourceFile(
      "/orders.ts",
      "export class Orders { list(state: string, limit: number) {} }",
    );
    const app = (name: string, limit: number) =>
      project.createSourceFile(
        `/${name}.ts`,
        `import { Orders } from "./orders.js";
         declare const given: Orders;
         function start() {}
         start();
         given.list("open", ${limit});`,
      );
    const [state, limit] = (methodOf(orders) as MethodDeclaration)
      .getParameters()
      .map((parameter) => parameter as Node) as [Node, Node];
    const store = new ResolutionStore();
    store.notePossibleCallers([app("app", 1)]);
    expect(store.argumentsPassedTo(state)).toHaveLength(1);

    store.resolveCallable(
      app("later", 2)
        .getFirstDescendantByKindOrThrow(SyntaxKind.CallExpression)
        .getExpression(),
    );

    expect(
      store
        .argumentsPassedTo(limit)
        .map(({ argument }) => argument.getText())
        .sort(),
    ).toEqual(["1", "2"]);
  });

  it("is found through a constant that requires the module", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/run.js",
      "module.exports = function run(state) {};",
    );
    project.createSourceFile(
      "/index.ts",
      'export const run = require("./run.js");',
    );
    project.createSourceFile(
      "/app.ts",
      'import * as all from "./index.js"; all.run("open");',
    );
    const store = new ResolutionStore();
    store.notePossibleCallers(project.getSourceFiles());
    const run = project
      .getSourceFileOrThrow("/run.js")
      .getFirstDescendantByKindOrThrow(SyntaxKind.FunctionExpression);

    expect(
      store
        .argumentsPassedTo(run.getParameters()[0] as Node)
        .map(({ argument }) => argument.getText()),
    ).toEqual(['"open"']);
  });
});
