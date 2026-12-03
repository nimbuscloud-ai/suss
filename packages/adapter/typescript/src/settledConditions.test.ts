// Each test writes the condition of the last `if` inside `check` one way
// production code writes it, and asks whether the condition comes out
// the same on every run.
import { Node } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "./facts/store.js";
import { settledConditionOf } from "./settledConditions.js";

function settled(source: string) {
  const project = createTestProject();
  const file = project.createSourceFile("/repo.ts", source);
  const check = file.getFunctionOrThrow("check");
  const test = check.getDescendants().filter(Node.isIfStatement).at(-1);
  if (test === undefined) {
    throw new Error("check has no if");
  }
  return settledConditionOf(test.getExpression(), new ResolutionStore());
}

const HELPERS = `
interface Order { id: string }
declare const db: { find(id: string): Promise<Order | null> };
function toOrder(row: Order): Order {
  return { id: row.id };
}
`;

describe("a condition that always comes out the same way", () => {
  it("reads every value an awaited helper returns as an object", () => {
    expect(
      settled(`${HELPERS}
async function loadOrder(id: string): Promise<Order> {
  const row = await db.find(id);
  return row ? toOrder(row) : ({} as Order);
}
async function check(id: string) {
  const order = await loadOrder(id);
  if (!order) {}
}`),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  it("reads a const bound to an arrow function", () => {
    expect(
      settled(`
const empty = () => [];
function check() {
  const items = empty();
  if (items) {}
}`),
    ).toMatchObject({ truth: true, every: "truthy" });
  });

  it("reads a literal false", () => {
    expect(
      settled(`
function check() {
  const enabled = false;
  if (enabled) {}
}`),
    ).toMatchObject({ truth: false, every: "falsy" });
  });

  it("reads both arms of a try whose catch also returns an object", () => {
    expect(
      settled(`
function load(): object {
  try {
    return { found: true };
  } catch {
    return {};
  }
}
function check() {
  const found = load();
  if (!found) {}
}`),
    ).toMatchObject({ truth: false, every: "truthy" });
  });

  it.each([
    ["null", "row ??= {};", "truthy"],
    ["null", "row = row ?? {};", "truthy"],
    ["{}", "row ??= null;", "truthy"],
    ['""', "row ||= {};", "truthy"],
    ["{}", "row = row || null;", "truthy"],
    ["{}", "row &&= null;", "falsy"],
    ["null", "row = row && {};", "falsy"],
    ["{}", "(row as any) = null;", "falsy"],
    ["null", "(row as any) = {};", "truthy"],
  ])("reads a name that starts as %s, after %s", (start, write, every) => {
    expect(
      settled(`
function check() {
  let row: any = ${start};
  ${write}
  if (row) {}
}`),
    ).toMatchObject({ truth: every === "truthy", every });
  });

  it.each([
    [
      "returns from each clause",
      `case "a": return {}; default: return { id: 1 };`,
    ],
    [
      "shares a clause between two labels",
      `case "a": case "b": return {}; default: return { id: 1 };`,
    ],
    [
      "breaks out of a switch in a clause",
      `case "a": switch (kind) { default: break; } return {}; default: return { id: 1 };`,
    ],
    [
      "breaks in a function in a clause",
      `case "a": { const run = () => { switch (kind) { default: break; } }; return {}; } default: return { id: 1 };`,
    ],
    ["throws for anything else", `case "a": return {}; default: throw kind;`],
    ["breaks at the end of each clause", `case "a": break; default: break;`],
  ])("reads a helper whose switch %s", (_, clauses) => {
    expect(
      settled(`
function load(kind: string): object {
  switch (kind) {
    ${clauses}
  }
  return {};
}
function check(kind: string) {
  const found = load(kind);
  if (!found) {}
}`),
    ).toMatchObject({ truth: false, every: "truthy" });
  });
});

describe("a condition after a switch that contains a loop", () => {
  it("reads a name from before it", () => {
    expect(
      settled(`
function check(kind: string) {
  const found = {};
  switch (kind) {
    case "a": for (;;) { break; } break;
    default: for (;;) { break; }
  }
  if (!found) {}
}`),
    ).toMatchObject({ truth: false, every: "truthy" });
  });
});

describe("a condition some run could answer the other way", () => {
  const unsettled = (source: string) => expect(settled(source)).toBeNull();

  it("leaves a helper alone when one of its values is unread", () => {
    unsettled(`${HELPERS}
declare function lookup(id: string): Order | null;
async function loadOrder(id: string) {
  const row = await db.find(id);
  return row ? toOrder(row) : lookup(id);
}
async function check(id: string) {
  const order = await loadOrder(id);
  if (!order) {}
}`);
  });

  it("leaves an async helper alone when the call is not awaited", () => {
    unsettled(`
async function loadOrder() {
  return null;
}
function check() {
  const order = loadOrder();
  if (order) {}
}`);
  });

  it("leaves a generator alone", () => {
    unsettled(`
function* orders() {
  return null;
}
function check() {
  const order = orders();
  if (order) {}
}`);
  });

  it.each([
    ["in a branch", "if (flag) { order = null; }"],
    ["in an inline branch", "flag && (order = null);"],
    ["in a pattern", "[order] = rows;"],
    ["in an object pattern", "({ order } = rows[0]);"],
    ["in a loop", "while (flag) { order = null; break; }"],
    ["by a loop's head", "for (order of rows) {}"],
    ["in a callback", "rows.forEach((row) => { order = row; });"],
    [
      "in a block a label breaks out of",
      "out: { if (flag) break out; order = null; }",
    ],
    [
      "in a try that catches",
      "try { order = null; rows.pop(); order = {}; } catch {}",
    ],
    [
      "in a try that cleans up",
      "try { order = null; } finally { if (!order) {} }",
    ],
    ["in a catch", "try { rows.pop(); } catch { order = null; }"],
    ["in a switch", "switch (flag) { case true: order = null; break; }"],
    [
      "in a clause that breaks early",
      "switch (flag) { case true: if (rows) break; order = {}; break; default: order = {}; } if (flag) { order = null; }",
    ],
    ["by a second var", "{ var order: object | null = null; }"],
  ])("leaves a name written again %s alone", (_, write) => {
    unsettled(`
function check(flag: boolean, rows: any[]) {
  let order: object | null = {};
  ${write}
  if (!order) {}
}`);
  });

  it("leaves a name a try writes alone, read in its cleanup", () => {
    unsettled(`
function check(rows: any[]) {
  let order: object | null = {};
  try { order = rows.pop(); } finally { if (!order) {} }
}`);
  });

  it.each([
    [
      "a loop writes after the test",
      "while (flag) { if (found) {} found = null; }",
    ],
    [
      "a loop writes before it goes round again",
      "for (const row of rows) { if (found) {} if (row) { found = null; } }",
    ],
    ["a loop's step writes", "for (;; found = null) { if (found) {} }"],
    [
      "a loop's test writes",
      "do { if (found) {} } while ((found = rows.pop()));",
    ],
    [
      "a later line writes, read in a function",
      "use(() => { if (found) {} }); found = null;",
    ],
    [
      "a later line writes, read in a declared function",
      "found = null; use(run); function run() { if (found) {} }",
    ],
    ["the left of the test writes", "if (use((found = null)) || found) {}"],
    ["the right of an && writes", "if (flag && (found = null)) {}"],
    ["the test writes itself", "if ((found = rows.pop())) {}"],
    ["the test adds to", "if (found++) {}"],
  ])("leaves a local %s alone", (_, body) => {
    unsettled(`
declare function use(...values: any[]): any;
function check(flag: boolean, rows: any[]) {
  let found: any = {};
  ${body}
}`);
  });

  it.each([
    "use(flag);",
    "flag && use(rows);",
    "flag ? (other = null) : 0;",
    "for (const row of [(other = rows)]) {}",
    "const { a = (other = null) } = rows[0];",
  ])("reads a local that %s does not write", (written) => {
    expect(
      settled(`
declare function use(...values: any[]): any;
function check(flag: boolean, rows: any[], other: any) {
  let found: any = {};
  ${written}
  if (found) {}
}`),
    ).toMatchObject({ truth: true, every: "truthy" });
  });

  describe.each([
    ["the right of an &&", "flag && (PLACE = VALUE);"],
    ["the left of an &&", "(PLACE = VALUE) && flag;"],
    ["the right of an ||", "flag || (PLACE = VALUE);"],
    ["the right of a ??", "rows ?? (PLACE = VALUE);"],
    ["an arm of a ternary", "flag ? (PLACE = VALUE) : 0;"],
    ["the test of a ternary", "(PLACE = VALUE) ? 1 : 0;"],
    ["a comma", "rows.pop(), (PLACE = VALUE);"],
    ["the left of a comma", "(PLACE = VALUE), rows.pop();"],
    ["a call's argument", "use((PLACE = VALUE));"],
    ["a spread argument", "use(...[(PLACE = VALUE)]);"],
    ["a constructor's argument", "new Set([(PLACE = VALUE)]);"],
    ["the callee of a call", "(flag ? use : (PLACE = VALUE))(rows);"],
    ["an optional call's argument", "rows?.push((PLACE = VALUE));"],
    ["an index", "rows[(PLACE = VALUE)];"],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: TypeScript source
    ["a template", "`${(PLACE = VALUE)}`;"],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: TypeScript source
    ["a tagged template", "use`${(PLACE = VALUE)}`;"],
    ["an array literal", "[(PLACE = VALUE)];"],
    ["an object literal", "({ a: (PLACE = VALUE) });"],
    ["a computed key", "({ [(PLACE = VALUE) as any]: 1 });"],
    ["an object literal's spread", "({ ...(PLACE = VALUE) });"],
    ["a declaration", "const kept = (PLACE = VALUE);"],
    ["a second assignment", "other = PLACE = VALUE;"],
    ["a field's assignment", "rows[0] = PLACE = VALUE;"],
    ["a not", "!(PLACE = VALUE);"],
    ["a typeof", "typeof (PLACE = VALUE);"],
    ["a void", "void (PLACE = VALUE);"],
    ["an await", "await (PLACE = VALUE);"],
    ["a comparison", "(PLACE = VALUE) === other;"],
    ["an if's head", "if ((PLACE = VALUE)) { rows.pop(); }"],
    ["an else if's head", "if (flag) {} else if ((PLACE = VALUE)) {}"],
    ["a while's head", "while ((PLACE = VALUE)) { break; }"],
    ["a while's head, after a test", "while (flag && (PLACE = VALUE)) {}"],
    ["a do's head", "do { rows.pop(); } while ((PLACE = VALUE));"],
    ["a for's first part", "for (PLACE = VALUE; flag; ) { break; }"],
    ["a for's test", "for (; (PLACE = VALUE); ) { break; }"],
    ["a for's step", "for (; flag; PLACE = VALUE) { rows.pop(); }"],
    ["what a for goes over", "for (const row of [(PLACE = VALUE)]) {}"],
    ["what a for goes over by key", "for (const key in (PLACE = VALUE)) {}"],
    ["a switch's head", "switch ((PLACE = VALUE)) { default: }"],
    ["a case", "switch (other) { case (PLACE = VALUE): }"],
    ["a return", "if (flag) { return (PLACE = VALUE); }"],
    ["a caught throw", "try { if (flag) { throw (PLACE = VALUE); } } catch {}"],
    ["a pattern's default", "const { a = (PLACE = VALUE) } = rows[0];"],
    ["a list pattern's default", "const [a = (PLACE = VALUE)] = rows;"],
    [
      "a pattern's default in an assignment",
      "({ a: other = (PLACE = VALUE) } = rows[0]);",
    ],
    ["a parameter's default", "use((a = (PLACE = VALUE)) => a);"],
    ["a pattern's target", "({ a: PLACE } = { a: VALUE });"],
    ["a pattern's target with a default", "({ a: PLACE = VALUE } = rows[0]);"],
    ["a list pattern's target", "[PLACE] = [VALUE];"],
    ["a list pattern's rest", "[...PLACE] = rows as any;"],
    ["a nested pattern's target", "({ a: [PLACE] } = { a: [VALUE] });"],
    ["what a pattern is read from", "const [a] = [(PLACE = VALUE)];"],
    ["a for's variable", "for (PLACE of [VALUE]) {}"],
    ["a for's variable by key", "for (PLACE in rows) {}"],
    ["a for's pattern", "for ({ a: PLACE } of [{ a: VALUE }]) {}"],
    ["a class's field", "new (class { a = (PLACE = VALUE); })();"],
    ["a class's static block", "class Kept { static { PLACE = VALUE; } }"],
    ["a class's heritage", "class Kept extends use((PLACE = VALUE)) {}"],
    ["a function called in place", "(() => { PLACE = VALUE; })();"],
    ["a function kept and called", "const run = () => (PLACE = VALUE); run();"],
    ["a declared function", "function run() { PLACE = VALUE; } run();"],
    ["a compound assignment", "flag && (PLACE &&= VALUE);"],
  ])("written in %s", (_, write) => {
    const body = (place: string, value: string) =>
      write.replaceAll("PLACE", place).replaceAll("VALUE", value);

    const local = (start: string, written: string) => `
declare function use(...values: any[]): any;
async function check(flag: boolean, rows: any[], other: any) {
  ${start}
  ${written}
  if (found) {}
}`;

    it("is TypeScript", () => {
      const project = createTestProject();
      const file = project.createSourceFile(
        "/repo.ts",
        local("let found: any = {};", body("found", "null")),
      );
      expect(project.getProgram().getSyntacticDiagnostics(file)).toEqual([]);
    });

    it.each([
      ["starts as an object", "let found: any = {};", "null"],
      ["starts as null", "let found: any = null;", "{}"],
      ["starts with no value", "let found: any;", "{}"],
      ["a branch declares", "if (flag) { var found: any = {}; }", "{}"],
    ])("leaves a local that %s alone", (_, start, value) => {
      unsettled(local(start, body("found", value)));
    });

    it("leaves a local a helper gives back alone", () => {
      unsettled(`
declare function use(...values: any[]): any;
declare const rows: any[];
async function load(flag: boolean, other: any) {
  let found: any = {};
  ${body("found", "null")}
  return found;
}
async function check(flag: boolean) {
  const found = await load(flag, rows);
  if (found) {}
}`);
    });

    it.each([
      ["0", "found++"],
      ["1", "--found"],
      ["1", "found -= 1"],
      ["0", "found ||= 1"],
    ])("leaves a number that starts as %s, with %s, alone", (start, step) => {
      const counted = body("found", start).replace(`found = ${start}`, step);
      unsettled(local(`let found: any = ${start};`, counted));
    });

    it("leaves a field alone", () => {
      unsettled(`
declare function use(...values: any[]): any;
async function check(flag: boolean, rows: any[], other: any) {
  const box: any = { found: {} };
  ${body("box.found", "null")}
  if (box.found) {}
}`);
    });

    it("leaves a field a helper gives back alone", () => {
      unsettled(`
declare function use(...values: any[]): any;
declare const flag: boolean, rows: any[], other: any;
async function load() {
  const box: any = { found: {} };
  ${body("box.found", "null")}
  return box.found;
}
async function check() {
  const found = await load();
  if (found) {}
}`);
    });
  });

  describe.each([
    ["row ??= other;", "other"],
    ["row ||= other;", "other"],
    ["row &&= other;", "other"],
    ["row = row ?? other;", "other"],
    ["row = row || other;", "other"],
    ["row = row && other;", "other"],
    ["row += other;", "other"],
  ])(
    "leaves a name given a new value from its old one alone, with %s",
    (write, fallback) => {
      it.each(["other", "{}", "null", '""'])("and %s", (value) => {
        const written = write.replace(fallback, value);
        unsettled(`
function check(row: any, other: any) {
  ${written}
  if (!row) {}
}`);
        unsettled(`
declare function load(): any;
function check(other: any) {
  let row = load();
  ${written}
  if (!row) {}
}`);
        unsettled(`
function check(flag: boolean, other: any) {
  let row: any = flag ? {} : null;
  if (flag) { ${written} }
  if (!row) {}
}`);
      });
    },
  );

  it("leaves a name an increment writes alone", () => {
    unsettled(`
function check() {
  let count = 0;
  count++;
  if (count) {}
}`);
  });

  it("leaves a shadowed name alone", () => {
    unsettled(`
function check() {
  const order = {};
  {
    const order = null;
  }
  if (!order) {}
}`);
  });

  it("leaves a destructured name alone", () => {
    unsettled(`
function load() {
  return { order: {} };
}
function check() {
  const { order } = load();
  if (!order) {}
}`);
  });

  it("leaves a method call alone", () => {
    unsettled(`
class Orders {
  load() {
    return {};
  }
  check() {}
}
function check(orders: Orders) {
  const order = orders.load();
  if (!order) {}
}`);
  });

  it("leaves a function reached through a wrapper alone", () => {
    unsettled(`
declare function wrap<T>(fn: T): T;
const load = wrap(() => ({}));
function check() {
  const order = load();
  if (!order) {}
}`);
  });

  it("leaves a try alone when its catch can return null", () => {
    unsettled(`
function load(): object | null {
  try {
    return {};
  } catch {
    return null;
  }
}
function check() {
  const found = load();
  if (!found) {}
}`);
  });

  it("leaves a function with a this parameter alone", () => {
    unsettled(`
function load(this: unknown, found: object | null) {
  return found;
}
function check() {
  const order = load(null);
  if (order) {}
}`);
  });

  it("leaves a try alone when its finally returns", () => {
    unsettled(`
function load(): object | null {
  try {
    return {};
  } finally {
    return null;
  }
}
function check() {
  const found = load();
  if (!found) {}
}`);
  });

  it("leaves a parameter with a default alone, since passing undefined gets the default", () => {
    unsettled(`
function load(found: object | undefined = {}) {
  return found;
}
function check() {
  const order = load(undefined);
  if (order) {}
}`);
  });

  it.each([
    ["has no default", `case "a": return {};`],
    [
      "has no default and a last clause with no body",
      `case "a": return {}; case "b":`,
    ],
    [
      "breaks out early",
      `case "a": if (other) { break; } return {}; default: return {};`,
    ],
    [
      "breaks out early of a block",
      `case "a": { if (other) { break; } return {}; } default: return {};`,
    ],
    [
      "breaks out early in its default",
      `case "a": return {}; default: if (other) break; return {};`,
    ],
    [
      "falls into a clause that breaks",
      `case "a": if (other) { return {}; } default: break;`,
    ],
    [
      "breaks and has a default that returns",
      `case "a": break; default: return {};`,
    ],
  ])("leaves a helper alone when its switch %s", (_, clauses) => {
    unsettled(`
function load(kind: string, other: boolean): object | null {
  switch (kind) {
    ${clauses}
  }
  return null;
}
function check(kind: string, other: boolean) {
  const found = load(kind, other);
  if (!found) {}
}`);
  });

  it("leaves a parameter alone", () => {
    unsettled(`
function check(order: object) {
  if (!order) {}
}`);
  });

  it("leaves a name from outside the function alone", () => {
    unsettled(`
const EMPTY = {};
function check() {
  if (!EMPTY) {}
}`);
  });
});
