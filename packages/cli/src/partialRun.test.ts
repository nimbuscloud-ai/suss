/**
 * After an edit, a run that reuses the cache has to write the summaries a run
 * with an empty cache writes, byte for byte.
 *
 * Each edit here changes what suss should say about a file nobody touched,
 * which is where reuse goes wrong. It is made and then undone, each time over
 * a cache filled before the change.
 *
 * `staleWhen` marks the edits after which suss keeps an old summary today. A
 * fix has to take the mark out, since a marked test that passes fails the
 * suite.
 */

import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type BothWays,
  type Change,
  compilerOptions,
  type Direction,
  type Files,
  json,
  projectFor,
  type Run,
  removeProjects,
  runAfterUnrelated,
  runBothWays,
  runIn,
  writeInto,
} from "./__fixtures__/partialRuns.js";

interface Edit extends Change {
  readonly name: string;
  /** The directions in which a run that reuses the cache is wrong today. */
  readonly staleWhen?: readonly Direction[];
  /** Whether a run with an empty cache misses the edit too, today. */
  readonly unseen?: true;
}

/** `find` gives up in one of these and always has an answer in the other. */
const FIND_OR_THROW = `export function find(id: string) {
  if (id === "") {
    throw new RangeError("no id");
  }
  return { id };
}
`;
const FIND_ALWAYS = `export function find(id: string) {
  return { id };
}
`;

/** The router again, sending what `find` returns. */
const ordersFinding = (
  from: string,
): string => `import { Router } from "express";
import { find } from "${from}";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json(find(req.params.id));
});
`;

const BIKES = `import { Router } from "express";
export const bikes = Router();
bikes.get("/bikes", (req, res) => {
  res.status(200).json([]);
});
`;

const REQUIRE_USER = `export function requireUser(req: any, res: any, next: any) {
  if (!req.headers.authorization) {
    res.status(401).json({ error: "sign in" });
    return;
  }
  next();
}
`;

const appRunning = (line: string): string => `import express from "express";
import { orders } from "./orders";
import { requireUser } from "./auth";
const app = express();
${line}
app.use(orders);
app.listen(3000);
`;

const REQUIRE_ADMIN = REQUIRE_USER.replace("requireUser", "requireAdmin")
  .replace("!req.headers.authorization", 'req.headers.role !== "admin"')
  .replace("401", "403");

/** An app that mounts the router twice, each time behind the guard given. */
const appMountingTwice = (
  shop: string,
  admin: string,
): string => `import express from "express";
import { orders } from "./orders";
import { requireAdmin, requireUser } from "./auth";
const app = express();
app.use("/shop", ${shop}orders);
app.use("/admin", ${admin}orders);
app.listen(3000);
`;

const MOUNTED_TWICE = {
  "src/auth.ts": REQUIRE_USER + REQUIRE_ADMIN,
  "src/app.ts": appMountingTwice("requireUser, ", "requireAdmin, "),
};

const TWO_ROUTERS = `import { Router } from "express";
const makeRouter = () => Router();
export const shop = makeRouter();
export const stock = makeRouter();
`;

/** An app that mounts both of them, the first behind the guard given. */
const appOfTwo = (guard: string): string => `import express from "express";
import "./orders";
import { requireUser } from "./auth";
import { shop, stock } from "./routers";
const app = express();
app.use("/shop", ${guard}shop);
app.use("/stock", stock);
app.listen(3000);
`;

/** The start of an app file, for each place its two guards can be written. */
const GUARDS_WRITTEN = {
  "a file of its own": 'import { requireAdmin, requireUser } from "./auth";\n',
  "the file that mounts the router": (REQUIRE_USER + REQUIRE_ADMIN).replaceAll(
    "export ",
    "",
  ),
};

/** The guards written between the path and the router, before and after an edit. */
const GUARDS_CHANGED = {
  "one guard swapped for another": ["requireUser, ", "requireAdmin, "],
  "the only guard taken away": ["requireUser, ", ""],
  "one of two guards taken away": [
    "requireUser, requireAdmin, ",
    "requireAdmin, ",
  ],
  "two guards in the other order": [
    "requireUser, requireAdmin, ",
    "requireAdmin, requireUser, ",
  ],
} as const;

const GUARD_EDITS: readonly Edit[] = Object.entries(GUARDS_WRITTEN).flatMap(
  ([place, guards]) =>
    Object.entries(GUARDS_CHANGED).map(([name, [before, after]]) => {
      const mounting = (guarded: string): string =>
        `import express from "express";
import { orders } from "./orders";
${guards}const app = express();
app.use("/orders", ${guarded}orders);
app.listen(3000);
`;
      return {
        name: `${name}, with the guards in ${place}`,
        files: { "src/auth.ts": REQUIRE_USER + REQUIRE_ADMIN },
        before: { "src/app.ts": mounting(before) },
        after: { "src/app.ts": mounting(after) },
      };
    }),
);

