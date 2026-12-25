/**
 * editPrograms.ts: the small projects that random edits are made to.
 *
 * In each one, what suss says about a file depends on files that file
 * doesn't import: who calls it and with what, who extends or fills it,
 * what mounts it. A cached run has to notice when one of those changes.
 */

import { webFetchPack } from "@suss/client-web";
import { cloudflareWorkersFramework } from "@suss/framework-cloudflare-workers";
import { expressFramework } from "@suss/framework-express";
import { nestjsRestFramework } from "@suss/framework-nestjs-rest";
import { reactFramework } from "@suss/framework-react";
import { nodeRuntimePack } from "@suss/runtime-node";

import { type OpenProject, typescriptReads } from "./projectReads.js";
import { PYTHON_PROGRAMS } from "./pythonPrograms.js";
import { RUBY_PROGRAMS } from "./rubyPrograms.js";
import { TYPESCRIPT_EDITS } from "./typescriptParts.js";

import type { PatternPack } from "@suss/extractor";
import type { EditLanguage } from "./editLanguage.js";
import type { Files } from "./statementEdits.js";

export interface EditProgram {
  readonly name: string;
  readonly files: Files;
  readonly language: EditLanguage;
  /** Gets the ways to read it, once the files are on disk. */
  readonly open: OpenProject;
}

const expressPacks = (): PatternPack[] => [
  expressFramework(),
  webFetchPack(),
  nodeRuntimePack(),
];

const reactPacks = (): PatternPack[] => [reactFramework(), webFetchPack()];

const CONFIG = `${JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    lib: ["ES2022"],
    module: "ESNext",
    moduleResolution: "Bundler",
    jsx: "preserve",
    experimentalDecorators: true,
    strict: true,
    noEmit: true,
    types: [],
  },
  include: ["src"],
})}\n`;

/** What the DOM and Node types would declare, at a fraction of the time to load. */
const GLOBALS = `declare const process: { env: Record<string, string | undefined> };
declare function fetch(path: string, init?: unknown): Promise<{ ok: boolean; json(): Promise<any> }>;
declare class Request { url: string }
declare class Response { constructor(body?: unknown, init?: unknown) }
`;

function project(name: string, files: Files): Files {
  return {
    "package.json": `${JSON.stringify({ name, private: true, dependencies: { express: "^4.18.2" } })}\n`,
    "tsconfig.json": CONFIG,
    "src/globals.d.ts": GLOBALS,
    ...files,
  };
}

/** `Row` never says where its prop's type is written: `app.ts` works it out from what each router returns. */
const ROUTER_TYPES = project("router-types", {
  "src/rpc.ts": `export interface Procedure<Out> { run: () => Promise<Out> }
export type Outputs<One> = One extends Procedure<infer Out> ? Out : { [Key in keyof One]: Outputs<One[Key]> };
export const procedure = <Out>(run: () => Promise<Out>): Procedure<Out> => ({ run });
export const router = <Parts>(parts: Parts): Parts => parts;
`,
  "src/orders.ts": `import { procedure, router } from "./rpc";
export const orders = router({
  list: procedure(async () => ({ id: "a", total: 1 })),
  find: procedure(async () => ({ id: "b", note: "late" })),
});
`,
  "src/users.ts": `import { procedure, router } from "./rpc";
export const users = router({ me: procedure(async () => ({ id: "c", admin: true })) });
`,
  "src/app.ts": `import { orders } from "./orders";
import { type Outputs, router } from "./rpc";
import { users } from "./users";
export const app = router({ orders, users });
export type AppOutputs = Outputs<typeof app>;
`,
  "src/Row.tsx": `import type { AppOutputs } from "./app";
export function Row({ order }: { order: AppOutputs["orders"]["list"] }) {
  return <li title={order.id}>{order.total}</li>;
}
export function Name({ user }: { user: AppOutputs["users"]["me"] }) {
  return user.admin ? <b>{user.id}</b> : <i>{user.id}</i>;
}
`,
});

