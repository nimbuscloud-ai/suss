import { type Node, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "./store.js";

/** The function behind the argument of the file's `use(...)` call, as text. */
function usedIn(file: string, code: string): string | null {
  const sourceFile = createTestProject().createSourceFile(
    file,
    `${code}\nfunction use(value) {}`,
  );
  const call = sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((one) => one.getExpression().getText() === "use");
  const store = new ResolutionStore();
  return (
    store.resolveCallable(call?.getArguments()[0] as Node)?.getText() ?? null
  );
}

const LIST = "() => 1";

describe.each(["/own.js", "/own.ts"])("a value %s reads back", (file) => {
  it.each([
    `exports.list = ${LIST}; use(exports.list);`,
    `exports["list"] = ${LIST}; use(exports["list"]);`,
    `module.exports.list = ${LIST}; use(exports.list);`,
    `module.exports = { list: ${LIST} }; use(module.exports.list);`,
    `module.exports = ${LIST}; use(module.exports);`,
    `const list = exports.list = ${LIST}; use(list);`,
    `exports.list = ${LIST}; use(exports.list); module.exports = {};`,
  ])("is the function written there: %s", (code) => {
    expect(usedIn(file, code)).toBe(LIST);
  });

  it.each([
    [
      "written on the object that was replaced",
      `exports.list = ${LIST}; module.exports = {}; use(module.exports.list);`,
    ],
    [
      "written twice before the object was replaced",
      `exports.list = ${LIST}; exports.list = () => 2; use(exports.list); module.exports = {};`,
    ],
    [
      "written in a condition before the object was replaced",
      `if (x) { exports.list = ${LIST}; } use(exports.list); module.exports = {};`,
    ],
    ["written nowhere", "module.exports = {}; use(exports.list);"],
    [
      "on another object called exports",
      `function f(exports) { exports.list = ${LIST}; use(exports.list); }`,
    ],
  ])("isn't settled when it's %s", (_when, code) => {
    expect(usedIn(file, code)).toBeNull();
  });
});