const baseTsconfig = (parcels: string): string =>
  json({
    compilerOptions: { ...compilerOptions, paths: { "@parcels": [parcels] } },
  });

const parcelsPackage = (main: string): string =>
  json({ name: "@shop/parcels", version: "1.0.0", main });

const ORDER = "export interface Order {\n  id: string;\n}\n";

/** The router again, sending a body of the type given. */
const ordersTyped = (
  from: string,
  type: string,
): string => `import { Router } from "express";
import type { ${type} } from "${from}";
export const orders = Router();
orders.post("/orders", (req, res) => {
  const order: ${type} = req.body;
  res.status(200).json(order);
});
`;

const COURIERS = "export const couriers = new Map<string, any>();\n";

const BOOK = `function book(id: string) {
  if (id === "") {
    throw new RangeError("no id");
  }
  return { id };
}
`;

/** The router again, in a TypeScript file that loads everything with `require`. */
const ordersRequiring = (
  shop: string,
): string => `const { Router } = require("express");
const shop = ${shop};
const orders = Router();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json(shop.book("a"));
});
module.exports = { orders };
`;

/** The router again, calling a function it takes out of the table. */
const ORDERS_BOOKING = `import { Router } from "express";
import { couriers } from "./couriers";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  const booked = couriers.get(req.params.id)("a");
  res.status(200).json(booked);
});
`;

/** A second router, whose file may also write into the table. */
const bikesFile = (line: string): string => `import { Router } from "express";
import { couriers } from "./couriers";
${BOOK}${line}
export const bikes = Router();
bikes.get("/bikes", (req, res) => {
  res.status(200).json([]);
});
`;

/** A helper whose call sends whatever kind of request its caller asks for. */
const SEND = `export function send(options: { method: string; path: string }) {
  return fetch(options.path, { method: options.method });
}
`;

const SEED = `import { send } from "../send";
export function seed() {
  return send({ method: "POST", path: "/parcels" });
}
`;

/** A class whose requests go wherever its caller says. */
const CLIENT = `export class Client {
  constructor(private readonly path: string) {}
  load() {
    return fetch(this.path);
  }
}
`;

const SEND_LATER = `export function sendLater(request: () => any) {
  const { method, path } = request();
  return fetch(path, { method });
}
`;

/** Changes one file that calls something in another. `send` and `Client` are there to be called. */
const callerEdit = (
  name: string,
  before: string,
  after: string,
  { file = "src/book.ts", ...more }: { file?: string; files?: Files } = {},
): Edit => ({
  name,
  files: {
    "src/send.ts": SEND + SEND_LATER,
    "src/client.ts": CLIENT,
    ...more.files,
  },
  before: { [file]: before },
  after: { [file]: after },
});

const REQUEST = '{ method: "PUT", path: "/parcels" }';

/**
 * How a caller can come to pass a value. Each is written once with a
 * parameter nobody fills and once with the value. The first gives suss
 * nothing to read in the caller, so what it calls has no other reason to
 * depend on the caller's file.
 */
const WAYS_TO_PASS: readonly {
  readonly name: string;
  readonly value: string;
  lines(value: string): string[];
}[] = [
  {
    name: "what a call passes",
    value: REQUEST,
    lines: (value) => [`send(${value});`],
  },
  {
    name: "a value on the line above the call, which had none to read",
    value: REQUEST,
    lines: (value) => [`const options = ${value};`, "send(options);"],
  },
  {
    name: "part of a spread",
    value: REQUEST,
    lines: (value) => [`const usual = ${value};`, "send({ ...usual });"],
  },
  {
    name: "a parameter's default",
    value: REQUEST,
    lines: (value) => [
      `const book = (options = ${value}) => send(options);`,
      "book();",
    ],
  },
  {
    name: "an entry in a table",
    value: REQUEST,
    lines: (value) => [
      `const requests = { book: ${value} };`,
      "send(requests.book);",
    ],
  },
  {
    name: "what a local function returns",
    value: REQUEST,
    lines: (value) => [
      "const usual = () => {",
      `  return ${value};`,
      "};",
      "send(usual());",
    ],
  },
  {
    name: "a field assigned before the call",
    value: REQUEST,
    lines: (value) => [
      "const first: any = {};",
      `first.request = ${value};`,
      "send(first.request);",
    ],
  },
  {
    name: "what a function passed to the call returns",
    value: REQUEST,
    lines: (value) => [`sendLater(() => (${value}));`],
  },
  {
    name: "what a longer function passed to the call returns",
    value: REQUEST,
    lines: (value) => [
      "sendLater(() => {",
      `  const request = ${value};`,
      "  return request;",
      "});",
    ],
  },
  {
    name: "a constructor's argument",
    value: '"/archive"',
    lines: (value) => [`new Client(${value}).load();`],
  },
  {
    name: "what a subclass passes to super",
    value: '"/archive"',
    lines: (value) => [
      "class Parcels extends Client {",
      "  constructor() {",
      `    super(${value});`,
      "  }",
      "}",
      "new Parcels().load();",
    ],
  },
];

