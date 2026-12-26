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

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type BothWays,
  type Change,
  compilerOptions,
  type Direction,
  json,
  projectFor,
  removeProjects,
  runBothWays,
  runIn,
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

const LIST_GIVING_UP = `(id: string) {
    if (id === "") {
      throw new RangeError("no id");
    }
    return { id };
  }`;

const ORDERS_CLASS = `export class Orders {
  list${LIST_GIVING_UP}
}
`;
const ORDERS_INTERFACE =
  "export interface Orders { list(id: string): unknown }\n";

/** Edits to the file that says what `orders.list` is, with the other files that say it. */
const ORDERS_DECLARED = {
  "its own file": {
    before: {
      "src/orders.ts": `export const orders = { list${LIST_GIVING_UP} };\n`,
    },
    after: {
      "src/orders.ts": "export const orders = { list: (id: string) => id };\n",
    },
  },
  "the file its type is in": {
    files: {
      "src/orders.ts": `import type { Orders } from "./types";
declare function made(): any;
export const orders: Orders = made();
`,
    },
    before: { "src/types.ts": ORDERS_CLASS },
    after: { "src/types.ts": ORDERS_INTERFACE },
  },
} as const;

const LISTS_ORDERS = {
  "calls it": "orders.list(req.params.id);",
  "calls it in a condition":
    "if (orders.list(req.params.id)) { res.status(404).end(); return; }",
  "calls it from a constant": "const run = orders.list; run(req.params.id);",
} as const;

const listing = (
  file: string,
  line: string,
): string => `import { Router } from "express";
import { orders } from "./orders";
export const ${file} = Router();
${file}.get("/${file}/:id", (req, res) => {
  ${line}
  res.status(204).end();
});
`;

/**
 * Two files that call the same `orders.list`. suss may ask what it refers to
 * for one of them and find the row there for the other, and both have to
 * depend on the edited file. So each caller is read first once.
 */
