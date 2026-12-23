/**
 * One edit, and many files that nobody touched, each of which gets to what was
 * edited in its own way. After the edit, a run that reuses the cache has to
 * say what a run with an empty cache says about every one of them.
 *
 * Each file here is read separately, so a file that is read again doesn't hide
 * one that should have been.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type BothWays,
  type Change,
  type Files,
  json,
  type Run,
  removeProjects,
  runBothWays,
} from "./__fixtures__/partialRuns.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

interface OneEdit extends Change {
  readonly name: string;
  /** The text of each file that gets to what is edited, by how it does. */
  readonly spellings: Readonly<Record<string, string>>;
  /** The packages the project uses, when it needs more than Express. */
  readonly linked?: readonly string[];
}

/** A router whose one route sends `value`. */
const sending = (
  imports: string,
  value: string,
): string => `import { Router } from "express";
${imports}
export const router = Router();
router.get("/:id", async (req, res) => {
  res.status(200).json(${value});
});
`;

/** A router whose one route is at `at` and sends `status`, both from the shared constants. */
const routeAt = (
  at: string,
  status: string,
): string => `import { Router } from "express";
import { CODES, ok, PATHS, statusOf } from "./shared";
export const router = Router();
router.get(${at}, (req, res) => {
  res.status(${status}).json({});
});
`;

const OTHER = "  other() {\n    return 1;\n  }\n";
const FIND = `  find(id: string) {
    if (id === "") {
      throw new RangeError("no id");
    }
    return { id };
  }
`;
const FIND_FUNCTION = `export function find(id: string) {
  if (id === "") {
    throw new RangeError("no id");
  }
  return { id };
}
`;

const storeWith = (body: string): Files => ({
  "src/store.ts": `export class Store {\n${body}}\n`,
});

/** Ways to an instance of the class, or to the class. */
const TO_THE_CLASS: Files = {
  "src/barrel.ts": 'export * from "./store";\n',
  "src/outerBarrel.ts": 'export { Store } from "./barrel";\n',
  "src/made.ts": `import { Store } from "./store";
export const store = new Store();
export const getStore = () => store;
export async function openStore() {
  return new Store();
}
export const services = { store, open: { store } };
export const stores = [store];
export const byName = new Map([["main", store]]);
export const maybe = Math.random() > 0.5 ? store : undefined;
`,
  "src/deps.ts": `import type { Store } from "./store";
export interface Deps {
  store: Store;
}
export type Named = Store & { name: string };
export interface Bigger extends Store {
  size: number;
}
`,
  "src/service.ts": `import { store } from "./made";
export const service = {
  go(id: string) {
    return store.find(id);
  },
};
`,
};

const MODULES: Files = {
  "src/objects.ts": `import * as rows from "./rows";
import { table } from "./rows";
export const services = { rows, table };
export default table;
`,
  "src/namespaces.ts": 'export * as rows from "./rows";\n',
  "src/namespacesBarrel.ts": 'export * as shop from "./namespaces";\n',
  "src/rowsBarrel.ts": 'export * from "./rows";\n',
};

const PARTS = `import { z } from "zod";
export type Id = string;
export type Status = "open" | "paid";
export const STATUSES = ["open", "paid"] as const;
export const LIMITS = { max: "ten" };
export enum Level {
  Low = "low",
}
export interface Line {
  id: string;
  kind: "one";
}
export type Page<Item, Next = string> = { items: Item[]; next: Next };
export const LineSchema = z.object({ sku: z.string() });
export const StatusSchema = z.enum(["open", "paid"]);
export function readLine(id: string) {
  return { id, size: "small", at: STATUSES[0] };
}
`;
const OTHER_PARTS = `import { z } from "zod";
export type Id = number;
export type Status = "open" | "paid" | "sent";
export const STATUSES = ["ready", "paid", "sent"] as const;
export const LIMITS = { max: 10 };
export enum Level {
  Low = "low",
  High = "high",
}
export interface Line {
  id: number;
  kind: "two";
  more: string;
}
export type Page<Item, Next = number> = { items: Item[]; next: Next };
export const LineSchema = z.object({ sku: z.number(), size: z.string() });
export const StatusSchema = z.enum(["open", "paid", "sent"]);
export function readLine(id: string) {
  return { id, size: 1, at: STATUSES[0] };
}
`;

