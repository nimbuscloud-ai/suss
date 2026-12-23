/**
 * Which modules a file loads and what it calls them, over every way a
 * file can load one. The packs' own tests check that a route or a store
 * call comes out of each.
 */

import { Project, ts } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject, testCompilerOptions } from "@suss/test-project";

import { scopeFilesAsModules } from "../bootstrap/moduleScope.js";
import {
  compilerResolvedPathOf,
  loadedFileOf,
  moduleLoadsOf,
  specifiersInText,
  withMembersTaken,
} from "./moduleLoads.js";

import type { ModuleLoad } from "./moduleLoads.js";

function loadsIn(source: string, fileName = "app.js"): readonly ModuleLoad[] {
  const project = createTestProject();
  scopeFilesAsModules(project);
  return moduleLoadsOf(project.createSourceFile(fileName, source));
}

/** Each load as `specifier: local=canonical, ...`. */
function spelled(loads: readonly ModuleLoad[]): string[] {
  return loads.map((load) =>
    `${load.specifier}: ${load.names
      .map(({ local, canonical }) => `${local}=${canonical}`)
      .join(", ")}`.trim(),
  );
}

describe("moduleLoadsOf", () => {
  it.each([
    [`import x from "p";`, ["p: x=default"]],
    [`import * as x from "p";`, ["p: x=*"]],
    [`import { a, b as c } from "p";`, ["p: a=a, c=b"]],
    [`const x = require("p");`, ["p: x=*, x=default"]],
    [`var x = require("p");`, ["p: x=*, x=default"]],
    [`let x; x = require("p");`, ["p: x=*, x=default"]],
    [`const { a, b: c } = require("p");`, ["p: a=a, c=b"]],
    [`const x = require("p").a;`, ["p: x=a"]],
    [`const x = require("p").default;`, ["p: x=default"]],
    [`require("p")();`, ["p:"]],
    [
      `const x = require("p"), y = require("q");`,
      ["p: x=*, x=default", "q: y=*, y=default"],
    ],
    [`function f() { const x = require("p"); }`, ["p: x=*, x=default"]],
    [`if (process.env.P) { const x = require("p"); }`, ["p: x=*, x=default"]],
    [`async function f() { const { a } = await import("p"); }`, ["p: a=a"]],
    [`async function f() { const x = await import("p"); }`, ["p: x=*"]],
    [`const p_1 = __importDefault(require("p"));`, ["p: p_1=*"]],
    [`const p = __importStar(require("p"));`, ["p: p=*"]],
    [`const p = tslib_1.__importStar(require("p"));`, ["p: p=*"]],
    [
      `import { createRequire } from "node:module";
       const load = createRequire(import.meta.url);
       const x = load("p");`,
      ["node:module: createRequire=createRequire", "p: x=*, x=default"],
    ],
    [`const x = require("p/sub/path");`, ["p/sub/path: x=*, x=default"]],
    [`const x = require("@scope/p");`, ["@scope/p: x=*, x=default"]],
    [
      `const { readFile } = require("node:fs");`,
      ["node:fs: readFile=readFile"],
    ],
  ])("reads %s", (source, expected) => {
    expect(spelled(loadsIn(source))).toEqual(expected);
  });

  it("reads import x = require() in a TypeScript file", () => {
    expect(spelled(loadsIn(`import x = require("p");`, "app.ts"))).toEqual([
      "p: x=*, x=default",
    ]);
  });

  it.each([
    ["a computed specifier", "const x = require(name);"],
    [
      "a function the project calls require",
      `function require(name) { return {}; } const x = require("p");`,
    ],
    ["a method called require", `const x = loader.require("p");`],
    ["a string that spells one", `const x = 'require("p")';`],
  ])("leaves out %s", (_name, source) => {
    expect(loadsIn(source)).toEqual([]);
  });

  it("gives no name to a variable that is written twice", () => {
    expect(spelled(loadsIn(`let x = require("p"); x = require("q");`))).toEqual(
      ["p:", "q:"],
    );
  });
});