const TWO_CALLERS: readonly Edit[] = Object.entries(ORDERS_DECLARED).flatMap(
  ([place, change]) =>
    (["calls it in a condition", "calls it from a constant"] as const).flatMap(
      (other) =>
        [["calls it", other] as const, [other, "calls it"] as const].map(
          ([first, second]) => ({
            name: `what a member read refers to, edited in ${place}, when one file ${first} and the next one ${second}`,
            ...change,
            files: {
              ...("files" in change ? change.files : {}),
              "src/early.ts": listing("early", LISTS_ORDERS[first]),
              "src/late.ts": listing("late", LISTS_ORDERS[second]),
              "src/app.ts": `import express from "express";
import { early } from "./early";
import { late } from "./late";
const app = express();
app.use(early, late);
app.listen(3000);
`,
            },
            // Nothing records the type's file for a call through a constant.
            ...(other === "calls it from a constant" && "files" in change
              ? { staleWhen: ["undone" as const] }
              : {}),
          }),
        ),
    ),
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

const repoNamed = (name: string): string => `export class ${name} {
  find(options: { method: string; path: string }) {
    return fetch(options.path, { method: options.method });
  }
}
`;

const shopRepoIs = (file: string, type: string): string => {
  const from = `import("./${file}")`;
  return `declare module "@shop/repo" {
  export const repo: ${from}.${type};
}
`;
};

/** A second barrel that takes an enum from another file, and passes it on the way `written` says. */
const enumPassedOnBy = (written: string, code = "Code"): Edit => {
  const barrel = (from: string): string =>
    `import * as all from "${from}";\n${written}\n`;
  return {
    name: `an enum that a second barrel passes on with ${JSON.stringify(written)}`,
    files: {
      "src/ok.ts": "export enum Code {\n  Ok = 200,\n}\n",
      "src/accepted.ts": "export enum Code {\n  Ok = 202,\n}\n",
      "src/codes.ts": 'export * from "./barrel";\n',
      "src/orders.ts": `import { Router } from "express";
import { ${code.split(".")[0]} } from "./codes";
export const orders = Router();
orders.get("/orders", (req, res) => {
  res.status(${code}.Ok).json({});
});
`,
    },
    before: { "src/barrel.ts": barrel("./ok") },
    after: { "src/barrel.ts": barrel("./accepted") },
  };
};

/** What the last of three functions returns, for a value `src/orders.ts` gets from `first()`. */
const returnedThroughThree = (
  value: string,
  packs: readonly string[],
  orders: string,
  before: string,
  after: string,
): Edit => ({
  name: `${value} that comes through three functions, each in its own file`,
  files: {
    "src/second.ts":
      'import { last } from "./last";\nexport const second = () => last();\n',
    "src/first.ts":
      'import { second } from "./second";\nexport const first = () => second();\n',
    "src/orders.ts": `import { first } from "./first";\n${orders}`,
    // suss stores nothing for a run without summaries, so one route stays.
    "src/bikes.ts": BIKES,
  },
  before: { "src/last.ts": before },
  after: { "src/last.ts": after },
  packs,
});

const THROUGH_THREE_FUNCTIONS: readonly Edit[] = [
  returnedThroughThree(
    "a router",
    ["express"],
    `export const orders: any = first();
orders.get("/orders", (req: any, res: any) => {
  res.status(200).json([]);
});
`,
    'import { Router } from "express";\nexport const last = (): any => Router();\n',
    "export const last = (): any => new Map();\n",
  ),
  returnedThroughThree(
    "a client",
    ["express", "axios"],
    `export const orders: any = undefined;
const api: any = first();
export const load = () => api.get("/orders");
`,
    'import axios from "axios";\nexport const last = () => axios.create({ baseURL: "/v1" });\n',
    'import axios from "axios";\nexport const last = () => axios.create({ baseURL: "/v2" });\n',
  ),
  returnedThroughThree(
    "the options of a route",
    ["fastify"],
    `import Fastify from "fastify";
export const orders: any = undefined;
const app = Fastify();
app.route(first());
`,
    'export const last = (): any => ({ method: "GET", url: "/v1", handler: () => 1 });\n',
    'export const last = (): any => ({ method: "GET", url: "/v2", handler: () => 1 });\n',
  ),
];

const RETURNS_ITS_ARGUMENT =
  "export const tracked = (client: any): any => client;\n";

/** `src/caller<n>.ts`, which passes a client through `tracked` and sends a request with what comes back. */
const callerPassing = (n: number, client: string): Record<string, string> => ({
  [`src/caller${n}.ts`]: `import axios from "axios";
import { shared } from "./shared";
import { tracked } from "./tracked";
const api: any = tracked(${client});
export const load${n} = () => api.get("/rows/${n}");
`,
});

/**
 * suss stops at the second client it finds behind `tracked`, so the first
 * run doesn't look at every caller. An edit can make it look at the rest.
 */
const callersOfOneHelper = (
  name: string,
  before: Record<string, string>,
  after: Record<string, string>,
): Edit => ({
  name,
  files: {
    "src/orders.ts": "export const orders: any = undefined;\n",
    "src/shared.ts":
      'import axios from "axios";\nexport const shared = axios.create({ baseURL: "/shared" });\n',
    "src/tracked.ts": RETURNS_ITS_ARGUMENT,
    ...Object.assign(
      {},
      ...Array.from({ length: 12 }, (_, n) => callerPassing(n, "shared")),
    ),
  },
  before,
  after,
  packs: ["express", "axios"],
});

const OWN_CLIENT = 'axios.create({ baseURL: "/own" })';

const CALLERS_OF_ONE_HELPER: readonly Edit[] = [
  callersOfOneHelper(
    "the second of twelve callers passes the client the others pass",
    callerPassing(1, OWN_CLIENT),
    callerPassing(1, "shared"),
  ),
  callersOfOneHelper(
    "the last of twelve callers passes the client the others pass",
    callerPassing(11, OWN_CLIENT),
    callerPassing(11, "shared"),
  ),
  callersOfOneHelper(
    "a helper with twelve callers stops returning its argument",
    { "src/tracked.ts": RETURNS_ITS_ARGUMENT, ...callerPassing(1, OWN_CLIENT) },
    {
      "src/tracked.ts": `import axios from "axios";
const other = axios.create({ baseURL: "/other" });
export const tracked = (client: any): any => other;
`,
      ...callerPassing(1, OWN_CLIENT),
    },
  ),
];

const EDITS: readonly Edit[] = [
  ...GUARD_EDITS,
  ...TWO_CALLERS,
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
    name: "a new file that calls a function without a name before the others do",
    files: {
      "src/store.ts": `export function openStore(rows: Map<string, string>) {
  return { find: (id: string) => rows.get(id) ?? null };
}
`,
      "src/orders.ts": `import { Router } from "express";
import { openStore } from "./store";
export const orders = Router();
const store = openStore(new Map());
orders.get("/orders/:id", (req, res) => {
  res.status(200).json({ found: store.find(req.params.id) });
});
`,
    },
    before: { "src/about.ts": null },
    after: {
      "src/about.ts": `import { Router } from "express";
import { openStore } from "./store";
export const about = Router();
const pages = openStore(new Map());
about.get("/about", (req, res) => {
  res.status(200).json({ page: pages.find("about") });
});
`,
    },
  },
  {
    name: "the first call to a function that has the name of a later one in its file",
    files: {
      "src/stores.ts": `export function openShelf(rows: Map<string, string>) {
  return { find: (id: string) => rows.get(id) ?? "none" };
}
export function openStore(rows: Map<string, string>) {
  return { find: (id: string) => rows.get(id) ?? null };
}
`,
      "src/orders.ts": `import { Router } from "express";
import { openStore } from "./stores";
export const orders = Router();
const store = openStore(new Map());
orders.get("/orders/:id", (req, res) => {
  res.status(200).json({ found: store.find(req.params.id) });
});
`,
    },
    before: { "src/shelf.ts": "export const shelf = 1;\n" },
    after: {
      "src/shelf.ts": `import { Router } from "express";
import { openShelf } from "./stores";
export const shelf = Router();
const rows = openShelf(new Map());
shelf.get("/shelf/:id", (req, res) => {
  res.status(200).json({ found: rows.find(req.params.id) });
});
`,
    },
  },
  {
    name: "a path in the tsconfig the project's own one extends",
    startsOver: "key-changed",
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
    startsOver: "key-changed",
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
    name: "a source file added or removed under a sibling package's pattern export",
    packs: ["package-exports"],
    files: {
      "package.json": json({
        name: "shop",
        private: true,
        workspaces: ["."],
        exports: { ".": "./dist/index.js" },
      }),
      "src/index.ts": 'export { find } from "@shop/parcels/find";\n',
      "src/orders.ts": null,
      "src/app.ts": null,
      "packages/parcels/package.json": json({
        name: "@shop/parcels",
        exports: {
          "./*": { types: "./dist/*.d.ts", import: "./dist/*.js" },
        },
      }),
      "packages/parcels/dist/find.d.ts":
        "export declare function find(id: string): { id: string };\n",
    },
    before: { "packages/parcels/src/find.ts": null },
    after: { "packages/parcels/src/find.ts": FIND_OR_THROW },
  },
  {
    name: "outDir changed in a sibling package's tsconfig",
    packs: ["package-exports"],
    files: {
      "package.json": json({
        name: "shop",
        private: true,
        workspaces: ["."],
        exports: { ".": "./dist/index.js" },
      }),
      "src/index.ts": 'export { find } from "@shop/parcels/find";\n',
      "src/orders.ts": null,
      "src/app.ts": null,
      "packages/parcels/package.json": json({
        name: "@shop/parcels",
        exports: {
          "./*": { types: "./lib/*.d.ts", import: "./lib/*.js" },
        },
      }),
      "packages/parcels/lib/find.d.ts":
        "export declare function find(id: string): { id: string };\n",
      "packages/parcels/code/find.ts": FIND_OR_THROW,
    },
    before: {
      "packages/parcels/tsconfig.json": json({
        compilerOptions: {
          ...compilerOptions,
          outDir: "./other",
          rootDir: "./code",
        },
        include: ["code"],
      }),
    },
    after: {
      "packages/parcels/tsconfig.json": json({
        compilerOptions: {
          ...compilerOptions,
          outDir: "./lib",
          rootDir: "./code",
        },
        include: ["code"],
      }),
    },
  },
  {
    name: "a null privacy entry added to a sibling package's exports",
    packs: ["package-exports"],
    files: {
      "package.json": json({
        name: "shop",
        private: true,
        workspaces: ["."],
        exports: { ".": "./dist/index.js" },
      }),
      "src/index.ts":
        'export { find } from "@shop/parcels/internal/find";\nexport function keep() { return 1; }\n',
      "src/orders.ts": null,
      "src/app.ts": null,
      "packages/parcels/dist/internal/find.d.ts":
        "export declare function find(id: string): { id: string };\n",
      "packages/parcels/src/internal/find.ts": FIND_OR_THROW,
    },
    before: {
      "packages/parcels/package.json": json({
        name: "@shop/parcels",
        exports: {
          "./*": { types: "./dist/*.d.ts", import: "./dist/*.js" },
        },
      }),
    },
    after: {
      "packages/parcels/package.json": json({
        name: "@shop/parcels",
        exports: {
          "./*": { types: "./dist/*.d.ts", import: "./dist/*.js" },
          "./internal/*": null,
        },
      }),
    },
  },
  {
    name: "a source file added or removed under this package's pattern export",
    packs: ["package-exports"],
    files: {
      "package.json": json({
        name: "shop",
        private: true,
        workspaces: ["."],
        exports: { "./*": "./dist/*.js" },
      }),
      "src/orders.ts": FIND_ALWAYS,
      "src/app.ts": null,
    },
    before: { "src/extra.ts": null },
    after: { "src/extra.ts": FIND_OR_THROW },
  },
  {
    name: "outDir changed in a build tsconfig for package-exports",
    packs: ["package-exports"],
    files: {
      "package.json": json({
        name: "shop",
        private: true,
        workspaces: ["."],
        scripts: { build: "tsc -p tsconfig.build.json" },
        exports: { "./keep": "./src/keep.ts", "./*": "./lib/*.js" },
      }),
      "src/keep.ts": "export function keep() { return 1; }\n",
      "src/orders.ts": FIND_OR_THROW,
      "src/app.ts": null,
    },
    before: {
      "tsconfig.build.json": json({
        compilerOptions: {
          ...compilerOptions,
          outDir: "./other",
          rootDir: "./src",
        },
        include: ["src"],
      }),
    },
    after: {
      "tsconfig.build.json": json({
        compilerOptions: {
          ...compilerOptions,
          outDir: "./lib",
          rootDir: "./src",
        },
        include: ["src"],
      }),
    },
  },
  {
    name: "a null privacy entry added to this package's exports",
    packs: ["package-exports"],
    startsOver: "key-changed",
    files: {
      "src/internal/secret.ts": FIND_OR_THROW,
      "src/orders.ts": FIND_ALWAYS,
      "src/app.ts": null,
    },
    before: {
      "package.json": json({
        name: "shop",
        private: true,
        workspaces: ["."],
        exports: { "./*": "./dist/*.js" },
      }),
    },
    after: {
      "package.json": json({
        name: "shop",
        private: true,
        workspaces: ["."],
        exports: { "./*": "./dist/*.js", "./internal/*": null },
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
  enumPassedOnBy("export import Code = all.Code;"),
  enumPassedOnBy("import Code = all.Code;\nexport { Code };"),
  enumPassedOnBy(
    "export namespace Shop {\n  export import Code = all.Code;\n}",
    "Shop.Code",
  ),
  {
    name: "a type that a second declaration file takes from another file",
    files: {
      "src/order.d.ts": ORDER,
      "src/numbered.d.ts": ORDER.replace("string", "number"),
      "src/orders.ts": ordersTyped("./types", "Order"),
      "src/types.d.ts": 'export * from "./barrel";\n',
    },
    before: { "src/barrel.d.ts": 'export * from "./order";\n' },
    after: { "src/barrel.d.ts": 'export * from "./numbered";\n' },
  },
  {
    name: "a type that a second file outside the tsconfig takes from another file",
    files: {
      "shared/order.ts": ORDER,
      "shared/numbered.ts": ORDER.replace("string", "number"),
      "shared/types.ts": 'export * from "./barrel";\n',
      "src/orders.ts": ordersTyped("../shared/types", "Order"),
    },
    before: { "shared/barrel.ts": 'export * from "./order";\n' },
    after: { "shared/barrel.ts": 'export * from "./numbered";\n' },
  },
  {
    name: "a type that a second file takes from another, when the run walks only the routes",
    files: {
      "src/order.ts": ORDER,
      "src/numbered.ts": ORDER.replace("string", "number"),
      "src/orders.ts": ordersTyped("./types", "Order"),
      "src/types.ts": 'export * from "./barrel";\n',
    },
    before: { "src/barrel.ts": 'export * from "./order";\n' },
    after: { "src/barrel.ts": 'export * from "./numbered";\n' },
    packs: ["express"],
  },
  {
    // Whether `find` in each class still gets the request depends on the edit.
    name: "the class that a declared module says a value is",
    files: {
      "src/pg.ts": repoNamed("PgRepo"),
      "src/my.ts": repoNamed("MyRepo"),
      "src/orders.ts": `import { repo } from "@shop/repo";
export const send = () => repo.find({ method: "POST", path: "/one" });
`,
    },
    before: { "src/modules.d.ts": shopRepoIs("pg", "PgRepo") },
    after: { "src/modules.d.ts": shopRepoIs("my", "MyRepo") },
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
  ...THROUGH_THREE_FUNCTIONS,
  ...CALLERS_OF_ONE_HELPER,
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

it("reads no file again while a declaration file passes on what it did", async () => {
  const barrel = 'export * from "./order";\n';
  const { reused } = await runBothWays({
    files: {
      "src/order.d.ts": ORDER,
      "src/orders.ts": ordersTyped("./types", "Order"),
      "src/types.d.ts": 'export * from "./barrel";\n',
    },
    before: { "src/barrel.d.ts": barrel },
    after: { "src/barrel.d.ts": `// Every type of the shop.\n${barrel}` },
  });
  const { made, undone } = reused;
  expect([made.cache, undone.cache]).toEqual(["partial", "partial"]);
  expect([made.readAgain, undone.readAgain]).toEqual([0, 0]);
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