const IMPORTED_PARTS = 'import("./parts")';

/** What a field is written as in `cart.ts`, with names that `parts.ts` declares. */
const FIELD_TYPES: Readonly<Record<string, string>> = {
  "a union": "Status",
  "a union, or null": "Status | null",
  "a union, in an array": "Status[]",
  "a union, as the key of a record": "Record<Status, number>",
  "a union, as the key of a mapped type": "{ [Key in Status]: number }",
  "a union, in a template": "`is ${Status}`",
  "a name for a string": "Id",
  "a name for a string, or null": "Id | null",
  "a name for a string, or undefined": "Id | undefined",
  "a name for a string, in an array": "Id[]",
  "a name for a string, in Array<>": "Array<Id>",
  "a name for a string, in a read-only array": "readonly Id[]",
  "a name for a string, in a record": "Record<string, Id>",
  "a name for a string, in an index signature": "{ [key: string]: Id }",
  "a name for a string, in a tuple": "[Id, boolean]",
  "a name for a string, in parentheses": "(Id)",
  "a name for a string, in a map": "Map<string, Id>",
  "a name for a string, in a generic": "Page<Id, boolean>",
  "a generic's default": "Page<boolean>",
  "a name in another file's type, by import()": `${IMPORTED_PARTS}.Id`,
  "an enum": "Level",
  "a field of an interface": 'Line["id"]',
  "every field of an interface": "Line[keyof Line]",
  "the names of an interface's fields": "keyof Line",
  "part of an interface": 'Pick<Line, "id">',
  "an interface without a field": 'Omit<Line, "kind">',
  "a type inferred from an interface":
    "Line extends { kind: infer Kind } ? Kind : never",
  "a constant's values": "(typeof STATUSES)[number]",
  "a constant's field": "(typeof LIMITS)['max']",
  "what a function returns": "ReturnType<typeof readLine>",
  "a field of what a function returns": 'ReturnType<typeof readLine>["size"]',
  "what a schema reads": "z.infer<typeof LineSchema>",
  "what a schema reads, one file further": "z.infer<typeof CartSchema>",
  "a field of what a schema reads": 'z.infer<typeof CartSchema>["lines"]',
};

const CART = `import { z } from "zod";
import {
  LIMITS,
  LineSchema,
  readLine,
  STATUSES,
  StatusSchema,
  type Id,
  type Level,
  type Line,
  type Page,
  type Status,
} from "./parts";
export const CartSchema = z.object({
  status: StatusSchema.optional(),
  lines: z.array(LineSchema),
});
export const find = (id: string) => readLine(id);
export const findAll = async (ids: string[]) => ids.map((id) => find(id));
export const best = STATUSES[0];
export const limits = { ...LIMITS };
export const described: { most: unknown } = { most: LIMITS.max };
${Object.values(FIELD_TYPES)
  .map((type, at) => `export interface Cart${at} {\n  field: ${type};\n}\n`)
  .join("")}`;

const sendingFields = Object.fromEntries(
  Object.keys(FIELD_TYPES).map((name, at) => [
    name,
    sending(
      `import type { Cart${at} } from "./cart";\ndeclare const cart: Cart${at};`,
      "cart",
    ),
  ]),
);

/** Each way to load `find` from a generated file that the tsconfig doesn't include. */
const GENERATED_CLIENT: Readonly<Record<string, string>> = {
  "an import": sending(
    'import { find } from "../generated/client";',
    "find(req.params.id)",
  ),
  "an import of the module": sending(
    'import * as client from "../generated/client";',
    "client.find(req.params.id)",
  ),
  "a require": sending(
    'const { find } = require("../generated/client");',
    "find(req.params.id)",
  ),
  "a file that passes it on": sending(
    'import { find } from "./passedOn";',
    "find(req.params.id)",
  ),
};

/** What a value is before it becomes a `Remote`. All of them have a `get`. */
const VALUES: Readonly<Record<string, string>> = {
  "another class": `import { Near } from "./near";
export const store = new Near();
`,
  "a Map": "export const store = new Map<string, string>();\n",
  "a package's class": `import { Kv } from "kv";
export const store = new Kv();
`,
  "a package's object in two parts": `import { open } from "kv";
export const store = open<string>();
`,
};

