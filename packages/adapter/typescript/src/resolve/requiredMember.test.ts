// Calls that go through a `require` in a TypeScript file, where the type
// checker gives the module the type `any` and only the facts follow it.

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { PatternPack } from "@suss/extractor";

const entryPack: PatternPack = {
  name: "test-entry",
  protocol: "in-process",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["run"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

/** The files `run` reaches, then the calls on the way that were not followed. */
async function reachedFrom(files: Record<string, string>): Promise<string[]> {
  const project = createTestProject();
  for (const [path, contents] of Object.entries(files)) {
    project.createSourceFile(path, contents);
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [entryPack],
  }).extractAll();
  return [
    ...summaries
      .filter((one) => one.identity.name !== "run")
      .map((one) => one.location.file),
    ...summaries
      .flatMap((one) => one.gaps)
      .filter((one) => one.type === "unfollowedCall")
      .map(() => "gap"),
  ];
}

const running = (call: string, above = ""): string =>
  `${above}\nexport function run() { return ${call}; }`;

/** Each way a module can export its `load`. */
const MODULES: [string, string][] = [
  ["export function", "export function load() { return 1; }"],
  [
    "an object literal",
    "function loadIt() { return 1; }\nmodule.exports = { load: loadIt };",
  ],
  ["a method", "module.exports = { load() { return 1; } };"],
  ["exports.load", "exports.load = function () { return 1; };"],
  ["module.exports.load", "module.exports.load = () => 1;"],
  ["export =", "function loadIt() { return 1; }\nexport = { load: loadIt };"],
];

const CALLS: [string, string][] = [
  ["m.load()", running("m.load()", `const m = require("./fast");`)],
  ["a direct member call", running(`require("./fast").load()`)],
  ["a member", running("load()", `const load = require("./fast").load;`)],
  [
    "a member taken apart",
    running("load()", `const { load } = require("./fast");`),
  ],
  [
    "a renamed member",
    running("start()", `const { load: start } = require("./fast");`),
  ],
  [
    "a member of a name",
    running("load()", `const m = require("./fast");\nconst load = m.load;`),
  ],
  [
    "a require inside the function",
    `export function run() { const m = require("./fast"); return m.load(); }`,
  ],
  ["import =", running("m.load()", `import m = require("./fast");`)],
];

describe("a call through a require in a TypeScript file", () => {
  for (const [exported, module] of MODULES) {
    it.each(CALLS)(`follows %s to ${exported}`, async (_name, entry) => {
      expect(
        await reachedFrom({ "/fast.ts": module, "/entry.ts": entry }),
      ).toEqual(["/fast.ts"]);
    });
  }

  it.each([
    ["module.exports", "module.exports = function () { return 1; };"],
    ["both", "exports = module.exports = function () { return 1; };"],
    ["export =", "function load() { return 1; }\nexport = load;"],
  ])("follows a module that is one function, by %s", async (_name, module) => {
    expect(
      await reachedFrom({
        "/fast.ts": module,
        "/entry.ts": running("load()", `const load = require("./fast");`),
      }),
    ).toEqual(["/fast.ts"]);
  });

  it("follows a file that hands on what it requires", async () => {
    expect(
      await reachedFrom({
        "/fast.ts": "export function load() { return 1; }",
        "/index.ts": `const { load } = require("./fast");\nmodule.exports = { load, api: { load } };`,
        "/entry.ts": running("m.api.load()", `const m = require("./index");`),
      }),
    ).toEqual(["/fast.ts"]);
  });
});

const NEW = "const newLoad = () => 1;";
const OLD = `const oldLoad = require("./old").load;`;
const BOTH = `${NEW}\n${OLD}`;
const MAIN = "const main = () => 3;";

/** A module with several assignments to its exports, and where its `load` goes. */
const REPLACED: [string, string, string][] = [
  [
    "an exports member before the object is replaced",
    `${BOTH}\nexports.load = oldLoad;\nmodule.exports = { load: newLoad };`,
    "/fast",
  ],
  [
    "an exports member after the object is replaced",
    `${BOTH}\nmodule.exports = { load: newLoad };\nexports.load = oldLoad;`,
    "/fast",
  ],
  [
    "a module.exports member before the object is replaced",
    `${BOTH}\nmodule.exports.load = oldLoad;\nmodule.exports = { load: newLoad };`,
    "/fast",
  ],
  [
    "a function written in place before the object is replaced",
    `${MAIN}\nexports.load = () => 2;\nmodule.exports = main;`,
    "gap",
  ],
  [
    "an exports member that is lost",
    `${NEW}\n${MAIN}\nexports.load = newLoad;\nmodule.exports = main;`,
    "gap",
  ],
  [
    "a member added to the new object",
    `${NEW}\n${MAIN}\nmodule.exports = main;\nmodule.exports.load = newLoad;`,
    "/fast",
  ],
  [
    "an exports member after both are replaced",
    `${NEW}\n${MAIN}\nexports = module.exports = main;\nexports.load = newLoad;`,
    "/fast",
  ],
  [
    "a module.exports member after both are replaced",
    `${NEW}\n${MAIN}\nmodule.exports = exports = main;\nmodule.exports.load = newLoad;`,
    "/fast",
  ],
  [
    "an exports member before both are replaced",
    `${NEW}\n${MAIN}\nexports.load = newLoad;\nexports = module.exports = main;`,
    "gap",
  ],
  [
    "an exports member after exports alone is replaced",
    `${NEW}\nexports = {};\nexports.load = newLoad;`,
    "gap",
  ],
  [
    "a placeholder",
    "exports.load = void 0;\nfunction load() { return 1; }\nexports.load = load;",
    "/fast",
  ],
  [
    "a placeholder for several names",
    "exports.other = exports.load = void 0;\nfunction load() { return 1; }\nexports.load = load;\nexports.other = 1;",
    "/fast",
  ],
  [
    "a member replaced under a condition",
    `${BOTH}\nmodule.exports = { load: newLoad };\nif (globalThis.x) { module.exports.load = oldLoad; }`,
    "gap",
  ],
  [
    "another member replaced under a condition",
    `${BOTH}\nmodule.exports = { other: oldLoad, load: newLoad };\nif (globalThis.x) { module.exports.other = newLoad; }`,
    "/fast",
  ],
  [
    "a method, and another member replaced under a condition",
    `${BOTH}\nmodule.exports = { other: oldLoad, load() { return 1; } };\nif (globalThis.x) { module.exports.other = newLoad; }`,
    "/fast",
  ],
  [
    "a member written again at the top level",
    `${BOTH}\nmodule.exports = { load: oldLoad };\nmodule.exports.load = newLoad;`,
    "/fast",
  ],
];

describe("a module that assigns its exports more than once", () => {
  for (const ext of ["ts", "js"]) {
    it.each(REPLACED)(
      `has %s, read from .${ext}`,
      async (_name, module, to) => {
        // The shared project remembers what `./fast` resolved to, so each
        // language has a directory of its own.
        const expected = to === "gap" ? to : `/${ext}${to}.${ext}`;
        for (const [call, above] of [
          ["load()", `const { load } = require("./fast");`],
          ["m.load()", `const m = require("./fast");`],
        ] as const) {
          expect(
            await reachedFrom({
              [`/${ext}/old.${ext}`]: "export function load() { return 2; }",
              [`/${ext}/fast.${ext}`]: module,
              [`/${ext}/entry.${ext}`]: running(call, above),
            }),
            call,
          ).toEqual([expected]);
        }
      },
    );
  }
});

describe("a call through a require that can't be followed", () => {
  it.each([
    ["the module doesn't export it", "export const other = 1;"],
    ["the export is computed", "module.exports = globalThis.make();"],
    [
      "two writes export it",
      "exports.load = () => 1;\nif (globalThis.slow) { exports.load = () => 2; }",
    ],
    [
      "module is a variable here",
      "const module = { exports: {} };\nmodule.exports = { load() { return 1; } };\nexport {};",
    ],
  ])("leaves a gap when %s", async (_name, module) => {
    expect(
      await reachedFrom({
        "/fast.ts": module,
        "/entry.ts": running("m.load()", `const m = require("./fast");`),
      }),
    ).toEqual(["gap"]);
  });

  it.each([
    ["a package", `const m = require("fast");`],
    ["a computed path", "const m = require(globalThis.path);"],
    [
      "the project's own require",
      `function require(name: string): any { return name; }\nconst m = require("./fast");`,
    ],
  ])("says nothing of %s", async (_name, above) => {
    expect(
      await reachedFrom({
        "/fast.ts": "export function load() { return 1; }",
        "/entry.ts": running("m.load()", above),
      }),
    ).not.toContain("/fast.ts");
  });

  it("doesn't report a string's own method", async () => {
    expect(
      await reachedFrom({
        "/names.ts": `export const NAME = "orders";`,
        "/entry.ts": running(
          "NAME.toUpperCase()",
          `const { NAME } = require("./names");`,
        ),
      }),
    ).toEqual([]);
  });
});

/** Each gives `load` a second source, some of which suss can't read. */
const SEVERAL: [string, string][] = [
  [
    "a package",
    `let load = require("./fast").load;\nif (globalThis.x) { load = require("other").load; }`,
  ],
  [
    "a package in a try",
    `try { var load = require("other").load; } catch (e) { var load = require("./fast").load; }`,
  ],
  [
    "a value nobody wrote out",
    `let load = require("./fast").load;\nif (globalThis.x) { load = globalThis.make(); }`,
  ],
  [
    "a module that is a package on one side",
    `let m = require("./fast");\nif (globalThis.x) { m = require("other"); }\nconst load = m.load;`,
  ],
];

describe("a name with several writes behind a require", () => {
  it.each(SEVERAL)("leaves a gap when one is %s", async (_name, lines) => {
    const fast = { "/fast.ts": "export function load() { return 1; }" };
    const compat = `${lines}\nmodule.exports = { load };`;
    const asExports = `${lines}\nexport { load };\nexport const api = { load };`;
    const viaRequire = running("m.load()", `const m = require("./compat");`);
    const viaImport = running("api.load()", `import { api } from "./compat";`);

    expect(
      await reachedFrom({
        ...fast,
        "/compat.ts": compat,
        "/entry.ts": viaRequire,
      }),
    ).toEqual(["gap"]);
    expect(
      await reachedFrom({
        ...fast,
        "/compat.ts": asExports,
        "/entry.ts": viaImport,
      }),
    ).toEqual(["gap"]);
  });

  it("follows the last of several top-level writes", async () => {
    expect(
      await reachedFrom({
        "/fast.ts": "export function load() { return 1; }",
        "/slow.ts": "export function load() { return 2; }",
        "/compat.ts": `let load = require("./fast").load;\nload = require("./slow").load;\nmodule.exports = { load };`,
        "/entry.ts": running("m.load()", `const m = require("./compat");`),
      }),
    ).toEqual(["/slow.ts"]);
  });
});

it.each([
  ["module.exports", "module.exports = { run };"],
  ["an export list", "export { run };"],
])(
  "starts from a function the pack looks for in %s",
  async (_name, exported) => {
    expect(
      await reachedFrom({
        "/entry.ts": `function run() { return helper(); }\nfunction helper() { return 1; }\n${exported}`,
      }),
    ).toEqual(["/entry.ts"]);
  },
);
