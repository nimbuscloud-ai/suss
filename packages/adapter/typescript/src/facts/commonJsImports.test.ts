import { Node } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "./store.js";

import type { CallExpression } from "ts-morph";

type Files = Readonly<Record<string, string>>;

const LOAD = 'function load() { return "loaded"; }\n';

/** What the last call in `/main.mjs` runs, or null when the rules don't settle on one function. */
function runBy(main: string, files: Files): string | null {
  const project = createTestProject();
  for (const [path, content] of Object.entries(files)) {
    project.createSourceFile(path, content);
  }
  const file = project.createSourceFile("/main.mjs", main);
  const calls: CallExpression[] = [];
  file.forEachDescendant((node) => {
    if (
      Node.isCallExpression(node) &&
      !Node.isImportExpression(node.getExpression())
    ) {
      calls.push(node);
    }
  });
  const callee = calls.at(-1)?.getExpression();
  if (callee === undefined) {
    throw new Error("no call in fixture");
  }
  return new ResolutionStore().resolveCallable(callee)?.getText() ?? null;
}

/** Each way to take `load` from `/lib.js`. */
const FORMS = {
  "a name taken from await import()":
    'const { load } = await import("./lib.js");\nload();\n',
  "a renamed one": 'const { load: run } = await import("./lib.js");\nrun();\n',
  "a member of await import()":
    'const lib = await import("./lib.js");\nlib.load();\n',
  "a member read straight off it": '(await import("./lib.js")).load();\n',
  "a member in then": 'import("./lib.js")\n  .then((lib) => lib.load());\n',
  "a member of the default of await import()":
    'const { default: lib } = await import("./lib.js");\nlib.load();\n',
  "a name in a pattern in the default":
    'const { default: { load } } = await import("./lib.js");\nload();\n',
  "a named import": 'import { load } from "./lib.js";\nload();\n',
  "a namespace import": 'import * as lib from "./lib.js";\nlib.load();\n',
  "a default import": 'import lib from "./lib.js";\nlib.load();\n',
  require: 'const { load } = require("./lib.js");\nload();\n',
} as const;

/** Each way `/lib.js` can export `load`. */
const LIBRARIES: Record<string, Files> = {
  "an object": { "/lib.js": `${LOAD}module.exports = { load };\n` },
  "an object in a variable": {
    "/lib.js": `${LOAD}const lib = { load };\nmodule.exports = lib;\n`,
  },
  "members of exports": { "/lib.js": `${LOAD}exports.load = load;\n` },
  "a function with a member beside it": {
    "/lib.js": `${LOAD}module.exports = function main() {};\nmodule.exports.load = load;\n`,
  },
  "what another file exports": {
    "/inner.js": `${LOAD}module.exports = { load };\n`,
    "/lib.js": 'module.exports = require("./inner.js");\n',
  },
  "another file's members spread into an object": {
    "/inner.js": `${LOAD}exports.load = load;\n`,
    "/lib.js": 'module.exports = { ...require("./inner.js"), other: 1 };\n',
  },
  "an object spread into another": {
    "/lib.js": `${LOAD}const shared = { load };\nmodule.exports = { ...shared, other: 1 };\n`,
  },
};

describe("what an import takes from a CommonJS file", () => {
  for (const [library, files] of Object.entries(LIBRARIES)) {
    it.each(Object.entries(FORMS))(
      `follows %s, from a file that exports ${library}`,
      (_form, main) => {
        expect(runBy(main, files)).toBe(LOAD.trim());
      },
    );
  }

  it.each([
    [
      "an object copied onto exports",
      { "/lib.js": `${LOAD}Object.assign(module.exports, { load });\n` },
    ],
    [
      "a file copied onto exports",
      {
        "/inner.js": `${LOAD}exports.load = load;\n`,
        "/lib.js":
          'Object.assign(module.exports, require("./inner.js"), { other: 1 });\n',
      },
    ],
  ])("follows a name from %s", (_which, files) => {
    expect(runBy(FORMS["a name taken from await import()"], files)).toBe(
      LOAD.trim(),
    );
    expect(runBy(FORMS["require"], files)).toBe(LOAD.trim());
  });

  it("gives everything the file exports as the default", () => {
    const files = { "/lib.js": `${LOAD}module.exports = load;\n` };
    for (const main of [
      'import load from "./lib.js";\nload();\n',
      'const { default: load } = await import("./lib.js");\nload();\n',
      '(await import("./lib.js")).default();\n',
      'import("./lib.js")\n  .then((lib) => lib.default());\n',
    ]) {
      expect(runBy(main, files)).toBe(LOAD.trim());
    }
  });

  it("gives the default a compiled file writes, and not all of it", () => {
    const files = {
      "/lib.js": `${LOAD}Object.defineProperty(exports, "__esModule", { value: true });\nexports.default = load;\nexports.other = 1;\n`,
    };
    expect(runBy('import load from "./lib.js";\nload();\n', files)).toBe(
      LOAD.trim(),
    );
  });

  it("reaches a CommonJS file through a barrel", () => {
    const files = LIBRARIES["an object"] as Files;
    for (const barrel of [
      'export { load } from "./lib.js";\n',
      'export * from "./lib.js";\n',
    ]) {
      const main = 'import { load } from "./barrel.mjs";\nload();\n';
      expect(runBy(main, { ...files, "/barrel.mjs": barrel })).toBe(
        LOAD.trim(),
      );
    }
  });
});

