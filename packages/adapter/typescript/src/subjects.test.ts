import path from "node:path";

import { Node, Project, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject, testCompilerOptions } from "@suss/test-project";

import { ResolutionStore } from "./facts/store.js";
import { withUnitCalls } from "./resolve/unitCalls.js";
import { resolveSubject as subjectIn } from "./subjects.js";

import type { Expression } from "ts-morph";

/** The functions around an expression, nearest first. */
function functionsAround(expr: Expression): Node[] {
  return expr
    .getAncestors()
    .filter(
      (node) =>
        Node.isFunctionLikeDeclaration(node) || Node.isFunctionExpression(node),
    );
}

/** The subject of an expression in the body of the outermost function around it. */
function resolveSubject(expr: Expression) {
  return subjectIn(expr, functionsAround(expr).at(-1) ?? expr.getSourceFile());
}

/** The same when the unit is the nearest function around it, such as a handler written into a call. */
function subjectInNearest(expr: Expression) {
  return subjectIn(expr, functionsAround(expr).at(0) ?? expr.getSourceFile());
}

const FIXTURES_DIR = path.resolve(__dirname, "../../../../fixtures/subjects");

// One project for every fixture in this file. Each fixture has its own
// path, so nothing here collides.
const fixtures = new Project({ compilerOptions: testCompilerOptions });

function loadFixture(filename: string) {
  return fixtures.addSourceFileAtPath(path.join(FIXTURES_DIR, filename));
}

/**
 * Get the condition expression from the first IfStatement inside a named function.
 * This is the expression used as the if-condition.
 */
function getFirstIfCondition(
  sourceFile: ReturnType<typeof loadFixture>,
  funcName: string,
): Expression {
  const decl = sourceFile.getFunction(funcName);
  if (decl === undefined) {
    throw new Error(`Function "${funcName}" not found`);
  }
  const ifStmt = decl.getDescendantsOfKind(SyntaxKind.IfStatement)[0];
  if (ifStmt === undefined) {
    throw new Error(`No if statement found in "${funcName}"`);
  }
  return ifStmt.getExpression();
}

/**
 * Get the first BinaryExpression's left and right sub-expressions from a function.
 */
function getBinaryExprParts(
  sourceFile: ReturnType<typeof loadFixture>,
  funcName: string,
): { left: Expression; right: Expression } {
  const condition = getFirstIfCondition(sourceFile, funcName);
  if (!Node.isBinaryExpression(condition)) {
    throw new Error(`Expected BinaryExpression in "${funcName}"`);
  }
  return { left: condition.getLeft(), right: condition.getRight() };
}

const sourceFile = loadFixture("fixture-subjects.ts");

// ---------------------------------------------------------------------------
// Parameter → input
// ---------------------------------------------------------------------------

describe("resolveSubject: parameter identifier", () => {
  it("simple param resolves to input", () => {
    const cond = getFirstIfCondition(sourceFile, "paramSimple");
    const result = resolveSubject(cond);
    expect(result).toEqual({ type: "input", inputRef: "userId", path: [] });
  });

  it("param.property resolves to derived(input, propertyAccess)", () => {
    // req.user.id: outermost expression is elementAccess chain
    const condition = getFirstIfCondition(sourceFile, "paramPropertyAccess");
    const result = resolveSubject(condition);
    expect(result).toEqual({
      type: "derived",
      from: {
        type: "derived",
        from: { type: "input", inputRef: "req", path: [] },
        derivation: { type: "propertyAccess", property: "user" },
      },
      derivation: { type: "propertyAccess", property: "id" },
    });
  });
});

// ---------------------------------------------------------------------------
// Local variable from call → dependency
// ---------------------------------------------------------------------------

describe("resolveSubject: local variable from call", () => {
  it("const user = db.findUser(id) → dependency", () => {
    const cond = getFirstIfCondition(sourceFile, "localFromCall");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "dependency",
      name: "db.findUser",
      accessChain: [],
    });
  });

  it("const user = await db.findUser(id) → dependency (unwrap await)", () => {
    const cond = getFirstIfCondition(sourceFile, "localFromAwaitCall");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "dependency",
      name: "db.findUser",
      accessChain: [],
    });
  });
});

// ---------------------------------------------------------------------------
// Destructured from await call → derived
// ---------------------------------------------------------------------------

describe("resolveSubject: destructured binding", () => {
  it("const { user } = await db.findUser(id) → derived(dependency, destructured)", () => {
    const cond = getFirstIfCondition(sourceFile, "destructuredFromAwait");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "derived",
      from: { type: "dependency", name: "db.findUser", accessChain: [] },
      derivation: { type: "destructured", field: "user" },
    });
  });

  it("const { token } = getAuth(req) → derived(dependency, destructured)", () => {
    const cond = getFirstIfCondition(sourceFile, "destructuredFromCall");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "derived",
      from: { type: "dependency", name: "getAuth", accessChain: [] },
      derivation: { type: "destructured", field: "token" },
    });
  });

  /** The subject of a test on `label`, which the pattern takes out of `load()` or out of a name set to it. */
  function subjectOfLabel(declaration: string) {
    const file = createTestProject().createSourceFile(
      "/probe.ts",
      `declare function load(): any;
       export function probe() {
         ${declaration}
         if (label) return 1;
         return 2;
       }`,
    );
    return resolveSubject(getFirstIfCondition(file, "probe"));
  }

  const loaded = { type: "dependency", name: "load", accessChain: [] };

  it.each([
    ["a rename", "const { id: label } = load();"],
    ["a quoted key", 'const { "id": label } = load();'],
    ["a rename off a name", "const row = load(); const { id: label } = row;"],
  ])("reads the property %s takes", (_, declaration) => {
    expect(subjectOfLabel(declaration)).toEqual({
      type: "derived",
      from: loaded,
      derivation: { type: "destructured", field: "id" },
    });
  });

  it("reads a nested pattern one property at a time", () => {
    expect(subjectOfLabel("const { owner: { id: label } } = load();")).toEqual({
      type: "derived",
      from: {
        type: "derived",
        from: loaded,
        derivation: { type: "destructured", field: "owner" },
      },
      derivation: { type: "destructured", field: "id" },
    });
  });

  it.each([
    ["the rest of an object", "const { id, ...label } = load();"],
    ["a computed key", 'const { ["id"]: label } = load();'],
    ["a position", "const [label] = load();"],
    ["a position in an object", "const { items: [label] } = load();"],
    ["a property of a position", "const [{ id: label }] = load();"],
  ])("leaves a name that takes %s unresolved", (_, declaration) => {
    expect(subjectOfLabel(declaration)).toEqual({
      type: "unresolved",
      sourceText: "label",
    });
  });
});

// ---------------------------------------------------------------------------
// A name written again
// ---------------------------------------------------------------------------

