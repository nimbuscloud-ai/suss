import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { isFunctionRoot } from "../discovery/shared.js";
import { callerNameOf, ordinalOf, writtenNameOf } from "./writtenName.js";

import type { FunctionRoot } from "../conditions.js";

/** The innermost function around the text `"here"`. */
function functionHere(source: string, file = "/probe.ts"): FunctionRoot {
  const mark = createTestProject()
    .createSourceFile(file, source)
    .getDescendantsOfKind(SyntaxKind.StringLiteral)
    .find((literal) => literal.getLiteralValue() === "here");
  const func = mark?.getAncestors().find(isFunctionRoot);
  if (func === undefined) {
    throw new Error("expected a function around the mark");
  }
  return func;
}

const nameHere = (source: string, file?: string): string =>
  writtenNameOf(functionHere(source, file));

describe("writtenNameOf", () => {
  it.each([
    ["function find() { return 'here'; }", "find"],
    ["module.exports = function find() { return 'here'; };", "find"],
    ["exports.default = function find() { return 'here'; };", "find"],
    ["export default (function find() { return 'here'; });", "find"],
    ["const lookUp = cache(function find() { return 'here'; });", "find"],
    ["class Store { find() { return 'here'; } }", "find"],
    ["class Store { 'find-one'() { return 'here'; } }", "find-one"],
    ["const store = { find() { return 'here'; } };", "find"],
    ["class Store { constructor() { log('here'); } }", "Store.constructor"],
    [
      "const Store = class { constructor() { log('here'); } };",
      "Store.constructor",
    ],
    [
      "export default class { constructor() { log('here'); } }",
      "<anon>.constructor",
    ],
  ])("takes a function's own name in %s", (source, name) => {
    expect(nameHere(source)).toBe(name);
  });

  it.each([
    ["const find = () => 'here';", "find"],
    ["const find = (() => 'here') as Find;", "find"],
    ["const find = cache(async () => 'here');", "find"],
    ["let find; find = () => 'here';", "find"],
    ["let find; find ??= () => 'here';", "find"],
    ["class Store { find = () => 'here'; }", "find"],
    ["class Store { constructor() { this.find = () => 'here'; } }", "find"],
    ["Store.prototype.find = function () { return 'here'; };", "find"],
    ["handlers['find-one'] = () => 'here';", "find-one"],
    ["function run(find = () => 'here') {}", "find"],
    ["function run({ find = () => 'here' }) {}", "find"],
  ])("takes the variable or field in %s", (source, name) => {
    expect(nameHere(source)).toBe(name);
  });

  it.each([
    ["const find = function run() { return 'here'; };", "find"],
    ["const find = (function run() { return 'here'; }) as Find;", "find"],
    ["exports.find = function run() { return 'here'; };", "find"],
    ["module.exports = { find: function run() { return 'here'; } };", "find"],
    ["const STORE = { find: function run() { return 'here'; } };", "find"],
    ["const STORE = { [Kind.One]: function run() { return 'here'; } };", "run"],
  ])(
    "prefers what the function is set to over its own name in %s",
    (source, name) => {
      expect(nameHere(source)).toBe(name);
    },
  );

  it.each([
    ["module.exports = { find() { return 'here'; } };", "find"],
    ["module.exports = { find: () => 'here' };", "find"],
    ["module.exports.helpers = { find: () => 'here' };", "find"],
    ["Object.assign(module.exports, { find: () => 'here' });", "find"],
    ["exports.find = () => 'here';", "find"],
    ["const api = {}; api.find = () => 'here'; module.exports = api;", "find"],
  ])(
    "takes the name a CommonJS file exports it under in %s",
    (source, name) => {
      expect(nameHere(source, "/probe.js")).toBe(name);
    },
  );

  it.each([
    ["const LOADERS = { 'one-user': () => 'here' };", "LOADERS.one-user"],
    ["const LOADERS = { user: { one: () => 'here' } };", "LOADERS.user.one"],
    ["const LOADERS = { one: () => 'here' } satisfies Loaders;", "LOADERS.one"],
    ["const LOADERS = { [Kind.One]: () => 'here' };", "LOADERS[Kind.One]"],
    ["const open = () => ({ find: () => 'here' });", "find"],
    ["export default { fetch: () => 'here' };", "fetch"],
  ])("takes the key and its table in %s", (source, name) => {
    expect(nameHere(source)).toBe(name);
  });

  it.each([
    ["export default () => 'here';", "/probe.ts"],
    ["export default function () { return 'here'; }", "/probe.ts"],
    ["export default withUser(async () => 'here');", "/probe.ts"],
    ["module.exports = () => 'here';", "/probe.js"],
    ["module.exports = exports = () => 'here';", "/probe.js"],
    ["exports = module.exports = () => 'here';", "/probe.js"],
  ])("calls it default in %s", (source, file) => {
    expect(nameHere(source, file)).toBe("default");
  });

  it.each([
    ["function once() { return () => 'here'; }", "once.<anon>"],
    ["const all = (ids) => ids.map(() => 'here');", "all.<anon>"],
    ["class Store { all() { return () => 'here'; } }", "all.<anon>"],
    ["const store = { get all() { return () => 'here'; } };", "all.<anon>"],
    ["const each = () => () => () => 'here';", "each.<anon>.<anon>"],
    ["run(() => 'here');", "<anon>"],
    ["const { find } = open(() => 'here');", "<anon>"],
    ["const ready = started || (() => 'here');", "ready"],
    ["handlers[kind] = () => 'here';", "<anon>"],
  ])("says where a function with no name is in %s", (source, name) => {
    expect(nameHere(source)).toBe(name);
  });
});

