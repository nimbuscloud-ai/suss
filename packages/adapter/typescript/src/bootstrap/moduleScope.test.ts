import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { declaresGlobals, scopeFilesAsModules } from "./moduleScope.js";

import type { Project } from "ts-morph";

/** How many places declare the variable `name` that `file` declares. */
function declarationsOf(project: Project, file: string, name: string): number {
  return project
    .getSourceFileOrThrow(file)
    .getVariableDeclarationOrThrow(name)
    .getSymbolOrThrow()
    .getDeclarations().length;
}

const LOADS = `const lib = require("p");`;

describe("scopeFilesAsModules", () => {
  it("gives each TypeScript file that only uses require its own names", () => {
    const project = createTestProject();
    scopeFilesAsModules(project);
    project.createSourceFile("/scope/a.ts", LOADS);
    project.createSourceFile("/scope/b.ts", LOADS);

    expect(declarationsOf(project, "/scope/a.ts", "lib")).toBe(1);
  });

  it("gives a TypeScript file its own names when it gives exports a name", () => {
    const project = createTestProject();
    scopeFilesAsModules(project);
    const text = "const lib = exports;\nlib.run = () => 1;";
    project.createSourceFile("/named/a.ts", text);
    project.createSourceFile("/named/b.ts", text);

    expect(declarationsOf(project, "/named/a.ts", "lib")).toBe(1);
  });

  it("covers files that were in the project already", () => {
    const project = createTestProject();
    project.createSourceFile("/already/a.ts", LOADS);
    project.createSourceFile("/already/b.ts", LOADS);
    scopeFilesAsModules(project);

    expect(declarationsOf(project, "/already/a.ts", "lib")).toBe(1);
  });

  it("covers a JavaScript file that only uses import()", () => {
    const project = createTestProject();
    scopeFilesAsModules(project);
    const text = `const lib = import("p");`;
    project.createSourceFile("/dynamic/a.js", text);
    project.createSourceFile("/dynamic/b.js", text);

    expect(declarationsOf(project, "/dynamic/a.js", "lib")).toBe(1);
  });

  it("still reads module.exports from a JavaScript file", () => {
    const project = createTestProject();
    scopeFilesAsModules(project);
    project.createSourceFile(
      "/exports/lib.js",
      "module.exports = { run() {} };",
    );
    const app = project.createSourceFile(
      "/exports/app.js",
      `const lib = require("./lib"); lib.run();`,
    );

    const type = app.getVariableDeclarationOrThrow("lib").getType();
    expect(type.getProperty("run")).toBeDefined();
  });

  it("leaves a browser script sharing its names, as the browser does", () => {
    const project = createTestProject();
    scopeFilesAsModules(project);
    project.createSourceFile("/script/a.ts", "var shared = 1;");
    project.createSourceFile("/script/b.ts", "var shared = 2;");

    expect(declarationsOf(project, "/script/a.ts", "shared")).toBe(2);
  });
});

describe("declaresGlobals", () => {
  it.each([
    ["a browser script", "/script.ts", "var shared = 1;", true],
    ["a file that imports", "/module.ts", 'import "p"; var kept = 1;', false],
    ["a JavaScript file that requires", "/lib.js", LOADS, false],
    ["a file that loads with import()", "/lazy.js", 'import("p");', false],
    ["a declaration file", "/given.d.ts", "declare var shared: 1;", false],
  ])("is right for %s", (_, path, text, expected) => {
    const project = createTestProject();
    scopeFilesAsModules(project);

    expect(declaresGlobals(project.createSourceFile(path, text))).toBe(
      expected,
    );
  });
});