describe("resolveSubject: a name written again", () => {
  /** The subject of a test on `row`, after the statements a function with that parameter list starts with. */
  function subjectOfRow(body: string, parameters = "") {
    const file = createTestProject().createSourceFile(
      "/probe.ts",
      `declare function load(id?: string): any;
       declare function other(): any;
       declare const flag: boolean;
       export function probe(${parameters}) {
         ${body}
         if (row) return 1;
         return 2;
       }`,
    );
    const test = file
      .getFunctionOrThrow("probe")
      .getDescendantsOfKind(SyntaxKind.IfStatement)
      .find((one) => one.getExpression().getText() === "row");
    if (test === undefined) {
      throw new Error("probe tests no row");
    }
    return resolveSubject(test.getExpression());
  }

  const loaded = { type: "dependency", name: "load", accessChain: [] };

  it.each([
    ["nothing writes it again", "let row = load();"],
    ["a retry makes the same call", 'let row = load(); row = load("b");'],
    [
      "a branch makes the same call",
      "let row = load(); if (flag) { row = load(); }",
    ],
    [
      "the name written is another one, in a block",
      "let row = load(); { let row; row = 1; }",
    ],
  ])("reads the call it is set to when %s", (_, body) => {
    expect(subjectOfRow(body)).toEqual(loaded);
  });

  it.each([
    ["is set to another call", "let row = load(); row = other();"],
    ["is set in a branch", "let row = load(); if (flag) { row = other(); }"],
    ["is set to a literal", "let row = load(); row = null;"],
    [
      "is set in a callback",
      "let row = load(); load().then(() => { row = 1; });",
    ],
    ["is set in a pattern", "let row = load(); [row] = other();"],
    ["is set by a loop's head", "let row = load(); for (row of other()) {}"],
    ["is combined with something", "let row = load(); row += 1;"],
    ["is set off itself", "let row = load(); row = row.next;"],
    ["falls back to something", "let row = load(); row = row || {};"],
    [
      "is taken out of a pattern and set",
      "let { row } = load(); row = other();",
    ],
  ])("leaves a name that %s unresolved", (_, body) => {
    expect(subjectOfRow(body)).toEqual({
      type: "unresolved",
      sourceText: "row",
    });
  });

  it.each([
    ["nothing writes it", ""],
    ["a field of it is written", "row.id = 1;"],
  ])("reads a parameter as an input when %s", (_, body) => {
    expect(subjectOfRow(body, "row: any")).toEqual({
      type: "input",
      inputRef: "row",
      path: [],
    });
  });

  // The fallback decides a test on the name: after `row = row || {}`,
  // `if (!row)` can't be true, whatever the caller passed.
  it.each([
    "row = other();",
    "row = row || {};",
    "row = row ?? other();",
    "row = row && other();",
    "row ||= {};",
    "row ??= other();",
    "row &&= other();",
    "row += 1;",
  ])("leaves a parameter or a local written by %s unresolved", (write) => {
    const unresolved = { type: "unresolved", sourceText: "row" };
    expect(subjectOfRow(write, "row: any")).toEqual(unresolved);
    expect(subjectOfRow(`let row = load(); ${write}`)).toEqual(unresolved);
  });

  it("reads a name set off another name written again as that name's call", () => {
    expect(
      subjectOfRow("let first = load(); first = load(); const row = first;"),
    ).toEqual(loaded);
  });

  it("stops at two names that a loop sets off each other", () => {
    const body =
      "let next = load(); let row = next; for (;;) { next = row; row = next; }";
    expect(subjectOfRow(body)).toEqual({
      type: "unresolved",
      sourceText: "row",
    });
  });
});

