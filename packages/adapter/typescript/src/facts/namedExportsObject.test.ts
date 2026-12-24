/**
 * What a CommonJS file exports through a name for its exports object,
 * against what Node exports when it runs the same file.
 */

import vm from "node:vm";

import { type Node, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "./store.js";

/** Each way another file calls an export, `load` here. */
const CALLS = {
  "m.load()": 'const m = require("./helpers"); m.load();',
  "require().load()": 'require("./helpers").load();',
  "const { load } = require()":
    'const { load } = require("./helpers"); load();',
  "const load = require().load":
    'const load = require("./helpers").load; load();',
};

/** What `load()` returns when Node runs the module, or null when it exports none. */
function returnedByNode(code: string): number | null {
  const module: { exports: { load?: () => number } } = { exports: {} };
  vm.compileFunction(code, ["module", "exports"])(module, module.exports);
  return module.exports.load?.() ?? null;
}

/** What the function suss finds behind the file's last call returns, or null when it finds none. */
function returnedBySuss(
  files: Readonly<Record<string, string>>,
  asked: string,
): number | null {
  const project = createTestProject();
  for (const [name, code] of Object.entries(files)) {
    project.createSourceFile(name, code);
  }
  const callee = project
    .getSourceFileOrThrow(asked)
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .map((call) => call.getExpression())
    .filter((called) => called.getText().endsWith("load"))
    .at(-1);
  const found = new ResolutionStore().resolveCallable(callee as Node);
  return Number(/\d+/.exec(found?.getText() ?? "")?.[0] ?? Number.NaN) || null;
}

function foundByEachCall(code: string, extension: string) {
  // The shared project remembers what `./helpers` resolved to, so each
  // language has a directory of its own.
  const at = (name: string) => `/${extension}/${name}.${extension}`;
  return Object.fromEntries(
    Object.entries(CALLS).map(([call, app]) => [
      call,
      returnedBySuss({ [at("helpers")]: code, [at("app")]: app }, at("app")),
    ]),
  );
}

/** The same thing found by every way of calling. */
function everyCall(returned: number | null) {
  return Object.fromEntries(Object.keys(CALLS).map((call) => [call, returned]));
}

/** Modules whose `load` is the one Node exports. */
const EXPORTED: Readonly<Record<string, string>> = {
  "no name": "module.exports.load = () => 1;",
  "exports.load": "exports.load = () => 1;",
  "an object literal": "module.exports = { load: () => 1 };",
  "a name for module.exports": "const h = module.exports; h.load = () => 1;",
  "a name for exports": "const h = exports; h.load = () => 1;",
  "a name for the object that replaces them":
    "const h = module.exports = {}; h.load = () => 1;",
  "a name in front of both":
    "const h = exports = module.exports = {}; h.load = () => 1;",
  "a name in front of both, the other way round":
    "var h = module.exports = exports = {}; h.load = () => 1;",
  "a member written with a string":
    'const h = module.exports; h["load"] = () => 1;',
  "a name for a name":
    "const a = module.exports; const h = a; h.load = () => 1;",
  "a name set after it's declared":
    "let h; h = module.exports; h.load = () => 1;",
  "a member with a name in front": "const load = exports.load = () => 1;",
  "a member with a name in front, through a name":
    "const h = module.exports; const run = h.load = () => 1;",
  "an object that's filled first":
    "const h = {}; h.load = () => 1; module.exports = h;",
  "an object that's filled after it's exported":
    "const h = {}; module.exports = h; h.load = () => 1;",
  "a filled object with a member of its own":
    "const h = { other: () => 2 }; h.load = () => 1; module.exports = h;",
  "a filled object whose member is written again":
    "const h = { load: () => 2 }; h.load = () => 1; module.exports = h;",
  "an object filled through module.exports as well":
    "const h = {}; module.exports = h; module.exports.load = () => 1;",
  "a function with members":
    "function h() {} h.load = () => 1; module.exports = h;",
  "a function in a const, with members":
    "const h = () => 3; module.exports = h; h.load = () => 1;",
  "a write through the name after a new object":
    "module.exports = {}; const h = module.exports; h.load = () => 1;",
  "the last of two writes that the new object replaces the first of":
    "const h = module.exports; h.load = () => 2; module.exports = { load: () => 1 };",
};

/** Modules where Node exports no `load`, or another one than the name was given. */
const LOST: Readonly<Record<string, string>> = {
  "module.exports is replaced after the name is made":
    "const h = module.exports; h.load = () => 1; module.exports = {};",
  "module.exports is replaced before the write":
    "const h = module.exports; module.exports = {}; h.load = () => 1;",
  "the name is for exports, which no longer is module.exports":
    "module.exports = {}; const h = exports; h.load = () => 1;",
  "exports alone is replaced": "const h = exports = {}; h.load = () => 1;",
  "the filled object isn't exported":
    "const h = {}; h.load = () => 1; module.exports = {};",
  "another object of the same name is written":
    "const h = module.exports; { const h = {}; h.load = () => 1; }",
};

/** Modules where `load` depends on more than the order of the file's statements. */
const NOT_CERTAIN: Readonly<Record<string, string>> = {
  "a name that's given another value":
    "let h = module.exports; h.load = () => 1; h = {};",
  "a name that's given one or the other":
    "let h = {}; if (globalThis.x) { h = module.exports; } h.load = () => 1;",
  "a write in a condition":
    "const h = module.exports; if (globalThis.x) { h.load = () => 1; }",
  "a write in a function":
    "const h = module.exports; function init() { h.load = () => 1; } init();",
  "two writes":
    "const h = module.exports; h.load = () => 1; exports.load = () => 2;",
  "a name in a function":
    "function init() { const h = module.exports; h.load = () => 1; } init(); exports.load = () => 2;",
};

describe.each(["js", "ts"])("in a .%s file", (extension) => {
  it.each(Object.entries(EXPORTED))(
    "every call finds the function Node exports with %s",
    (_what, code) => {
      expect(returnedByNode(code)).toBe(1);
      expect(foundByEachCall(code, extension)).toEqual(everyCall(1));
    },
  );

  it.each(Object.entries(LOST))(
    "no call finds a function when %s",
    (_what, code) => {
      expect(returnedByNode(code)).toBeNull();
      expect(foundByEachCall(code, extension)).toEqual(everyCall(null));
    },
  );

  it.each(Object.entries(NOT_CERTAIN))(
    "no call is certain of a function with %s",
    (_what, code) => {
      expect(foundByEachCall(code, extension)).toEqual(everyCall(null));
    },
  );

  it.each(Object.entries(EXPORTED).filter(([, code]) => /\bh\b/.test(code)))(
    "a call in the file itself finds the same function with %s",
    (_what, code) => {
      const file = `/helpers.${extension}`;
      const called = `${code} h.load();`;

      expect(returnedBySuss({ [file]: called }, file)).toBe(
        vm.runInNewContext(
          `const module = { exports: {} }; let exports = module.exports; ${called}`,
        ),
      );
    },
  );
});