const callingWith = (lines: readonly string[]): string =>
  [
    'import { Client } from "./client";',
    'import { send, sendLater } from "./send";',
    "export function start(unknown: any) {",
    ...lines,
    "}",
    "",
  ].join("\n");

/** The edits that change what a caller passes, or whether something is called at all. */
const CALLER_EDITS: readonly Edit[] = [
  ...WAYS_TO_PASS.map(({ name, value, lines }) =>
    callerEdit(name, callingWith(lines("unknown")), callingWith(lines(value))),
  ),
  callerEdit(
    "a method that a subclass starts to override",
    `import { Depot } from "./depot";
class Broken extends Depot {}
new Broken().load("a");
`,
    `import { Depot } from "./depot";
class Broken extends Depot {
  find(id: string): unknown {
    throw new RangeError("no depot");
  }
}
new Broken().load("a");
`,
    {
      files: {
        "src/depot.ts": `export class Depot {
  load(id: string) {
    return this.find(id);
  }
  find(id: string): unknown {
    return { id };
  }
}
`,
        "src/orders.ts": `import { Router } from "express";
import { Depot } from "./depot";
export const orders = Router();
const depot = new Depot();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json(depot.load(req.params.id));
});
`,
      },
    },
  ),
  callerEdit(
    "a call whose function's own file is never imported",
    'import { shop } from "./shop";\nshop;\n',
    `import { shop } from "./shop";
shop.parcels.send({ method: "PUT", path: "/parcels/1" });
`,
    {
      files: {
        "src/shop.ts":
          'import * as parcels from "./send";\nexport const shop = { parcels };\n',
      },
    },
  ),
  callerEdit(
    "what a third file passes on to the function",
    'import { place } from "./place";\nexport const start = (unknown: any) => place(unknown);\n',
    `import { place } from "./place";\nexport const start = () => place(${REQUEST});\n`,
    {
      files: {
        "src/place.ts": `import { send } from "./send";
export function place(options: { method: string; path: string }) {
  return send(options);
}
`,
      },
    },
  ),
  callerEdit(
    "the last call, taken out while its import stays",
    'import { send } from "./send";\nsend({ method: "POST", path: "/parcels" });\n',
    'import { send } from "./send";\n',
  ),
  callerEdit(
    "a call and its import, taken out",
    'import { send } from "./send";\nsend({ method: "POST", path: "/parcels" });\n',
    "export {};\n",
  ),
  {
    // Full runs miss this call today. Once they see it, this shows if reuse does.
    ...callerEdit(
      "a call through a table that a third file puts the function in",
      'import "./plugin";\nimport { couriers } from "./couriers";\ncouriers;\n',
      `import "./plugin";
import { couriers } from "./couriers";
couriers.get("bike")({ method: "PUT", path: "/parcels/1" });
`,
      {
        files: {
          "src/couriers.ts": COURIERS,
          "src/plugin.ts":
            'import { couriers } from "./couriers";\nimport { send } from "./send";\ncouriers.set("bike", send);\n',
        },
      },
    ),
    unseen: true,
  },
  callerEdit(
    "a call that moves down a line",
    'import { send } from "./send";\nsend({ method: process.env.METHOD, path: "/parcels" });\n',
    'import { send } from "./send";\n\nsend({ method: process.env.METHOD, path: "/parcels" });\n',
  ),
  callerEdit(
    "a type in a comment, in a JavaScript file",
    'import { send } from "./send";\nimport { orders, bikes } from "./hosts";\n/** @param {typeof orders} host */\nconst book = (host) => send(host);\nbook(orders);\n',
    'import { send } from "./send";\nimport { orders, bikes } from "./hosts";\n/** @param {typeof bikes} host */\nconst book = (host) => send(host);\nbook(bikes);\n',
    {
      file: "src/book.js",
      files: {
        "tsconfig.json": json({
          compilerOptions: { ...compilerOptions, allowJs: true },
          include: ["src"],
        }),
        "src/hosts.ts": `export const orders = { method: "POST", path: "/orders" };
export const bikes = { method: "PUT", path: "/bikes" };
`,
      },
    },
  ),
];