/** Ways to a value that is made two or more files away. */
const TO_THE_VALUE: Files = {
  "src/barrel.ts": 'export * from "./value";\n',
  "src/services.ts": `import { store } from "./value";
import type { Value } from "./value";
class Services {
  store = store;
}
export const copy = store;
export const services = { store };
export const made = new Services();
export const typed: { store: Value } = { store };
export const open = () => store;
export const read = (id: string) => store.get(id);
`,
  "src/near.ts": `export class Near {
  async get(id: string) {
    if (id === "") {
      throw new RangeError("no id");
    }
    return { id };
  }
}
`,
  "src/remote.ts": `export class Remote {
  async get(id: string) {
    const found = await fetch("https://stock.example/" + id);
    return found.json();
  }
}
`,
  "node_modules/kv/package.json": json({ name: "kv", types: "index.d.ts" }),
  "node_modules/kv/index.d.ts": `type Reads<T> = { get(id: string): T };
type Writes<T> = { set(id: string, value: T): void };
export declare function open<T>(): Reads<T> & Writes<T>;
export declare class Kv {
  get(id: string): string;
}
`,
};

const VALUE_TYPE = "export type Value = typeof store;\n";

const SWAPPED_VALUES = Object.entries(VALUES).map(
  ([kind, text]): OneEdit => ({
    name: `${kind} that becomes a class, two files away`,
    files: TO_THE_VALUE,
    before: { "src/value.ts": `${text}${VALUE_TYPE}` },
    after: {
      "src/value.ts": `import { Remote } from "./remote";
export const store = new Remote();
${VALUE_TYPE}`,
    },
    spellings: {
      "through a barrel": sending(
        'import { store } from "./barrel";',
        "await store.get(req.params.id)",
      ),
      "a field of an object": sending(
        'import { services } from "./services";',
        "await services.store.get(req.params.id)",
      ),
      "a copy": sending(
        'import { copy } from "./services";',
        "await copy.get(req.params.id)",
      ),
      "what a function returns": sending(
        'import { open } from "./services";',
        "await open().get(req.params.id)",
      ),
      "a field of a class": sending(
        'import { made } from "./services";',
        "await made.store.get(req.params.id)",
      ),
      "a written type": sending(
        'import { typed } from "./services";',
        "await typed.store.get(req.params.id)",
      ),
      "in a function it calls": sending(
        'import { read } from "./services";',
        "await read(req.params.id)",
      ),
    },
  }),
);