const PASSED_VALUES = project("passed-values", {
  "src/send.ts": `export function send(options: any, method = "GET") {
  return fetch(options.base + options.path, { method: options.method ?? method });
}
export function place(run: any) {
  return run({ path: "/placed" });
}
`,
  "src/options.ts": `export const shared = { base: "/v1", path: "/orders" };
export const METHOD = "PATCH";
`,
  "src/book.ts": `import { METHOD, shared } from "./options";
import { place, send } from "./send";
let path = "/a";
path = "/b";
const options = { ...shared, path, method: METHOD };
function forward(run: any) {
  return send(run);
}
export function book(id: string) {
  const mine = { base: "/v2", path: "/books" };
  if (id === "x") {
    mine.path = "/x";
  }
  send(options);
  send(mine, "PUT");
  return forward({ base: "/v3", path: "/" + id });
}
place((one: any) => send({ ...one, base: "/v4" }));
`,
  "src/late.ts": `import { shared } from "./options";
import { send } from "./send";
export const late = () => send(shared, "DELETE");
`,
  "src/orders.ts": `import { Router } from "express";
import { book } from "./book";
import { late } from "./late";
export const orders = Router();
orders.get("/orders/:id", async (req, res) => {
  const found = await book(req.params.id);
  if (!found.ok) {
    return res.status(404).json({ error: "missing" });
  }
  return res.status(200).json(await found.json());
});
orders.delete("/orders", async (_req, res) => {
  await late();
  res.status(204).end();
});
`,
  "src/app.ts": `import express from "express";
import { orders } from "./orders";
const app = express();
app.use("/api", orders);
app.listen(3000);
`,
});

const CLASSES = project("classes", {
  "src/depot.ts": `export abstract class Depot {
  constructor(protected readonly base: string) {}
  path() {
    return "/base";
  }
  load(id: string) {
    return fetch(this.base + this.path());
  }
  step(id: string) {
    if (id === "") {
      throw new RangeError("no id");
    }
    return this.load(id);
  }
}
`,
  "src/couriers.ts": `import { Depot } from "./depot";
export class Couriers extends Depot {
  path() {
    return "/couriers";
  }
}
export class Bikes extends Couriers {
  static made = new Bikes("/v2");
  step(id: string) {
    return super.step(id + "!");
  }
}
`,
  "src/service.ts": `import type { Depot } from "./depot";
export interface Context {
  depot: Depot;
  each(run: (id: string) => unknown): unknown;
}
export class Service {
  private readonly extra: Depot;
  constructor(private readonly depot: Depot, other: Depot) {
    this.extra = other;
  }
  go(id: string) {
    this.extra.load(id);
    return this.depot.step(id);
  }
}
export function run(ctx: Context, id: string) {
  ctx.each((one) => ctx.depot.load(one));
  return ctx.depot.step(id);
}
`,
  "src/shop.ts": `import { Bikes, Couriers } from "./couriers";
import { Service } from "./service";
const bikes = new Bikes("/v1");
export const shop = {
  couriers: new Couriers("/v3"),
  service: new Service(bikes, Bikes.made),
  each: (run: (id: string) => unknown) => run("a"),
};
`,
  "src/orders.ts": `import { Router } from "express";
import { run } from "./service";
import { shop } from "./shop";
export const orders = Router();
orders.get("/orders/:id", async (req, res) => {
  res.status(200).json(await shop.service.go(req.params.id));
});
orders.get("/couriers/:id", async (req, res) => {
  await shop.couriers.load(req.params.id);
  res.json(await run({ depot: shop.couriers, each: shop.each }, "b"));
});
`,
});

const TABLES = project("tables", {
  "src/table.ts": `export const couriers = new Map<string, any>();
export const handlers: Record<string, any> = { none: () => null };
export const hooks: { book?: any } = {};
export function register(name: string, book: any) {
  couriers.set(name, book);
}
export function runAll(id: string) {
  return couriers.get(id)(id);
}
`,
  "src/bikes.ts": `import { couriers, handlers, hooks, register } from "./table";
function book(id: string) {
  if (id === "") {
    throw new RangeError("no id");
  }
  return fetch("/bikes/" + id);
}
const other = (id: string) => fetch("/other");
couriers.set("bike", book);
register("other", other);
handlers.bike = book;
hooks.book = other;
`,
  "src/orders.ts": `import { Router } from "express";
import "./bikes";
import { couriers, handlers, hooks, runAll } from "./table";
export const orders = Router();
orders.get("/table/:id", (req, res) => {
  res.json(couriers.get(req.params.id)("a"));
});
orders.get("/named/:id", (req, res) => {
  res.json(handlers[req.params.id]("b"));
});
orders.get("/hook", (_req, res) => {
  res.json(hooks.book("c"));
});
orders.get("/all", (_req, res) => {
  res.json(runAll("bike"));
});
`,
});

