import { Project, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createDependencySink, withDependencySink } from "../depTracking.js";
import { declarationsOf, recordTypeOrigins, typeOf } from "./typeOrigins.js";

import type { Node, SourceFile } from "ts-morph";

type Files = Record<string, string>;

/** The files reported while `ask` runs over `/orders.ts`. */
function reportedWhile(
  files: Files,
  ask: (orders: SourceFile) => void,
): string[] {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { strict: true },
  });
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(name, text);
  }
  const sink = createDependencySink();
  withDependencySink(sink, () =>
    ask(project.getSourceFileOrThrow("/orders.ts")),
  );
  return [...sink.files].sort();
}

const lastOf = (nodes: readonly Node[]): Node => nodes[nodes.length - 1];

const STORE = `export class Store {
  other() { return 1; }
}
`;

/** The files reported for the callee of the last call in `/orders.ts`. */
const reportedForCallee = (files: Files): string[] =>
  reportedWhile(files, (orders) => {
    const calls = orders.getDescendantsOfKind(SyntaxKind.CallExpression);
    declarationsOf(calls[calls.length - 1].getExpression());
  });

describe("declarationsOf", () => {
  it("reports the files between the call and the class that has no such method", () => {
    const files = {
      "/base.ts": "export class Base {}",
      "/store.ts": `import { Base } from "./base";\n${STORE.replace("Store", "Store extends Base")}`,
      "/barrel.ts": 'export * from "./store";',
      "/shop.ts":
        'import { Store } from "./barrel";\nexport const store = new Store();',
      "/unrelated.ts": "export const one = 1;",
      "/orders.ts": 'import { store } from "./shop";\nstore.find();',
    };
    expect(reportedForCallee(files)).toEqual([
      "/base.ts",
      "/orders.ts",
      "/shop.ts",
      "/store.ts",
    ]);
  });

  it("reports what the object is, since it can become something else", () => {
    const files = {
      "/node_modules/kit/index.d.ts":
        "export declare class Kit { read(): string }",
      "/shop.ts":
        'import { Kit } from "kit";\nexport const seen = new Map<string, string>();\nexport const kit = new Kit();',
      "/services.ts":
        'import { kit, seen } from "./shop";\nexport const services = { kit, seen };',
      "/orders.ts": 'import { services } from "./services";\n',
    };
    for (const call of ['services.seen.get("a");', "services.kit.read();"]) {
      expect(
        reportedForCallee({
          ...files,
          "/orders.ts": files["/orders.ts"] + call,
        }),
      ).toEqual(["/orders.ts", "/services.ts", "/shop.ts"]);
    }
  });

  it("leaves out what the object is made from, when that doesn't decide what it is", () => {
    const files = {
      "/config.ts": 'export const config = { level: "info" };',
      "/log.ts":
        'import { config } from "./config";\nclass Log { info() { return 1; } }\nconst create = (one: { level: string }) => new Log();\nexport const log = create(config);',
      "/orders.ts": 'import { log } from "./log";\nlog.info();',
    };
    expect(reportedForCallee(files)).toEqual(["/log.ts", "/orders.ts"]);
  });

  it("reports the classes passed over for a method a base class declares", () => {
    const files = {
      "/store.ts": STORE,
      "/small.ts":
        'import { Store } from "./store";\nexport class Small extends Store {}',
      "/orders.ts": 'import { Small } from "./small";\nnew Small().other();',
    };
    expect(reportedForCallee(files)).toContain("/small.ts");
  });

  it("leaves out the files of a package", () => {
    const files = {
      "/node_modules/kit/index.d.ts": "export declare class Kit {}",
      "/orders.ts": 'import { Kit } from "kit";\nnew Kit().find();',
    };
    expect(reportedForCallee(files)).toEqual(["/orders.ts"]);
  });

  it("follows a value that leads back to itself once", () => {
    const files = {
      "/a.ts": 'import { b } from "./b";\nexport const a = b;',
      "/b.ts": 'import { a } from "./a";\nexport const b = a;',
      "/orders.ts": 'import { a } from "./a";\na.find();',
    };
    expect(reportedForCallee(files)).toEqual(["/a.ts", "/b.ts", "/orders.ts"]);
  });
});