describe("resolveSubject: a name read before it is written again", () => {
  /** The subject of each argument passed to `seen`, in the order they are written. */
  function subjectsIn(
    source: string,
    others: Record<string, string> = {},
    subjectOf = resolveSubject,
  ) {
    const project = createTestProject();
    for (const [name, text] of Object.entries(others)) {
      project.createSourceFile(name, text);
    }
    const file = project.createSourceFile("/probe.ts", source);
    expect(project.getProgram().getSyntacticDiagnostics(file)).toEqual([]);
    return file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((call) => call.getExpression().getText() === "seen")
      .map((call) => subjectOf(call.getArguments()[0] as Expression));
  }

  function subjectsSeen(
    body: string,
    parameters = "",
    subjectOf = resolveSubject,
  ) {
    return subjectsIn(
      `
      declare function load(id?: string): any;
      declare function other(value?: any): any;
      declare function seen(value: any): any;
      declare const flag: any, rows: any;
      export function probe(${parameters}) {
        ${body}
      }`,
      {},
      subjectOf,
    );
  }

  const loaded = { type: "dependency", name: "load", accessChain: [] };
  const passed = { type: "input", inputRef: "row", path: [] };
  const unresolved = { type: "unresolved", sourceText: "row" };

  // Each is run with `row` as a local and as a parameter.
  const BEFORE = [
    "seen(row); row = null;",
    "if (seen(row)) { row = other(); }",
    "if (!seen(row)) row = other();",
    "if (flag) { if (seen(row)) return 1; } row = null;",
    "seen(row) && (row = other());",
    "seen(row) ?? (row = other());",
    "seen(row) ? (row = other()) : 0;",
    "seen(row), (row = other());",
    "other(seen(row), (row = null));",
    "other({ a: seen(row), b: (row = null) });",
    "seen(row)[(row = other())];",
    "flag[seen(row)] = row = null;",
    "[seen(row)] === (row = null);",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: TypeScript source
    "`${seen(row)} ${(row = null)}`;",
    "row = seen(row);",
    "row = other(seen(row));",
    "row += seen(row);",
    "row ??= seen(row);",
    "(row as any) = seen(row);",
    "({ row } = seen(row));",
    "[row] = seen(row);",
    "seen(row); row++;",
    "seen(row); [row] = rows;",
    "seen(row); for (row of rows) {}",
    "seen(row); while (flag) { row = other(); }",
    "seen(row); do { row = other(); } while (row);",
    "seen(row); for (; row; row = row.next) {}",
    "seen(row); for (row = other(); flag; ) {}",
    "while (seen(row)) { break; } row = null;",
    "for (const one of rows) { if (seen(row)) continue; } row = null;",
    "for (const one of rows) { if (seen(row)) { row = other(); return row; } }",
    "for (const one of rows) { if (seen(row)) { row = other(); break; } }",
    "for (const one of rows) { if (seen(row)) { row = other(); throw row; } }",
    "while (seen(row)) { row = other(); break; }",
    "for (; seen(row); ) { row += 1; break; }",
    "for (;;) { if (seen(row)) { ({ row } = rows); break; } }",
    "for (;;) { if (seen(row)) { row++; break; } }",
    "for (;;) { if (seen(row)) { flag && (row = other()); break; } }",
    "for (;;) { for (;;) { if (seen(row)) { row = other(); return row; } } }",
    "for (;;) { switch (flag) { case 1: if (seen(row)) { row = 1; return row; } } }",
    "for (;;) { switch (flag) { case 1: seen(row); row = 1; return row; } }",
    "try { for (;;) { if (seen(row)) { row = other(); throw row; } } } catch {}",
    "switch (seen(row)) { case 1: row = null; }",
    "switch (flag) { case 1: seen(row); break; default: row = null; }",
    "switch (flag) { case seen(row): row = null; }",
    "switch (flag) { case seen(row): break; case (row = 1): }",
    "switch (flag) { case 1: seen(row) } row = null;",
    "switch (flag) { case 1: switch (rows) { case seen(row): row = null; } }",
    "try { seen(row); } catch { row = null; }",
    "try { seen(row); row = other(); } catch {}",
    "try { seen(row); } finally { row = null; }",
    "out: { if (seen(row)) break out; row = other(); }",
    "const { a = seen(row) } = flag; row = null;",
    "const { [seen(row)]: a = (row = null) } = flag;",
    "const { a = seen(row), b = (row = null) } = flag;",
    "let a = seen(row), b = (row = null);",
    "const kept = { a: [seen(row)] }; row = null;",
    "return seen(row) || (row = other());",
  ];

  it.each(BEFORE)("keeps what the name starts as, in %s", (body) => {
    expect(subjectsSeen(`let row = load(); ${body}`)).toEqual([loaded]);
    expect(
      subjectsSeen(`const start = load(); let row = start; ${body}`),
    ).toEqual([loaded]);
    expect(subjectsSeen(`var row = load(); ${body}`)).toEqual([loaded]);
    expect(subjectsSeen(body, "row: any")).toEqual([passed]);
    expect(subjectsSeen(`let { row } = load(); ${body}`)).toEqual([
      {
        type: "derived",
        from: loaded,
        derivation: { type: "destructured", field: "row" },
      },
    ]);
  });

  it.each([
    "(row = other()) && seen(row);",
    "if ((row = other()) && seen(row)) {}",
    "(row = null), seen(row);",
    "other((row = null), seen(row));",
    "row = other(); seen(row);",
    "if (flag) { row = other(); } seen(row);",
    "for (; seen(row); row = row.next) {}",
    "for (; flag; row = other()) { seen(row); }",
    "for (row = other(); seen(row); ) {}",
    "while (seen(row)) { row = row.next; }",
    "while (flag) { if (seen(row)) {} row = other(); }",
    "do { row = other(); } while (seen(row));",
    "do { seen(row); row = other(); } while (flag);",
    "do { seen(row); } while ((row = other()));",
    "for (row of rows) { seen(row); }",
    "for (row in rows) { seen(row); }",
    "for (row of seen(row)) {}",
    "for (;;) { switch (flag) { case 1: seen(row); break; default: row = 1; } }",
    "outer: for (;;) { for (;;) { if (seen(row)) continue outer; break; } row = 1; }",
    "for (const one of rows) { if (seen(row)) { row = other(); } }",
    "for (const one of rows) { if (seen(row)) { row = other(); continue; } }",
    "for (const one of rows) { if (seen(row)) { row = other(); if (flag) continue; return row; } }",
    "for (const one of rows) { if (seen(row) && (row = other())) return row; }",
    "for (const one of rows) { if (seen(row)) { if ((row = other())) continue; return row; } }",
    "for (const one of rows) { if (seen(row)) { while ((row = other())) continue; break; } }",
    "for (const one of rows) { if (seen(row)) { if (flag) row = other(); else return row; } }",
    "for (const one of rows) { try { if (seen(row)) { row = other(); return row; } } catch {} }",
    "for (const one of rows) { try { seen(row); row = other(); throw row; } catch {} }",
    "for (const one of rows) { try { seen(row); row = other(); return row; } finally { continue; } }",
    "for (;;) { switch (flag) { case 1: seen(row); row = 1; break; } }",
    "for (;;) { seen(row); for (;;) { row = 1; break; } }",
    "for (;;) { for (;;) { if (seen(row)) { row = 1; break; } } }",
    "for (;;) { try { for (;;) { if (seen(row)) { row = 1; throw row; } } } catch {} }",
    "outer: for (;;) { for (;;) { if (seen(row)) { row = 1; continue outer; } } }",
    "for (;;) { seen(row); for (row of rows) break; }",
    "for (;;) { seen(row); row = other(); break; row = 1; }",
    "for (const one of rows) { const kept = row; seen(row); row = one; }",
    "const run = () => { row = null; }; run(); seen(row);",
    "function run() { row = null; } run(); seen(row);",
    "seen(row); const run = () => { row = null; };",
    "seen(row); function run() { row = null; }",
    "const run = () => seen(row); row = null; run();",
    "function run() { seen(row); } row = null; run();",
    "rows.map(() => { seen(row); row = null; });",
    "const box = { get a() { return seen(row); } }; row = null; box.a;",
    "const box = { a() { return seen(row); } }; row = null; box.a();",
    "class Box { a = seen(row); } row = null; new Box();",
    "new (class { a = (row = null); })(); seen(row);",
    "class Box { static { seen(row); row = null; } }",
    "switch (flag) { default: seen(row); break; case (row = 1): }",
    "switch (flag) { case 1: seen(row); break; case (row = 1): }",
    "switch (flag) { default: { seen(row); } case 1: break; case other((row = 1)): }",
    "switch (flag) { default: switch (rows) { case seen(row): } break; case (row = 1): }",
    "const { a = seen(row) } = (row = other());",
    "const { a: { b = seen(row) } } = (row = other());",
    "const { a: { b = seen(row) } = (row = other()) } = flag;",
    "const { [seen(row)]: a } = (row = other());",
    "const [a = seen(row)] = [(row = other())];",
    "let kept; ({ a: kept = seen(row) } = (row = other()));",
    "let kept; ({ a: { b: kept = seen(row) } = (row = other()) } = flag);",
    "let kept; ({ [seen(row)]: kept } = (row = other()));",
    "[flag[seen(row)]] = [(row = null)];",
    "([flag[seen(row)]] as any) = [(row = null)];",
    "[row, flag.kept = seen(row)] = rows;",
    "({ row, kept: flag.kept = seen(row) } = rows);",
    "[row = seen(row)] = rows;",
    "row = (row = other()) && seen(row);",
    "try { row = other(); } catch { seen(row); }",
  ])("leaves the name unresolved, in %s", (body) => {
    expect(subjectsSeen(`let row = load(); ${body}`)).toEqual([unresolved]);
    expect(subjectsSeen(`var row = load(); ${body}`)).toEqual([unresolved]);
    expect(subjectsSeen(body, "row: any")).toEqual([unresolved]);
  });

  it("keeps the first test of a name and leaves the one after the write", () => {
    expect(
      subjectsSeen(`
        let row = rows.get(flag);
        if (seen(row) === undefined) { row = other(); }
        if (seen(row).ready) { return 1; }`),
    ).toEqual([
      { type: "dependency", name: "rows.get", accessChain: [] },
      unresolved,
    ]);
  });

  it("reads another name set off it before the write as what it starts as", () => {
    expect(
      subjectsSeen(
        "let row = load(); const kept = row; row = null; seen(kept);",
      ),
    ).toEqual([loaded]);
    expect(
      subjectsSeen(
        "let row = load(); row = null; const kept = row; seen(kept);",
      ),
    ).toEqual([{ type: "unresolved", sourceText: "kept" }]);
  });

  it.each([
    "row = null;",
    "for (const one of rows) { row = one; }",
    "rows.map(() => { row = null; });",
  ])("leaves a name set off it unresolved in a loop with %s", (write) => {
    expect(
      subjectsSeen(
        `let row = load(); while (flag) { const kept = row; seen(kept); ${write} }`,
      ),
    ).toEqual([{ type: "unresolved", sourceText: "kept" }]);
  });

  it.each([
    "for (const one of rows) { BODY }",
    "for (const key in rows) { BODY }",
    "for (let at = 0; at < 3; at++) { BODY }",
    "while (flag) { BODY }",
    "do { BODY } while (flag);",
    "for (;;) { if (flag) { BODY } }",
    "for (;;) { try { BODY } catch {} }",
    "for (;;) { switch (flag) { case 1: BODY } }",
    "outer: for (;;) { for (;;) { BODY if (flag) continue outer; } }",
    "rows.map(() => { BODY });",
    "const run = function () { BODY };",
    "class Box { run() { BODY } }",
  ])("keeps a name declared each time, in %s", (around) => {
    const body = "let row = load(); if (seen(row)) { } row = null;";
    expect(subjectsSeen(around.replace("BODY", body))).toEqual([loaded]);
  });

  describe.each([
    "rows.map((ROW) => { BODY });",
    "rows.find(function (ROW) { BODY });",
    "rows.forEach((ROW, at) => { BODY });",
    "rows.reduce((kept, ROW) => { BODY }, {});",
    "other((ROW = load()) => { BODY });",
    "other(((ROW) => { BODY }) as any);",
    "other(async (...ROW) => { BODY });",
    "new Set((ROW) => { BODY });",
    "((ROW) => { BODY })(load());",
    'other("/orders", async (ROW, res) => { BODY });',
    "const Row = React.forwardRef((ROW, ref) => { BODY });",
    "const find = cache(async (id, ROW) => { BODY });",
    "const run = (ROW) => { BODY };",
    "function run(ROW) { BODY }",
    "class Box { run(ROW) { BODY } }",
    "const box = { run(ROW) { BODY } };",
  ])("a parameter of %s", (around) => {
    const PATTERNS = ["row", "{ row }", "[row]", "{ a: { row } }"];
    const written = (pattern: string, body: string) =>
      around.replace("BODY", body).replace("ROW", pattern);
    const body = "if (seen(row)) { }";

    it.each(["row", "{ row }"])(
      "is an input when that is the unit, as %s",
      (pattern) => {
        const again = written(pattern, `${body} row = null;`);
        expect(subjectsSeen(again, "", subjectInNearest)).toEqual([passed]);
      },
    );

    it.each(PATTERNS)(
      "is what it is without the write when that is the unit, as %s",
      (pattern) => {
        const once = written(pattern, body);
        const again = written(pattern, `${body} row = null;`);
        expect(subjectsSeen(again, "", subjectInNearest)).toEqual(
          subjectsSeen(once, "", subjectInNearest),
        );
      },
    );

    it.each(PATTERNS)("is unresolved in another unit, as %s", (pattern) => {
      const again = written(pattern, `${body} row = null;`);
      expect(subjectsSeen(again)).toEqual([unresolved]);
    });
  });

  it("leaves what a component's callback is passed unresolved", () => {
    const [subject] = subjectsIn(`
      declare const form: any;
      declare function seen(value: any): any;
      export function Form() {
        const { fields } = form.useFields();
        return fields.map((field, index) => {
          if (seen(field.hidden)) { return null; }
          field = { ...field, index };
          return field.name;
        });
      }`);
    expect(subject).toEqual({
      type: "derived",
      from: { type: "unresolved", sourceText: "field" },
      derivation: { type: "propertyAccess", property: "hidden" },
    });
  });

  it.each([
    ["(row) => { if (seen(row)) { } row = null; }", [loaded]],
    ["async (row) => { if (seen(row)) { } row = null; }", [loaded]],
    ["(at, row) => { if (seen(row)) { } row = null; }", [unresolved]],
    ["(...row) => { if (seen(row)) { } row = null; }", [loaded]],
  ])("reads what a promise resolves to in .then(%s)", (callback, expected) => {
    expect(
      subjectsIn(`
        declare function load(): Promise<any>;
        declare function seen(value: any): any;
        export function probe() {
          load().then(${callback});
        }`),
    ).toEqual(expected);
  });

  it.each([
    "for (;;) { let row = load(); while (seen(row)) { row = row.next; } }",
    "for (;;) { let row = load(); for (;;) { seen(row); row = other(); } }",
    "for (let row = load(); ; ) { if (seen(row)) {} row = other(); }",
    "for (let row = load(); seen(row); row = row.next) {}",
    "for (;;) { var row = load(); seen(row); row = null; }",
    "for (var row = load(); ; ) { seen(row); row = null; }",
  ])("leaves a name a loop goes round with unresolved, in %s", (body) => {
    expect(subjectsSeen(body)).toEqual([unresolved]);
  });

  it.each([
    "if (flag) { var row = load(); } seen(row); row = null;",
    "if (flag) var row = load(); else seen(row); row = null;",
    "if (flag) var row = load(); seen(row); row = null;",
    "seen(row); var row = load(); row = null;",
    "out: { if (flag) break out; var row = load(); } seen(row); row = null;",
    "switch (flag) { case 1: var row = load(); break; default: seen(row); } row = null;",
    "try { var row = load(); } catch { seen(row); } row = null;",
    "seen(row); for (var row = load(); ; ) { row = null; }",
  ])(
    "leaves a var whose declaration may not have run unresolved, in %s",
    (body) => {
      expect(subjectsSeen(body)).toEqual([unresolved]);
    },
  );

  it.each([
    "if (flag) { var row = load(); seen(row); } row = null;",
    "if (flag) { var row = load(); if (flag) { seen(row); } row = null; }",
    "switch (flag) { case 1: var row = load(); seen(row); row = null; }",
    "for (;;) { var row = load(); seen(row); } row = null;",
  ])(
    "keeps a var read in the statements after its declaration, in %s",
    (body) => {
      expect(subjectsSeen(body)).toEqual([loaded]);
    },
  );

  it.each(["let", "var"])("keeps a module's own %s", (keyword) => {
    expect(
      subjectsIn(`
        declare function load(): any;
        declare function seen(value: any): any;
        ${keyword} row = load();
        if (seen(row)) { row = null; }
        export function probe() { seen(row); }`),
    ).toEqual([loaded, unresolved]);
  });

  it("leaves a name that another file declares and writes unresolved", () => {
    expect(
      subjectsIn("declare function seen(value: any): any; seen(row);", {
        "/shared.ts":
          "declare function load(): any; var row = load(); row = null;",
      }),
    ).toEqual([unresolved]);
  });

  it.each([
    ["row: any, kept = (row = null)", "seen(row);"],
    ["row: any, kept = (row = null), last = seen(row)", ""],
    ["row: any, { kept = seen(row) } = (row = null)", ""],
    ["row: any, [kept = seen(row)] = [(row = null)]", ""],
  ])(
    "leaves a parameter unresolved, with the parameters (%s)",
    (parameters, body) => {
      expect(subjectsSeen(body, parameters)).toEqual([unresolved]);
    },
  );

  it.each([
    ["row: any, kept = seen(row)", "row = null;"],
    ["row: any, kept = seen(row), last = (row = null)", ""],
    ["row: any, { [seen(row)]: kept = (row = null) }", ""],
    ["row: any, kept = seen(row) || (row = null)", ""],
  ])("keeps a parameter, with the parameters (%s)", (parameters, body) => {
    expect(subjectsSeen(body, parameters)).toEqual([passed]);
  });
});

