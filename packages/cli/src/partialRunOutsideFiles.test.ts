/**
 * Edits to what a run reads besides the files it walks: a folder it lists,
 * a file that no import leads to, a package.json or a declaration file.
 * Each edit is made and undone over a cache filled before it, and compared
 * with runs that had an empty cache.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readGraphqlMetadata } from "@suss/behavioral-ir";

import {
  type BothWays,
  type Change,
  compilerOptions,
  type Files,
  json,
  projectFor,
  type Run,
  removeProjects,
  runBothWays,
  runIn,
} from "./__fixtures__/partialRuns.js";

interface Case extends Change {
  readonly name: string;
  /** The packages the project uses, when it needs any. */
  readonly linked?: readonly string[];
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

const nestPackage = (name: string, range: string): string =>
  json({
    name,
    dependencies: { "@nestjs/common": range, "class-validator": "^0.14.0" },
  });

const ruled = (
  name: string,
): string => `import { IsString } from "class-validator";
export class ${name} {
  @IsString()
  name!: string;
}
`;

/** A NestJS application with its controller in another package of the workspace. */
const NEST_APP: Files = {
  "package.json": json({ name: "shop", private: true }),
  "tsconfig.json": json({
    compilerOptions: { ...compilerOptions, experimentalDecorators: true },
    include: ["apps", "libs"],
  }),
  "libs/cats/package.json": nestPackage("cats", "^10.0.0"),
  "libs/cats/cat.ts": ruled("CreateCat"),
  "libs/cats/cats.controller.ts": `import { Body, Controller, Post } from "@nestjs/common";
import { CreateCat } from "./cat";
@Controller("cats")
export class CatsController {
  @Post()
  add(@Body() cat: CreateCat) {
    return { id: 1 };
  }
}
`,
  "apps/api/package.json": nestPackage("api", "^10.0.0"),
  "apps/api/src/app.module.ts": `import { Module } from "@nestjs/common";
import { CatsController } from "../../../libs/cats/cats.controller";
@Module({ controllers: [CatsController] })
export class AppModule {}
`,
  "apps/api/src/main.ts": `import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
async function start() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe());
  await app.listen(3000);
}
start();
`,
};

const catalogWith = (range: string): string =>
  `catalog:\n  "@nestjs/common": ${range}\n`;