const EDITS: readonly OneEdit[] = [
  ...SWAPPED_VALUES,
  {
    name: "the keys a table is read with, two files away",
    files: {
      "src/kinds.ts": 'export type { Kind } from "./kind";\n',
      "src/table.ts": `export const table = {
  books: async () => fetch("https://stock.example/books"),
  games: async () => fetch("https://stock.example/games"),
  films: async () => {
    throw new RangeError("no films");
  },
};
`,
    },
    before: { "src/kind.ts": 'export type Kind = "books" | "games";\n' },
    after: { "src/kind.ts": 'export type Kind = "books" | "films";\n' },
    spellings: {
      "a cast in the key": sending(
        'import type { Kind } from "./kinds";\nimport { table } from "./table";',
        "await table[req.query.kind as Kind]()",
      ),
      "a field of a type as the key": sending(
        'import type { Kind } from "./kinds";\nimport { table } from "./table";\ndeclare const asked: { kind: Kind };',
        "await table[asked.kind]()",
      ),
    },
  },
  {
    name: "what a type is made of, two files away",
    linked: ["express", "zod"],
    files: { "src/cart.ts": CART },
    before: { "src/parts.ts": PARTS },
    after: { "src/parts.ts": OTHER_PARTS },
    spellings: {
      ...sendingFields,
      "a value another function returns": sending(
        'import { find } from "./cart";',
        "find(req.params.id)",
      ),
      "a field of a value another function returns": sending(
        'import { find } from "./cart";',
        "{ size: find(req.params.id).size }",
      ),
      "a value taken out of what a function returns": sending(
        'import { find } from "./cart";\nconst { size } = find("7");',
        "{ size }",
      ),
      "values a function promises": sending(
        'import { findAll } from "./cart";',
        "await findAll([req.params.id])",
      ),
      "what a callback returns for each value": sending(
        'import { findAll } from "./cart";',
        "(await findAll([])).map((line) => line.size)",
      ),
      "what a callback takes out of each value": sending(
        'import { findAll } from "./cart";',
        "(await findAll([])).map(({ size }) => ({ size }))",
      ),
      "either of two values": sending(
        'import { find } from "./cart";',
        'req.params.id === "" ? null : find(req.params.id).size',
      ),
      "a value set further down": `import { Router } from "express";
import { find } from "./cart";
export const router = Router();
router.get("/:id", (req, res) => {
  let size;
  size = find(req.params.id).size;
  res.status(200).json({ size });
});
`,
      "a value from a loop": `import { Router } from "express";
import { findAll } from "./cart";
export const router = Router();
router.get("/:id", async (req, res) => {
  for (const line of await findAll([req.params.id])) {
    res.status(200).json(line.size);
  }
});
`,
      "a value from a constant": sending(
        'import { best } from "./cart";',
        "{ best }",
      ),
      "a value spread into another": sending(
        'import { limits } from "./cart";',
        "limits",
      ),
      "a value in an object with a type of its own": sending(
        'import { described } from "./cart";',
        "described",
      ),
      "what a schema returns": sending(
        'import { CartSchema } from "./cart";',
        "CartSchema.parse(req.body)",
      ),
    },
  },
  {
    name: "a method the class doesn't have yet",
    files: TO_THE_CLASS,
    before: storeWith(OTHER),
    after: storeWith(OTHER + FIND),
    spellings: {
      "the class, imported from its file": sending(
        'import { Store } from "./store";\nconst store = new Store();',
        "store.find(req.params.id)",
      ),
      "the class, behind a barrel": sending(
        'import { Store } from "./barrel";\nconst store = new Store();',
        "store.find(req.params.id)",
      ),
      "the class, behind two barrels": sending(
        'import { Store } from "./outerBarrel";\nconst store = new Store();',
        "store.find(req.params.id)",
      ),
      "an instance made in another file": sending(
        'import { store } from "./made";',
        "store.find(req.params.id)",
      ),
      "an instance the file calls another method of": sending(
        'import { store } from "./made";',
        "[store.other(), store.find(req.params.id)]",
      ),
      "an instance a function returns": sending(
        'import { getStore } from "./made";',
        "getStore().find(req.params.id)",
      ),
      "an instance a function promises": sending(
        'import { openStore } from "./made";',
        "(await openStore()).find(req.params.id)",
      ),
      "an instance in an object": sending(
        'import { services } from "./made";',
        "services.store.find(req.params.id)",
      ),
      "an instance in an object in an object": sending(
        'import { services } from "./made";',
        "services.open.store.find(req.params.id)",
      ),
      "an instance taken out of an object": sending(
        'import { services } from "./made";\nconst { store } = services;',
        "store.find(req.params.id)",
      ),
      "an instance in an array": sending(
        'import { stores } from "./made";',
        "stores[0]!.find(req.params.id)",
      ),
      "an instance in a map": sending(
        'import { byName } from "./made";',
        'byName.get("main")!.find(req.params.id)',
      ),
      "an instance that may be missing": sending(
        'import { maybe } from "./made";',
        "maybe?.find(req.params.id)",
      ),
      "either of two instances": sending(
        'import { maybe, store } from "./made";',
        "(maybe ?? store).find(req.params.id)",
      ),
      "the method, taken out of an instance": sending(
        'import { store } from "./made";\nconst { find } = store;',
        "find(req.params.id)",
      ),
      "the method, in a variable": sending(
        'import { store } from "./made";\nconst find = store.find;',
        "find(req.params.id)",
      ),
      "the result, in a variable": sending(
        'import { store } from "./made";\nconst found = store.find("7");',
        "found.id",
      ),
      "a method of another object that calls it": sending(
        'import { service } from "./service";',
        "service.go(req.params.id)",
      ),
      "a parameter of a factory": `import { Router } from "express";
import type { Deps } from "./deps";
export function makeRouter({ store }: Deps) {
  const router = Router();
  router.get("/:id", (req, res) => {
    res.status(200).json(store.find(req.params.id));
  });
  return router;
}
`,
      "an instance of a type that joins the class with another": sending(
        'import type { Named } from "./deps";\ndeclare const store: Named;',
        "store.find(req.params.id)",
      ),
      "an instance of an interface that extends the class": sending(
        'import type { Bigger } from "./deps";\ndeclare const store: Bigger;',
        "store.find(req.params.id)",
      ),
      "a subclass": sending(
        'import { Store } from "./barrel";\nclass Small extends Store {}\nconst store = new Small();',
        "store.find(req.params.id)",
      ),
      "a field of a class": sending(
        `import { Store } from "./store";
class Service {
  constructor(private readonly store: Store) {}
  go(id: string) {
    return this.store.find(id);
  }
}
const service = new Service(new Store());`,
        "service.go(req.params.id)",
      ),
    },
  },
  {
    name: "a function the module doesn't have yet",
    files: MODULES,
    before: {
      "src/rows.ts": `export const table = {\n${OTHER.replace(/\n$/, ",\n")}};\n`,
    },
    after: {
      "src/rows.ts": `export const table = {\n${(OTHER + FIND).replaceAll(/^ {2}}$/gm, "  },")}};\n${FIND_FUNCTION}`,
    },
    spellings: {
      "the module, in a namespace": sending(
        'import * as rows from "./rows";',
        "rows.find(req.params.id)",
      ),
      "a barrel of it, in a namespace": sending(
        'import * as rows from "./rowsBarrel";',
        "rows.find(req.params.id)",
      ),
      "its namespace, in an object": sending(
        'import { services } from "./objects";',
        "services.rows.find(req.params.id)",
      ),
      "its namespace, exported by name": sending(
        'import { rows } from "./namespaces";',
        "rows.find(req.params.id)",
      ),
      "its namespace, exported by name twice": sending(
        'import { shop } from "./namespacesBarrel";',
        "shop.rows.find(req.params.id)",
      ),
      "an object in it": sending(
        'import { table } from "./rows";',
        "table.find(req.params.id)",
      ),
      "an object in it, in another object": sending(
        'import { services } from "./objects";',
        "services.table.find(req.params.id)",
      ),
      "an object in it, spread into another": sending(
        'import { table } from "./rows";\nconst wide = { ...table, size: 1 };',
        "wide.find(req.params.id)",
      ),
      "an object in it, as another file's default": sending(
        'import table from "./objects";',
        "table.find(req.params.id)",
      ),
      "a name taken from a barrel of it": sending(
        'import { find } from "./rowsBarrel";',
        "find(req.params.id)",
      ),
    },
  },
  {
    name: "a file of a package beside this one that isn't there yet",
    files: {
      "packages/parcels/package.json": json({
        name: "@shop/parcels",
        version: "1.0.0",
        main: "./index.ts",
      }),
      "packages/parcels/index.ts": 'export * from "./generated/find";\n',
      "packages/parcels/open.ts": `import { find } from "./generated/find";
export function open(id: string) {
  return find(id);
}
`,
      "src/parcels.ts": 'export { find } from "@shop/parcels";\n',
    },
    before: { "packages/parcels/generated/find.ts": null },
    after: { "packages/parcels/generated/find.ts": FIND_FUNCTION },
    spellings: {
      "through the package's index": sending(
        'import { find } from "@shop/parcels";',
        "find(req.params.id)",
      ),
      "by its path in the package": sending(
        'import { find } from "@shop/parcels/generated/find";',
        "find(req.params.id)",
      ),
      "by a relative path": sending(
        'import { find } from "../packages/parcels/generated/find";',
        "find(req.params.id)",
      ),
      "through a file of this project": sending(
        'import { find } from "./parcels";',
        "find(req.params.id)",
      ),
      "through a function of the package": sending(
        'import { open } from "@shop/parcels/open";',
        "open(req.params.id)",
      ),
    },
  },
  {
    name: "a file outside the include set that is generated after the import is written",
    files: {
      "src/passedOn.ts": 'export { find } from "../generated/client";\n',
    },
    before: { "generated/client.ts": null },
    after: { "generated/client.ts": FIND_FUNCTION },
    spellings: GENERATED_CLIENT,
  },
  {
    name: "a .ts file outside the include set that appears beside a .js file",
    files: {
      "src/passedOn.ts": 'export { find } from "../generated/client";\n',
      "generated/client.js": "export const find = () => null;\n",
    },
    before: { "generated/client.ts": null },
    after: { "generated/client.ts": FIND_FUNCTION },
    spellings: GENERATED_CLIENT,
  },
  {
    name: "a part of a package's typed client that becomes another one",
    files: {
      "node_modules/rpc/package.json": json({
        name: "rpc",
        version: "1.0.0",
        types: "./index.d.ts",
      }),
      "node_modules/rpc/index.d.ts": `export interface Procedure<Out> { out: Out }
export interface Router<Parts> { parts: Parts }
export declare function query<Out>(run: (id: string) => Out): Procedure<Out>;
export declare function router<Parts>(parts: Parts): Router<Parts>;
export type Client<R> = R extends Router<infer Parts>
  ? { [K in keyof Parts]: Client<Parts[K]> }
  : R extends Procedure<infer Out> ? { query(id: string): Promise<Out> } : never;
export declare function client<R>(): Client<R>;
`,
      "src/sales.ts": `import { query, router } from "rpc";
export const sales = router({ one: query((id) => ({ id, size: 1 })) });
`,
      "src/stock.ts": `import { query, router } from "rpc";
export const stock = router({ one: query((id) => ({ id, size: "ten" })) });
`,
      "src/api.ts": `import { client } from "rpc";
import type { root } from "./root";
export const api = client<typeof root>();
`,
    },
    before: {
      "src/root.ts": `import { router } from "rpc";
import { sales } from "./sales";
import { stock } from "./stock";
export const root = router({ part: sales, other: stock });
`,
    },
    after: {
      "src/root.ts": `import { router } from "rpc";
import { sales } from "./sales";
import { stock } from "./stock";
export const root = router({ part: stock, other: sales });
`,
    },
    spellings: {
      "a call": sending(
        'import { api } from "./api";',
        "await api.part.one.query(req.params.id)",
      ),
      "a field of a call's result": sending(
        'import { api } from "./api";',
        "{ size: (await api.part.one.query(req.params.id)).size }",
      ),
      "a call on a part taken out of it": sending(
        'import { api } from "./api";\nconst { part } = api;',
        "await part.one.query(req.params.id)",
      ),
    },
  },
  {
    name: "an object in the middle that starts to lead somewhere else",
    files: {
      "src/first.ts": `export const table = {
  size: 1,
  find(id: string) {
    return { id };
  },
};
export class Store {
  size = 1;
  find(id: string) {
    return { id };
  }
}
`,
      "src/second.ts": `export const table = {
  size: "ten",
  find(id: string) {
    return { id, from: "second" };
  },
};
export class Store {
  size = "ten";
  find(id: string) {
    return { id, from: "second" };
  }
}
`,
      "src/inner.ts": `import { middle, openMiddle } from "./middle";
export const inner = { middle };
export const openInner = () => openMiddle();
`,
      "src/services.ts": `import { inner, openInner } from "./inner";
export const services = { middle: inner.middle };
export const open = () => openInner();
`,
    },
    before: {
      "src/middle.ts": `import * as first from "./first";
import * as second from "./second";
export const others = [second];
export const middle = { table: first.table, store: new first.Store() };
export const openMiddle = () => middle;
`,
    },
    after: {
      "src/middle.ts": `import * as first from "./first";
import * as second from "./second";
export const others = [first];
export const middle = { table: second.table, store: new second.Store() };
export const openMiddle = () => middle;
`,
    },
    spellings: {
      "a field": sending(
        'import { services } from "./services";',
        "{ size: services.middle.table.size }",
      ),
      "a field of a class": sending(
        'import { services } from "./services";',
        "{ size: services.middle.store.size }",
      ),
      "a field taken out of it": sending(
        'import { services } from "./services";\nconst { size } = services.middle.store;',
        "{ size }",
      ),
      "a field of what a function returns": sending(
        'import { open } from "./services";',
        "{ size: open().store.size }",
      ),
      "a function": sending(
        'import { services } from "./services";',
        "services.middle.table.find(req.params.id)",
      ),
      "a method": sending(
        'import { services } from "./services";',
        "services.middle.store.find(req.params.id)",
      ),
      "a method taken out of it": sending(
        'import { services } from "./services";\nconst { find } = services.middle.table;',
        "find(req.params.id)",
      ),
      "a method of what a function returns": sending(
        'import { open } from "./services";',
        "open().store.find(req.params.id)",
      ),
    },
  },
  {
    name: "a method a class between two others doesn't have yet",
    files: {
      "src/base.ts": `export class Base {\n${FIND}}\n`,
      "src/leaf.ts": `import { Store } from "./store";
export class Leaf extends Store {}
export const leaf = new Leaf();
`,
    },
    before: {
      "src/store.ts":
        'import { Base } from "./base";\nexport class Store extends Base {}\n',
    },
    after: {
      "src/store.ts": `import { Base } from "./base";
export class Store extends Base {
  find(id: string) {
    return { id, from: "store" };
  }
}
`,
    },
    spellings: {
      "an instance of the class at the end": sending(
        'import { leaf } from "./leaf";',
        "leaf.find(req.params.id)",
      ),
      "the class at the end": sending(
        'import { Leaf } from "./leaf";\nconst store = new Leaf();',
        "store.find(req.params.id)",
      ),
      "a subclass in the file": sending(
        'import { Leaf } from "./leaf";\nclass Own extends Leaf {}\nconst store = new Own();',
        "store.find(req.params.id)",
      ),
    },
  },
  {
    name: "the constants a file of shared constants is made from",
    files: {
      "src/shared.ts": `import { HOST, OK, ROOT } from "./base";
export const CODES = { ok: OK };
export const PATHS = { order: \`\${ROOT}/:id\` };
export const URLS = { orders: \`\${HOST}/orders\` };
export const statusOf = () => OK;
export const { ok } = CODES;
`,
    },
    before: {
      "src/base.ts":
        'export const OK = 200;\nexport const ROOT = "/orders";\nexport const HOST = "https://shop.example";\n',
    },
    after: {
      "src/base.ts":
        'export const OK = 201;\nexport const ROOT = "/sales";\nexport const HOST = "https://stock.example";\n',
    },
    spellings: {
      "a route's path": routeAt("PATHS.order", "200"),
      "a route's path put together in the file": routeAt(
        "`${PATHS.order}/lines`",
        "200",
      ),
      "a status": routeAt('"/:id"', "CODES.ok"),
      "a status from a function": routeAt('"/:id"', "statusOf()"),
      "a status taken out of an object": routeAt('"/:id"', "ok"),
      "a status in a variable of the handler": `import { Router } from "express";
import { CODES } from "./shared";
export const router = Router();
router.get("/:id", (req, res) => {
  const status = CODES.ok;
  res.status(status).json({});
});
`,
      "the url of a call": sending(
        'import { URLS } from "./shared";',
        "await fetch(URLS.orders)",
      ),
      "the url of a call, put together in the file": sending(
        'import { URLS } from "./shared";',
        "await fetch(`${URLS.orders}/${req.params.id}`)",
      ),
      "a value it sends": sending(
        'import { CODES } from "./shared";',
        "{ code: CODES.ok }",
      ),
    },
  },
];