// ---------------------------------------------------------------------------
// Element access → derived(indexAccess)
// ---------------------------------------------------------------------------

describe("resolveSubject: element access", () => {
  it("arr[0] → derived(input, indexAccess(0)) with a numeric index value", () => {
    const cond = getFirstIfCondition(sourceFile, "elementAccess");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "derived",
      from: { type: "input", inputRef: "arr", path: [] },
      derivation: { type: "indexAccess", index: 0 },
    });
  });

  it('obj["role"] → indexAccess("role"): literal value, not quoted source text', () => {
    const cond = getFirstIfCondition(sourceFile, "elementAccessStringLiteral");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "derived",
      from: { type: "input", inputRef: "obj", path: [] },
      derivation: { type: "indexAccess", index: "role" },
    });
  });

  it("obj[key] with a variable index → unresolved, never a fabricated static index", () => {
    // A dynamic index is not a static property read; encoding the
    // identifier text as the index would make `obj[key]` claim to be
    // `obj["key"]`: a false condition downstream.
    const cond = getFirstIfCondition(sourceFile, "elementAccessDynamic");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "unresolved",
      sourceText: "obj[key]",
    });
  });
});

// ---------------------------------------------------------------------------
// Literals
// ---------------------------------------------------------------------------

describe("resolveSubject: literals", () => {
  it("numeric literal 5 → { type: literal, value: 5 }", () => {
    const { right } = getBinaryExprParts(sourceFile, "numericLiteral");
    const result = resolveSubject(right);
    expect(result).toEqual({ type: "literal", value: 5 });
  });

  it("string literal 'hello' → { type: literal, value: 'hello' }", () => {
    const { right } = getBinaryExprParts(sourceFile, "stringLiteral");
    const result = resolveSubject(right);
    expect(result).toEqual({ type: "literal", value: "hello" });
  });

  it("null keyword → { type: literal, value: null }", () => {
    const { right } = getBinaryExprParts(sourceFile, "nullKeyword");
    const result = resolveSubject(right);
    expect(result).toEqual({ type: "literal", value: null });
  });

  it("undefined identifier → { type: literal, value: null }", () => {
    // We need an expression that has `undefined` in it. Use a function whose
    // condition is `x === undefined`. Get the right side.
    const project = createTestProject();
    const tmpFile = project.createSourceFile(
      "__tmp_undefined.ts",
      "export function f(x: any) { if (x === undefined) return 1; }",
    );
    const ifExpr = tmpFile
      .getFunctions()[0]
      .getDescendantsOfKind(SyntaxKind.IfStatement)[0]
      .getExpression();
    if (!Node.isBinaryExpression(ifExpr)) {
      throw new Error("expected binary");
    }
    const result = resolveSubject(ifExpr.getRight());
    expect(result).toEqual({ type: "literal", value: null });
  });

  it("true keyword → { type: literal, value: true }", () => {
    const project = createTestProject();
    const tmpFile = project.createSourceFile(
      "__tmp_bool.ts",
      "export function f(x: any) { if (x === true) return 1; }",
    );
    const ifExpr = tmpFile
      .getFunctions()[0]
      .getDescendantsOfKind(SyntaxKind.IfStatement)[0]
      .getExpression();
    if (!Node.isBinaryExpression(ifExpr)) {
      throw new Error("expected binary");
    }
    const result = resolveSubject(ifExpr.getRight());
    expect(result).toEqual({ type: "literal", value: true });
  });

  it("false keyword → { type: literal, value: false }", () => {
    const project = createTestProject();
    const tmpFile = project.createSourceFile(
      "__tmp_false.ts",
      "export function f(x: any) { if (x === false) return 1; }",
    );
    const ifExpr = tmpFile
      .getFunctions()[0]
      .getDescendantsOfKind(SyntaxKind.IfStatement)[0]
      .getExpression();
    if (!Node.isBinaryExpression(ifExpr)) {
      throw new Error("expected binary");
    }
    const result = resolveSubject(ifExpr.getRight());
    expect(result).toEqual({ type: "literal", value: false });
  });
});

