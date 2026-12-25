/**
 * Asks who calls a function that is read as a member, over many ways to
 * write that. Each program is asked twice: once with its member reads left
 * until something looks for them, and once with the type checker asked
 * about each read right away. Leaving a read may not change the answer.
 */

import { Node, SyntaxKind } from "ts-morph";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTestProject } from "@suss/test-project";

import { withReadsNoted } from "../depTracking.js";
import { MemberReferences } from "./memberReferences.js";
import { ResolutionStore } from "./store.js";

import type { Project } from "ts-morph";

type Files = Record<string, string>;

const RUN = "export function run(state: string) {}";
const ON_ORDERS = 'import { orders } from "./orders.js"; orders.list("open");';
const ON_MODULE = 'import * as all from "./orders.js"; all.list("open");';
const ON_NEW =
  'import { Orders } from "./orders.js"; new Orders(null).list("open");';
const ON_NESTED = 'import { all } from "./orders.js"; all.orders.list("open");';
const ON_GIVEN =
  'import type { Given } from "./orders.js"; declare const given: Given; given.list("open");';
const ON_MADE = 'import { make } from "./orders.js"; make().list("open");';
const USES_BOTH =
  'import { run } from "./run.js"; import { Orders } from "./orders.js";';

/** Forms that differ in how `/orders.ts` is written, by what `/app.ts` calls. */
const BY_CALL: Record<string, Record<string, string>> = {
  [ON_ORDERS]: {
    "namespace member": `${RUN} export namespace orders { export const list = run; }`,
    "namespace function":
      "export namespace orders { export function list(state: string) {} }",
    "namespace beside an enum": `${RUN} export enum orders { A } export namespace orders { export const list = run; }`,
    "namespace member taken apart": `${RUN} export namespace orders { export const { list } = { list: run }; }`,
    "namespace member with a default": `${RUN} export namespace orders { export const { list = run } = {} as any; }`,
    "namespace member written again": `${RUN} export namespace orders { export let list: any; list = run; }`,
    "namespace member written in a function": `${RUN} export namespace orders { export let list: any; export function start() { list = run; } }`,
    "module keyword": `${RUN} export module orders { export const list = run; }`,
    "namespace under another name": `${RUN} export namespace all { export const list = run; } export import orders = all;`,
    "static field": `${RUN} export class orders { static list = run; }`,
    "static field written later": `${RUN} export class orders { static list: any; } orders.list = run;`,
    getter: `${RUN} class Orders { get list() { return run; } } export const orders = new Orders();`,
    field: `${RUN} class Orders { list = run; } export const orders = new Orders();`,
    "field with a quoted name": `${RUN} class Orders { "list" = run; } export const orders = new Orders();`,
    "field that the constructor writes": `${RUN} class Orders { list; constructor() { this.list = run; } } export const orders = new Orders();`,
    "field written with ??=": `${RUN} class Orders { list: any; constructor() { this.list ??= run; } } export const orders = new Orders();`,
    "accessor field": `${RUN} class Orders { accessor list = run; } export const orders = new Orders();`,
    "parameter property": `${RUN} class Orders { constructor(readonly list: any) {} } export const orders = new Orders(run);`,
    "parameter property with a default": `${RUN} class Orders { constructor(readonly list: any = run) {} } export const orders = new Orders();`,
    "parameter property written again": `${RUN} class Orders { constructor(readonly list: any) { this.list = run; } } export const orders = new Orders(null);`,
    "function property": `${RUN} export function orders() {} orders.list = run;`,
    "interface method": `${RUN} interface Orders { list(state: string): void } export const orders: Orders = { list: run };`,
    "type literal": `${RUN} export const orders: { list: typeof run } = { list: run };`,
    "object method": "export const orders = { list(state: string) {} };",
    "frozen object": `${RUN} export const orders = Object.freeze({ list: run });`,
    "inherited method":
      "class Base { list(state: string) {} } class Orders extends Base {} export const orders = new Orders();",
    "abstract method":
      "abstract class Base { abstract list(state: string): void } class Orders extends Base { list(state: string) {} } export const orders: Base = new Orders();",
    overloads:
      "class Orders { list(state: string): void; list(state: number): void; list(state: any) {} } export const orders = new Orders();",
    "class expression built in place": `${RUN} export const orders = new (class { list = run; })();`,
    "shorthand of a function":
      "function list(state: string) {} export const orders = { list };",
    "shorthand of a constant": `${RUN} const list = run; export const orders = { list };`,
    "shorthand of a parameter": `${RUN} function make(list: any) { return { list }; } export const orders = make(run);`,
    "shorthand of a part of a pattern": `${RUN} const { run: list } = { run }; export const orders = { list };`,
    "shorthand in a field": `${RUN} const list = run; class Orders { ways = { list }; } export const orders = new Orders().ways;`,
  },
  [ON_MODULE]: {
    "constant export": `${RUN} export const list = run;`,
    "pattern export": `${RUN} export const { list } = { list: run };`,
    "pattern export that its file reads": `${RUN} export const { list } = { list: run }; list("here");`,
    "pattern export under another name": `${RUN} export const { run: list } = { run };`,
    "array pattern export": `${RUN} export const [list] = [run];`,
    "pattern export with a default": `${RUN} export const { list = run } = {} as any;`,
    "export under another name": `${RUN} export { run as list };`,
    "constant export under another name": `${RUN} const made = run; export { made as list };`,
    "let export": `${RUN} export let list: any; list = run;`,
    "let export written in a function": `${RUN} export let list: any; export function start() { list = run; }`,
  },
  [ON_NEW]: {
    "field of a class": `${RUN} export class Orders { constructor(given: any) {} list = run; }`,
    "field of a class expression": `${RUN} export const Orders = class { constructor(given: any) {} list = run; };`,
    "field that a class expression's constructor writes": `${RUN} export const Orders = class { list: any; constructor(given: any) { this.list = run; } };`,
    "parameter property of a class expression": `${RUN} export const Orders = class { constructor(readonly list: any) { this.list = run; } };`,
    "class expression passed to a call": `${RUN} function kept(one: any) { return one; } export const Orders = kept(class { list = run; }) as new (given: any) => { list: typeof run };`,
    "class expression behind a base": `${RUN} const Base = class { constructor(given: any) {} list = run; }; export class Orders extends Base {}`,
  },
  [ON_NESTED]: {
    "nested namespace": `${RUN} export namespace all { export namespace orders { export const list = run; } }`,
    "dotted namespace": `${RUN} export namespace all.orders { export const list = run; }`,
    "object in a namespace": `${RUN} export namespace all { export const orders = { list: run }; }`,
    "shorthand in a namespace": `${RUN} export namespace all { const list = run; export const orders = { list }; }`,
    "instance in a namespace":
      "export namespace all { class Orders { list(state: string) {} } export const orders = new Orders(); }",
    "class expression in a namespace": `${RUN} export namespace all { const Orders = class { list = run; }; export const orders = new Orders(); }`,
  },
  [ON_GIVEN]: {
    "class that nobody builds": `${RUN} class Orders { list = run; } export type Given = Orders;`,
    "class expression that nobody builds": `${RUN} const Orders = class { list = run; }; export type Given = InstanceType<typeof Orders>;`,
    "class in a namespace": `${RUN} namespace all { export class Orders { list = run; } } export type Given = all.Orders;`,
  },
  [ON_MADE]: {
    "class in a function": `${RUN} export function make() { class Orders { list = run; } return new Orders(); }`,
    "class expression in a function": `${RUN} export function make() { const Orders = class { list = run; }; return new Orders(); }`,
    "class in a function behind a type": `${RUN} export function make(): { list: any } { class Orders { list = run; } const made = new Orders(); return made; }`,
  },
};