afterAll(removeProjects);

/** A run works some things out for the first file that asks. The files after it depend on them as much, and only show it with nothing else to read. */
const filesOf = (at: number): string[] =>
  ["", "Again", "Last"].map((which) => `src/route${at}${which}.ts`);

/** What a run wrote about one file. */
const writtenAbout = (run: Run, file: string): BehavioralSummary[] =>
  run.summaries.filter((one) => one.location.file === file);

describe.each(EDITS.map((edit) => [edit.name, edit] as const))(
  "%s",
  (_name, edit) => {
    let empty: BothWays["empty"];
    let reused: BothWays["reused"];

    beforeAll(async () => {
      const texts = Object.values(edit.spellings);
      const routes = texts.flatMap((text, at) =>
        filesOf(at).map((file) => [file, text] as const),
      );
      const files = { ...edit.files, ...Object.fromEntries(routes) };
      ({ empty, reused } = await runBothWays({ ...edit, files }, edit.linked));
    });

    it.each(
      Object.keys(edit.spellings).map(
        (name, at) => [name, filesOf(at)] as const,
      ),
    )("%s", (_spelling, files) => {
      for (const file of files) {
        const before = writtenAbout(empty.before, file);
        const after = writtenAbout(empty.after, file);
        expect(after, file).not.toEqual(before);
        expect(writtenAbout(reused.made, file), file).toEqual(after);
        expect(writtenAbout(reused.undone, file), file).toEqual(before);
        expect(writtenAbout(reused.again, file), file).toEqual(after);
      }
    });

    it("gives the same summaries as an empty cache for every other file", () => {
      expect(reused.made.text).toBe(empty.after.text);
      expect(reused.undone.text).toBe(empty.before.text);
      expect(reused.again.text).toBe(empty.after.text);
    });
  },
);