// ---------------------------------------------------------------------------
// Deep property chain
// ---------------------------------------------------------------------------

describe("resolveSubject: deep property chain", () => {
  it("req.body.user.id → nested derived chain", () => {
    const cond = getFirstIfCondition(sourceFile, "deepPropertyChain");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "derived",
      from: {
        type: "derived",
        from: {
          type: "derived",
          from: { type: "input", inputRef: "req", path: [] },
          derivation: { type: "propertyAccess", property: "body" },
        },
        derivation: { type: "propertyAccess", property: "user" },
      },
      derivation: { type: "propertyAccess", property: "id" },
    });
  });
});

// ---------------------------------------------------------------------------
// Unresolved
// ---------------------------------------------------------------------------

describe("resolveSubject: unresolved", () => {
  it("arrow function expression → unresolved", () => {
    const project = createTestProject();
    const tmpFile = project.createSourceFile(
      "__tmp_unresolved.ts",
      "export function f() { const fn = () => 1; if (fn()) return 1; }",
    );
    // Get the if condition expression: fn() is a CallExpression whose expression is fn (Identifier)
    // fn is a local variable set to an arrow function (not a call init) → unresolved
    const ifExpr = tmpFile
      .getFunctions()[0]
      .getDescendantsOfKind(SyntaxKind.IfStatement)[0]
      .getExpression();
    // ifExpr is a CallExpression: fn()
    // We want to resolve the callee identifier fn which has an arrow function initializer
    if (!Node.isCallExpression(ifExpr)) {
      throw new Error("expected call expression");
    }
    const calleeExpr = ifExpr.getExpression();
    const result = resolveSubject(calleeExpr);
    // fn is declared with an arrow function initializer, which is not a CallExpression → unresolved
    expect(result).toEqual({ type: "unresolved", sourceText: "fn" });
  });

  it("unknown expression kind → unresolved", () => {
    const project = createTestProject();
    const tmpFile = project.createSourceFile(
      "__tmp_newexpr2.ts",
      "export function f(x: any) { if (new Error()) return 1; }",
    );
    const cond = tmpFile
      .getFunctions()[0]
      .getDescendantsOfKind(SyntaxKind.IfStatement)[0]
      .getExpression();
    const result = resolveSubject(cond);
    expect(result.type).toBe("unresolved");
  });
});

// ---------------------------------------------------------------------------
// Parenthesized and as-expression (strip)
// ---------------------------------------------------------------------------

describe("resolveSubject: transparent nodes", () => {
  it("parenthesized expression resolves inner", () => {
    const cond = getFirstIfCondition(sourceFile, "parenthesized");
    const result = resolveSubject(cond);
    expect(result).toEqual({ type: "input", inputRef: "x", path: [] });
  });
});

// ---------------------------------------------------------------------------
// Deep dependency chains
// ---------------------------------------------------------------------------

describe("resolveSubject: deep dependency chain", () => {
  it("services.db.users.findUser(id) → dependency with deep callee name", () => {
    const cond = getFirstIfCondition(sourceFile, "deepDependencyChain");
    const result = resolveSubject(cond);
    expect(result).toEqual({
      type: "dependency",
      name: "services.db.users.findUser",
      accessChain: [],
    });
  });
});

describe("resolveSubject: dependency then property access", () => {
  it("db.findUser(id) then .name → derived(dependency, propertyAccess)", () => {
    const cond = getFirstIfCondition(sourceFile, "dependencyThenProperty");
    const result = resolveSubject(cond);
    // user.name → user is dependency(db.findUser), .name is propertyAccess
    expect(result).toEqual({
      type: "derived",
      from: {
        type: "dependency",
        name: "db.findUser",
        accessChain: [],
      },
      derivation: { type: "propertyAccess", property: "name" },
    });
  });
});

// ---------------------------------------------------------------------------
// Intermediate variable resolution (Level 4)
// ---------------------------------------------------------------------------