describe("what callers pass to a function a CommonJS file exports", () => {
  it.each([
    "a name taken from await import()",
    "a renamed one",
    "a member of the default of await import()",
    "a named import",
    "a default import",
    "require",
  ] as const)("is found from %s", (form) => {
    const main = FORMS[form];
    const project = createTestProject();
    const lib = project.createSourceFile(
      "/lib.js",
      "function load(from) { return from; }\nmodule.exports = { load };\n",
    );
    project.createSourceFile(
      "/main.mjs",
      main.replace(/(load|run)\(\)/, "$1(1)"),
    );
    const parameter = lib.getFunctionOrThrow("load").getParameters()[0];
    if (parameter === undefined) {
      throw new Error("no parameter in fixture");
    }

    expect(
      new ResolutionStore()
        .argumentsPassedTo(parameter)
        .map(({ argument }) => argument.getText()),
    ).toEqual(["1"]);
  });
});

describe("a name a CommonJS file may have from two places", () => {
  const INNER = {
    "/inner.js": 'module.exports = { load() { return "inner"; } };\n',
  };
  const TAKES_LOAD = FORMS["a name taken from await import()"];

  it("is the one written after the spread", () => {
    const files = {
      ...INNER,
      "/lib.js": `${LOAD}module.exports = { ...require("./inner.js"), load };\n`,
    };
    expect(runBy(TAKES_LOAD, files)).toBe(LOAD.trim());
  });

  it("isn't settled when the spread comes last", () => {
    const files = {
      ...INNER,
      "/lib.js": `${LOAD}module.exports = { load, ...require("./inner.js") };\n`,
    };
    expect(runBy(TAKES_LOAD, files)).toBeNull();
  });

  it("is the one written on exports after the object", () => {
    const files = {
      "/lib.js": `${LOAD}module.exports = { load() { return "first"; } };\nmodule.exports.load = load;\n`,
    };
    expect(runBy(TAKES_LOAD, files)).toBe(LOAD.trim());
  });

  it("isn't settled when the file sets module.exports twice", () => {
    const files = {
      "/lib.js": `${LOAD}module.exports = { load };\nif (process.env.OLD) { module.exports = { load() { return "old"; } }; }\n`,
    };
    expect(runBy(TAKES_LOAD, files)).toBeNull();
  });
});

describe("the files a CommonJS export opens", () => {
  it("leaves out the ones inside a package", () => {
    const files = {
      "/node_modules/provider/package.json": JSON.stringify({
        name: "provider",
        main: "index.js",
      }),
      "/node_modules/provider/index.js":
        'module.exports = require("./lib/provider.js");\n',
      "/node_modules/provider/lib/provider.js": `${LOAD}exports.load = load;\n`,
    };
    expect(
      runBy('import { load } from "provider";\nload();\n', files),
    ).toBeNull();
  });
});

describe("the export table of a CommonJS file", () => {
  it("is in the order the file is written in", () => {
    const project = createTestProject();
    const lib = project.createSourceFile(
      "/lib.js",
      "exports.second = 2;\nexports.first = 1;\n",
    );
    const whole = project.createSourceFile(
      "/whole.js",
      'module.exports = { third: 3, ...require("./lib.js") };\n',
    );
    const store = new ResolutionStore();
    const names = [lib, whole].map((file) => [...store.exportsOf(file).keys()]);
    expect(names).toEqual([
      ["second", "first"],
      ["third", "second", "first", "default"],
    ]);
  });
});
