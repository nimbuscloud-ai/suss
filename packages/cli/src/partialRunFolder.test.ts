/**
 * Edits to a JavaScript project with no tsconfig. Each one is made and
 * undone over a cache filled before it, and compared with runs that had an
 * empty cache.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";

import {
  type Change,
  compilerOptions,
  type Files,
  json,
  projectFor,
  removeProjects,
  runBothWays,
  runIn,
  writeInto,
} from "./__fixtures__/partialRuns.js";
import { cachePlaceOf, extract } from "./extract.js";
import { readSummaries } from "./summaryFile.js";

import type { CacheDiagnostic } from "@suss/extractor";

const SHOP: Files = {
  "tsconfig.json": null,
  "src/app.ts": null,
  "src/orders.ts": null,
  "src/app.js": `const express = require("express");
const { orders } = require("./routes");
const app = express();
app.use(orders);
app.listen(3000);
`,
  "src/routes/index.js":
    'module.exports = { orders: require("./orders").orders };\n',
  "src/routes/orders.js": `const express = require("express");
const { book } = require("../shop");
const { price } = require("pricing");
const orders = express.Router();
orders.get("/orders/:id", (req, res) => {
  res.status(200).json(book(req.params.id));
});
orders.get("/prices/:id", (req, res) => {
  const found = price(req.params.id);
  res.status(found.status).json(found);
});
module.exports = { orders };
`,
  "src/shop.js": "module.exports = { book: (id) => ({ id }) };\n",
  "node_modules/pricing/package.json": json({
    name: "pricing",
    version: "1.0.0",
    main: "index.js",
  }),
  "node_modules/pricing/index.js": "exports.price = () => ({});\n",
};

const types = (version: string, status: number): Files => ({
  "node_modules/@types/pricing/package.json": json({
    name: "@types/pricing",
    version,
    types: "index.d.ts",
  }),
  "node_modules/@types/pricing/index.d.ts": `export declare function price(id: string): { status: ${status}; amount: number };\n`,
});

const NO_TYPES: Files = {
  "node_modules/@types/pricing/package.json": null,
  "node_modules/@types/pricing/index.d.ts": null,
};

interface Edit extends Change {
  readonly name: string;
  /** What the run after the edit did with the cache, and how many files it read again. */
  readonly made: readonly [cache: string, readAgain: number];
}

const EDITS: readonly Edit[] = [
  {
    name: "a route's handler",
    made: ["partial", 2],
    before: { "src/routes/orders.js": SHOP["src/routes/orders.js"] ?? null },
    after: {
      "src/routes/orders.js": (SHOP["src/routes/orders.js"] ?? "").replace(
        "res.status(200)",
        "res.status(201)",
      ),
    },
  },
  {
    name: "a function a route calls",
    made: ["partial", 2],
    before: { "src/shop.js": SHOP["src/shop.js"] ?? null },
    after: {
      "src/shop.js": `module.exports = {
  book: (id) => {
    if (id === "") {
      throw new RangeError("no id");
    }
    return { id };
  },
};
`,
    },
  },
  {
    name: "a new file of routes",
    made: ["partial", 1],
    before: { "src/routes/bikes.js": null },
    after: {
      "src/routes/bikes.js": `const express = require("express");
const app = express();
app.get("/bikes", (req, res) => {
  res.status(200).json([]);
});
`,
    },
  },
  {
    name: "a renamed helper file",
    made: ["partial", 3],
    before: {
      "src/shop.js": SHOP["src/shop.js"] ?? null,
      "src/store.js": null,
      "src/routes/orders.js": SHOP["src/routes/orders.js"] ?? null,
    },
    after: {
      "src/shop.js": null,
      "src/store.js": `module.exports = {
  book: (id) => {
    if (id === "") {
      throw new RangeError("no id");
    }
    return { id };
  },
};
`,
      "src/routes/orders.js": (SHOP["src/routes/orders.js"] ?? "").replace(
        'require("../shop")',
        'require("../store")',
      ),
    },
  },
  {
    name: "a file an earlier require looked for and did not find",
    made: ["partial", 3],
    files: {
      ...SHOP,
      "src/routes/orders.js": `const express = require("express");
const { book } = require("../shop");
const { check } = require("./extra");
const orders = express.Router();
orders.get("/orders/:id", (req, res) => {
  check(req.params.id);
  res.status(200).json(book(req.params.id));
});
module.exports = { orders };
`,
    },
    before: { "src/routes/extra.js": null },
    after: {
      "src/routes/extra.js": `module.exports = {
  check: (id) => {
    if (id === "") {
      throw new RangeError("no id");
    }
  },
};
`,
    },
  },
  {
    name: "a package installed after the first run",
    made: ["miss", 0],
    startsOver: "packages-changed",
    before: NO_TYPES,
    after: types("1.0.0", 200),
  },
  {
    // An installed package counts for every file, so nothing is reused.
    name: "another version of the types a package gets",
    made: ["miss", 0],
    startsOver: "packages-changed",
    before: types("1.0.0", 200),
    after: types("1.0.1", 404),
  },
  {
    name: "a tsconfig.json added after the first run",
    made: ["miss", 0],
    startsOver: "key-changed",
    files: {
      ...SHOP,
      "src/app.js": `const express = require("express");
const { orders } = require("./routes");
const app = express();
app.use("/v1", orders);
app.listen(3000);
`,
    },
    before: { "tsconfig.json": null },
    after: {
      "tsconfig.json": json({
        compilerOptions: { ...compilerOptions, allowJs: true },
        include: ["src/routes"],
      }),
    },
  },
];