const PARTS = `export type Id = string;
export interface Line { id: Id; at: Date }
export const make = (id: string) => ({ id });
export const wrap = <Value>(value: Value) => ({ value });
export const size = 1;
`;

const KIT = `export declare function read<T>(fields: T): { of: T };
export declare function keep<T>(value: T, size: number): T;
export declare function log(size: number): Date;
`;

/** The files reported for what the last variable in `/orders.ts` is. */
const reportedForVariable = (orders: string, more: Files = {}): string[] =>
  reportedWhile(
    {
      "/node_modules/kit/index.d.ts": KIT,
      "/parts.ts": PARTS,
      ...more,
      "/orders.ts": orders,
    },
    (file) =>
      recordTypeOrigins(
        lastOf(file.getDescendantsOfKind(SyntaxKind.VariableDeclaration)),
      ),
  ).filter((file) => file !== "/orders.ts");

describe("recordTypeOrigins", () => {
  it.each([
    [
      "a type's name",
      'import type { Id } from "./parts";\nlet it: Id[] | null;',
    ],
    [
      "a name an alias in the file uses",
      'import type { Id } from "./parts";\ntype Own = { [key: string]: Id };\nlet it: Own;',
    ],
    [
      "what a package is given",
      'import { read } from "kit";\nimport { size } from "./parts";\nconst it = read({ all: { size } });',
    ],
    [
      "what a generic function is given",
      'import { size } from "./parts";\nconst same = <T>(value: T) => value;\nconst it = same(size);',
    ],
    [
      "what picks an overload",
      'import { size } from "./parts";\ndeclare function load(id: string): Date;\ndeclare function load(id: number): Error;\nconst it = load(size);',
    ],
    [
      "what a cast says",
      'import type { Id } from "./parts";\nconst it = JSON.parse("1") as Id;',
    ],
    [
      "what a tagged template is given",
      'import type { Id } from "./parts";\ndeclare function sql<T>(text: TemplateStringsArray): T;\nconst it = sql<Id>`select 1`;',
    ],
    [
      "the parameters of a function",
      'import type { Id } from "./parts";\nconst fn = (id: Id) => 1;\nlet it: Parameters<typeof fn>[0];',
    ],
  ])("follows %s", (_name, orders) => {
    expect(reportedForVariable(orders)).toEqual(["/parts.ts"]);
  });

  it.each([
    [
      "what a function of the project is given, when its result is written",
      'import { size } from "./parts";\nconst plain = (value: number) => "one";\nconst it = plain(size);',
    ],
    [
      "what a package's function is given, when its result is written",
      'import { log } from "kit";\nimport { size } from "./parts";\nconst it = log(size);',
    ],
    [
      "what a generic function is given beside what it works its types out from",
      'import { keep } from "kit";\nimport { size } from "./parts";\nconst it = keep("one", size);',
    ],
    [
      "what a generic function is given, when its types are written",
      'import { keep, read } from "kit";\nimport { size } from "./parts";\nconst it = read<number>(size);',
    ],
    [
      "what a package that isn't installed is given",
      'import { open } from "missing";\nimport { size } from "./parts";\nconst it = open(size);',
    ],
    [
      "the other fields of an object it reads one off",
      'import { make, size } from "./parts";\nconst all = { make, size, name: "one" };\nconst it = all.name;',
    ],
    [
      "a function in an object",
      'import { size } from "./parts";\nconst it = { read: () => size };',
    ],
    [
      "a value with a type written beside it",
      'import { size } from "./parts";\nconst it: number = size;',
    ],
    [
      "what a cast is written on",
      'import { size } from "./parts";\nconst it = size as unknown;',
    ],
  ])("leaves out %s", (_name, orders) => {
    expect(reportedForVariable(orders)).toEqual([]);
  });

  it("follows the one part of a package's object that is read, and not those beside it", () => {
    const routers = {
      "/node_modules/kit/index.d.ts": `export declare function router<R>(parts: R): { r: R };
export declare function client<T>(): T extends { r: infer R } ? { [K in keyof R]: R[K] } : never;`,
      "/orders.ts": "",
      "/sales.ts": 'export const sales = { total: "one" };',
      "/stock.ts": "export const stock = { left: 1 };",
      "/root.ts":
        'import { router } from "kit";\nimport { sales } from "./sales";\nimport { stock } from "./stock";\nexport const root = router({ sales, stock });',
      "/api.ts":
        'import { client } from "kit";\nimport type { root } from "./root";\nexport const api = client<typeof root>();',
    };
    expect(
      reportedForVariable(
        'import { api } from "./api";\nconst it = api.sales.total;',
        routers,
      ),
    ).toEqual(["/api.ts", "/root.ts", "/sales.ts"]);
    expect(
      reportedForVariable(
        'import { api } from "./api";\nconst it = api;',
        routers,
      ),
    ).toEqual(["/api.ts", "/root.ts", "/sales.ts", "/stock.ts"]);
  });

  it("follows a call whose method is written in a package's generic type", () => {
    expect(
      reportedForVariable(
        'import { api } from "./api";\nconst it = api.sales.query();',
        {
          "/node_modules/kit/index.d.ts": `export interface Query<Out> { out: Out }
export declare function query<Out>(run: () => Out): Query<Out>;
export type Client<T> = { [K in keyof T]: T[K] extends Query<infer Out> ? { query(): Out } : never };
export declare function client<T>(): Client<T>;`,
          "/orders.ts": "",
          "/sales.ts":
            'import { query } from "kit";\nexport const sales = query(() => "one");',
          "/root.ts":
            'import { sales } from "./sales";\nexport const root = { sales };',
          "/api.ts":
            'import { client } from "kit";\nimport type { root } from "./root";\nexport const api = client<typeof root>();',
        },
      ),
    ).toEqual(["/api.ts", "/root.ts", "/sales.ts"]);
  });

  it("leaves an interface's fields to whoever reads its shape", () => {
    const cart = {
      "/cart.ts":
        'import type { Line } from "./parts";\nexport interface Cart { line: Line }',
    };
    expect(
      reportedForVariable(
        'import type { Cart } from "./cart";\nlet it: Cart;',
        cart,
      ),
    ).toEqual(["/cart.ts"]);
    expect(
      reportedForVariable(
        'import type { Cart } from "./cart";\nlet it: Cart["line"];',
        cart,
      ),
    ).toEqual(["/cart.ts", "/parts.ts"]);
  });
});