const BARRELS = project("barrels", {
  "src/find.ts": `export function find(id: string) {
  if (id === "") {
    throw new RangeError("no id");
  }
  return fetch("/find/" + id);
}
export default function first(id: string) {
  return find(id);
}
`,
  "src/other.ts": `export const find = (id: string) => ({ id });
export const unit = 1;
`,
  "src/barrel.ts": `export * from "./find";
export { default as first } from "./find";
export { unit } from "./other";
`,
  "src/shop.ts": `import * as all from "./barrel";
import { find } from "./barrel";
export { first } from "./barrel";
export const shop = { find, all };
export type Ids = { id: string };
`,
  "src/orders.ts": `import { Router } from "express";
import { first, type Ids, shop } from "./shop";
export const orders = Router();
const read = (ids: Ids) => shop.find(ids.id);
orders.get("/orders/:id", async (req, res) => {
  res.status(200).json(await read({ id: req.params.id }));
});
orders.get("/first", async (_req, res) => {
  await shop.all.find("x");
  res.status(200).json(await first("a"));
});
`,
});

const MIDDLEWARE = project("middleware", {
  "src/auth.ts": `export function requireUser(req: any, res: any, next: any) {
  if (!req.headers.authorization) {
    res.status(401).json({ error: "sign in" });
    return;
  }
  next();
}
export function guard(router: any) {
  router.use(requireUser);
}
export const wrap = (handler: any) => (req: any, res: any, next: any) =>
  Promise.resolve(handler(req, res)).catch(next);
`,
  "src/orders.ts": `import { Router } from "express";
import { requireUser, wrap } from "./auth";
export const orders = Router();
orders.get("/orders/:id", requireUser, (req, res) => {
  res.status(200).json({ id: req.params.id });
});
orders.post("/orders", wrap(async (req: any, res: any) => {
  if (!req.body.sku) {
    throw new RangeError("no sku");
  }
  res.status(201).end();
}));
`,
  "src/health.ts": `export function addHealth(app: any, path: string) {
  app.get(path, (_req: any, res: any) => {
    res.status(204).end();
  });
}
`,
  "src/app.ts": `import express from "express";
import { guard } from "./auth";
import { addHealth } from "./health";
import { orders } from "./orders";
const app = express();
const PREFIX = "/v1";
addHealth(app, "/health");
guard(orders);
app.use(PREFIX, orders);
app.use((err: any, _req: any, res: any, _next: any) => {
  res.status(410).json({ error: err.message });
});
app.listen(3000);
`,
});

const ENVIRONMENT = project("environment", {
  "src/config.ts": `export function read(env: any, name: string) {
  return env[name] ?? "none";
}
export function port(env: any) {
  return env.PORT;
}
export const need = (name: string) => process.env[name];
`,
  "src/names.ts": 'export const NAME = "SIZE";\n',
  "src/start.ts": `import { need, port, read } from "./config";
import { NAME } from "./names";
const env = process.env;
port(env);
export function start() {
  read(process.env, NAME);
  return need("HOST");
}
`,
  "src/orders.ts": `import { Router } from "express";
import { need } from "./config";
import { start } from "./start";
export const orders = Router();
orders.get("/orders", (_req, res) => {
  start();
  res.json({ size: need("LIMIT") });
});
`,
  "src/worker.ts": `import { port } from "./config";
import { size } from "./size";
export default {
  async fetch(request: Request, env: any) {
    port(env);
    return new Response(size(env, request.url));
  },
};
`,
  "src/size.ts": `export function size(env: any, url: string) {
  if (url === "") {
    return env.EMPTY;
  }
  return env.KV.get("size");
}
`,
});

const NEST = project("nest", {
  "src/orders.service.ts": `import { Injectable, NotFoundException } from "@nestjs/common";
import { Store } from "./store";
@Injectable()
export class OrdersService {
  constructor(private readonly store: Store) {}
  async find(id: string) {
    const found = await this.store.load(id);
    if (!found) {
      throw new NotFoundException();
    }
    return found;
  }
}
`,
  "src/store.ts": `import { Injectable } from "@nestjs/common";
@Injectable()
export class Store {
  load(id: string) {
    return fetch("/store/" + id);
  }
}
@Injectable()
export class SlowStore extends Store {
  load(id: string) {
    return fetch("/slow/" + id);
  }
}
`,
  "src/roles.ts": `import { applyDecorators, Get, SetMetadata } from "@nestjs/common";
export const Roles = (role: string) => SetMetadata("role", role);
export const Read = (path: string) => applyDecorators(Get(path), Roles("reader"));
`,
  "src/orders.controller.ts": `import { Controller, Get, Param, Post } from "@nestjs/common";
import { OrdersService } from "./orders.service";
import { Read, Roles } from "./roles";
@Controller("orders")
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}
  @Read(":id")
  find(@Param("id") id: string) {
    return this.orders.find(id);
  }
  @Post()
  @Roles("writer")
  create() {
    return this.orders.find("new");
  }
}
`,
  "src/orders.module.ts": `import { Module } from "@nestjs/common";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { SlowStore, Store } from "./store";
@Module({
  controllers: [OrdersController],
  providers: [OrdersService, { provide: Store, useClass: SlowStore }],
})
export class OrdersModule {}
`,
});

