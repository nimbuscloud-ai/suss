/**
 * Edits to what a run reads outside the program: a folder it lists, or a
 * file that no import leads to. Each edit is made and undone over a cache
 * filled before it, and compared with runs that had an empty cache.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type BothWays,
  type Change,
  compilerOptions,
  type Files,
  json,
  removeProjects,
  runBothWays,
} from "./__fixtures__/partialRuns.js";

interface Case extends Change {
  readonly name: string;
}

const route = (...methods: readonly string[]): string =>
  methods
    .map(
      (method) =>
        `export async function ${method}() {\n  return Response.json({ id: "a" });\n}\n`,
    )
    .join("");

/** A Next.js app whose tsconfig includes only its TypeScript routes. */
const NEXT_APP: Files = {
  "package.json": json({ name: "shop", dependencies: { next: "^14.0.0" } }),
  "tsconfig.json": json({
    compilerOptions: { ...compilerOptions, jsx: "preserve" },
    include: ["app"],
  }),
  "app/orders/route.ts": route("GET"),
  "app/layout.tsx": "export default function Layout() {\n  return null;\n}\n",
  "public/robots.txt": "",
};

const MIDDLEWARE =
  "export function middleware() {}\nexport const config = { matcher: ";

const SERVED_BESIDE_ROUTES: readonly Case[] = [
  {
    name: "a static file",
    before: { "public/orders.json": null },
    after: { "public/orders.json": "{}" },
  },
  {
    name: "a route file the program leaves out",
    before: { "app/stock/route.js": null },
    after: { "app/stock/route.js": route("GET") },
  },
  {
    name: "a page the program leaves out, in a new folder",
    before: { "app/sales/today/page.jsx": null },
    after: {
      "app/sales/today/page.jsx":
        "export default function Page() {\n  return null;\n}\n",
    },
  },
  {
    name: "the middleware file",
    before: { "middleware.ts": null },
    after: { "middleware.ts": `${MIDDLEWARE}"/account/:path*" };\n` },
  },
  {
    name: "the middleware's matcher",
    before: { "middleware.ts": `${MIDDLEWARE}"/account/:path*" };\n` },
    after: { "middleware.ts": `${MIDDLEWARE}"/orders/:path*" };\n` },
  },
  {
    name: "a matcher the middleware imports",
    files: {
      "middleware.ts": `import { ACCOUNT } from "./lib/paths";\n${MIDDLEWARE}ACCOUNT };\n`,
    },
    before: { "lib/paths.ts": 'export const ACCOUNT = "/account/:path*";\n' },
    after: { "lib/paths.ts": 'export const ACCOUNT = "/orders/:path*";\n' },
  },
].map((one) => ({
  ...one,
  files: { ...NEXT_APP, ...one.files },
  packs: ["nextjs", "node"],
}));

const hookFor = (setup: string): string =>
  `import { useQuery } from "@apollo/client";
${setup}
export function useOrder(id: string) {
  const { data } = useQuery(ORDER, { variables: { id } });
  return data;
}
`;

/** A hook whose query spreads a fragment that no import leads to. */
const GRAPHQL_APP: Files = {
  "package.json": json({
    name: "shop",
    dependencies: { "@apollo/client": "^3.8.0" },
  }),
  "src/types.d.ts": `declare module "@apollo/client" {
  export function useQuery(query: any, options?: any): { data: any };
}
declare module "*.graphql" {
  const text: any;
  export default text;
}
`,
  "src/gql.ts":
    "export function graphql(text: string): any {\n  return { text };\n}\n",
  "src/useOrder.ts": hookFor(
    'import { graphql } from "./gql";\nconst ORDER = graphql(`query Order($id: ID!) { order(id: $id) { ...Parts } }`);',
  ),
  "src/parts/plain.ts": "export const plain = 1;\n",
};

const IMPORTED_QUERY: Files = {
  "src/useOrder.ts": hookFor('import ORDER from "./order.graphql";'),
};

