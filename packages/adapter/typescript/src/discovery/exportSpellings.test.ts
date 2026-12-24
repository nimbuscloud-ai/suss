/**
 * Every reader that finds a unit by what its file exports, against every
 * way a JavaScript file can export a function. The readers all ask the
 * store's export table, so a spelling one of them finds is found by all.
 */

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { recognizerOnlyRoots } from "../resolve/reachableClosure.js";
import { writtenNameOf } from "../walk/writtenName.js";
import { discoverUnits } from "./index.js";

import type { DiscoveryPattern, PatternPack } from "@suss/extractor";
import type { Project } from "ts-morph";
import type { DiscoveredUnit } from "./index.js";

const FILE = "/src/unit.js";
const RUN = "(input) => input";

type Files = Readonly<Record<string, string>>;

/** Each way to export a function under a name, `handler` here. */
function spellingsOf(name: string): Readonly<Record<string, Files>> {
  const elsewhere = { "/src/lib.js": `exports.${name} = ${RUN};` };
  return {
    "export const": { [FILE]: `export const ${name} = ${RUN};` },
    "exports.x =": { [FILE]: `exports.${name} = ${RUN};` },
    "exports.x = a declared name": {
      [FILE]: `const ${name} = ${RUN};\nexports.${name} = ${name};`,
    },
    "exports['x'] =": { [FILE]: `exports["${name}"] = ${RUN};` },
    "module.exports.x =": { [FILE]: `module.exports.${name} = ${RUN};` },
    "module.exports = { x }": {
      [FILE]: `const ${name} = ${RUN};\nmodule.exports = { ${name} };`,
    },
    "module.exports = { x: fn }": {
      [FILE]: `module.exports = { ${name}: ${RUN} };`,
    },
    "module.exports = { x() {} }": {
      [FILE]: `module.exports = { ${name}(input) { return input; } };`,
    },
    "module.exports = a named object": {
      [FILE]: `const all = { ${name}: ${RUN} };\nmodule.exports = all;`,
    },
    "Object.assign(module.exports, { x })": {
      [FILE]: `const ${name} = ${RUN};\nObject.assign(module.exports, { ${name} });`,
    },
    "const h = module.exports; h.x =": {
      [FILE]: `const h = module.exports;\nh.${name} = ${RUN};`,
    },
    "const h = exports = module.exports = {}; h.x =": {
      [FILE]: `const h = exports = module.exports = {};\nh.${name} = ${RUN};`,
    },
    "an object that's filled, then exported": {
      [FILE]: `const h = {};\nh.${name} = ${RUN};\nmodule.exports = h;`,
    },
    "Object.assign(h, { x })": {
      [FILE]: `const h = module.exports;\nconst ${name} = ${RUN};\nObject.assign(h, { ${name} });`,
    },
    "module.exports = Object.assign({}, { x })": {
      [FILE]: `module.exports = Object.assign({}, { ${name}: ${RUN} });`,
    },
    "exports.x = require(p).x": {
      ...elsewhere,
      [FILE]: `exports.${name} = require("./lib").${name};`,
    },
    "module.exports = { x } from a require": {
      ...elsewhere,
      [FILE]: `const { ${name} } = require("./lib");\nmodule.exports = { ${name} };`,
    },
    "module.exports = require(p)": {
      ...elsewhere,
      [FILE]: 'module.exports = require("./lib");',
    },
    "module.exports = { ...require(p) }": {
      ...elsewhere,
      [FILE]: 'module.exports = { ...require("./lib") };',
    },
  };
}

/** Each way to export a function as the whole module, which `export default` is beside. */
const DEFAULT_SPELLINGS: Readonly<Record<string, Files>> = {
  "export default": { [FILE]: `export default ${RUN};` },
  "exports.default =": { [FILE]: `exports.default = ${RUN};` },
  "module.exports =": { [FILE]: `module.exports = ${RUN};` },
  "module.exports = a declared name": {
    [FILE]: `const run = ${RUN};\nmodule.exports = run;`,
  },
  "module.exports = a named function": {
    [FILE]: "module.exports = function run(input) { return input; };",
  },
};