const COMPONENTS = project("components", {
  "src/api.ts": `export async function load(path: string, init?: any) {
  const found = await fetch("/api" + path, init);
  if (!found.ok) {
    throw new Error("failed");
  }
  return found.json();
}
`,
  "src/useLoad.ts": `import { useEffect, useState } from "react";
import { load } from "./api";
export function useLoad(path: string) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    load(path).then(setData);
  }, [path]);
  return data;
}
`,
  "src/List.tsx": `import { load } from "./api";
import { useLoad } from "./useLoad";
export function List({ path, onPick }: { path: string; onPick: (id: string) => void }) {
  const items = useLoad(path);
  if (!items) {
    return <p>Loading</p>;
  }
  return <button onClick={() => onPick(items[0].id)}>{items.length}</button>;
}
export const remove = (id: string) => load("/items/" + id, { method: "DELETE" });
`,
  "src/Page.tsx": `import { List, remove } from "./List";
const PATH = "/items";
export function Page() {
  return <List path={PATH} onPick={(id) => remove(id)} />;
}
`,
});

/** Lists what `callee` can throw, and returns nothing that would lead further down. */
const throwingAgain = (
  name: string,
  callee: string,
): string => `import { ${callee} } from "./${callee}";
export const ${name} = {
  run(id: string) {
    try {
      ${callee}.run(id);
    } catch (err) {
      throw err;
    }
  },
};
`;

/**
 * A chain of calls, where the summary at the top says something about the
 * bottom. The functions are in objects, since an exported function that
 * a pack can read something in belongs to its own file.
 */
const CHAIN = project("chain", {
  "src/guarded.ts": throwingAgain("guarded", "find"),
  "src/find.ts": throwingAgain("find", "read"),
  "src/read.ts": throwingAgain("read", "check"),
  "src/check.ts": `import { limits } from "./limits";
import { retries } from "./retries";
export const check = {
  run(id: string) {
    if (id === "") {
      throw new RangeError("no id");
    }
    limits.need("SIZE");
    retries.again((one: string) => one);
  },
};
`,
  "src/limits.ts": `export const limits = {
  need(name: string) {
    if (name === "NONE") {
      throw new TypeError("no limit");
    }
    return process.env[name];
  },
};
`,
  "src/retries.ts": `export const retries = {
  again(run: any) {
    return run("a");
  },
};
`,
  "src/orders.ts": `import { Router } from "express";
import { guarded } from "./guarded";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  guarded.run(req.params.id);
  res.status(200).json({ id: req.params.id });
});
`,
  "src/codes.ts": `import { guarded } from "./guarded";
import { ends } from "./ends";
export const codes = {
  run(id: string) {
    guarded.run(id);
    return ends.code(id);
  },
};
`,
  "src/ends.ts": `export const ends = {
  code(id: string) {
    return id === "" ? 1 : 0;
  },
};
`,
  "src/main.ts": `import { codes } from "./codes";
export function main() {
  process.exit(codes.run("a"));
}
main();
`,
});

interface TypescriptProgram {
  readonly name: string;
  readonly files: Files;
  readonly packs: () => PatternPack[];
}

const TYPESCRIPT_PROGRAMS: readonly TypescriptProgram[] = [
  { name: "passed values", files: PASSED_VALUES, packs: expressPacks },
  { name: "router types", files: ROUTER_TYPES, packs: reactPacks },
  { name: "classes", files: CLASSES, packs: expressPacks },
  { name: "tables", files: TABLES, packs: expressPacks },
  { name: "barrels", files: BARRELS, packs: expressPacks },
  { name: "middleware", files: MIDDLEWARE, packs: expressPacks },
  {
    name: "environment",
    files: ENVIRONMENT,
    packs: () => [...expressPacks(), cloudflareWorkersFramework()],
  },
  {
    name: "nest",
    files: NEST,
    packs: () => [nestjsRestFramework(), webFetchPack()],
  },
  {
    name: "components",
    files: COMPONENTS,
    packs: reactPacks,
  },
  { name: "chain", files: CHAIN, packs: expressPacks },
];

export const EDIT_PROGRAMS = {
  typescript: TYPESCRIPT_PROGRAMS.map(
    ({ name, files, packs }): EditProgram => ({
      name,
      files,
      language: TYPESCRIPT_EDITS,
      open: typescriptReads(packs),
    }),
  ),
  python: PYTHON_PROGRAMS,
  ruby: RUBY_PROGRAMS,
} satisfies Record<string, readonly EditProgram[]>;
