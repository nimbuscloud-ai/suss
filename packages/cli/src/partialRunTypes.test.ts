/**
 * Edits to a type that is written files away from the code whose summary
 * shows it. Each one is made and undone over a cache filled before it, and
 * compared with runs that had an empty cache.
 *
 * A summary can also come out right by luck, because a component it renders
 * was read again. So each case also checks that the cache has the edited
 * file down as one the component itself depends on.
 */

import fs from "node:fs";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  type Change,
  compilerOptions,
  type Files,
  json,
  projectFor,
  removeProjects,
  runBothWays,
  runIn,
} from "./__fixtures__/partialRuns.js";

interface Case extends Change {
  readonly name: string;
  /** The files whose summaries show the type. */
  readonly shownIn: readonly string[];
}

const PACKS = ["react", "react-query", "fetch", "node"];

const WEB_APP: Files = {
  "package.json": json({
    name: "shop",
    dependencies: { react: "^18.2.0", "@trpc/react-query": "11.0.0" },
  }),
  "tsconfig.json": json({
    compilerOptions: { ...compilerOptions, jsx: "react-jsx" },
    include: ["src"],
  }),
  "src/react.d.ts": `declare module "react/jsx-runtime" {
  export const jsx: any;
  export const jsxs: any;
}
declare namespace JSX {
  interface Element {}
  interface IntrinsicElements { [name: string]: any }
}
`,
};

const component = (imports: string, props: string, shown: string): string =>
  `${imports}
export function Badge(${props}) {
  return <p>{${shown}}</p>;
}
`;

const STATUS = 'import type { Order, Status } from "./order";';

const PROPS: Files = {
  "src/order.ts": `import type { Far } from "./far";
export type Status = Far["is"];
export interface Order { id: string; status: Far["is"] }
`,
  "src/Taken.tsx": component(
    STATUS,
    "{ status }: { status: Status }",
    "status",
  ),
  "src/Inline.tsx": component(
    STATUS,
    "{ order }: { order: { status: Status } }",
    "order.status",
  ),
  "src/Nested.tsx": component(
    STATUS,
    "{ order: { status } }: { order: Order }",
    "status",
  ),
  "src/Picked.tsx": component(
    STATUS,
    '{ status }: Pick<Order, "status"> & { id: string }',
    "status",
  ),
  "src/Whole.tsx": component(
    STATUS,
    "props: { status: Status }",
    "props.status",
  ),
};

/** A package that works a client's types out from the server's, as tRPC does. */
const TRPC: Files = {
  "node_modules/@trpc/server/package.json": json({
    name: "@trpc/server",
    types: "index.d.ts",
  }),
  "node_modules/@trpc/server/index.d.ts": `export interface Procedure<Out> { out: Out }
export interface Router<Parts> { parts: Parts }
export declare const procedure: {
  query<Out>(run: () => Promise<Out>): Procedure<Out>;
};
export declare function router<Parts>(parts: Parts): Router<Parts>;
export type inferRouterOutputs<One> = One extends Router<infer Parts>
  ? { [K in keyof Parts]: inferRouterOutputs<Parts[K]> }
  : One extends Procedure<infer Out> ? Out : never;
`,
  "node_modules/@trpc/react-query/package.json": json({
    name: "@trpc/react-query",
    types: "index.d.ts",
  }),
  "node_modules/@trpc/react-query/index.d.ts": `import type { Procedure, Router } from "@trpc/server";
type Hooks<Out> = { useQuery(): { data: Out | undefined } };
type Client<One> = One extends Router<infer Parts>
  ? { [K in keyof Parts]: Client<Parts[K]> }
  : One extends Procedure<infer Out> ? Hooks<Out> & { useUtils(): Out } : never;
export declare function createTRPCReact<One>(): Client<One> & { Provider: any };
`,
};

const ROUTERS: Files = {
  "src/server/app.ts": `import { router } from "@trpc/server";
import { orders } from "./orders";
import { users } from "./users";
export const app = router({ orders, users });
export type App = typeof app;
`,
  "src/server/users.ts": `import { procedure, router } from "@trpc/server";
export const users = router({ me: procedure.query(async () => ({ id: "a" })) });
`,
  "src/client/trpc.ts": `import { createTRPCReact } from "@trpc/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { App } from "../server/app";
export const trpc = createTRPCReact<App>();
export type Outputs = inferRouterOutputs<App>;
`,
  "src/client/Orders.tsx": `import { trpc } from "./trpc";
export function Orders() {
  const orders = trpc.orders.list.useQuery();
  return <p>{orders.data?.status}</p>;
}
`,
  "src/client/Taken.tsx": component(
    'import type { Outputs } from "./trpc";',
    '{ order }: { order: Outputs["orders"]["list"] }',
    "order.status",
  ),
  "src/client/Inline.tsx": component(
    'import type { Outputs } from "./trpc";',
    '{ query }: { query: { data?: Outputs["orders"]["list"] } }',
    "query.data?.status",
  ),
};

