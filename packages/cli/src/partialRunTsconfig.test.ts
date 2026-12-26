/**
 * Edits to a config file that the project's own tsconfig extends. Each one is
 * made and undone over a cache filled before it, and compared with runs that
 * had an empty cache.
 *
 * The options that the whole chain comes to are part of what the cache finds
 * an entry by, so nothing records the files in the chain.
 */

import { afterAll, describe, expect, it } from "vitest";

import {
  type Change,
  compilerOptions,
  json,
  projectFor,
  removeProjects,
  runBothWays,
  runIn,
} from "./__fixtures__/partialRuns.js";

interface Case extends Change {
  readonly name: string;
}

const ORDERS = `import { Router } from "express";
import { find } from "@parcels";
export const orders = Router();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json(find(req.params.id));
});
`;

const FIND_OR_THROW = `export function find(id) {
  if (id === "") {
    throw new RangeError("no id");
  }
  return { id };
}
`;

const FIND_ALWAYS = `export function find(id) {
  return { id };
}
`;

/** `@parcels` leads to one of two files, and only one of them can throw. */
const PARCELS = {
  "src/orders.ts": ORDERS,
  "src/strict.js": FIND_OR_THROW,
  "src/lenient.js": FIND_ALWAYS,
};

const parcelsAt = (file: string): string =>
  json({
    compilerOptions: {
      ...compilerOptions,
      allowJs: true,
      paths: { "@parcels": [file] },
    },
  });

const extending = (from: string | readonly string[]): string =>
  json({ extends: from, include: ["src"] });

/** The body is `string | null` with `strict`, and `string` without it. */
const NOTE = {
  "src/note.ts": "export interface Note {\n  text: string | null;\n}\n",
  "src/orders.ts": `import { Router } from "express";
import type { Note } from "./note";
export const orders = Router();
orders.post("/orders", (req, res) => {
  const note: Note = req.body;
  res.status(200).json(note);
});
`,
};

const CASES: readonly Case[] = [
  {
    name: "strict, in the config it extends",
    files: { ...NOTE, "tsconfig.json": extending("./tsconfig.base.json") },
    before: { "tsconfig.base.json": json({ compilerOptions }) },
    after: {
      "tsconfig.base.json": json({
        compilerOptions: { ...compilerOptions, strict: false },
      }),
    },
  },
  {
    name: "a path in the last of a list",
    files: {
      ...PARCELS,
      "tsconfig.json": extending([
        "./tsconfig.strict.json",
        "./tsconfig.paths",
      ]),
      "tsconfig.strict.json": parcelsAt("./src/missing.js"),
    },
    before: { "tsconfig.paths.json": parcelsAt("./src/strict.js") },
    after: { "tsconfig.paths.json": parcelsAt("./src/lenient.js") },
  },
  {
    name: "a path three configs up, in a folder above the project",
    files: {
      ...PARCELS,
      "tsconfig.json": extending("./tsconfig.app.json"),
      "tsconfig.app.json": json({ extends: "../config/tsconfig.web.json" }),
      "../config/tsconfig.web.json": json({ extends: "../tsconfig.base.json" }),
    },
    before: { "../tsconfig.base.json": parcelsAt("./shop/src/strict.js") },
    after: { "../tsconfig.base.json": parcelsAt("./shop/src/lenient.js") },
  },
  {
    name: "a base config that is added",
    files: { ...PARCELS, "tsconfig.json": extending("./tsconfig.base.json") },
    before: { "tsconfig.base.json": null },
    after: { "tsconfig.base.json": parcelsAt("./src/strict.js") },
  },
  {
    name: "a config package that is installed",
    files: {
      ...PARCELS,
      "tsconfig.json": extending("@tsconfig/shop"),
      "node_modules/@tsconfig/shop/package.json": json({
        name: "@tsconfig/shop",
        version: "1.0.0",
      }),
    },
    before: { "node_modules/@tsconfig/shop/tsconfig.json": null },
    after: {
      "node_modules/@tsconfig/shop/tsconfig.json": parcelsAt(
        "../../../src/strict.js",
      ),
    },
  },
  {
    name: "strict, in a config package installed again under the same version",
    files: {
      ...NOTE,
      "tsconfig.json": extending("@tsconfig/shop/tsconfig.json"),
      "node_modules/@tsconfig/shop/package.json": json({
        name: "@tsconfig/shop",
        version: "1.0.0",
      }),
    },
    before: {
      "node_modules/@tsconfig/shop/tsconfig.json": json({ compilerOptions }),
    },
    after: {
      "node_modules/@tsconfig/shop/tsconfig.json": json({
        compilerOptions: { ...compilerOptions, strict: false },
      }),
    },
  },
  {
    name: "a path in the config a jsconfig.json extends",
    files: {
      ...PARCELS,
      "tsconfig.json": null,
      "jsconfig.json": extending("./jsconfig.base.json"),
    },
    before: { "jsconfig.base.json": parcelsAt("./src/strict.js") },
    after: { "jsconfig.base.json": parcelsAt("./src/lenient.js") },
  },
];

afterAll(removeProjects);

describe.each(CASES.map((one) => [one.name, one] as const))(
  "%s",
  (_name, change) => {
    it("gives the same summaries as an empty cache, made and undone", async () => {
      const { empty, reused } = await runBothWays({
        ...change,
        startsOver: "key-changed",
      });

      expect(empty.after.text).not.toBe(empty.before.text);
      expect(reused.made.text).toBe(empty.after.text);
      expect(reused.undone.text).toBe(empty.before.text);
      expect(reused.again.text).toBe(empty.after.text);
    });
  },
);

// No summary here depends on `jsx`, so this looks at whether the run reads
// the files again.
it("doesn't reuse an entry once `jsx` changes in the config it extends", async () => {
  const jsx = (setting: string): string =>
    json({ compilerOptions: { ...compilerOptions, jsx: setting } });
  const { reused } = await runBothWays({
    files: { "tsconfig.json": extending("./tsconfig.base.json") },
    before: { "tsconfig.base.json": jsx("react") },
    after: { "tsconfig.base.json": jsx("react-jsx") },
    startsOver: "key-changed",
  });

  expect(reused.made.cache).toBe("miss");
});

it("reuses the cache while the options stay the same", async () => {
  const root = projectFor({
    files: { "tsconfig.json": extending("../tsconfig.base.json") },
    before: { "../tsconfig.base.json": json({ compilerOptions }) },
    after: {},
  });

  await runIn(root, "cache");

  expect((await runIn(root, "cache")).cache).toBe("hit");
});