describe("resolveSubject: intermediate variable assignments", () => {
  it("const data = result.body; data.name → derived chain through intermediate", () => {
    const cond = getFirstIfCondition(sourceFile, "intermediatePropertyAccess");
    const result = resolveSubject(cond);
    // data.name → data = result.body → result = await db.findUser(id)
    // so: derived(derived(dependency(db.findUser), body), name)
    expect(result).toEqual({
      type: "derived",
      from: {
        type: "derived",
        from: {
          type: "dependency",
          name: "db.findUser",
          accessChain: [],
        },
        derivation: { type: "propertyAccess", property: "body" },
      },
      derivation: { type: "propertyAccess", property: "name" },
    });
  });

  it("const alias = user; alias.deletedAt → follows identifier assignment", () => {
    const cond = getFirstIfCondition(sourceFile, "intermediateIdentifier");
    const result = resolveSubject(cond);
    // alias.deletedAt → alias = user → user = await db.findUser(id)
    // so: derived(dependency(db.findUser), deletedAt)
    expect(result).toEqual({
      type: "derived",
      from: {
        type: "dependency",
        name: "db.findUser",
        accessChain: [],
      },
      derivation: { type: "propertyAccess", property: "deletedAt" },
    });
  });

  it("three-level chain: result → body → user → user.name", () => {
    const cond = getFirstIfCondition(sourceFile, "chainedIntermediates");
    const result = resolveSubject(cond);
    // user.name → user = body.user → body = result.body → result = await db.findUser("1")
    // so: derived(derived(derived(dependency(db.findUser), body), user), name)
    expect(result).toEqual({
      type: "derived",
      from: {
        type: "derived",
        from: {
          type: "derived",
          from: {
            type: "dependency",
            name: "db.findUser",
            accessChain: [],
          },
          derivation: { type: "propertyAccess", property: "body" },
        },
        derivation: { type: "propertyAccess", property: "user" },
      },
      derivation: { type: "propertyAccess", property: "name" },
    });
  });
});

// ---------------------------------------------------------------------------
// Promise `.then` / `.catch` parameter binding
// (design/proposals/adapter-ecmascript-spec.md)
// ---------------------------------------------------------------------------

describe("Promise .then parameter binding", () => {
  function propAccess(source: string, text: string): Expression {
    const project = createTestProject();
    const file = project.createSourceFile("chain.ts", source);
    const found = file
      .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
      .find((n) => n.getText() === text);
    if (found === undefined) {
      throw new Error(`property access "${text}" not found`);
    }
    return found;
  }

  it("binds a .then callback param to the upstream call result", () => {
    const source = `
      interface Resp { ok: boolean; }
      declare function fetchUser(): Promise<Resp>;
      function consume() {
        fetchUser().then((res) => {
          if (!res.ok) {
            return;
          }
        });
      }
    `;
    // `res` is the resolved value of `fetchUser()`, not an input.
    expect(resolveSubject(propAccess(source, "res.ok"))).toEqual({
      type: "derived",
      from: { type: "dependency", name: "fetchUser", accessChain: [] },
      derivation: { type: "propertyAccess", property: "ok" },
    });
  });

  it("binds a chained .then param to the previous callback's return value", () => {
    const source = `
      interface Resp { ok: boolean; json(): Promise<{ name: string }>; }
      declare function fetchUser(): Promise<Resp>;
      function consume() {
        fetchUser()
          .then((res) => res.json())
          .then((data) => {
            if (!data.name) {
              return;
            }
          });
      }
    `;
    // `data` is the resolved value of the upstream `res.json()`.
    expect(resolveSubject(propAccess(source, "data.name"))).toEqual({
      type: "derived",
      from: { type: "dependency", name: "res.json", accessChain: [] },
      derivation: { type: "propertyAccess", property: "name" },
    });
  });

  it("reads a name a .then callback destructures by the property it takes", () => {
    const source = `
      interface Resp { status: { code: number }; data: { name: string } }
      declare function fetchUser(): Promise<Resp>;
      function consume() {
        fetchUser().then(({ status: { code }, data: user }) => {
          if (!user.name) {
            return;
          }
          if (!code.toFixed) {
            return;
          }
        });
      }
    `;
    const fetched = { type: "dependency", name: "fetchUser", accessChain: [] };
    expect(resolveSubject(propAccess(source, "user.name"))).toEqual({
      type: "derived",
      from: {
        type: "derived",
        from: fetched,
        derivation: { type: "destructured", field: "data" },
      },
      derivation: { type: "propertyAccess", property: "name" },
    });
    expect(resolveSubject(propAccess(source, "code.toFixed"))).toEqual({
      type: "derived",
      from: {
        type: "derived",
        from: {
          type: "derived",
          from: fetched,
          derivation: { type: "destructured", field: "status" },
        },
        derivation: { type: "destructured", field: "code" },
      },
      derivation: { type: "propertyAccess", property: "toFixed" },
    });
  });

  it("leaves a non-Promise `.then` receiver param as an input (strict gate)", () => {
    const source = `
      interface Builder { then(cb: (x: { ok: boolean }) => void): void; }
      declare const builder: Builder;
      function consume() {
        builder.then((res) => {
          if (!res.ok) {
            return;
          }
        });
      }
    `;
    // The receiver is a custom thenable, not Promise<T>; strict binding
    // declines and the parameter resolves as an ordinary input.
    expect(resolveSubject(propAccess(source, "res.ok"))).toEqual({
      type: "derived",
      from: { type: "input", inputRef: "res", path: [] },
      derivation: { type: "propertyAccess", property: "ok" },
    });
  });

  it("treats a .catch param's rejected value as opaque", () => {
    const source = `
      declare function fetchUser(): Promise<{ ok: boolean }>;
      function consume() {
        fetchUser().catch((err) => {
          if (err.code) {
            return;
          }
        });
      }
    `;
    expect(resolveSubject(propAccess(source, "err.code"))).toEqual({
      type: "derived",
      from: { type: "unresolved", sourceText: "err" },
      derivation: { type: "propertyAccess", property: "code" },
    });
  });
});

// ---------------------------------------------------------------------------
// A name the unit captures from a function around it
// ---------------------------------------------------------------------------