/** The files reported for the type of the last destructured name in `/orders.ts`. */
const reportedForName = (
  wanted: "source" | "all" | "printed",
  orders: string,
): string[] =>
  reportedWhile({ "/parts.ts": PARTS, "/orders.ts": orders }, (file) =>
    typeOf(
      lastOf(file.getDescendantsOfKind(SyntaxKind.BindingElement)),
      wanted,
    ),
  );

describe("typeOf", () => {
  const INLINE =
    'import type { Id } from "./parts";\nfunction show({ line }: { line: { id: Id } }) {}';
  const NAMED =
    'import type { Id } from "./parts";\ntype Line = { id: Id };\nfunction show({ line }: { line: Line }) {}';

  it("follows the members of a type without a name only when it is printed", () => {
    expect(reportedForName("printed", INLINE)).toContain("/parts.ts");
    expect(reportedForName("all", INLINE)).toEqual(["/orders.ts"]);
    expect(reportedForName("printed", NAMED)).toEqual(["/orders.ts"]);
  });

  it("leaves out the members beside the one that is read", () => {
    const orders =
      'import type { Id } from "./parts";\ntype All = { id: Id; size: number; name: string };\nfunction show({ size }: Pick<All, "id" | "size"> & { more: Id }) {}';
    expect(reportedForName("printed", orders)).toEqual(["/orders.ts"]);
  });

  it("follows what a mapped type makes of each member", () => {
    const orders =
      'import type { Id } from "./parts";\ntype Each<T> = { [K in keyof T]: { value: T[K]; id: Id } };\nfunction show({ size }: Each<{ size: number }>) {}';
    expect(reportedForName("printed", orders)).toContain("/parts.ts");
  });
});