describe("callerNameOf", () => {
  it.each([
    ["const API = { find: () => 'here' };", "find"],
    ["const API = { find: retry(async () => 'here') };", "find"],
    ["const API = { [Kind.One]: () => 'here' };", "[Kind.One]"],
    ["exports.find = () => 'here';", "find"],
    ["module.exports = () => 'here';", "default"],
  ])("takes a key without its table in %s", (source, name) => {
    expect(callerNameOf(functionHere(source))).toBe(name);
  });

  it.each([
    ["function Panel() { useEffect(() => 'here'); }"],
    ["const API = { find: () => run(() => 'here') };"],
  ])("calls a callback what writtenNameOf does in %s", (source) => {
    const func = functionHere(source);
    expect(callerNameOf(func)).toBe(writtenNameOf(func));
  });

  it.each([
    ["run(() => 'here');"],
    ["describe('orders', () => { it('has a list', () => 'here'); });"],
  ])("is null where nothing around the callback has a name in %s", (source) => {
    expect(callerNameOf(functionHere(source))).toBeNull();
  });
});

describe("ordinalOf", () => {
  const ordinalHere = (source: string, name = "find"): number | undefined =>
    ordinalOf(functionHere(source), name).ordinal;

  it.each([
    ["class A { find() {} } class B { find() { return 'here'; } }", 2],
    ["const a = { b: { find() {} } }; api.find = () => 'here';", 2],
    [
      "function a() { function find() {} } let find = () => {}; let c = { find() { return 'here'; } };",
      3,
    ],
  ])("counts every function with the name before it in %s", (source, at) => {
    expect(ordinalHere(source)).toBe(at);
  });

  it.each([
    ["the first", "const find = () => 'here'; class A { find() {} }"],
    [
      "one after its overloads",
      "function find(a: string): string; function find(a: any) { return 'here'; }",
    ],
    [
      "one beside a value of that name",
      "let a = { find: 1 }; const find = () => 'here';",
    ],
  ])("is absent for %s", (_which, source) => {
    expect(ordinalHere(source)).toBeUndefined();
  });

  it("is absent when the unit has another name than the function", () => {
    const source =
      "const find = () => {}; class A { find() { return 'here'; } }";
    expect(ordinalHere(source, "GET /orders")).toBeUndefined();
  });
});