/** The same, when another file declares the function. */
const DEFAULT_PASSED_ON: Readonly<Record<string, Files>> = {
  "export { default } from": {
    "/src/lib.js": `export default ${RUN};`,
    [FILE]: 'export { default } from "./lib";',
  },
  "module.exports = require(p)": {
    "/src/lib.js": `module.exports = ${RUN};`,
    [FILE]: 'module.exports = require("./lib");',
  },
};

/** The patterns that look for a unit by an export's name. */
function readersOf(
  name: string,
): Readonly<Record<string, DiscoveryPattern["match"]>> {
  return {
    manifest: {
      type: "manifest",
      entries: (file) =>
        file === FILE
          ? [{ path: [name], units: [{ kind: "handler", name }] }]
          : [],
    },
    "namedExport names": { type: "namedExport", names: [name] },
    "namedExport pattern": { type: "namedExport", pattern: `^${name}$` },
    fileConvention: {
      type: "fileConvention",
      filePattern: `**${FILE}`,
      exportNames: [name],
    },
    moduleSurface: {
      type: "moduleSurface",
      module: "unit",
      publicFiles: [FILE],
    },
  };
}

function projectWith(files: Files): Project {
  const project = createTestProject();
  for (const [name, source] of Object.entries(files)) {
    project.createSourceFile(name, source);
  }
  return project;
}

function found(files: Files, match: DiscoveryPattern["match"]): number {
  return unitsIn(files, match).length;
}

function unitsIn(
  files: Files,
  match: DiscoveryPattern["match"],
): DiscoveredUnit[] {
  return discoverUnits(
    projectWith(files).getSourceFileOrThrow(FILE),
    [{ kind: "handler", match }],
    new ResolutionStore(),
  );
}

/** The functions read in a run whose packs look for calls and for no units. */
function namesReadByRecognizersAlone(files: Files): string[] {
  const sdkPack: PatternPack = {
    name: "sdk",
    protocol: "in-process",
    languages: ["typescript"],
    discovery: [],
    terminals: [],
    inputMapping: { type: "allPositional" },
    invocationRecognizers: [() => null],
  };
  return recognizerOnlyRoots(
    new Map([[projectWith(files).getSourceFileOrThrow(FILE), [sdkPack]]]),
    new ResolutionStore(),
  ).map((root) => writtenNameOf(root.func));
}

/** Which spellings a reader misses, or finds more than one unit in. */
function notOne(
  spellings: Readonly<Record<string, Files>>,
  match: DiscoveryPattern["match"],
): string[] {
  return Object.entries(spellings).flatMap(([spelling, files]) => {
    const units = found(files, match);
    return units === 1 ? [] : [`${spelling}: ${units}`];
  });
}

