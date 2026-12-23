import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import {
  isReExport,
  type LoadsModule,
  moduleFileOf,
  moduleSpecifierOf,
} from "./moduleSpecifier.js";
import { statementsOfKind } from "./rawDescent.js";

/** The only import or export in a file, beside an `api.ts` it can load. */
function statementOf(text: string): LoadsModule {
  const project = createTestProject();
  project.createSourceFile("api.ts", "export function find() {}\n");
  const file = project.createSourceFile("app.ts", text);
  const [statement] = [
    ...statementsOfKind(file, SyntaxKind.ImportDeclaration),
    ...statementsOfKind(file, SyntaxKind.ExportDeclaration),
  ];
  if (statement === undefined) {
    throw new Error(`${text} has no import or export`);
  }

  return statement;
}

const LOADS = [
  "import { find } from",
  "import find from",
  "import * as api from",
  "import type { Id } from",
  "export { find } from",
  "export * from",
  "export * as api from",
];

describe("a finished import or re-export", () => {
  it.each(LOADS)("finds the module %s loads", (load) => {
    const statement = statementOf(`${load} "./api";`);
    expect(moduleSpecifierOf(statement)).toBe("./api");
    expect(moduleFileOf(statement)?.getBaseName()).toBe("api.ts");
  });
});

describe("one that somebody is still typing", () => {
  const unfinished = ["", "api", "42", "`./api`", "./api"];

  it.each(LOADS.flatMap((load) => unfinished.map((path) => [load, path])))(
    "has no module in %s %s",
    (load, path) => {
      const statement = statementOf(`${load} ${path}\nexport const a = 1;\n`);
      expect(moduleSpecifierOf(statement)).toBeUndefined();
      expect(moduleFileOf(statement)).toBeUndefined();
    },
  );
});

describe("isReExport", () => {
  it.each([
    ["export { find };", false],
    ['export { find } from "./api";', true],
    ["export { find } from", true],
    ["export { find } from api;", true],
  ])("reads %s", (text, expected) => {
    const statement = statementOf(text);
    expect(
      statement.isKind(SyntaxKind.ExportDeclaration) && isReExport(statement),
    ).toBe(expected);
  });
});
