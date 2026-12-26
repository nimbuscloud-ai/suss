/**
 * Installs between two runs. Each one is made and undone over a cache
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

const APP: Files = {
  "src/app.ts": `import express from "express";
import { price } from "pricing";
const app = express();
app.get("/price", (req, res) => {
  const found = price(req.query.id as string);
  res.status(found.status).json(found);
});
app.listen(3000);
`,
};

const NO_FOUND: Files = {
  "node_modules/found/package.json": null,
  "node_modules/found/index.d.ts": null,
};

function pricing(
  version: string,
  status: number,
  field: string,
): Record<string, string> {
  return {
    "node_modules/pricing/package.json": json({
      name: "pricing",
      version,
      main: "index.js",
      types: "index.d.ts",
    }),
    "node_modules/pricing/index.d.ts": `export declare function price(id: string): { status: ${status}; ${field}: number };\n`,
    "node_modules/pricing/index.js": "exports.price = () => ({});\n",
  };
}

const absent = (files: Files): Files =>
  Object.fromEntries(Object.keys(files).map((name) => [name, null]));

const PRICING = pricing("1.0.0", 200, "amount");

/** The declarations of a package that has none itself. */
const TYPES: Files = {
  "node_modules/@types/pricing/package.json": json({
    name: "@types/pricing",
    version: "1.0.0",
    types: "index.d.ts",
  }),
  "node_modules/@types/pricing/index.d.ts": PRICING[
    "node_modules/pricing/index.d.ts"
  ] as string,
};

const INSTALLS: readonly Case[] = [
  {
    name: "another version of a package",
    files: APP,
    before: PRICING,
    after: pricing("1.0.1", 404, "total"),
  },
  {
    name: "a package nobody had installed",
    files: APP,
    before: absent(PRICING),
    after: PRICING,
  },
  {
    name: "the types of a package that has none itself",
    files: {
      ...APP,
      "node_modules/pricing/package.json": json({
        name: "pricing",
        version: "1.0.0",
        main: "index.js",
      }),
      "node_modules/pricing/index.js": "exports.price = () => ({});\n",
    },
    before: absent(TYPES),
    after: TYPES,
  },
  {
    name: "another version of a package that only a package imports",
    files: {
      ...APP,
      ...PRICING,
      "node_modules/pricing/index.d.ts":
        'import type { Found } from "found";\nexport declare function price(id: string): Found;\n',
    },
    before: {
      "node_modules/found/package.json": json({
        name: "found",
        version: "1.0.0",
        types: "index.d.ts",
      }),
      "node_modules/found/index.d.ts":
        "export interface Found { status: 200; amount: number }\n",
    },
    after: {
      "node_modules/found/package.json": json({
        name: "found",
        version: "1.0.1",
        types: "index.d.ts",
      }),
      "node_modules/found/index.d.ts":
        "export interface Found { status: 404; total: number }\n",
    },
  },
  {
    name: "a package's own copy of a package it imports",
    files: {
      ...APP,
      ...PRICING,
      "node_modules/pricing/index.d.ts":
        'import type { Found } from "found";\nexport declare function price(id: string): Found;\n',
      "node_modules/found/package.json": json({
        name: "found",
        version: "1.0.0",
        types: "index.d.ts",
      }),
      "node_modules/found/index.d.ts":
        "export interface Found { status: 200; amount: number }\n",
    },
    before: {
      "node_modules/pricing/node_modules/found/package.json": null,
      "node_modules/pricing/node_modules/found/index.d.ts": null,
    },
    after: {
      "node_modules/pricing/node_modules/found/package.json": json({
        name: "found",
        version: "2.0.0",
        types: "index.d.ts",
      }),
      "node_modules/pricing/node_modules/found/index.d.ts":
        "export interface Found { status: 404; total: number }\n",
    },
  },
  {
    name: "global types that no file imports",
    files: {
      "tsconfig.json": json({
        compilerOptions: { ...compilerOptions, types: undefined },
        include: ["src"],
      }),
      "src/app.ts": (APP["src/app.ts"] as string).replace(
        'import { price } from "pricing";\n',
        "",
      ),
    },
    before: absent(TYPES),
    after: {
      ...TYPES,
      "node_modules/@types/pricing/index.d.ts":
        "declare function price(id: string): { status: 404; total: number };\n",
    },
  },
];

afterAll(removeProjects);

describe.each(INSTALLS)("$name", (change) => {
  let runs: BothWays;

  beforeAll(async () => {
    runs = await runBothWays({ ...change, startsOver: "packages-changed" });
  }, 60_000);

  it("changes what a run with an empty cache writes", () => {
    expect(runs.empty.after.text).not.toBe(runs.empty.before.text);
  });

  it.each([
    ["installed", "made", "after"],
    ["taken away", "undone", "before"],
  ] as const)("is noticed when it's %s", (_name, direction, side) => {
    expect(runs.reused[direction].text).toBe(runs.empty[side].text);
  });
});

describe("a package that no file of the program imports", () => {
  it("leaves the stored run as it is", async () => {
    const { reused } = await runBothWays({
      files: { ...APP, ...PRICING },
      before: NO_FOUND,
      after: {
        "node_modules/found/package.json": json({
          name: "found",
          version: "1.0.0",
        }),
        "node_modules/found/index.d.ts": "export {};\n",
      },
    });
    expect([reused.made.cache, reused.undone.cache]).toEqual(["hit", "hit"]);
  }, 60_000);
});