afterAll(removeProjects);

it.each(EDITS.map((edit) => [edit.name, edit] as const))(
  "gives the same summaries as an empty cache after an edit to %s",
  async (_name, { made, ...edit }) => {
    const { empty, reused } = await runBothWays({
      ...edit,
      files: edit.files ?? SHOP,
    });

    expect(empty.after.text).not.toBe(empty.before.text);
    expect(reused.made.text).toBe(empty.after.text);
    expect(reused.undone.text).toBe(empty.before.text);
    expect(reused.again.text).toBe(empty.after.text);
    expect([reused.made.cache, reused.made.readAgain]).toEqual(made);
  },
);

it("hits the cache without parsing any source file when nothing changed", async () => {
  const root = projectFor({ files: SHOP, before: {}, after: {} });
  const first = await runIn(root, "unchanged");
  const second = await runIn(root, "unchanged");

  expect(first.cache).toBe("miss");
  expect(second.cache).toBe("hit");
  expect(second.text).toBe(first.text);

  // Check directly on the adapter that a cache hit parses no source files.
  const expressMod = await import("@suss/packs/express");
  const shop = path.join(root, "shop");
  const cacheDir = path.join(root, "adapter-cache");
  const diagnostics: CacheDiagnostic[] = [];

  const cold = createTypeScriptAdapter({
    directory: shop,
    frameworks: [expressMod.default()],
    cacheDir,
    onCacheDiagnostic: (one) => diagnostics.push(one),
  });
  const firstSummaries = await cold.extractAll();
  expect(diagnostics.at(-1)?.kind).toBe("miss");
  expect(cold.tsProject.getSourceFiles().length).toBeGreaterThan(0);

  const warm = createTypeScriptAdapter({
    directory: shop,
    frameworks: [expressMod.default()],
    cacheDir,
    onCacheDiagnostic: (one) => diagnostics.push(one),
  });
  const secondSummaries = await warm.extractAll();
  expect(diagnostics.at(-1)?.kind).toBe("hit");
  expect(warm.tsProject.getSourceFiles()).toEqual([]);
  expect(secondSummaries).toEqual(firstSummaries);
});

it("keeps separate entries for two folders of one repository read one after the other", async () => {
  const root = projectFor({
    files: {
      "tsconfig.json": null,
      "src/app.ts": null,
      "src/orders.ts": null,
      "packages/orders/app.js": `const express = require("express");
const app = express();
app.get("/orders", (_req, res) => {
  res.status(200).json([]);
});
`,
      "packages/bikes/app.js": `const express = require("express");
const app = express();
app.get("/bikes", (_req, res) => {
  res.status(201).json([]);
});
`,
    },
    before: {},
    after: {},
  });

  const ordersEmpty = await runIn(root, "empty-orders", ["express"], {
    folder: "packages/orders",
  });
  const bikesEmpty = await runIn(root, "empty-bikes", ["express"], {
    folder: "packages/bikes",
  });

  const ordersFirst = await runIn(root, "shared", ["express"], {
    folder: "packages/orders",
  });
  const bikesFirst = await runIn(root, "shared", ["express"], {
    folder: "packages/bikes",
  });
  const ordersSecond = await runIn(root, "shared", ["express"], {
    folder: "packages/orders",
  });
  const bikesSecond = await runIn(root, "shared", ["express"], {
    folder: "packages/bikes",
  });

  expect(ordersFirst.cache).toBe("miss");
  expect(bikesFirst.cache).toBe("miss");
  expect(ordersSecond.cache).toBe("hit");
  expect(bikesSecond.cache).toBe("hit");
  expect(ordersFirst.text).toBe(ordersEmpty.text);
  expect(bikesFirst.text).toBe(bikesEmpty.text);
  expect(ordersSecond.text).toBe(ordersEmpty.text);
  expect(bikesSecond.text).toBe(bikesEmpty.text);
});

it("reads @types from the folder passed to --dir rather than process.cwd()", async () => {
  const root = projectFor({
    files: { ...SHOP, ...types("1.0.0", 201) },
    before: {},
    after: {},
  });
  const shop = path.join(root, "shop");
  const otherCwd = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-other-cwd-")),
  );
  writeInto(otherCwd, types("1.0.0", 418));

  const output = path.join(root, "from-other-cwd.json");
  const before = process.cwd();
  process.chdir(otherCwd);
  try {
    await extract({
      dir: shop,
      frameworks: ["express"],
      output,
      noCache: true,
    });
  } finally {
    process.chdir(before);
    fs.rmSync(otherCwd, { recursive: true, force: true });
  }

  const summaries = readSummaries(output);
  const priceRoute = summaries.find(
    (one) =>
      one.identity.boundaryBinding?.semantics.name === "rest" &&
      one.identity.boundaryBinding.semantics.path === "/prices/:id",
  );
  const statuses = priceRoute?.transitions.flatMap((t) =>
    t.output.type === "response" && t.output.statusCode?.type === "literal"
      ? [t.output.statusCode.value]
      : [],
  );
  expect(statuses).toEqual([201]);
});

it("keeps no cache folder when an explicit tsconfig path does not exist", () => {
  expect(
    cachePlaceOf("typescript", {
      tsconfig: path.join(os.tmpdir(), "suss-no-such-tsconfig-999999.json"),
    }),
  ).toEqual({ kind: "own" });
});