describe("withMembersTaken", () => {
  it.each([
    "const { a } = x;",
    "const { a } = x.default;",
    "const a = x.a;",
    "function f() { const { a } = x; }",
  ])("adds the name %s takes off the module", (later) => {
    for (const load of [`import x from "p";`, `const x = require("p");`]) {
      const [first] = loadsIn(`${load}\n${later}`);
      expect(
        first && withMembersTaken(first).names.map((one) => one.canonical),
      ).toContain("a");
    }
  });

  it("leaves out a name taken off a parameter spelled like the module", () => {
    const [load] = loadsIn(
      `const x = require("p"); function f(x) { const { a } = x; }`,
    );
    expect(load && withMembersTaken(load)).toBe(load);
  });
});

describe("loadedFileOf", () => {
  it("gives the project file a require loads, and nothing for a package", () => {
    const project = createTestProject();
    const express = project.createSourceFile(
      "/loads/express.js",
      "module.exports = {};",
    );
    const app = project.createSourceFile(
      "/loads/app.js",
      `const mine = require("./express"); const theirs = require("express");`,
    );
    expect(moduleLoadsOf(app).map(loadedFileOf)).toEqual([express, undefined]);
  });
});

describe("compilerResolvedPathOf", () => {
  /** Where each specifier leads in a project with a package installed under that name. */
  function pathsOf(
    specifiers: readonly string[],
    options: ts.CompilerOptions = {},
  ): (string | null)[] {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: {
        ...testCompilerOptions,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        ...options,
      },
    });
    for (const specifier of specifiers) {
      const folder = `/node_modules/${specifier.replace(/\/$/, "")}`;
      project
        .getFileSystem()
        .writeFileSync(`${folder}/index.d.ts`, "export const x: 1;");
    }
    project.getFileSystem().writeFileSync("/src/events.ts", "export {};");
    const app = project.createSourceFile("/src/app.ts", "");
    return specifiers.map((one) => compilerResolvedPathOf(app, one));
  }

  it("gives no installed package for one of Node's own modules", () => {
    expect(pathsOf(["events", "buffer", "path/posix"])).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("gives the package for a name that Node only has with its prefix, or that ends in a slash", () => {
    expect(pathsOf(["sqlite", "test", "sea", "punycode/"])).toEqual([
      "/node_modules/sqlite/index.d.ts",
      "/node_modules/test/index.d.ts",
      "/node_modules/sea/index.d.ts",
      "/node_modules/punycode/index.d.ts",
    ]);
  });

  it("gives a project file that the tsconfig puts under such a name", () => {
    expect(
      pathsOf(["events"], { paths: { events: ["/src/events.ts"] } }),
    ).toEqual(["/src/events.ts"]);
  });
});

describe("a JavaScript file in a project whose tsconfig leaves JavaScript out", () => {
  it.each([
    [
      `class Service { init() { const { tiers } = require("./tiers"); } }`,
      ["./tiers: tiers=tiers"],
    ],
    [`const x = require("p");\nmodule.exports = x;`, ["p: x=*, x=default"]],
    [`let x;\nx = require("p");`, ["p:"]],
  ])("reads %s without asking the checker", (source, expected) => {
    const project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: { ...testCompilerOptions, allowJs: false },
    });
    scopeFilesAsModules(project);
    const file = project.createSourceFile("/service.js", source);

    expect(spelled(moduleLoadsOf(file))).toEqual(expected);
  });
});

describe("specifiersInText", () => {
  it("lists what a file loads without parsing it", () => {
    expect(
      specifiersInText(
        `const x = require("p"); export * from "q"; import("r");`,
      ).sort(),
    ).toEqual(["p", "q", "r"]);
  });

  it("lists what a function made by createRequire loads", () => {
    expect(
      specifiersInText(
        `import { createRequire } from "module"; const load = createRequire(import.meta.url); load("p");`,
      ),
    ).toEqual(["module", "p"]);
  });
});