const EDITS: readonly Edit[] = [
  ...GUARD_EDITS,
  ...CALLER_EDITS,
  {
    name: "a route, on an app that a helper passes to a library",
    files: {
      "src/app.ts": `import express from "express";
import { bikes } from "./bikes";
import { orders } from "./orders";
export const app = express();
app.use(bikes);
app.use(orders);
`,
      "src/docs.ts": `import { serveDocs } from "api-docs";
export function addDocs(app: any) {
  serveDocs(app);
}
`,
      "src/setup.ts": `import { app } from "./app";
import { addDocs } from "./docs";
addDocs(app);
`,
    },
    before: { "src/bikes.ts": BIKES },
    after: { "src/bikes.ts": BIKES.replace("200", "203") },
  },
  {
    name: "middleware on the app that mounts the router",
    files: { "src/auth.ts": REQUIRE_USER },
    before: { "src/app.ts": appRunning("") },
    after: { "src/app.ts": appRunning("app.use(requireUser);") },
  },
  {
    name: "middleware moved after the router",
    files: { "src/auth.ts": REQUIRE_USER },
    before: { "src/app.ts": appRunning("app.use(requireUser);") },
    after: {
      "src/app.ts": `import express from "express";
import { orders } from "./orders";
import { requireUser } from "./auth";
const app = express();
app.use(orders);
app.use(requireUser);
app.listen(3000);
`,
    },
  },
  {
    name: "the guard at one of the two places a router is mounted",
    files: MOUNTED_TWICE,
    before: { "src/app.ts": MOUNTED_TWICE["src/app.ts"] },
    after: { "src/app.ts": appMountingTwice("", "requireAdmin, ") },
  },
  ...["", "// Two shops.\n"].map((line) => ({
    name: `the guard on one of two routers a function makes${line === "" ? "" : ", with a line added above them"}`,
    files: {
      "src/auth.ts": REQUIRE_USER,
      "src/orders.ts": `import { shop, stock } from "./routers";
shop.get("/orders", (req, res) => {
  res.status(200).json([]);
});
stock.get("/orders", (req, res) => {
  res.status(200).json([]);
});
`,
    },
    before: { "src/routers.ts": TWO_ROUTERS, "src/app.ts": appOfTwo("") },
    after: {
      "src/routers.ts": line + TWO_ROUTERS,
      "src/app.ts": appOfTwo("requireUser, "),
    },
  })),
  {
    name: "what one of the guards at two places sends",
    files: MOUNTED_TWICE,
    before: { "src/auth.ts": MOUNTED_TWICE["src/auth.ts"] },
    after: {
      "src/auth.ts": MOUNTED_TWICE["src/auth.ts"].replace("403", "404"),
    },
  },
  {
    name: "middleware a helper adds to the router, once another file calls it",
    files: {
      "src/auth.ts": `${REQUIRE_USER}export function guard(router: any) {
  router.use(requireUser);
}
`,
    },
    before: { "src/setup.ts": "export {};\n" },
    after: {
      "src/setup.ts": `import { guard } from "./auth";
import { orders } from "./orders";
guard(orders);
`,
    },
  },
  {
    name: "a function that one file calls and another starts to use as a handler",
    files: {
      "src/ping.ts": `import { find } from "./find";
export function ping(req: any, res: any) {
  res.status(200).json(find("a"));
}
`,
      "src/find.ts": FIND_OR_THROW,
      "src/orders.ts": `import { Router } from "express";
import { ping } from "./ping";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  ping(req, res);
});
`,
    },
    before: { "src/pings.ts": 'import { ping } from "./ping";\nping;\n' },
    after: {
      "src/pings.ts": `import { Router } from "express";
import { ping } from "./ping";
export const pings = Router();
pings.get("/ping", ping);
`,
    },
  },
  {
    name: "the only export of a file that a route calls into, taken away",
    files: { "src/orders.ts": ordersFinding("./find") },
    before: { "src/find.ts": FIND_OR_THROW },
    after: { "src/find.ts": FIND_OR_THROW.replace("export ", "") },
  },
  {
    name: "a path in the tsconfig the project's own one extends",
    files: {
      "tsconfig.json": json({
        extends: "./tsconfig.base.json",
        include: ["src"],
      }),
      "src/orders.ts": ordersFinding("@parcels"),
      "src/strict.ts": FIND_OR_THROW,
      "src/lenient.ts": FIND_ALWAYS,
    },
    before: { "tsconfig.base.json": baseTsconfig("./src/strict.ts") },
    after: { "tsconfig.base.json": baseTsconfig("./src/lenient.ts") },
  },
  {
    name: "a path in a package's tsconfig, two configs up",
    files: {
      "tsconfig.json": json({
        extends: "./tsconfig.base.json",
        include: ["src"],
      }),
      "tsconfig.base.json": json({ extends: "team-config/tsconfig.json" }),
      "node_modules/team-config/package.json": json({ name: "team-config" }),
      "src/orders.ts": ordersFinding("@parcels"),
      "src/strict.ts": FIND_OR_THROW,
      "src/lenient.ts": FIND_ALWAYS,
    },
    before: {
      "node_modules/team-config/tsconfig.json": baseTsconfig(
        "../../src/strict.ts",
      ),
    },
    after: {
      "node_modules/team-config/tsconfig.json": baseTsconfig(
        "../../src/lenient.ts",
      ),
    },
  },
  {
    name: "a file outside the include set, which an import finds before the declarations",
    files: {
      "shared/find.d.ts":
        "export declare function find(id: string): { id: string };\n",
      "src/orders.ts": ordersFinding("../shared/find"),
    },
    before: { "shared/find.ts": null },
    after: { "shared/find.ts": FIND_OR_THROW },
  },
  {
    name: "main in a workspace package's package.json",
    files: {
      "src/orders.ts": ordersFinding("@shop/parcels"),
      "packages/parcels/strict.ts": FIND_OR_THROW,
      "packages/parcels/lenient.ts": FIND_ALWAYS,
    },
    before: { "packages/parcels/package.json": parcelsPackage("./strict.ts") },
    after: { "packages/parcels/package.json": parcelsPackage("./lenient.ts") },
  },
  {
    name: "exports in a package.json, for a package a re-export goes through",
    files: {
      "src/orders.ts": ordersFinding("./depot"),
      "src/depot.ts": 'export { find } from "@shop/parcels/find";\n',
      "packages/parcels/strict.ts": FIND_OR_THROW,
      "packages/parcels/lenient.ts": FIND_ALWAYS,
    },
    before: {
      "packages/parcels/package.json": json({
        name: "@shop/parcels",
        exports: { "./find": "./strict.ts" },
      }),
    },
    after: {
      "packages/parcels/package.json": json({
        name: "@shop/parcels",
        exports: { "./find": "./lenient.ts" },
      }),
    },
  },
  {
    name: "a package.json added to a folder that has an index file",
    files: {
      "src/orders.ts": ordersFinding("./parcels"),
      "src/parcels/index.ts": FIND_OR_THROW,
      "src/parcels/lenient.ts": FIND_ALWAYS,
    },
    before: { "src/parcels/package.json": null },
    after: { "src/parcels/package.json": json({ main: "./lenient.ts" }) },
  },
  {
    name: "a table another file writes into",
    files: {
      "src/couriers.ts": COURIERS,
      "src/orders.ts": ORDERS_BOOKING,
      "src/app.ts": `import express from "express";
import { bikes } from "./bikes";
import { orders } from "./orders";
const app = express();
app.use(bikes);
app.use(orders);
app.listen(3000);
`,
    },
    before: { "src/bikes.ts": bikesFile("") },
    after: { "src/bikes.ts": bikesFile('couriers.set("bike", book);') },
  },
  {
    name: "a table written into by a file with no route of its own",
    files: { "src/couriers.ts": COURIERS, "src/orders.ts": ORDERS_BOOKING },
    before: { "src/bikes.ts": `${BOOK}export {};\n` },
    after: {
      "src/bikes.ts": `import { couriers } from "./couriers";
${BOOK}couriers.set("bike", book);
`,
    },
  },
  {
    name: "a table another file fills by calling its register function",
    files: {
      "src/couriers.ts": `${COURIERS}export function register(name: string, book: any) {
  couriers.set(name, book);
}
`,
      "src/orders.ts": ORDERS_BOOKING,
    },
    before: { "src/bikes.ts": `${BOOK}export {};\n` },
    after: {
      "src/bikes.ts": `import { register } from "./couriers";
${BOOK}register("bike", book);
`,
    },
  },
  {
    name: "a field in a type that the route's own type refers to",
    files: {
      "src/orders.ts": ordersTyped("./basket", "Basket"),
      "src/basket.ts": `import type { Order } from "./order";
export interface Basket {
  first: Order;
}
`,
    },
    before: { "src/order.ts": ORDER },
    after: { "src/order.ts": ORDER.replace("string", "number") },
  },
  {
    name: "a field in a type that a declaration file gives the project",
    files: { "src/orders.ts": ordersTyped("legacy-orders", "Order") },
    before: {
      "src/legacy.d.ts": `declare module "legacy-orders" {\n${ORDER}}\n`,
    },
    after: {
      "src/legacy.d.ts": `declare module "legacy-orders" {\n${ORDER.replace("string", "number")}}\n`,
    },
  },
  {
    name: "a field added to a library's interface with declare module",
    files: {
      "node_modules/order-types/package.json": json({
        name: "order-types",
        types: "index.d.ts",
      }),
      "node_modules/order-types/index.d.ts": ORDER,
      "src/orders.ts": ordersTyped("order-types", "Order")
        .replace("json(order)", "json({ note: (order as any as Noted).note })")
        .replace(
          "export const",
          "type Noted = Order & { note?: unknown };\nexport const",
        ),
    },
    before: { "src/notes.ts": "export {};\n" },
    after: {
      "src/notes.ts": `export {};
declare module "order-types" {
  interface Order {
    note: number;
  }
}
`,
    },
  },
  {
    name: "a type that a second barrel takes from another file",
    files: {
      "src/order.ts": ORDER,
      "src/numbered.ts": ORDER.replace("string", "number"),
      "src/orders.ts": ordersTyped("./types", "Order"),
      "src/types.ts": 'export * from "./barrel";\n',
    },
    before: { "src/barrel.ts": 'export * from "./order";\n' },
    after: { "src/barrel.ts": 'export * from "./numbered";\n' },
  },
  {
    name: "a function in a namespace that a second barrel takes from another file",
    files: {
      "src/throwing.ts": `export ${BOOK}`,
      "src/plain.ts": "export const book = (id: string) => ({ id });\n",
      "src/shop.ts": 'export * from "./barrel";\n',
      "src/orders.ts": `import { Router } from "express";
import * as shop from "./shop";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json(shop.book("a"));
});
`,
    },
    before: { "src/barrel.ts": 'export * from "./plain";\n' },
    after: { "src/barrel.ts": 'export * from "./throwing";\n' },
  },
  {
    name: "a function that a second CommonJS barrel takes from another file",
    files: {
      "tsconfig.json": json({
        compilerOptions: { ...compilerOptions, allowJs: true },
        include: ["src"],
      }),
      "src/throwing.js": `${BOOK.replace(": string", "")}module.exports = { book };\n`,
      "src/plain.js": "module.exports = { book: (id) => ({ id }) };\n",
      "src/shop.js": 'module.exports = require("./barrel");\n',
      "src/orders.ts": `import { Router } from "express";
import { book } from "./shop";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json(book("a"));
});
`,
    },
    before: { "src/barrel.js": 'module.exports = require("./plain");\n' },
    after: { "src/barrel.js": 'module.exports = require("./throwing");\n' },
  },
  {
    name: "a function that TypeScript files pass on with require",
    files: {
      "src/throwing.ts": `export ${BOOK}`,
      "src/plain.ts": "export const book = (id: string) => ({ id });\n",
      "src/shop.ts": 'exports.book = require("./barrel").book;\n',
      "src/orders.ts": ordersRequiring('require("./shop")'),
      "src/app.ts": `const express = require("express");
const { orders } = require("./orders");
const app = express();
app.use(orders);
app.listen(3000);
`,
    },
    before: { "src/barrel.ts": 'exports.book = require("./plain").book;\n' },
    after: { "src/barrel.ts": 'exports.book = require("./throwing").book;\n' },
  },
  {
    name: "a file that a require looks for and doesn't find",
    files: { "src/orders.ts": ordersRequiring('require("./barrel")') },
    before: { "src/barrel.ts": null },
    after: { "src/barrel.ts": `export ${BOOK}` },
  },
  {
    // Neither file imports the other, so nothing leads from one to the other.
    name: "a call to a function that a script gives every file",
    staleWhen: ["made"],
    files: {
      "src/send.ts": `function send(path: string) {
  return fetch(path);
}
`,
    },
    before: { "src/late.ts": "export const late = 1;\n" },
    after: {
      "src/late.ts": `import { Router } from "express";
export const parcels = Router();
parcels.get("/parcels", async (req, res) => {
  res.status(200).json(await send("/orders"));
});
`,
    },
  },
  {
    // Nothing records that the route's call looked for an assignment.
    name: "a function another file assigns to a field of an imported object",
    staleWhen: ["made"],
    files: {
      "src/hooks.ts": "export const hooks: { book?: any } = {};\n",
      "src/orders.ts": `import { Router } from "express";
import { hooks } from "./hooks";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json(hooks.book("a"));
});
`,
      "src/app.ts": `import express from "express";
import { bikes } from "./bikes";
import { orders } from "./orders";
const app = express();
app.use(bikes);
app.use(orders);
app.listen(3000);
`,
    },
    before: {
      "src/bikes.ts": `import { Router } from "express";
import { hooks } from "./hooks";
export const bikes = Router();
${BOOK}hooks;
`,
    },
    after: {
      "src/bikes.ts": `import { Router } from "express";
import { hooks } from "./hooks";
export const bikes = Router();
${BOOK}hooks.book = book;
`,
    },
  },
  {
    name: "a field added to an interface with declare module",
    files: {
      "src/order.ts": ORDER,
      "src/orders.ts": ordersTyped("./order", "Order"),
    },
    before: { "src/notes.ts": 'import "./order";\nexport {};\n' },
    after: {
      "src/notes.ts": `import "./order";
declare module "./order" {
  interface Order {
    note: number;
  }
}
`,
    },
  },
  {
    name: "the first import of a package that patches Express",
    files: {
      "src/orders.ts": `import { Router } from "express";
export const orders = Router();
orders.get("/orders/:id", async (req, res) => {
  if (req.params.id === "0") {
    throw new RangeError("no such order");
  }
  res.status(200).json({ id: req.params.id });
});
`,
      "src/app.ts": `import express from "express";
import "./setup";
import { orders } from "./orders";
const app = express();
app.use(orders);
app.use((err: any, req: any, res: any, next: any) => {
  res.status(410).json({ error: err.message });
});
app.listen(3000);
`,
    },
    before: { "src/setup.ts": "export {};\n" },
    after: { "src/setup.ts": 'import "express-async-errors";\n' },
  },
  {
    name: "a value written on the line above the call that passes it",
    files: { "src/send.ts": SEND },
    before: {
      "src/book.ts": `import { send } from "./send";
const options = { method: "POST", path: "/parcels" };
send(options);
`,
    },
    after: {
      "src/book.ts": `import { send } from "./send";
const options = { method: "PUT", path: "/parcels/1" };
send(options);
`,
    },
  },
  {
    name: "a value a third file writes and a call passes",
    files: {
      "src/send.ts": SEND,
      "src/book.ts": `import { options } from "./options";
import { send } from "./send";
send(options);
`,
    },
    before: {
      "src/options.ts":
        'export const options = { method: "POST", path: "/parcels" };\n',
    },
    after: {
      "src/options.ts":
        'export const options = { method: "PUT", path: "/parcels/1" };\n',
    },
  },
  {
    // Full runs miss this write today. Once they see it, this shows if reuse does.
    name: "a class's field written from another file",
    unseen: true,
    files: {
      "src/client.ts": `export class Client {
  path = "/parcels";
  load() {
    return fetch(this.path);
  }
}
export const client = new Client();
`,
      "src/orders.ts": `import { Router } from "express";
import { client } from "./client";
export const orders = Router();
orders.get("/orders/:id", async (req, res) => {
  res.status(200).json(await client.load());
});
`,
    },
    before: { "src/setup.ts": 'import { client } from "./client";\nclient;\n' },
    after: {
      "src/setup.ts": `import { client } from "./client";
client.path = "/archive";
`,
    },
  },
];