const BEHIND_AN_APPLICATION_WIDE_PIPE: readonly Case[] = [
  {
    name: "the range in the application's package.json",
    before: { "apps/api/package.json": nestPackage("api", "^10.0.0") },
    after: { "apps/api/package.json": nestPackage("api", "^6.0.0") },
  },
  {
    name: "a package.json nearer to where the application is made",
    before: { "apps/api/src/package.json": null },
    after: { "apps/api/src/package.json": nestPackage("server", "^6.0.0") },
  },
  {
    name: "the range in a pnpm catalog",
    files: { "apps/api/package.json": nestPackage("api", "catalog:") },
    before: { "pnpm-workspace.yaml": catalogWith("^10.0.0") },
    after: { "pnpm-workspace.yaml": catalogWith("^6.0.0") },
  },
  {
    name: "what a class in a declaration file extends",
    files: { "libs/cats/cat.ts": null, "libs/cats/animal.ts": ruled("Animal") },
    before: {
      "libs/cats/cat.d.ts":
        "export declare class CreateCat {\n  name: string;\n}\n",
    },
    after: {
      "libs/cats/cat.d.ts":
        'import { Animal } from "./animal";\nexport declare class CreateCat extends Animal {}\n',
    },
  },
].map((one) => ({
  ...one,
  files: { ...NEST_APP, ...one.files },
  packs: ["nestjs-rest"],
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
    name: "a fragment in a folder with no source file",
    before: { "src/graphql/parts/order.graphql": null },
    after: { "src/graphql/parts/order.graphql": PARTS },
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

/** Alone, the Apollo pack loads the files that import Apollo and what they import. The node pack loads every file. */
const WITH_APOLLO_ALONE = GRAPHQL_FILES.map((one) => ({
  ...one,
  name: `${one.name}, with the Apollo pack alone`,
  packs: ["apollo-client"],
}));

const PACK_CHOICES = [
  { packs: ["apollo-client"] },
  { packs: ["apollo-client", "node"] },
];

const partsInTypeScript = (fragment: string): Files => ({
  "src/parts/order.ts": `import { graphql } from "../gql";
export const parts = graphql(\`${fragment.trim()}\`);
`,
});

const documentsOf = ({ summaries }: Run): string[] =>
  summaries.flatMap((summary) => readGraphqlMetadata(summary)?.document ?? []);

afterAll(removeProjects);

describe.each(
  [...GRAPHQL_FILES, ...WITH_APOLLO_ALONE].map(
    (one) => [one.name, one] as const,
  ),
)("%s", (_name, change) => {
  it("reads the hook again, and nothing else", async () => {
    const { empty, reused } = await runBothWays(change, []);

    expect(empty.after.text).not.toBe(empty.before.text);
    expect(reused.made.text).toBe(empty.after.text);
    expect(reused.undone.text).toBe(empty.before.text);
    expect(reused.again.text).toBe(empty.after.text);
    expect([reused.made.readAgain, reused.undone.readAgain]).toEqual([1, 1]);
  });
});

describe("a fragment in a folder that no import leads to", () => {
  it.each([
    ["a .graphql file", { "src/parts/order.graphql": PARTS_WITH_TOTAL }],
    ["a TypeScript file", partsInTypeScript(PARTS_WITH_TOTAL)],
    [
      "a TypeScript file with a test that has its own copy",
      {
        ...partsInTypeScript(PARTS_WITH_TOTAL),
        "src/parts/order.test.ts":
          partsInTypeScript(PARTS)["src/parts/order.ts"] ?? null,
      },
    ],
    [
      "a .graphql file with a mock that has its own copy",
      {
        "src/parts/order.graphql": PARTS_WITH_TOTAL,
        "src/parts/__mocks__/plain.ts": "export const plain = 2;\n",
        "src/parts/__mocks__/order.graphql": PARTS,
      },
    ],
  ])("is found in %s, whichever packs run", async (_where, written) => {
    const root = projectFor(inGraphqlApp({ before: written, after: {} }), []);
    const documents: string[][] = [];
    for (const { packs } of PACK_CHOICES) {
      const run = await runIn(root, packs.join("-"), packs);
      documents.push(documentsOf(run));
    }

    expect(documents[0]).toEqual([expect.stringContaining("total")]);
    expect(documents[1]).toEqual(documents[0]);
  });

  const PARTS_FILE_BEFORE = [
    { how: "a field is added", before: partsInTypeScript(PARTS) },
    { how: "it is written", before: { "src/parts/order.ts": "export {};\n" } },
    { how: "its file is added", before: { "src/parts/order.ts": null } },
    {
      how: "a second definition of it is taken away",
      before: {
        ...partsInTypeScript(PARTS_WITH_TOTAL),
        "src/sales/order.ts":
          partsInTypeScript(PARTS)["src/parts/order.ts"] ?? null,
      },
    },
  ];

  const IN_HOOKS_FOLDER: Files = {
    "src/useOrder.ts": null,
    "src/hooks/useOrder.ts": GRAPHQL_APP["src/useOrder.ts"]?.replace(
      "./gql",
      "../gql",
    ) as string,
  };
  const READ = [
    { read: "the whole project" },
    { read: "only its folder", files: IN_HOOKS_FOLDER, folder: "src/hooks" },
  ];

  it.each(
    PACK_CHOICES.flatMap(({ packs }) =>
      READ.flatMap((where) =>
        PARTS_FILE_BEFORE.map((one) => ({ ...one, ...where, packs })),
      ),
    ),
  )(
    "is followed in a TypeScript file when $how, reading $read with $packs",
    async ({ how: _how, read: _read, packs, before, ...where }) => {
      const after = {
        ...partsInTypeScript(PARTS_WITH_TOTAL),
        "src/sales/order.ts": null,
      };
      const { empty, reused } = await runBothWays(
        { ...inGraphqlApp({ ...where, before, after }), packs },
        [],
      );

      expect(documentsOf(empty.after)).toEqual([
        expect.stringContaining("total"),
      ]);
      expect(documentsOf(empty.before)).toEqual([
        expect.not.stringContaining("total"),
      ]);
      expect(reused.made.text).toBe(empty.after.text);
      expect(reused.undone.text).toBe(empty.before.text);
      expect(reused.again.text).toBe(empty.after.text);
    },
  );
});

describe("a fragment that a package the app imports defines too", () => {
  const WITH_PARCELS: Files = {
    "packages/parcels/package.json": json({
      name: "@shop/parcels",
      types: "src/index.ts",
    }),
    "packages/parcels/src/index.ts":
      "export const label = (id: string): string => id;\n",
    "packages/parcels/src/parts.graphql": PARTS,
    "src/label.ts": 'export { label } from "@shop/parcels";\n',
    "src/useOrder.ts": hookFor(
      'import { graphql } from "./gql";\nimport { label } from "./label";\nconst ORDER = graphql(`query Order($id: ID!) { order(id: $id) { ...Parts } }`);\nlabel("order");',
    ),
  };
  const ONLY_TYPE = json({ type: "module" });

  it.each([
    {
      how: "the app writes its own in a .graphql file",
      before: { "src/parts/order.graphql": null },
      after: { "src/parts/order.graphql": PARTS_WITH_TOTAL },
      fragments: [["id"], ["id total"]],
    },
    {
      how: "the app writes its own in a TypeScript file",
      before: { "src/parts/order.ts": null },
      after: partsInTypeScript(PARTS_WITH_TOTAL),
      fragments: [["id"], ["id total"]],
    },
    {
      how: "a package.json puts the app's own in another package",
      files: partsInTypeScript(PARTS_WITH_TOTAL),
      before: { "src/parts/package.json": null },
      after: { "src/parts/package.json": ONLY_TYPE },
      fragments: [["id total"], []],
    },
  ])("is taken again when $how", async ({ fragments, files, ...edit }) => {
    const { empty, reused } = await runBothWays(
      inGraphqlApp({ ...edit, files: { ...WITH_PARCELS, ...files } }),
      [],
    );
    const fragmentsIn = (run: Run): string[] =>
      documentsOf(run).flatMap((document) =>
        [...document.matchAll(/fragment Parts on Order \{([^}]*)\}/g)].map(
          ([, selection = ""]) => selection.replace(/\s+/g, " ").trim(),
        ),
      );

    expect([fragmentsIn(empty.before), fragmentsIn(empty.after)]).toEqual(
      fragments,
    );
    expect(reused.made.text).toBe(empty.after.text);
    expect(reused.undone.text).toBe(empty.before.text);
    expect(reused.again.text).toBe(empty.after.text);
  });
});

describe("a project whose packs read no GraphQL", () => {
  it("takes the whole run from the cache when a .graphql file is added", async () => {
    const { reused } = await runBothWays(
      {
        ...inGraphqlApp({
          before: { "src/parts/order.graphql": null },
          after: { "src/parts/order.graphql": PARTS },
        }),
        packs: ["fetch", "node"],
      },
      [],
    );

    expect(reused.made.cache).toBe("hit");
  });
});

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

const routerAt = (at: string): string => `import { Router } from "express";
const router = Router();
router.get("${at}", (req, res) => {
  res.status(200).json({ at: "${at}" });
});
export default router;
`;

/** An app that loads every file in a folder, and in the folders below it when it goes into those. */
const appLoading = (goesInto: string): Files => ({
  "src/app.ts": `import fs from "node:fs";
import path from "node:path";
import express from "express";
const app = express();
async function load(folder: string, prefix: string) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const at = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      ${goesInto}
      continue;
    }
    app.use(prefix, (await import(at)).default);
  }
}
await load(path.join(import.meta.dirname, "routes"), "/api");
app.listen(3000);
`,
  "src/orders.ts": null,
  "src/routes/orders.ts": routerAt("/orders"),
});

const LOADS_EACH_FOLDER = appLoading(
  "await load(at, `${prefix}/${entry.name}`);",
);
const ONLY_THE_APP = json({ compilerOptions, include: ["src/app.ts"] });

const IN_A_FOLDER_THE_APP_LOADS: readonly Case[] = [
  {
    name: "a file in a folder whose files the app loads",
    files: appLoading(""),
    before: { "src/routes/stock.ts": null },
    after: { "src/routes/stock.ts": routerAt("/stock") },
  },
  {
    name: "such a file that the tsconfig doesn't include",
    files: { ...appLoading(""), "tsconfig.json": ONLY_THE_APP },
    before: { "src/routes/stock.ts": null },
    after: { "src/routes/stock.ts": routerAt("/stock") },
  },
  {
    name: "a file in a new folder below it",
    files: { ...LOADS_EACH_FOLDER, "tsconfig.json": ONLY_THE_APP },
    before: { "src/routes/admin/stock.ts": null },
    after: { "src/routes/admin/stock.ts": routerAt("/stock") },
  },
  {
    name: "a file that moves to a folder the app passes over",
    files: { ...appLoading(""), "tsconfig.json": ONLY_THE_APP },
    before: {
      "src/routes/orders.ts": routerAt("/orders"),
      "src/routes/old/orders.ts": null,
    },
    after: {
      "src/routes/orders.ts": null,
      "src/routes/old/orders.ts": routerAt("/orders"),
    },
  },
].map((one) => ({ ...one, linked: ["express"] }));

describe.each(
  [
    ...SERVED_BESIDE_ROUTES,
    ...BEHIND_AN_APPLICATION_WIDE_PIPE,
    ...IN_A_FOLDER_THE_APP_LOADS,
  ].map((one) => [one.name, one] as const),
)("%s", (_name, change) => {
  let empty: BothWays["empty"];
  let reused: BothWays["reused"];

  beforeAll(async () => {
    ({ empty, reused } = await runBothWays(change, change.linked ?? []));
  });

  it("changes what a run with an empty cache says", () => {
    expect(empty.after.text).not.toBe(empty.before.text);
  });

  it("gives the same summaries over a cache filled before the edit", () => {
    expect(reused.made.text).toBe(empty.after.text);
    expect(reused.undone.text).toBe(empty.before.text);
    expect(reused.again.text).toBe(empty.after.text);
  });
});

describe("files that a loop loads and the tsconfig leaves out", () => {
  const leavesOut = (files: string, them: string): string =>
    `typescript  tsconfig.json leaves out ${files}. To read ${them} too, make that tsconfig include ${them}, or pass \`suss extract\` another one with -p.`;
  const ONE = leavesOut(
    "1 file of src/routes that src/app.ts loads, src/routes/orders.ts",
    "it",
  );
  const TWO = leavesOut(
    "2 files of src/routes that src/app.ts loads, such as src/routes/admin/stock.ts",
    "them",
  );
  const files = { ...LOADS_EACH_FOLDER, "tsconfig.json": ONLY_THE_APP };

  it("are listed by every run, and an edit in one changes no summary", async () => {
    const { empty, reused } = await runBothWays(
      {
        files,
        before: { "src/routes/orders.ts": routerAt("/orders") },
        after: { "src/routes/orders.ts": routerAt("/purchases") },
      },
      ["express"],
    );

    for (const run of [...Object.values(empty), ...Object.values(reused)]) {
      expect(run.leftOut).toEqual([ONE]);
      expect(run.text).toBe(empty.before.text);
    }
  });

  it("are counted again after one is added or removed", async () => {
    const { empty, reused } = await runBothWays(
      {
        files,
        before: { "src/routes/admin/stock.ts": null },
        after: { "src/routes/admin/stock.ts": routerAt("/stock") },
      },
      ["express"],
    );

    expect([empty.before.leftOut, empty.after.leftOut]).toEqual([[ONE], [TWO]]);
    expect(reused.made.leftOut).toEqual([TWO]);
    expect(reused.undone.leftOut).toEqual([ONE]);
    expect(reused.again.leftOut).toEqual([TWO]);
  });
});