/** Forms where the call is written another way, or there's no second file. */
const WHOLE: Record<string, Files> = {
  "re-export under another name": {
    "/run.ts": RUN,
    "/orders.ts": 'export { run as list } from "./run.js";',
    "/app.ts": ON_MODULE,
  },
  "exported require": {
    "/run.ts": RUN,
    "/orders.ts": 'export import made = require("./run.js");',
    "/app.ts": 'import * as all from "./orders.js"; all.made.run("open");',
  },
  "default export of an object": {
    "/orders.ts": `${RUN} const orders = { list: run }; export default orders;`,
    "/app.ts": 'import orders from "./orders.js"; orders.list("open");',
  },
  "default export of a function": {
    "/orders.ts": "export default function run(state: string) {}",
    "/app.ts": 'import * as all from "./orders.js"; all.default("open");',
  },
  "optional call": {
    "/orders.ts": `${RUN} class Orders { list = run; } export const orders = new Orders();`,
    "/app.ts": 'import { orders } from "./orders.js"; orders?.list?.("open");',
  },
  "read kept in a constant": {
    "/orders.ts": `${RUN} class Orders { list = run; } export const orders = new Orders();`,
    "/app.ts":
      'import { orders } from "./orders.js"; const kept = orders.list; kept("open");',
  },
  "read taken apart": {
    "/orders.ts": `${RUN} class Orders { list = run; } export const orders = new Orders();`,
    "/app.ts":
      'import { orders } from "./orders.js"; const { list } = orders; list("open");',
  },
  "private name": {
    "/orders.ts":
      'class Orders { #list(state: string) {} go() { this.#list("open"); } }',
  },
  "symbol for a name": {
    "/orders.ts":
      "export const LIST = Symbol(); class Orders { [LIST](state: string) {} } export const orders = new Orders();",
    "/app.ts":
      'import { LIST, orders } from "./orders.js"; orders[LIST]("open");',
  },
  "class in a namespace, built": {
    "/orders.ts": `${RUN} export namespace all { export class Orders { list = run; } }`,
    "/app.ts":
      'import { all } from "./orders.js"; new all.Orders().list("open");',
  },
  "static field of a class expression": {
    "/orders.ts": `${RUN} export const Orders = class { static list = run; };`,
    "/app.ts": 'import { Orders } from "./orders.js"; Orders.list("open");',
  },
  "class expression in an object": {
    "/orders.ts": `${RUN} export const all = { Orders: class { list = run; } };`,
    "/app.ts":
      'import { all } from "./orders.js"; new all.Orders().list("open");',
  },
  "class expression in a list": {
    "/orders.ts": `${RUN} export const all = [class { list = run; }] as const;`,
    "/app.ts": 'import { all } from "./orders.js"; new all[0]().list("open");',
  },
  mixin: {
    "/orders.ts": `${RUN} export function mixed(Base: new () => object) { return class extends Base { list = run; }; }`,
    "/app.ts":
      'import { mixed } from "./orders.js"; class Plain {} new (mixed(Plain))().list("open");',
  },
  "class given its function elsewhere": {
    "/run.ts": RUN,
    "/orders.ts": "export class Orders { constructor(readonly list: any) {} }",
    "/app.ts":
      'import { run } from "./run.js"; import { Orders } from "./orders.js"; new Orders(run).list("open");',
  },
  "class expression given its function elsewhere": {
    "/run.ts": RUN,
    "/orders.ts":
      "export const Orders = class { list: any; constructor(given: any) { this.list = given; } };",
    "/app.ts":
      'import { run } from "./run.js"; import { Orders } from "./orders.js"; new Orders(run).list("open");',
  },
  "field called inside its class": {
    "/run.ts": RUN,
    "/orders.ts":
      'export class Orders { list: any; constructor(given: any) { this.list = given; } go() { this.list("open"); } }',
    "/app.ts": `${USES_BOTH} new Orders(run).go();`,
  },
  "parameter property called inside its class": {
    "/run.ts": RUN,
    "/orders.ts":
      'export class Orders { constructor(private list: any) {} go() { this.list("open"); } }',
    "/app.ts": `${USES_BOTH} new Orders(run).go();`,
  },
  "parameter property called inside its class expression": {
    "/run.ts": RUN,
    "/orders.ts":
      'export const Orders = class { constructor(private list: any) {} go() { this.list("open"); } };',
    "/app.ts": `${USES_BOTH} new Orders(run).go();`,
  },
  "parameter property on an instance in a constant": {
    "/run.ts": RUN,
    "/orders.ts": "export class Orders { constructor(readonly list: any) {} }",
    "/app.ts": `${USES_BOTH} const orders = new Orders(run); orders.list("open");`,
  },
  "field of a mixin called inside the class": {
    "/orders.ts": `${RUN} export function mixed<T extends new (...args: any[]) => object>(Base: T) { return class extends Base { list = run; }; }`,
    "/app.ts":
      'import { mixed } from "./orders.js"; class Plain {} export class Mixed extends mixed(Plain) { go() { this.list("open"); } }',
  },
  "class that a function returns": {
    "/orders.ts": `${RUN} export function make() { return class { list = run; }; }`,
    "/app.ts":
      'import { make } from "./orders.js"; const Orders = make(); new Orders().list("open");',
  },
  "default export of a class": {
    "/run.ts": RUN,
    "/orders.ts":
      'import { run } from "./run.js"; export default class { list = run; }',
    "/app.ts": 'import Orders from "./orders.js"; new Orders().list("open");',
  },
  "object around an imported function": {
    "/run.ts": RUN,
    "/app.ts":
      'import { run } from "./run.js"; const orders = { list: run }; orders.list("open");',
  },
  "class around an imported function": {
    "/run.ts": RUN,
    "/app.ts":
      'import { run } from "./run.js"; class Orders { list = run; } new Orders().list("open");',
  },
  "parameter whose class is imported as a type": {
    "/run.ts": RUN,
    "/orders.ts":
      'import { run } from "./run.js"; export class Orders { list = run; }',
    "/app.ts":
      'import type { Orders } from "./orders.js"; export function go(given: Orders) { given.list("open"); }',
  },
  "constant behind an index file": {
    "/run.ts": RUN,
    "/index.ts": 'export { run as made } from "./run.js";',
    "/orders.ts":
      'import { made } from "./index.js"; export const list = made;',
    "/app.ts": ON_MODULE,
  },
  "namespace behind an index file": {
    "/run.ts": RUN,
    "/index.ts": 'export { run as made } from "./run.js";',
    "/orders.ts":
      'import { made } from "./index.js"; export namespace orders { export const list = made; }',
    "/app.ts": ON_ORDERS,
  },
  "import alias in a namespace": {
    "/run.ts": RUN,
    "/orders.ts":
      'import * as all from "./run.js"; export namespace orders { export import list = all.run; }',
    "/app.ts": ON_ORDERS,
  },
  "import alias of the file's own function in a namespace": {
    "/orders.ts": `${RUN} export namespace orders { export import list = run; }`,
    "/app.ts": ON_ORDERS,
  },
  "module required in a namespace": {
    "/run.ts": RUN,
    "/orders.ts":
      'export namespace orders { export const made = require("./run.js"); }',
    "/app.ts": 'import { orders } from "./orders.js"; orders.made.run("open");',
  },
  "global that another file calls": {
    "/orders.ts": `${RUN} declare global { var list: any; } list = run;`,
    "/app.ts": 'import "./orders.js"; globalThis.list("open");',
  },
  "global written as a member of globalThis": {
    "/orders.ts": `${RUN} declare global { var list: any; } globalThis.list = run;`,
    "/app.ts": 'import "./orders.js"; globalThis.list("open");',
  },
  "script variable called by its name": {
    "/orders.ts":
      'function run(state: string) {} var list = run; list("open");',
  },
  "script constant called by its name": {
    "/orders.ts":
      'function run(state: string) {} let list = run; list("open");',
  },
  "script variable": {
    "/orders.ts":
      'function run(state: string) {} var list = run; globalThis.list("open");',
  },
  "script variable with a default": {
    "/orders.ts":
      'function run(state: string) {} var { list = run } = {} as any; globalThis.list("open");',
  },
  "global that a module writes": {
    "/orders.ts": `${RUN} declare global { var list: any; } list = run; globalThis.list("open");`,
  },
  "CommonJS member": {
    "/orders.js": "module.exports.list = function list(state) {};",
    "/app.js": 'const orders = require("./orders"); orders.list("open");',
  },
  "CommonJS class": {
    "/orders.js":
      "class Orders { list(state) {} } module.exports = new Orders();",
    "/app.js": 'const orders = require("./orders"); orders.list("open");',
  },
};