afterAll(removeProjects);

it("reuses the cache when nothing changed", async () => {
  const root = projectFor({ before: {}, after: {} });
  const first = await runIn(root, "cache");
  const second = await runIn(root, "cache");
  expect([first.cache, second.cache]).toEqual(["miss", "hit"]);
  expect(second.text).toBe(first.text);
});

it("leaves the routes behind two guards alone when some other file changes", async () => {
  const { reused } = await runBothWays({
    files: MOUNTED_TWICE,
    before: { "src/notes.ts": "export const notes = 1;\n" },
    after: { "src/notes.ts": "export const notes = 2;\n" },
  });
  const { made, undone } = reused;
  expect([made.readAgain, undone.readAgain]).toEqual([1, 1]);
});

it.each(GUARD_EDITS.map((edit) => [edit.name, edit] as const))(
  "keeps both guards' own summaries through %s",
  async (_name, edit) => {
    const { reused } = await runBothWays(edit);
    for (const { summaries } of [reused.made, reused.undone]) {
      const names = summaries.map((one) => one.identity.name);
      expect(names).toEqual(
        expect.arrayContaining(["requireUser", "requireAdmin"]),
      );
    }
  },
);

it.each<{ name: string; earlier?: Files; edit: Files }>([
  {
    name: "a constant is added beside a call",
    edit: {
      "src/orders.ts": `${ordersFinding("./find")}export const size = 1;\n`,
    },
  },
  {
    name: "the file with the call was edited before",
    earlier: {
      "src/orders.ts": `${ordersFinding("./find")}export const size = 1;\n`,
    },
    edit: {
      "src/orders.ts": `${ordersFinding("./find")}export const size = 2;\n`,
    },
  },
  {
    name: "a new file uses a type",
    edit: {
      "src/basket.ts":
        'import type { Found } from "./find";\nexport const basket: Found[] = [];\n',
    },
  },
])("doesn't read a called file again when $name", async ({ earlier, edit }) => {
  const root = projectFor({
    files: {
      "src/find.ts": `export interface Found {
  id: string;
}
export function find(id: string) {
  return fetch(id);
}
`,
      "src/orders.ts": ordersFinding("./find"),
      // An app that mounts the router would be read again along with it.
      "src/app.ts": null,
    },
    before: {},
    after: edit,
  });
  await runIn(root, "cache");
  if (earlier !== undefined) {
    writeInto(path.join(root, "shop"), earlier);
    await runIn(root, "cache");
  }

  writeInto(path.join(root, "shop"), edit);
  const last = await runIn(root, "cache");
  expect([last.cache, last.readAgain]).toEqual(["partial", 1]);
});