describe("a unit found by the name its file exports", () => {
  it.each(Object.entries(readersOf("handler")))(
    "is found by %s however the file exports it",
    (_reader, match) => {
      expect(notOne(spellingsOf("handler"), match)).toEqual([]);
    },
  );

  it.each(Object.entries(readersOf("default")))(
    "is found by %s when it's the whole module",
    (_reader, match) => {
      expect(notOne(DEFAULT_SPELLINGS, match)).toEqual([]);
    },
  );

  // A pattern of names alone reads every file, so it finds the function in
  // the file that declares it, and would count it twice here.
  it.each(
    Object.entries(readersOf("default")).filter(
      ([reader]) => reader !== "namedExport names",
    ),
  )("is found by %s when another file declares it", (_reader, match) => {
    expect(notOne(DEFAULT_PASSED_ON, match)).toEqual([]);
  });

  it("is found once by names alone when another file declares it", () => {
    const { "namedExport names": match } = readersOf("default");

    expect(notOne(DEFAULT_PASSED_ON, match as never)).toEqual([
      "export { default } from: 0",
      "module.exports = require(p): 0",
    ]);
  });

  it("isn't found in what module.exports = replaces, or under a name with two values", () => {
    const { manifest } = readersOf("handler");
    const lost: Readonly<Record<string, Files>> = {
      replaced: {
        [FILE]: `exports.handler = ${RUN};\nmodule.exports = { other: ${RUN} };`,
      },
      "on an object that was replaced": {
        [FILE]: `const h = module.exports;\nmodule.exports = {};\nh.handler = ${RUN};\nObject.assign(h, { handler: ${RUN} });`,
      },
      "in a condition": {
        [FILE]: `if (process.env.FAST) { exports.handler = ${RUN}; } else { exports.handler = (x) => [x]; }`,
      },
    };

    expect(notOne(lost, manifest as never)).toEqual(
      Object.keys(lost).map((one) => `${one}: 0`),
    );
  });

  it("is read when a pack has only recognizers, however the file that declares it exports it", () => {
    const inOneFile = Object.entries({
      ...spellingsOf("handler"),
      ...DEFAULT_SPELLINGS,
    }).filter(([, files]) => Object.keys(files).length === 1);
    const missed = inOneFile.flatMap(([spelling, files]) => {
      const roots = namesReadByRecognizersAlone(files);
      return roots.length === 1 ? [] : [`${spelling}: ${roots.length}`];
    });

    expect(missed).toEqual([]);
  });

  it("keeps the name its function is written with when it's the whole module", () => {
    const { fileConvention } = readersOf("default");
    const named = [
      "export default function run(input) { return input; }",
      "export default (function run(input) { return input; });",
      "exports.default = function run(input) { return input; };",
      "module.exports = function run(input) { return input; };",
      `const run = ${RUN};\nexport default run;`,
      `const run = ${RUN};\nmodule.exports = run;`,
    ];

    const names = named.map((source) => [
      source,
      ...namesReadByRecognizersAlone({ [FILE]: source }),
      ...unitsIn({ [FILE]: source }, fileConvention as never).map(
        (unit) => unit.name,
      ),
    ]);

    expect(names).toEqual(named.map((source) => [source, "run", "run"]));
  });

  it.each([
    ["default", `export default ${RUN};`],
    ["default", "export default function (input) { return input; }"],
    ["default", `module.exports = ${RUN};`],
    ["default", `module.exports = exports = ${RUN};`],
    ["default", "module.exports = function (input) { return input; };"],
    ["list", "export const list = function run(input) { return input; };"],
    ["list", "exports.list = function run(input) { return input; };"],
    ["list", `exports.list = ${RUN};`],
    ["list", "module.exports = { list(input) { return input; } };"],
    ["list", `module.exports = { list: ${RUN} };`],
    [
      "list",
      "module.exports = { list: function run(input) { return input; } };",
    ],
    ["list", `Object.assign(module.exports, { list: ${RUN} });`],
  ])("is called %s by both kinds of packs in %s", (name, source) => {
    const { fileConvention } = readersOf(name);
    const files = { [FILE]: source };

    expect(
      unitsIn(files, fileConvention as never).map((one) => one.name),
    ).toEqual([name]);
    expect(namesReadByRecognizersAlone(files)).toEqual([name]);
  });

  it("ends when two files require each other", () => {
    const { manifest } = readersOf("handler");
    const files = {
      "/src/lib.js": 'module.exports = { ...require("./unit") };',
      [FILE]: `module.exports = { ...require("./lib"), handler: ${RUN} };`,
    };

    expect(notOne({ cycle: files }, manifest as never)).toEqual([]);
  });

  it("is a method of the class a CommonJS file exports, or of the object that is the default", () => {
    const classes: Files = {
      [FILE]:
        'const { Job } = require("jobs");\nclass Nightly extends Job { run() { return 1; } }\nmodule.exports = { Nightly };',
    };
    const entry: Files = {
      [FILE]: "module.exports = { fetch(request) { return request; } };",
    };

    expect(
      found(classes, {
        type: "moduleSurface",
        module: "unit",
        publicFiles: [FILE],
      }),
    ).toBe(1);
    expect(
      found(entry, {
        type: "namedExport",
        names: ["default"],
        members: { named: { fetch: { kind: "handler", name: "fetch" } } },
      }),
    ).toBe(1);
  });

  it("is found under every name a file with several exports gives", () => {
    const { "namedExport pattern": pattern } = readersOf(".*");

    expect(
      unitsIn(
        {
          [FILE]: `const shared = { a: ${RUN}, b: ${RUN} };\nmodule.exports = { ...shared, b: (x) => [x] };\nmodule.exports.c = ${RUN};`,
        },
        pattern as never,
      )
        .map((unit) => unit.name)
        .sort(),
    ).toEqual(["a", "b", "c"]);
  });
});