const FORMS: [string, Files][] = [
  ...Object.entries(BY_CALL).flatMap(([app, forms]) =>
    Object.entries(forms).map(([name, orders]): [string, Files] => [
      name,
      { "/orders.ts": orders, "/app.ts": app },
    ]),
  ),
  ...Object.entries(WHOLE),
];

function projectOf(files: Files): Project {
  const project = createTestProject();
  for (const [path, text] of Object.entries(files)) {
    project.createSourceFile(path, text);
  }
  return project;
}

/** What the callers of the function with a `state` parameter pass it. */
function passedAsState(files: Files): string[] {
  const project = projectOf(files);
  const state = project
    .getSourceFiles()
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.Parameter))
    .find((one) => {
      const owner = one.getParent();
      return (
        one.getName() === "state" &&
        (Node.isBodied(owner) ||
          (Node.isBodyable(owner) && owner.getBody() !== undefined))
      );
    });
  const store = new ResolutionStore();
  store.notePossibleCallers(project.getSourceFiles());
  return store
    .argumentsPassedTo(state as Node)
    .map(({ argument }) => argument.getText())
    .sort();
}

const askedRightAway = (files: Files): string[] => {
  vi.spyOn(MemberReferences.prototype, "leave").mockReturnValue(false);
  return passedAsState(files);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the callers of a function that is read as a member", () => {
  it.each(FORMS)("are the same when its reads are left: %s", (_, files) => {
    const left = passedAsState(files);

    expect(left).toEqual(askedRightAway(files));
  });

  it("are found for most of these forms", () => {
    const found = FORMS.filter(([, files]) => passedAsState(files).length > 0);

    expect(found.length).toBeGreaterThan(FORMS.length / 2);
  });
});

describe("the files that a call through a member depends on", () => {
  const CALLERS = ["/app.ts", "/second.ts"];

  /** The files behind what each caller calls, with one store that is asked in the order given. */
  const filesBehind = (project: Project, callers: readonly string[]) => {
    const store = new ResolutionStore();
    return new Map(
      callers.map((caller) => {
        const read = project
          .getSourceFileOrThrow(caller)
          .getFirstDescendantByKindOrThrow(SyntaxKind.PropertyAccessExpression);
        const { reads } = withReadsNoted(() =>
          store.resolveCallableSources(read),
        );
        return [caller, [...reads.files()].sort()];
      }),
    );
  };

  it.each(Object.entries(BY_CALL[ON_ORDERS]))(
    "are the same when another file called it before: %s",
    (_, orders) => {
      const project = projectOf({
        "/orders.ts": orders,
        "/app.ts": ON_ORDERS,
        "/second.ts": ON_ORDERS,
      });

      for (const order of [CALLERS, [...CALLERS].reverse()]) {
        for (const [caller, files] of filesBehind(project, order)) {
          expect(files).toEqual(filesBehind(project, [caller]).get(caller));
          expect(files).toEqual(expect.arrayContaining([caller, "/orders.ts"]));
        }
      }
    },
  );
});
