import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";

import { testCompilerOptions } from "@suss/test-project";

import { importLookupsIn, programImportsOf } from "./programImports.js";

const SIZES = "export const size = 1;\nexport type Size = number;\n";

function projectImporting(text: string, sizes: string | null = SIZES) {
  // The shared test project remembers where an earlier test's imports led.
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: testCompilerOptions,
  });
  if (sizes !== null) {
    project.createSourceFile("/sizes.ts", sizes);
  }
  project.createSourceFile("/orders.ts", text);
  return project;
}

const WRITTEN = '"./sizes"';

const FORMS: Record<string, string> = {
  "an import": 'import { size } from "./sizes";',
  "an import for its effects": 'import "./sizes";',
  "a type import": 'import type { Size } from "./sizes";',
  "a named re-export": 'export { size } from "./sizes";',
  "a star re-export": 'export * from "./sizes";',
  "a star re-export under a name": 'export * as sizes from "./sizes";',
  "a type re-export under a name": 'export type * as sizes from "./sizes";',
  "import = require": 'import sizes = require("./sizes");',
  "import()": 'export const sizes = import("./sizes");',
  "import() inside a function":
    'export async function get() {\n  return (await import("./sizes")).size;\n}',
  "an import type": `export let size: import(${WRITTEN}).Size;`,
  "a require": 'export const { size } = require("./sizes");',
  "a require in a compiler's helper":
    'export const sizes = __importDefault(require("./sizes"));',
  "a function that createRequire made":
    'import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nexport const sizes = load("./sizes");',
  "a path reference": '/// <reference path="./sizes.ts" />',
  "an import after a regex with one backtick":
    'const tick = /`/;\nimport { size } from "./sizes";',
  "import() after a regex with one backtick":
    'const tick = /`/;\nexport const sizes = import("./sizes");',
};

describe("programImportsOf", () => {
  it.each(Object.entries(FORMS))("lists the file behind %s", (_name, text) => {
    const project = projectImporting(text);

    expect(programImportsOf(project, "/orders.ts").files).toEqual([
      "/sizes.ts",
    ]);
  });

  it.each(Object.entries(FORMS))(
    "lists where the file behind %s would be",
    (_name, text) => {
      const project = projectImporting(text, null);

      expect(programImportsOf(project, "/orders.ts").files).toEqual([]);
      expect(
        importLookupsIn(project).missingImports.get("/orders.ts"),
      ).toContain("/sizes.ts");
    },
  );

  it("lists the package.json an import of a folder went through, and one that isn't there", () => {
    const project = projectImporting('import "./parcels";\nimport "./bikes";');
    const files = project.getFileSystem();
    files.writeFileSync("/parcels/package.json", '{ "main": "./find.ts" }');
    files.writeFileSync("/parcels/find.ts", SIZES);
    files.writeFileSync("/bikes/index.ts", SIZES);

    expect(programImportsOf(project, "/orders.ts").files).toEqual([
      "/parcels/find.ts",
      "/bikes/index.ts",
    ]);
    expect(importLookupsIn(project).importManifests.get("/orders.ts")).toEqual([
      "/parcels/package.json",
      "/bikes/package.json",
    ]);
  });

  it("lists where each folder looked for a package that several of them import", () => {
    const project = projectImporting('import "money";');
    project.createSourceFile("/deep/bikes.ts", 'import "money";');

    const { importManifests } = importLookupsIn(project);

    expect(importManifests.get("/orders.ts")).toContain("/package.json");
    expect(importManifests.get("/deep/bikes.ts")).toContain(
      "/deep/package.json",
    );
  });

  it("lists the outermost folder that isn't there instead of the paths in it", () => {
    const project = projectImporting('import "./generated/client/find";');

    const { missingImports, importManifests } = importLookupsIn(project);

    expect(missingImports.get("/orders.ts")).toEqual(["/generated/"]);
    expect(importManifests.get("/orders.ts")).toEqual([]);
  });

  it("leaves out a require the project wrote itself", () => {
    const project = projectImporting(
      'function require(name: string) {\n  return name;\n}\nrequire("./sizes");',
    );

    expect(programImportsOf(project, "/orders.ts").files).toEqual([]);
  });

  it("lists nothing for a file the project hasn't loaded", () => {
    const project = projectImporting("");

    expect(programImportsOf(project, "/late.ts")).toEqual({
      files: [],
      missing: [],
      manifests: [],
    });
  });
});