describe("resolveSubject: a name the unit captures", () => {
  /** The subject of each argument passed to `seen` in the function `unit` inside `Panel`. */
  function seenIn(
    body: string,
    {
      unit = "onSave",
      knowsCalls = true,
      store = new ResolutionStore(),
      imports = "declare function useState(value: any): [any, (next: any) => void];",
    } = {},
  ): unknown[] {
    const file = createTestProject().createSourceFile(
      "/panel.ts",
      `${imports}
       declare function useThing(): any;
       declare function useRef(value?: any): { current: any };
       declare function useEffect(run: () => void): void;
       declare function format(value: any): any;
       declare class Outside { constructor(box: any); }
       function seen(value: any) { return value; }
       export function Panel(props: { quiet: boolean }) {
         ${body}
       }`,
    );
    const panel = file.getFunctionOrThrow("Panel");
    const root = unit === "Panel" ? panel : panel.getFunctionOrThrow(unit);
    const read = () =>
      root
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .filter((call) => call.getExpression().getText() === "seen")
        .map((call) => subjectIn(call.getArguments()[0] as Expression, root));
    return withUnitCalls(knowsCalls ? store : undefined, read);
  }

  const state = (name: string) => ({ type: "state", name });
  const unresolved = (sourceText: string) => ({
    type: "unresolved",
    sourceText,
  });
  const current = (from: unknown) => ({
    type: "derived",
    from,
    derivation: { type: "propertyAccess", property: "current" },
  });

  it.each([
    ["a hook's result", "const thing = useThing();", "thing"],
    ["an element of one", "const [thing] = useThing();", "thing"],
    ["a property of one", "const { thing } = useThing();", "thing"],
    ["a call during render", "const thing = format(props.quiet);", "thing"],
    ["a test during render", "const thing = props.quiet === true;", "thing"],
  ])("reads %s as state", (_, declaration, name) => {
    expect(
      seenIn(`${declaration} function onSave() { seen(${name}); }`),
    ).toEqual([state(name)]);
  });

  it("keeps resolving a captured literal and an input", () => {
    expect(
      seenIn(`const limit = 5; const { quiet } = props;
        function onSave() { seen(limit); seen(quiet); seen(props.quiet); }`),
    ).toEqual([
      { type: "literal", value: 5 },
      {
        type: "derived",
        from: { type: "input", inputRef: "props", path: [] },
        derivation: { type: "destructured", field: "quiet" },
      },
      {
        type: "derived",
        from: { type: "input", inputRef: "props", path: [] },
        derivation: { type: "propertyAccess", property: "quiet" },
      },
    ]);
  });

  it("keeps two useState values apart in the component, and reads each as state where a handler captures it", () => {
    const declared =
      "const [hasMore] = useState(true); const [loading] = useState(false);";

    expect(
      seenIn(`${declared} seen(hasMore); seen(loading);`, { unit: "Panel" }),
    ).toEqual([unresolved("hasMore"), unresolved("loading")]);
    expect(
      seenIn(`${declared} function onSave() { seen(hasMore); seen(loading); }`),
    ).toEqual([state("hasMore"), state("loading")]);
  });

  it("leaves a captured element of an input unresolved, as the component reads it", () => {
    expect(
      seenIn(
        "const [first] = (props as any).items; function onSave() { seen(first); }",
      ),
    ).toEqual([unresolved("first")]);
  });

  it("reads a call the unit makes on a captured value as that call", () => {
    const ok = (name: string) => ({
      type: "derived",
      from: { type: "dependency", name, accessChain: [] },
      derivation: { type: "propertyAccess", property: "ok" },
    });
    expect(
      seenIn(`const api = useThing();
        async function onSave() {
          const res = await api.get("/items");
          const out = format(res);
          seen(res.ok);
          seen(out.ok);
        }`),
    ).toEqual([ok("api.get"), ok("format")]);
  });

  it("reads a local of the unit that a closure in it reads as before", () => {
    expect(
      seenIn("const thing = useThing(); [1].map(() => seen(thing));", {
        unit: "Panel",
      }),
    ).toEqual([{ type: "dependency", name: "useThing", accessChain: [] }]);
  });

  it.each([
    ["the unit", "function onSave() { ref.current = 1; seen(ref.current); }"],
    [
      "a closure in the unit",
      "function onSave() { [1].map(() => { ref.current = 1; }); seen(ref.current); }",
    ],
    [
      "a function the unit calls",
      "function keep() { ref.current = 1; } function onSave() { keep(); seen(ref.current); }",
    ],
    [
      "a function that one calls",
      "function set() { ref.current = 1; } function keep() { set(); } function onSave() { keep(); seen(ref.current); }",
    ],
  ])("leaves a captured value %s writes through unresolved", (_, body) => {
    expect(seenIn(`const ref = useRef(); ${body}`)).toEqual([
      current(unresolved("ref")),
    ]);
  });

  it.each([
    [
      "a function that writes through the parameter it is passed as",
      "function remember(box: any, id: any) { box.current = id; } function onSave() { remember(ref, 1); seen(ref.current); }",
    ],
    [
      "a function that passes it to one that writes through it",
      "function put(box: any) { box.current = 1; } function remember(box: any) { put(box); } function onSave() { remember(ref); seen(ref.current); }",
    ],
    [
      "a rest parameter that is written through",
      "function remember(...boxes: any[]) { boxes[0].current = 1; } function onSave() { remember(ref); seen(ref.current); }",
    ],
    [
      "Object.assign as its target",
      "function onSave() { Object.assign(ref, { current: 1 }); seen(ref.current); }",
    ],
    [
      "another local that is written through",
      "function onSave() { const box = ref; box.current = 1; seen(ref.current); }",
    ],
    [
      "a method that changes its member",
      "function onSave() { ref.current.push(1); seen(ref.current); }",
    ],
    [
      "a call suss can't read",
      "function onSave() { format(ref); seen(ref.current); }",
    ],
    [
      "a constructor that writes through it",
      "class Keeper { constructor(box: any) { box.current = 1; } } function onSave() { new Keeper(ref); seen(ref.current); }",
    ],
    [
      "the constructor of a base class that writes through it",
      "class Keeper { constructor(box: any) { box.current = 1; } } class Holder extends Keeper {} function onSave() { new Holder(ref); seen(ref.current); }",
    ],
    [
      "a class suss can't read",
      "function onSave() { new Outside(ref); seen(ref.current); }",
    ],
    [
      "a local the unit sets to it later, written through",
      "function onSave() { let box: any; box = ref; box.current = 1; seen(ref.current); }",
    ],
  ])(
    "leaves a captured value unresolved when the unit hands it to %s",
    (_, body) => {
      expect(seenIn(`const ref = useRef(); ${body}`)).toEqual([
        current(unresolved("ref")),
      ]);
    },
  );

  it("leaves a captured value unresolved when the unit calls a method on it that writes through this, and reads it as state when the method only reads", () => {
    const declared = `class Box {
        last: any = null;
        keep(value: any) { this.last = value; }
        show() { return this.last; }
      }
      const box = new Box();`;
    const last = (from: unknown) => ({
      type: "derived",
      from,
      derivation: { type: "propertyAccess", property: "last" },
    });

    expect(
      seenIn(`${declared} function onSave() { box.keep(1); seen(box.last); }`),
    ).toEqual([last(unresolved("box"))]);
    expect(
      seenIn(`${declared} function onSave() { box.show(); seen(box.last); }`),
    ).toEqual([last(state("box"))]);
  });

  it("leaves a captured value unresolved when a function the unit passes to a call writes through it", () => {
    expect(
      seenIn(`const ref = useRef(); function keep() { ref.current = 1; }
        function onSave() { [1].forEach(keep); seen(ref.current); }`),
    ).toEqual([current(unresolved("ref"))]);
  });

  it.each([
    [
      "push",
      "const list = useThing(); function onSave() { list.push(1); seen(list); }",
    ],
    [
      "set",
      "const list = new Map(); function onSave() { list.set(1, 2); seen(list); }",
    ],
    [
      "add",
      "const list = new Set(); function onSave() { list.add(1); seen(list); }",
    ],
  ])(
    "leaves a captured value unresolved when the unit calls %s on it",
    (_, body) => {
      expect(seenIn(body)).toEqual([unresolved("list")]);
    },
  );

  it.each([
    ["a string", "const id = useThing() as string;"],
    ["a string or nothing", "const id: string | undefined = useThing();"],
    ["a branded string", 'const id = useThing() as string & { brand: "id" };'],
    ["a union of literals", 'const id: "a" | "b" | null = useThing();'],
  ])(
    "reads a captured value whose type is %s as state, whatever the unit hands it to",
    (_, declaration) => {
      expect(
        seenIn(
          `${declaration} function onSave() { format(id); id.trim(); seen(id); }`,
        ),
      ).toEqual([state("id")]);
    },
  );

  it("reads a captured value as state when the unit hands on only a member of a primitive type", () => {
    const label = (from: unknown) => ({
      type: "derived",
      from,
      derivation: { type: "propertyAccess", property: "label" },
    });
    const declared =
      "const box: { label: string; tags: string[] } = useThing();";

    expect(
      seenIn(
        `${declared} function onSave() { format(box.label); seen(box.label); }`,
      ),
    ).toEqual([label(state("box"))]);
    expect(
      seenIn(
        `${declared} function onSave() { format(box.tags); seen(box.label); }`,
      ),
    ).toEqual([label(unresolved("box"))]);
  });

  it.each([
    ["includes on it", "list.includes(other);"],
    [
      "filter on it, with a callback that only reads",
      "list.filter((item) => item.done);",
    ],
    [
      "map on it, then a read of what map returns",
      "list.map((item) => item).length;",
    ],
    ["get on a Map of it", "byId.get(1);"],
    [
      "includes on another array, with it as the argument",
      "[other].includes(list[0]);",
    ],
  ])("reads a captured value as state when the unit calls %s", (_, call) => {
    expect(
      seenIn(`const list: { done: boolean }[] = useThing();
          const byId: Map<number, { done: boolean }> = useThing();
          const other: { done: boolean } = useThing();
          function onSave() { ${call} seen(list); seen(byId); }`),
    ).toEqual([state("list"), state("byId")]);
  });

  it.each([
    [
      "a method suss can't read",
      "const list: { save(): void } = useThing();",
      "list.save();",
    ],
    [
      "a method of a value whose type suss can't read",
      "const list = useThing();",
      "list.save();",
    ],
    [
      "a built-in method whose callback writes through an element",
      "const list: { done: boolean }[] = useThing();",
      "list.forEach((item) => { item.done = true; });",
    ],
    [
      "a built-in method whose callback suss can't read",
      "const list: { done: boolean }[] = useThing();",
      "list.map(format);",
    ],
    [
      "a built-in method whose result is written through",
      "const list: { done: boolean }[] = useThing();",
      "list.find((item) => item.done)!.done = false;",
    ],
    [
      "a built-in method that isn't listed",
      "const list: { done: boolean }[] = useThing();",
      "list.concat([]);",
    ],
    [
      "reduce on another array, with a callback that writes through the value it starts from",
      "const list: { done: boolean } = useThing();",
      "[1].reduce((all: any) => { all.done = true; return all; }, list);",
    ],
  ])(
    "leaves a captured value unresolved when the unit calls %s",
    (_, declaration, call) => {
      expect(
        seenIn(`${declaration} function onSave() { ${call} seen(list); }`),
      ).toEqual([unresolved("list")]);
    },
  );

  it.each([
    [
      "a function that only reads it",
      "function show(box: any) { return box.current; } function onSave() { show(ref); seen(ref.current); }",
    ],
    [
      "a language function that only reads it",
      "function onSave() { JSON.stringify(ref); seen(ref.current); }",
    ],
    [
      "a class that writes no constructor",
      "class Plain {} function onSave() { new Plain(ref); seen(ref.current); }",
    ],
    [
      "a constructor that only reads it",
      "class Reader { last: any; constructor(box: any) { this.last = box.current; } } function onSave() { new Reader(ref); seen(ref.current); }",
    ],
    [
      "a language class that only reads it",
      "function onSave() { new Date(ref.current); seen(ref.current); }",
    ],
    [
      "a function that writes through it, from an effect",
      "function remember(box: any) { box.current = 1; } useEffect(() => remember(ref)); function onSave() { seen(ref.current); }",
    ],
    [
      "Object.assign as a source",
      "function onSave() { Object.assign({}, ref); seen(ref.current); }",
    ],
  ])("reads a captured value handed to %s as state", (_, body) => {
    expect(seenIn(`const ref = useRef(); ${body}`)).toEqual([
      current(state("ref")),
    ]);
  });

  it("reads a captured value handed to the setter useState returns as state when a pack says the setter leaves it alone", () => {
    const body = `const ref = useRef(); const [, setLast] = useState(null);
      function onSave() { setLast(ref); seen(ref.current); }`;
    const imports = 'import { useState } from "react";';
    const said = new ResolutionStore([], [], undefined, [], undefined, {
      leavesArgumentsAlone: [
        { module: "react", name: "useState", returnedAt: 1 },
      ],
    });

    expect(seenIn(body, { imports, store: said })).toEqual([
      current(state("ref")),
    ]);
    expect(seenIn(body, { imports })).toEqual([current(unresolved("ref"))]);
  });

  it.each([
    [
      "an element of",
      "const cache = useThing(); function onSave() { cache[0] = 1; seen(cache); }",
    ],
    [
      "the name",
      "let cache = useThing(); function onSave() { cache = format(1); seen(cache); }",
    ],
  ])("leaves a captured value the unit writes %s unresolved", (_, body) => {
    expect(seenIn(body)).toEqual([unresolved("cache")]);
  });

  it.each([
    ["an effect", "useEffect(() => { ref.current = 1; });"],
    [
      "a function the unit doesn't call",
      "function keep() { ref.current = 1; }",
    ],
  ])("reads a captured value %s writes as state", (_, write) => {
    expect(
      seenIn(`const ref = useRef(); ${write}
        function onSave() { seen(ref.current); }`),
    ).toEqual([current(state("ref"))]);
  });

  it("leaves a value written outside the unit unresolved when nothing says what the unit calls", () => {
    expect(
      seenIn(
        `const ref = useRef(); useEffect(() => { ref.current = 1; });
         function onSave() { seen(ref.current); }`,
        { knowsCalls: false },
      ),
    ).toEqual([current(unresolved("ref"))]);
  });
});