/** The same files, each with one more constant. */
const withAConstant = (files: Files): Files =>
  Object.fromEntries(
    Object.entries(files).map(([name, text]) => [
      name,
      `${text}export const noted = 1;\n`,
    ]),
  );

const LATER_EDITS = CALLER_EDITS.flatMap((edit) => [
  { name: `${edit.name}, made`, edit },
  {
    name: `${edit.name}, undone`,
    edit: { ...edit, before: edit.after, after: edit.before },
  },
]);

// The second edit is compared with what the run after the first one stored.
it.each(LATER_EDITS)(
  "gives the same summaries as an empty cache after a second edit: $name",
  async ({ edit }) => {
    const earlier = withAConstant(edit.before);
    const { empty, reused } = await runAfterUnrelated(edit, earlier);
    expect(reused.cache).toBe("partial");
    expect(reused.text).toBe(empty.text);
  },
);

it("says the same about the app's code when a test runner's setup file starts to run a test helper", async () => {
  const setup = "src/vitest.setup.ts";
  const edit: Change = {
    files: { "src/send.ts": SEND, "src/__fixtures__/seed.ts": SEED },
    before: { [setup]: "export {};\n" },
    after: {
      [setup]: 'import { seed } from "./__fixtures__/seed";\nseed();\n',
    },
  };
  const root = projectFor(edit);
  const before = await runIn(root, "cache");
  writeInto(path.join(root, "shop"), edit.after);
  const reused = await runIn(root, "cache");
  const empty = await runIn(root, "empty");

  expect(reused.text).toBe(empty.text);
  const ofTheApp = (run: Run) =>
    run.summaries.filter((one) => one.location.file !== setup);
  expect(ofTheApp(empty)).toEqual(ofTheApp(before));
});

const BY_NAME = EDITS.map((edit) => [edit.name, edit] as const);

describe.each(BY_NAME)("%s", (_name, edit) => {
  let empty: BothWays["empty"];
  let reused: BothWays["reused"];

  beforeAll(async () => {
    ({ empty, reused } = await runBothWays(edit));
  });

  const compare = (direction: Direction) =>
    edit.staleWhen?.includes(direction) === true ? it.fails : it;

  it("is compared with runs that had an empty cache", () => {
    expect([empty.before.cache, empty.after.cache]).toEqual(["miss", "miss"]);
  });

  const change = edit.unseen === true ? it.fails : it;

  change("changes what an empty cache gives", () => {
    expect(empty.after.text).not.toBe(empty.before.text);
  });

  compare("made")(
    "gives the same summaries as an empty cache when made",
    () => {
      expect(reused.made.text).toBe(empty.after.text);
    },
  );

  compare("undone")(
    "gives the same summaries as an empty cache when undone",
    () => {
      expect(reused.undone.text).toBe(empty.before.text);
    },
  );

  compare("made")(
    "gives the same summaries as an empty cache when made again",
    () => {
      expect(reused.again.text).toBe(empty.after.text);
    },
  );
});