const PARTS = "fragment Parts on Order { id }\n";
const PARTS_WITH_TOTAL = "fragment Parts on Order { id total }\n";
const QUERY = "query Order($id: ID!) { order(id: $id) { id } }\n";

const inGraphqlApp = <Edit extends Change>(change: Edit): Edit => ({
  ...change,
  files: { ...GRAPHQL_APP, ...change.files },
  packs: ["apollo-client", "node"],
});

const GRAPHQL_FILES: readonly Case[] = [
  {
    name: "a fragment that wasn't written yet",
    before: { "src/parts/order.graphql": null },
    after: { "src/parts/order.graphql": PARTS },
  },
  {
    name: "a field added to a fragment",
    before: { "src/parts/order.gql": PARTS },
    after: { "src/parts/order.gql": PARTS_WITH_TOTAL },
  },
  {
    name: "a second definition of a fragment",
    files: { "src/parts/order.graphql": PARTS },
    before: { "src/parts/sales.graphql": null },
    after: { "src/parts/sales.graphql": PARTS_WITH_TOTAL },
  },
  {
    name: "a field added to a fragment that another one spreads",
    files: {
      "src/parts/order.graphql": "fragment Parts on Order { ...Inner }\n",
    },
    before: { "src/parts/inner.graphql": "fragment Inner on Order { id }\n" },
    after: {
      "src/parts/inner.graphql": "fragment Inner on Order { id total }\n",
    },
  },
  {
    name: "a query imported from a file",
    files: IMPORTED_QUERY,
    before: { "src/order.graphql": QUERY },
    after: { "src/order.graphql": QUERY.replace("{ id }", "{ id total }") },
  },
  {
    name: "an imported query file that wasn't written yet",
    files: IMPORTED_QUERY,
    before: { "src/order.graphql": null },
    after: { "src/order.graphql": QUERY },
  },
].map(inGraphqlApp);

afterAll(removeProjects);

describe.each(GRAPHQL_FILES.map((one) => [one.name, one] as const))(
  "%s",
  (_name, change) => {
    it("reads the hook again, and nothing else", async () => {
      const { empty, reused } = await runBothWays(change, []);

      expect(empty.after.text).not.toBe(empty.before.text);
      expect(reused.made.text).toBe(empty.after.text);
      expect(reused.undone.text).toBe(empty.before.text);
      expect(reused.again.text).toBe(empty.after.text);
      expect([reused.made.readAgain, reused.undone.readAgain]).toEqual([1, 1]);
    });
  },
);

describe("a .graphql file with a fragment no query spreads", () => {
  // Any partial run reads a file with a GraphQL operation again, since the
  // client it is stamped with is worked out over the whole run.
  it("reads the hook again, and nothing else", async () => {
    const { empty, reused } = await runBothWays(
      inGraphqlApp({
        files: { "src/parts/order.graphql": PARTS },
        before: {
          "src/parts/stock.graphql": "fragment Stock on Item { id }\n",
        },
        after: {
          "src/parts/stock.graphql": "fragment Stock on Item { id left }\n",
        },
      }),
      [],
    );

    expect(reused.made.text).toBe(empty.after.text);
    expect(reused.made.cache).toBe("partial");
    expect([reused.made.readAgain, reused.undone.readAgain]).toEqual([1, 1]);
  });
});

describe.each(SERVED_BESIDE_ROUTES.map((one) => [one.name, one] as const))(
  "%s",
  (_name, change) => {
    let empty: BothWays["empty"];
    let reused: BothWays["reused"];

    beforeAll(async () => {
      ({ empty, reused } = await runBothWays(change, []));
    });

    it("changes what a run with an empty cache says", () => {
      expect(empty.after.text).not.toBe(empty.before.text);
    });

    it("gives the same summaries over a cache filled before the edit", () => {
      expect(reused.made.text).toBe(empty.after.text);
      expect(reused.undone.text).toBe(empty.before.text);
      expect(reused.again.text).toBe(empty.after.text);
    });
  },
);