describe("resolveSubject: method call on a unit input", () => {
  it("keeps request-derived method calls anchored at the input parameter", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/input-method.ts",
      `
        declare function save(v: unknown): void;
        export async function GET(request: Request) {
          const body = await request.json();
          save(request.headers.get("x-key"));
          return body;
        }
      `,
    );
    const fn = file.getFunctionOrThrow("GET");
    const calls = fn.getDescendantsOfKind(SyntaxKind.CallExpression);
    const headerCall = calls.find(
      (c) => c.getText() === 'request.headers.get("x-key")',
    );
    const jsonAwait = fn
      .getVariableDeclarationOrThrow("body")
      .getInitializerOrThrow();
    if (!headerCall || !Node.isExpression(jsonAwait)) {
      throw new Error("missing call expressions");
    }
    expect(subjectIn(headerCall, fn)).toEqual({
      type: "derived",
      from: {
        type: "derived",
        from: { type: "input", inputRef: "request", path: [] },
        derivation: { type: "propertyAccess", property: "headers" },
      },
      derivation: { type: "methodCall", method: "get", args: ['"x-key"'] },
    });
    expect(subjectIn(jsonAwait, fn)).toEqual({
      type: "derived",
      from: { type: "input", inputRef: "request", path: [] },
      derivation: { type: "methodCall", method: "json", args: [] },
    });
  });

  it("leaves method calls on input unresolved when arguments depend on external calls or spreads", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/input-method-dynamic.ts",
      `
        declare function readName(): string;
        declare const keys: [string];
        export function GET(request: Request) {
          const fromCall = request.headers.get(readName());
          const fromSpread = request.headers.get(...keys);
          return [fromCall, fromSpread];
        }
      `,
    );
    const fn = file.getFunctionOrThrow("GET");
    const initA = fn
      .getVariableDeclarationOrThrow("fromCall")
      .getInitializerOrThrow();
    const initB = fn
      .getVariableDeclarationOrThrow("fromSpread")
      .getInitializerOrThrow();
    expect(subjectIn(initA, fn).type).toBe("unresolved");
    expect(subjectIn(initB, fn).type).toBe("unresolved");
  });
});