const ordersRouter = (name: string): Files => ({
  "src/server/orders.ts": `import { procedure, router } from "@trpc/server";
export const orders = router({
  ${name}: procedure.query(async () => ({ status: "paid" })),
});
`,
});

const CLIENTS = ["src/client/Taken.tsx", "src/client/Inline.tsx"];
const RENAMED = {
  before: ordersRouter("list"),
  after: ordersRouter("all"),
};

const EDITED = "src/far.ts";

const CASES: readonly Case[] = [
  {
    name: "the type of a prop",
    files: { ...WEB_APP, ...PROPS },
    before: { [EDITED]: "export interface Far { is: string }\n" },
    after: { [EDITED]: "export interface Far { is: number }\n" },
    shownIn: Object.keys(PROPS).filter((file) => file.endsWith(".tsx")),
  },
  {
    name: "a procedure that gets another name",
    files: { ...WEB_APP, ...TRPC, ...ROUTERS },
    ...RENAMED,
    shownIn: CLIENTS,
  },
];

/** The project's files that the cache says a file's stored result depends on. */
function storedDependencies(cache: string, file: string): string[] {
  const [name] = fs
    .readdirSync(cache, { recursive: true, encoding: "utf8" })
    .filter((one) => path.basename(one) === "manifest.json");
  const manifest = JSON.parse(
    fs.readFileSync(path.join(cache, name), "utf8"),
  ) as {
    roots: string[];
    depPaths: string[];
    rootMeta: Array<{ deps: number[] }>;
  };
  const at = manifest.roots.findIndex((root) => root.endsWith(`/shop/${file}`));
  return manifest.rootMeta[at].deps
    .map((dep) => manifest.depPaths[dep].split("/shop/")[1])
    .filter((dep) => dep?.startsWith("src/"));
}

afterAll(removeProjects);

describe.each(CASES.map((one) => [one.name, one] as const))(
  "%s",
  (_name, one) => {
    const change = { ...one, packs: PACKS };

    it("gives the same summaries as an empty cache", async () => {
      const { empty, reused } = await runBothWays(change, []);
      for (const file of one.shownIn) {
        const about = (run: typeof empty.before) =>
          run.summaries.filter((summary) => summary.location.file === file);
        expect(about(empty.after)).not.toEqual(about(empty.before));
      }
      expect(reused.made.text).toBe(empty.after.text);
      expect(reused.undone.text).toBe(empty.before.text);
      expect(reused.again.text).toBe(empty.after.text);
    });

    it("is stored as what each file that shows it depends on", async () => {
      const root = projectFor(change, []);
      await runIn(root, "cache", PACKS);
      const [edited] = Object.keys(one.before);
      for (const file of one.shownIn) {
        expect(storedDependencies(path.join(root, "cache"), file)).toContain(
          edited,
        );
      }
    });
  },
);

describe("a client of a router", () => {
  const app = { ...WEB_APP, ...TRPC, ...ROUTERS };

  it("doesn't depend on a router it doesn't use", async () => {
    const root = projectFor({ files: app, ...RENAMED }, []);
    await runIn(root, "cache", PACKS);
    for (const file of [...CLIENTS, "src/client/Orders.tsx"]) {
      const found = storedDependencies(path.join(root, "cache"), file);
      expect(found).toContain("src/server/orders.ts");
      expect(found).not.toContain("src/server/users.ts");
    }
  });

  it("depends on the client alone when the package isn't installed", async () => {
    const missing = Object.keys(TRPC).map((file) => [file, null] as const);
    const files = { ...app, ...Object.fromEntries(missing) };
    const root = projectFor({ files, ...RENAMED }, []);
    await runIn(root, "cache", PACKS);
    expect(
      storedDependencies(path.join(root, "cache"), "src/client/Orders.tsx"),
    ).toEqual(["src/client/trpc.ts"]);
  });
});
