import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createStrictTestProject, createTestProject } from "@suss/test-project";

import { extractAwaitedShape, extractShape } from "./shapes.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Expression } from "ts-morph";

/**
 * Wrap an expression as `const _ = <expr>;` so we can reach it as an
 * Expression node without loading a fixture file.
 */
function parseExpression(src: string): Expression {
  const project = createTestProject();
  const sf = project.createSourceFile("in.ts", `const _ = ${src};`);
  const stmt = sf.getFirstDescendantByKindOrThrow(SyntaxKind.VariableStatement);
  const decl = stmt.getDeclarations()[0];
  const init = decl.getInitializer();
  if (init === undefined) {
    throw new Error("missing initializer");
  }
  return init;
}

/**
 * Like `parseExpression` but accepts a prelude of type / variable
 * declarations so the type checker can resolve identifiers in `src`.
 * Returns the initializer of the final `const _ = <src>;` line.
 */
function parseExpressionWithPrelude(prelude: string, src: string): Expression {
  // A prelude declares the values the expression reads, and what the
  // checker says a declared value is depends on strictNullChecks.
  const project = createStrictTestProject();
  const sf = project.createSourceFile("in.ts", `${prelude}\nconst _ = ${src};`);
  const statements = sf.getVariableStatements();
  const decl = statements[statements.length - 1].getDeclarations()[0];
  const init = decl.getInitializer();
  if (init === undefined) {
    throw new Error("missing initializer");
  }
  return init;
}

describe("extractShape", () => {
  describe("primitive literals", () => {
    it('string literal → { literal, value: "hello" }', () => {
      expect(extractShape(parseExpression('"hello"'))).toEqual({
        type: "literal",
        value: "hello",
      });
    });

    it("template literal without substitution → literal with value", () => {
      expect(extractShape(parseExpression("`hello`"))).toEqual({
        type: "literal",
        value: "hello",
      });
    });

    it("integer literal → literal with value + raw", () => {
      expect(extractShape(parseExpression("42"))).toEqual({
        type: "literal",
        value: 42,
        raw: "42",
      });
    });

    it("non-integer numeric → literal with value + raw", () => {
      expect(extractShape(parseExpression("3.14"))).toEqual({
        type: "literal",
        value: 3.14,
        raw: "3.14",
      });
    });

    it("true → literal true; false → literal false", () => {
      expect(extractShape(parseExpression("true"))).toEqual({
        type: "literal",
        value: true,
      });
      expect(extractShape(parseExpression("false"))).toEqual({
        type: "literal",
        value: false,
      });
    });

    it("null → null shape (no value field)", () => {
      expect(extractShape(parseExpression("null"))).toEqual({ type: "null" });
    });

    it("bare identifier with no declaration → null (not decomposable)", () => {
      expect(extractShape(parseExpression("user"))).toBeNull();
    });

    it("property access with no declaration → null (not decomposable)", () => {
      expect(extractShape(parseExpression("user.id"))).toBeNull();
    });
  });

  describe("wire-format fidelity", () => {
    it("raw preserves integers beyond Number.MAX_SAFE_INTEGER", () => {
      // 2^53 + 1 cannot be represented exactly as a JS number: `value`
      // silently rounds down. `raw` must preserve the exact source text so
      // consumers needing precision can parse it themselves.
      const shape = extractShape(parseExpression("9007199254740993"));
      expect(shape).toEqual({
        type: "literal",
        value: 9007199254740992, // number-coerced; lossy
        raw: "9007199254740993",
      });
    });

    it("raw preserves hex notation", () => {
      expect(extractShape(parseExpression("0x10"))).toEqual({
        type: "literal",
        value: 16,
        raw: "0x10",
      });
    });

    it("raw preserves scientific notation", () => {
      expect(extractShape(parseExpression("1e6"))).toEqual({
        type: "literal",
        value: 1_000_000,
        raw: "1e6",
      });
    });

    it("raw preserves numeric separators", () => {
      expect(extractShape(parseExpression("1_000_000"))).toEqual({
        type: "literal",
        value: 1_000_000,
        raw: "1_000_000",
      });
    });

    it("negative numeric: raw carries the sign", () => {
      expect(extractShape(parseExpression("-42"))).toEqual({
        type: "literal",
        value: -42,
        raw: "-42",
      });
    });
  });

  describe("object literals", () => {
    it("flat record with string literal value", () => {
      expect(extractShape(parseExpression('({ error: "not found" })'))).toEqual(
        {
          type: "record",
          properties: {
            error: { type: "literal", value: "not found" },
          },
        },
      );
    });

    it("property value referencing an identifier chain becomes a ref", () => {
      expect(
        extractShape(parseExpression("({ id: user.id, name: user.name })")),
      ).toEqual({
        type: "record",
        properties: {
          id: { type: "ref", name: "user.id" },
          name: { type: "ref", name: "user.name" },
        },
      });
    });

    it("shorthand property becomes a ref to its identifier", () => {
      expect(extractShape(parseExpression("({ user })"))).toEqual({
        type: "record",
        properties: { user: { type: "ref", name: "user" } },
      });
    });

    it("nested record literal recurses", () => {
      expect(
        extractShape(
          parseExpression('({ user: { id: "u1", email: user.email } })'),
        ),
      ).toEqual({
        type: "record",
        properties: {
          user: {
            type: "record",
            properties: {
              id: { type: "literal", value: "u1" },
              email: { type: "ref", name: "user.email" },
            },
          },
        },
      });
    });

    it("mixed literals and refs preserve discriminator values", () => {
      expect(
        extractShape(parseExpression("({ ok: true, count: 3, note: msg })")),
      ).toEqual({
        type: "record",
        properties: {
          ok: { type: "literal", value: true },
          count: { type: "literal", value: 3, raw: "3" },
          note: { type: "ref", name: "msg" },
        },
      });
    });

    it("spread captured in spreads array alongside known fields", () => {
      expect(
        extractShape(parseExpression("({ ...user, admin: true })")),
      ).toEqual({
        type: "record",
        properties: { admin: { type: "literal", value: true } },
        spreads: [{ sourceText: "user" }],
      });
    });

    it("multiple spreads captured in order", () => {
      expect(
        extractShape(parseExpression("({ ...base, ...overrides, final: 1 })")),
      ).toEqual({
        type: "record",
        properties: { final: { type: "literal", value: 1, raw: "1" } },
        spreads: [{ sourceText: "base" }, { sourceText: "overrides" }],
      });
    });

    describe("a key is the property it names", () => {
      function keysOf(object: string): string[] {
        const shape = extractShape(parseExpression(object));
        if (shape?.type !== "record") {
          throw new Error("expected a record shape");
        }
        return Object.keys(shape.properties).sort();
      }

      it("reads the escapes in a string key", () => {
        expect(
          keysOf(
            String.raw`({ "a\"b": 1, 'it\'s': 2, "tab\there": 3, "A": 4 })`,
          ),
        ).toEqual(['a"b', "A", "it's", "tab\there"].sort());
      });

      it("reads a numeric key as the number JavaScript makes of it", () => {
        expect(keysOf("({ 0x10: 1, 1_000: 2, 0b11: 3, 1.50: 4 })")).toEqual([
          "1.5",
          "1000",
          "16",
          "3",
        ]);
      });

      it("skips a key the source computes, even from a template", () => {
        expect(keysOf("({ [`a`]: 1, b: 2 })")).toEqual(["b"]);
      });
    });
  });

  describe("arrays", () => {
    it("empty array → array<unknown>", () => {
      expect(extractShape(parseExpression("[]"))).toEqual({
        type: "array",
        items: { type: "unknown" },
      });
    });

    it("homogeneous string array collapses to one literal variant per distinct value", () => {
      // Different string literals dedupe only structurally: three different
      // values produce a union of three literals. Consumers widening for
      // array summaries can collapse literal variants of the same kind.
      expect(extractShape(parseExpression('["a", "b", "c"]'))).toEqual({
        type: "array",
        items: {
          type: "union",
          variants: [
            { type: "literal", value: "a" },
            { type: "literal", value: "b" },
            { type: "literal", value: "c" },
          ],
        },
      });
    });

    it("array of untyped bare identifiers → union of per-element refs", () => {
      expect(extractShape(parseExpression("[user, admin]"))).toEqual({
        type: "array",
        items: {
          type: "union",
          variants: [
            { type: "ref", name: "user" },
            { type: "ref", name: "admin" },
          ],
        },
      });
    });

    describe("a spread contributes what iterating it gives", () => {
      const TEXT = { type: "text" };
      const prelude = [
        "declare const prices: Map<string, number>;",
        "declare const tags: Set<string>;",
        "declare const frozenTags: ReadonlySet<string>;",
        "declare const label: string;",
        "declare const lines: Iterable<string>;",
        "declare const either: string[] | Set<string>;",
        "declare const maybe: string[] | undefined;",
        "declare const open: boolean;",
        "declare const untyped: any;",
        "declare const query: URLSearchParams;",
        "declare function* codes(): Generator<string>;",
        "class Shelf { *[Symbol.iterator](): Iterator<string> { yield 'a'; } }",
        "declare const shelf: Shelf;",
      ].join("\n");

      function itemsOf(src: string): unknown {
        const shape = extractShape(parseExpressionWithPrelude(prelude, src));
        return shape?.type === "array" ? shape.items : shape;
      }

      it.each([
        ["a map's values", "[...prices.values()]", { type: "number" }],
        ["a map's keys", "[...prices.keys()]", TEXT],
        ["a set", "[...tags]", TEXT],
        ["a read-only set", "[...frozenTags]", TEXT],
        ["a set made in place", "[...new Set(['a', label])]", TEXT],
        ["a string", "[...label]", TEXT],
        ["a declared iterable", "[...lines]", TEXT],
        ["a generator's result", "[...codes()]", TEXT],
        ["a class that iterates", "[...shelf]", TEXT],
        ["an array or a set", "[...either]", TEXT],
        ["a fallback", "[...(maybe ?? [])]", TEXT],
        ["a library collection", "[...query.keys()]", TEXT],
        [
          "a wrapped spread",
          "[...(prices.values() as Iterable<number>)!]",
          { type: "number" },
        ],
      ])("%s", (_name, src, items) => {
        expect(itemsOf(src)).toEqual(items);
      });

      it("a map's entries come out as pairs", () => {
        const pair = {
          type: "array",
          items: {
            type: "union",
            variants: [{ type: "text" }, { type: "number" }],
          },
        };
        expect(itemsOf("[...prices]")).toEqual(pair);
        expect(itemsOf("[...prices.entries()]")).toEqual(pair);
      });

      it("a spread beside a written element keeps both", () => {
        expect(itemsOf('["none", ...prices.values()]')).toEqual({
          type: "union",
          variants: [{ type: "literal", value: "none" }, { type: "number" }],
        });
      });

      it("an array written out keeps its literals", () => {
        expect(itemsOf('[...["a", "b"]]')).toEqual({
          type: "union",
          variants: [
            { type: "literal", value: "a" },
            { type: "literal", value: "b" },
          ],
        });
      });

      it("a conditional spread contributes each branch's elements", () => {
        expect(itemsOf('["a", ...(open ? ["b"] : [])]')).toEqual({
          type: "union",
          variants: [
            { type: "literal", value: "a" },
            { type: "literal", value: "b" },
          ],
        });
        expect(itemsOf("[...(open ? tags : lines)]")).toEqual(TEXT);
      });

      it("an empty array contributes nothing", () => {
        expect(itemsOf('["a", ...[]]')).toEqual({
          type: "literal",
          value: "a",
        });
        expect(itemsOf("[...[]]")).toEqual({ type: "unknown" });
      });

      it("a call whose overload is a guess stays unknown", () => {
        const guess = [
          "declare function pick(key: 'one'): string[];",
          "declare function pick(key: 'two'): number[];",
          "declare const key: any;",
        ].join("\n");
        const shape = extractShape(
          parseExpressionWithPrelude(guess, "[...pick(key)]"),
        );
        expect(shape).toEqual({ type: "array", items: { type: "unknown" } });
      });

      it("a value the checker cannot type contributes an unknown element", () => {
        expect(itemsOf("[...untyped]")).toEqual({ type: "unknown" });
        expect(itemsOf("[...missing.values()]")).toEqual({ type: "unknown" });
      });
    });
  });

  describe("wrappers", () => {
    it("`x as const` unwraps to inner shape", () => {
      expect(
        extractShape(parseExpression("({ status: 404 } as const)")),
      ).toEqual({
        type: "record",
        properties: {
          status: { type: "literal", value: 404, raw: "404" },
        },
      });
    });

    it("parenthesized expression unwraps", () => {
      expect(extractShape(parseExpression("((({ ok: true })))"))).toEqual({
        type: "record",
        properties: { ok: { type: "literal", value: true } },
      });
    });

    it("angle-bracket type assertion unwraps", () => {
      expect(extractShape(parseExpression("<const>({ ok: true })"))).toEqual({
        type: "record",
        properties: { ok: { type: "literal", value: true } },
      });
    });

    it("non-null assertion (`!`) unwraps", () => {
      expect(extractShape(parseExpression("({ ok: true }!)"))).toEqual({
        type: "record",
        properties: { ok: { type: "literal", value: true } },
      });
    });

    it("satisfies clause unwraps", () => {
      expect(
        extractShape(parseExpression("({ ok: true } satisfies object)")),
      ).toEqual({
        type: "record",
        properties: { ok: { type: "literal", value: true } },
      });
    });
  });

  describe("expression syntax", () => {
    it("unary plus on integer preserves the literal", () => {
      expect(extractShape(parseExpression("+42"))).toEqual({
        type: "literal",
        value: 42,
        raw: "42",
      });
    });

    it("negative float preserves the literal with signed raw", () => {
      expect(extractShape(parseExpression("-3.14"))).toEqual({
        type: "literal",
        value: -3.14,
        raw: "-3.14",
      });
    });

    it("template literal with substitution → text (can't narrow to value)", () => {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional TS source
      expect(extractShape(parseExpression("`hello ${name}`"))).toEqual({
        type: "text",
      });
    });

    it("`undefined` identifier → undefined shape", () => {
      expect(extractShape(parseExpression("undefined"))).toEqual({
        type: "undefined",
      });
    });

    it("BigInt literal → bigint ref", () => {
      expect(extractShape(parseExpression("123n"))).toEqual({
        type: "ref",
        name: "bigint",
      });
    });

    it("ternary with distinct literal branches → union of literals", () => {
      expect(extractShape(parseExpression('(flag ? "yes" : 42)'))).toEqual({
        type: "union",
        variants: [
          { type: "literal", value: "yes" },
          { type: "literal", value: 42, raw: "42" },
        ],
      });
    });

    it("ternary with identical branches collapses", () => {
      expect(extractShape(parseExpression('(flag ? "a" : "a")'))).toEqual({
        type: "literal",
        value: "a",
      });
    });

    it("heterogeneous array → union of distinct literal variants", () => {
      expect(extractShape(parseExpression('[1, "two", true]'))).toEqual({
        type: "array",
        items: {
          type: "union",
          variants: [
            { type: "literal", value: 1, raw: "1" },
            { type: "literal", value: "two" },
            { type: "literal", value: true },
          ],
        },
      });
    });

    it("array with repeated literals dedupes", () => {
      expect(extractShape(parseExpression("[1, 1, 1]"))).toEqual({
        type: "array",
        items: { type: "literal", value: 1, raw: "1" },
      });
    });
  });

  // -------------------------------------------------------------------------
  // AST-based resolution (preserves literal narrowness the type checker would widen)
  // -------------------------------------------------------------------------

  describe("AST resolution", () => {
    it('untyped `const x = "ok"; x` resolves to the literal via the AST', () => {
      // The type checker at the reference site would give `string` (widened).
      // The AST walker follows the declaration to the literal initializer and
      // preserves `"ok"`. (Name chosen to avoid `status`: a DOM global in
      // `lib.dom.d.ts`: which the type checker shadows over local decls in
      // this in-memory test setup.)
      const expr = parseExpressionWithPrelude(
        'const greeting = "ok" as const;',
        "greeting",
      );
      expect(extractShape(expr)).toEqual({
        type: "literal",
        value: "ok",
      });
    });

    it("walks across a chain of assignments", () => {
      const expr = parseExpressionWithPrelude(
        'const a = "hello"; const b = a;',
        "b",
      );
      expect(extractShape(expr)).toEqual({
        type: "literal",
        value: "hello",
      });
    });

    it("reads a property through an initializer record", () => {
      const expr = parseExpressionWithPrelude(
        'const user = { id: "u1", name: "ada" };',
        "user.id",
      );
      expect(extractShape(expr)).toEqual({
        type: "literal",
        value: "u1",
      });
    });

    it("reads a property through a destructuring binding", () => {
      const expr = parseExpressionWithPrelude(
        'const { id } = { id: "u1", name: "ada" };',
        "id",
      );
      expect(extractShape(expr)).toEqual({
        type: "literal",
        value: "u1",
      });
    });

    it.each([
      ["a rename", '{ id: "taken", label: "row" }', "{ id: label }"],
      [
        "a quoted key",
        '{ "order-id": "taken", label: "row" }',
        '{ "order-id": label }',
      ],
      ["a numeric key", '{ 0: "taken", label: "row" }', "{ 0: label }"],
      [
        "a nested pattern",
        '{ label: "row", owner: { label: "taken" } }',
        "{ owner: { label } }",
      ],
      [
        "a rename in a nested pattern",
        '{ id: "row", label: "row", owner: { id: "taken", label: "row" } }',
        "{ owner: { id: label } }",
      ],
      [
        "a default nothing needs",
        '{ id: "taken", label: "row" }',
        '{ id: label = "none" }',
      ],
    ])("reads the property %s takes", (_, row, pattern) => {
      const expr = parseExpressionWithPrelude(
        `const row = ${row}; const ${pattern} = row;`,
        "label",
      );
      expect(extractShape(expr)).toEqual({ type: "literal", value: "taken" });
    });

    it.each([
      [
        "the rest of an object",
        '{ id: 1, label: "row" }',
        "{ id, ...label }",
        { type: "record", properties: { label: { type: "text" } } },
      ],
      [
        "the rest of a nested object",
        '{ label: "row", owner: { label: "row", id: 1 } }',
        "{ owner: { label: name, ...label } }",
        { type: "record", properties: { id: { type: "number" } } },
      ],
      [
        "a computed key",
        '{ id: 1, label: "row" }',
        '{ ["id" as const]: label }',
        { type: "number" },
      ],
      ["a position", "[1, 2]", "[, label]", { type: "number" }],
      [
        "a position in an object",
        '{ label: "row", items: [1, 2] }',
        "{ items: [label] }",
        { type: "number" },
      ],
      [
        "a property in a list",
        '[{ label: "row", id: 1 }]',
        "[{ id: label }]",
        { type: "number" },
      ],
    ])(
      "leaves a name that takes %s to its type",
      (_, row, pattern, expected) => {
        const expr = parseExpressionWithPrelude(
          `const row = ${row}; const ${pattern} = row;`,
          "label",
        );
        expect(extractShape(expr)).toMatchObject(expected);
      },
    );

    it.each([
      ["a property that may be missing", '{ label?: "row" }', "{}"],
      [
        "a property only one of the objects has",
        '{ label?: "row" }',
        'Math.random() > 0.5 ? { label: "row" } : {}',
      ],
      ["a property that may be undefined", "unknown", "{ label: undefined }"],
    ])("leaves a default that %s may need to its type", (_, type, row) => {
      const expr = parseExpressionWithPrelude(
        `const row = ${row}; const { label = "none" as string } = row as { label?: string } & (${type});`,
        "label",
      );
      expect(extractShape(expr)).toEqual({ type: "text" });
    });

    it("leaves a name a parameter takes apart to its type, whatever variable it is written inside", () => {
      const expr = parseExpression(
        "{ label: 'row', read: ({ label }: { label: number }) => label }",
      );
      const read = expr.getFirstDescendantByKindOrThrow(
        SyntaxKind.ArrowFunction,
      );
      expect(extractShape(read.getBody() as Expression)).toEqual({
        type: "number",
      });
    });

    it("follows a single-return function call", () => {
      const expr = parseExpressionWithPrelude(
        'function greet() { return "hello"; }',
        "greet()",
      );
      expect(extractShape(expr)).toEqual({
        type: "literal",
        value: "hello",
      });
    });

    it("follows an arrow-function expression body call", () => {
      const expr = parseExpressionWithPrelude(
        'const greet = () => "hi";',
        "greet()",
      );
      expect(extractShape(expr)).toEqual({
        type: "literal",
        value: "hi",
      });
    });

    it("stops at multi-statement function bodies (falls back to checker)", () => {
      // Multi-statement function bodies aren't safely expandable at the AST
      // level (branching returns, effects, etc). We hand off to the type
      // checker, which returns the declared return type.
      const expr = parseExpressionWithPrelude(
        'function greet() { console.log("hi"); return "hi"; }',
        "greet()",
      );
      expect(extractShape(expr)).toEqual({ type: "text" });
    });

    it("cyclic const declarations don't hang", () => {
      // `const a = a` is invalid TS but the walker should still terminate.
      const expr = parseExpressionWithPrelude("const a: string = a;", "a");
      // Falls through to the checker, which gives `string`.
      expect(extractShape(expr)).toEqual({ type: "text" });
    });
  });

  describe("a function that calls itself", () => {
    const TREE =
      "interface Tree { name: string; left: Tree | null; right: Tree | null }";
    const orNull = (shape: object) => ({
      type: "union",
      variants: [shape, { type: "null" }],
    });
    const record = (properties: object) => ({ type: "record", properties });

    it("goes around for one call as far as the depth limit lets it", () => {
      let shape = extractShape(
        parseExpressionWithPrelude(
          "const list = (n: any): any => ({ kind: 'item', next: n.next ? list(n.next) : null });",
          "list({})",
        ),
      );
      let rounds = 0;
      while (shape?.type === "record") {
        const { next }: Record<string, TypeShape> = shape.properties;
        rounds += 1;
        shape = next.type === "union" ? next.variants[0] : null;
      }
      expect(rounds).toBeGreaterThan(10);
    });

    it.each([
      ["any", "any", { type: "unknown" }],
      ["a type", "Tree", record({ name: { type: "text" } })],
    ])(
      "leaves both of two calls to the checker when the function returns %s",
      (_, type, inner) => {
        const shape = extractShape(
          parseExpressionWithPrelude(
            `${TREE} const copy = (n: ${type}): ${type} => ({ name: "a", left: n.left ? copy(n.left) : null, right: n.right ? copy(n.right) : null });`,
            `copy({} as ${type})`,
          ),
        );
        expect(shape).toMatchObject(
          record({
            name: { type: "literal", value: "a" },
            left: orNull(inner),
            right: orNull(inner),
          }),
        );
      },
    );

    it("keeps the literals each branch returns before it calls itself", () => {
      const expr = parseExpressionWithPrelude(
        `const typeOf = (s: any): any =>
          s.items ? { kind: "list", of: typeOf(s.items) }
          : s.keys ? { kind: "map", key: typeOf(s.keys), value: typeOf(s.values) }
          : { kind: "text" };`,
        "typeOf({})",
      );
      expect(JSON.stringify(extractShape(expr))).toMatch(
        /"list".*"map".*"text"/,
      );
    });

    it("ends for functions that call each other", () => {
      const expr = parseExpressionWithPrelude(
        `const even = (n: any): any => n.a ? { at: "even", next: odd(n.a) } : odd(n.b);
         const odd = (n: any): any => n.a ? { at: "odd", next: even(n.a) } : even(n.b);`,
        "even({})",
      );
      expect(extractShape(expr)).not.toBeNull();
    });

    it("ends when each of many functions calls all the others", () => {
      const names = Array.from({ length: 26 }, (_, at) => `f${at}`);
      const functions = names.map((name) => {
        const others = names.filter((other) => other !== name);
        const calls = others.map((one) => `n.${one} ? ${one}(n.${one}) : `);
        return `function ${name}(n: any): any { return ${calls.join("")}n; }`;
      });
      const expr = parseExpressionWithPrelude(functions.join("\n"), "f0({})");
      expect(extractShape(expr)).not.toBeNull();
    });

    it("reads the next value from the start again", () => {
      const prelude =
        "const copy = (n: any): any => ({ left: copy(n.left), right: copy(n.right) }); const greet = () => 'hi';";
      const read = (call: string) =>
        extractShape(parseExpressionWithPrelude(prelude, call));

      expect(read("copy({})")).toEqual(read("copy({})"));
      expect(read("[greet(), greet()]")).toEqual({
        type: "array",
        items: { type: "literal", value: "hi" },
      });
    });
  });

  describe("a local written more than once", () => {
    const literal = (value: unknown) => ({ type: "literal", value });
    const oneOf = (...values: unknown[]) => ({
      type: "union",
      variants: values.map(literal),
    });
    const TEXT = { type: "text" };

    /** What the last `return label` says in a function with these statements. */
    function shapeOfLabel(statements: string, parameters = "paid: boolean") {
      const project = createStrictTestProject();
      const file = project.createSourceFile(
        "in.ts",
        `
        interface Row { id: string }
        declare function load(id?: string): Row;
        declare function find(id: string): Row | null;
        declare const rows: Row[];
        function read(${parameters}) {
          ${statements}
          return label;
        }
        `,
      );
      const returned = file
        .getFunctionOrThrow("read")
        .getDescendantsOfKind(SyntaxKind.ReturnStatement)
        .filter((one) => one.getExpression()?.getText() === "label");
      return extractShape(returned.at(-1)?.getExpression() as Expression);
    }

    it.each([
      [
        "either arm of an if",
        'let label = "new"; if (paid) { label = "done"; } else { label = "open"; }',
        oneOf("done", "open"),
      ],
      [
        "the arm an if may skip",
        'let label = "new"; if (paid) { label = "done"; }',
        oneOf("done", "new"),
      ],
      [
        "an if with no braces",
        'let label = "new"; if (paid) label = "done";',
        oneOf("done", "new"),
      ],
      ["an overwrite", 'let label = "new"; label = "done";', literal("done")],
      [
        "an overwrite through a cast",
        'let label = "new"; (label as string) = "done";',
        literal("done"),
      ],
      [
        "an arm that returned",
        'let label = "new"; if (paid) { label = "done"; return null; }',
        literal("new"),
      ],
      [
        "a catch",
        'let label = "new"; try { load(); } catch { label = "failed"; }',
        oneOf("failed", "new"),
      ],
      [
        "a switch",
        'let label = "new"; switch (paid) { case true: label = "done"; break; default: label = "open"; }',
        oneOf("done", "open"),
      ],
      [
        "a switch with no default",
        'let label = "new"; switch (paid) { case true: label = "done"; break; }',
        oneOf("done", "new"),
      ],
      [
        "a var",
        'var label = "new"; if (paid) { label = "done"; }',
        oneOf("done", "new"),
      ],
      ["a block", 'let label = "new"; { label = "done"; }', literal("done")],
      [
        "another name",
        'let status = "new"; if (paid) { status = "done"; } const label = status;',
        oneOf("done", "new"),
      ],
      [
        "an overwrite a nested function reads",
        'let label = "new"; label = "done"; rows.map(() => label);',
        literal("done"),
      ],
      [
        "a template",
        'let label = "new"; label = `order ${rows.length}`;',
        TEXT,
      ],
    ])("reads what %s leaves in it", (_, statements, expected) => {
      expect(shapeOfLabel(statements)).toEqual(expected);
    });

    it("reads a write before it and not one after it", () => {
      const project = createStrictTestProject();
      const file = project.createSourceFile(
        "in.ts",
        `
        function read(paid: boolean) {
          let label = "new";
          if (paid) {
            label = "done";
            return label;
          }
          label = "open";
          return null;
        }
        `,
      );
      const [returned] = file
        .getFunctionOrThrow("read")
        .getDescendantsOfKind(SyntaxKind.ReturnStatement);
      expect(extractShape(returned?.getExpression() as Expression)).toEqual(
        literal("done"),
      );
    });

    it.each([
      [
        "a list",
        'let label: string[] = []; label = ["done"];',
        { type: "array", items: TEXT },
      ],
      [
        "an object",
        "let label: { ok: boolean } = { ok: false }; if (paid) { label = { ok: true }; }",
        { type: "record", properties: { ok: { type: "boolean" } } },
      ],
      [
        "a field of an object",
        'let row = { state: "new" }; if (paid) { row = { state: "done" }; } const label = row.state;',
        TEXT,
      ],
      [
        "a sum",
        "let label = 1; label = label + rows.length;",
        { type: "number" },
      ],
      [
        "a field read off the last write",
        'const row = { state: "new" }; let label = row.state; if (paid) { label = "done"; }',
        TEXT,
      ],
      [
        "a position in a list",
        'const names = ["new"]; let label = names[0]; if (paid) { label = "done"; }',
        TEXT,
      ],
    ])("gives its type when it is %s", (_, statements, expected) => {
      expect(shapeOfLabel(statements)).toEqual(expected);
    });

    it.each([
      ["in a loop", 'for (const row of rows) { label = "done"; }'],
      ["in a loop it leaves", 'while (paid) { label = "done"; break; }'],
      ["by a loop's head", "for (label of rows.map((row) => row.id)) {}"],
      ["by adding to it", 'label += "done";'],
      ["in an inline branch", 'paid && (label = "done");'],
      ["by a pattern", "[label] = rows.map((row) => row.id);"],
      ["by an object pattern", "({ id: label } = load());"],
      ["by a shorthand pattern", "({ label } = { label: load().id });"],
      ["in a try", 'try { label = "done"; load(); label = "kept"; } catch {}'],
      [
        "in a block with a label",
        'out: { if (paid) break out; label = "done"; }',
      ],
      ["by a call", "label = load().id;"],
      [
        "by a call of a function in the same file",
        'function name() { return "done"; } label = name();',
      ],
      ["in a callback", 'rows.forEach(() => { label = "done"; });'],
      ["by a nested function", 'function set() { label = "done"; } set();'],
    ])("gives its type when it is written %s", (_, write) => {
      expect(shapeOfLabel(`let label = "new"; ${write}`)).toEqual(TEXT);
    });

    it("gives the type a check leaves when it can't read the write", () => {
      expect(
        shapeOfLabel(
          "let label: Row | null = null; label = find('1'); if (label === null) { return null; }",
        ),
      ).toMatchObject({ type: "record" });
    });

    it.each([
      [
        "a callback writes, with a nullable type",
        "let label: string | null = null; rows.forEach((row) => { label = row.id; });",
        { type: "union", variants: [TEXT, { type: "null" }] },
      ],
      [
        "a callback writes, with no type",
        "let label = null; rows.forEach((row) => { label = row.id; });",
        { type: "unknown" },
      ],
      [
        "a callback writes, with no initializer",
        "let label: string | undefined; rows.forEach((row) => { label = row.id; });",
        { type: "union", variants: [TEXT, { type: "undefined" }] },
      ],
      [
        "a cast in a loop writes",
        'let label: "new" | "done" = "new"; while (paid) { (label as string) = "done"; break; }',
        oneOf("done", "new"),
      ],
    ])("gives the declared type of one %s", (_, statements, expected) => {
      expect(shapeOfLabel(statements)).toEqual(expected);
    });

    it("doesn't take the fallback of a variable the process may have", () => {
      expect(
        shapeOfLabel(
          'let label = process.env.LABEL ?? "new"; if (paid) { label = "done"; }',
        ),
      ).not.toMatchObject({ type: "union" });
    });

    it.each([
      ["a const", 'const label = "new";', literal("new")],
      ["a let nothing writes again", 'let label = "new";', literal("new")],
      [
        "a let set after it is declared",
        'let label; if (paid) { label = "done"; } else { label = "open"; }',
        TEXT,
      ],
      [
        "a const another function's parameter shadows",
        'const label = "new"; rows.map((label) => label.id);',
        literal("new"),
      ],
    ])("leaves %s as it was", (_, statements, expected) => {
      expect(shapeOfLabel(statements)).toEqual(expected);
    });

    it.each([
      ["a parameter", "label: string", 'if (!label) { label = "none"; }'],
      [
        "a destructured parameter",
        "{ label }: { label: string }",
        'if (!label) { label = "none"; }',
      ],
      [
        "a parameter with a default",
        'label = "new"',
        'if (!label) { label = "none"; }',
      ],
    ])("leaves %s to its type", (_, parameters, statements) => {
      expect(shapeOfLabel(statements, parameters)).toEqual(TEXT);
    });

    it("leaves a destructured let to its type", () => {
      expect(
        shapeOfLabel(
          'let { label } = { label: "new" }; if (paid) { label = "done"; }',
        ),
      ).toEqual(TEXT);
    });

    it("leaves a name from outside the function to its type", () => {
      const project = createStrictTestProject();
      const file = project.createSourceFile(
        "in.ts",
        `
        let current = "none";
        export function set(next: boolean) { if (next) { current = "some"; } }
        export function get() { return current; }
        `,
      );
      const returned = file
        .getFunctionOrThrow("get")
        .getFirstDescendantByKindOrThrow(SyntaxKind.ReturnStatement);
      expect(extractShape(returned.getExpression() as Expression)).toEqual(
        TEXT,
      );
    });

    it("leaves a call of a function it is set to more than once to its type", () => {
      expect(
        shapeOfLabel(
          'let greet = () => "hi"; if (paid) { greet = () => "bye"; } const label = greet();',
        ),
      ).toEqual(TEXT);
    });
  });

  // -------------------------------------------------------------------------
  // Type-checker fallback (types without literal initializers)
  // -------------------------------------------------------------------------

  describe("type-checker resolution", () => {
    it("bare identifier with declared record type expands to record", () => {
      const expr = parseExpressionWithPrelude(
        "declare const user: { id: string; name: string; active: boolean };",
        "user",
      );
      expect(extractShape(expr)).toEqual({
        type: "record",
        properties: {
          id: { type: "text" },
          name: { type: "text" },
          active: { type: "boolean" },
        },
      });
    });

    it("property access on a typed record resolves to the field's primitive", () => {
      const expr = parseExpressionWithPrelude(
        "declare const user: { id: string; age: number };",
        "user.age",
      );
      expect(extractShape(expr)).toEqual({ type: "number" });
    });

    it("call expression return type is resolved", () => {
      const expr = parseExpressionWithPrelude(
        "declare function getUser(): { id: string };",
        "getUser()",
      );
      expect(extractShape(expr)).toEqual({
        type: "record",
        properties: { id: { type: "text" } },
      });
    });

    it("awaited promise returns its resolved type", () => {
      const sf = parseExpressionWithPrelude(
        "async function _run() {\n  const p: Promise<{ id: string }> = null as any;\n  return await p;\n}",
        "1",
      ).getSourceFile();
      const awaitNode = sf.getFirstDescendantByKindOrThrow(
        SyntaxKind.AwaitExpression,
      );
      expect(extractShape(awaitNode)).toEqual({
        type: "record",
        properties: { id: { type: "text" } },
      });
    });

    it("await fn() resolves through AST to the function's literal return", () => {
      // `await fn()` where fn has a single literal return: the AST path
      // preserves the literal narrowness that the type checker would
      // widen to `string`. Without await-unwrapping in resolve(), we'd
      // fall straight to the type checker and get `{ kind: text }`.
      const sf = parseExpressionWithPrelude(
        'async function fn() { return { kind: "ok" as const }; }\nasync function _run() { return await fn(); }',
        "1",
      ).getSourceFile();
      const awaitNodes = sf.getDescendantsOfKind(SyntaxKind.AwaitExpression);
      const awaited = awaitNodes.find((n) =>
        n.getExpression().getText().includes("fn("),
      );
      if (awaited === undefined) {
        throw new Error("await fn() not found");
      }
      expect(extractShape(awaited)).toEqual({
        type: "record",
        properties: { kind: { type: "literal", value: "ok" } },
      });
    });

    it("optional fields produce union-with-undefined", () => {
      const expr = parseExpressionWithPrelude(
        "declare const user: { id: string; email?: string };",
        "user",
      );
      const shape = extractShape(expr);
      expect(shape?.type).toBe("record");
      if (shape?.type !== "record") {
        return;
      }
      expect(shape.properties.id).toEqual({ type: "text" });
      expect(shape.properties.email.type).toBe("union");
      if (shape.properties.email.type !== "union") {
        return;
      }
      expect(shape.properties.email.variants).toEqual(
        expect.arrayContaining([{ type: "text" }, { type: "undefined" }]),
      );
      expect(shape.properties.email.variants).toHaveLength(2);
    });

    it("recursive types terminate at a ref", () => {
      const expr = parseExpressionWithPrelude(
        "interface Node { name: string; children: Node[] }\ndeclare const root: Node;",
        "root",
      );
      const shape = extractShape(expr);
      expect(shape?.type).toBe("record");
      if (shape?.type === "record") {
        expect(shape.properties.name).toEqual({ type: "text" });
        expect(shape.properties.children.type).toBe("array");
      }
    });

    it("recursive union (JSON-like alias) terminates without stack overflow", () => {
      // Reproduction of the Twenty extract failure: a recursive type alias
      // that goes union → array → union without an object boundary in the
      // cycle. The depth+seen guards in typeToShape must bottom out.
      const expr = parseExpressionWithPrelude(
        "type Json = string | number | boolean | null | Json[] | { [k: string]: Json };\ndeclare const j: Json;",
        "j",
      );
      const shape = extractShape(expr);
      expect(shape).not.toBeNull();
    });

    it("opaque named types (Date, Promise) surface as refs, not records", () => {
      const expr = parseExpressionWithPrelude(
        "declare const createdAt: Date;",
        "createdAt",
      );
      expect(extractShape(expr)).toEqual({ type: "ref", name: "Date" });
    });

    it("extractAwaitedShape unwraps Promise<T>, PromiseLike<T>, nested promises, and union promises", () => {
      const direct = parseExpressionWithPrelude(
        "declare function load(): Promise<{ id: string; total: number }>;",
        "load()",
      );
      expect(extractAwaitedShape(direct)).toEqual({
        type: "record",
        properties: {
          id: { type: "text" },
          total: { type: "number" },
        },
      });

      const promiseLike = parseExpressionWithPrelude(
        "declare function load(): PromiseLike<{ ok: boolean }>;",
        "load()",
      );
      expect(extractAwaitedShape(promiseLike)).toEqual({
        type: "record",
        properties: { ok: { type: "boolean" } },
      });

      const nested = parseExpressionWithPrelude(
        "declare const p: Promise<Promise<{ id: string }>>;",
        "p",
      );
      expect(extractAwaitedShape(nested)).toEqual({
        type: "record",
        properties: { id: { type: "text" } },
      });

      const union = parseExpressionWithPrelude(
        "declare const v: { id: string } | Promise<{ id: string; extra: number }>;",
        "v",
      );
      expect(extractAwaitedShape(union)?.type).toBe("union");

      const voidPromise = parseExpressionWithPrelude(
        "declare function remove(): Promise<void>;",
        "remove()",
      );
      expect(extractAwaitedShape(voidPromise)).toEqual({ type: "undefined" });

      const anyUnion = parseExpressionWithPrelude(
        "declare const v: Promise<any> | any;",
        "v",
      );
      expect(extractAwaitedShape(anyUnion)).toBeNull();

      const plain = parseExpressionWithPrelude("", '{ id: "1" }');
      expect(extractAwaitedShape(plain)).toEqual({
        type: "record",
        properties: { id: { type: "literal", value: "1" } },
      });
    });

    it("declared union type becomes a TypeShape union", () => {
      const expr = parseExpressionWithPrelude(
        "declare const v: string | number;",
        "v",
      );
      const shape = extractShape(expr);
      expect(shape?.type).toBe("union");
      if (shape?.type === "union") {
        expect(shape.variants).toEqual(
          expect.arrayContaining([{ type: "text" }, { type: "number" }]),
        );
      }
    });

    it("Record<string, T> index signature → dictionary", () => {
      const expr = parseExpressionWithPrelude(
        "declare const users: Record<string, { id: string }>;",
        "users",
      );
      expect(extractShape(expr)).toEqual({
        type: "dictionary",
        values: {
          type: "record",
          properties: { id: { type: "text" } },
        },
      });
    });

    it("inline index signature → dictionary", () => {
      const expr = parseExpressionWithPrelude(
        "declare const counts: { [k: string]: number };",
        "counts",
      );
      expect(extractShape(expr)).toEqual({
        type: "dictionary",
        values: { type: "number" },
      });
    });

    it("literal type inferred by const-narrowing surfaces as literal", () => {
      const expr = parseExpressionWithPrelude(
        'declare const greeting: "ok";',
        "greeting",
      );
      expect(extractShape(expr)).toEqual({
        type: "literal",
        value: "ok",
      });
    });
  });

  // -------------------------------------------------------------------------
  // Spread resolution via the type checker
  // -------------------------------------------------------------------------

  describe("spread resolution", () => {
    it("typed spread source inlines its properties", () => {
      const expr = parseExpressionWithPrelude(
        "declare const user: { id: string; name: string };",
        "({ ...user, admin: true })",
      );
      expect(extractShape(expr)).toEqual({
        type: "record",
        properties: {
          id: { type: "text" },
          name: { type: "text" },
          admin: { type: "literal", value: true },
        },
      });
    });

    it("later property overrides a spread-provided field", () => {
      const expr = parseExpressionWithPrelude(
        "declare const user: { id: string; name: string };",
        '({ ...user, name: "override" })',
      );
      const shape = extractShape(expr);
      expect(shape?.type).toBe("record");
      if (shape?.type === "record") {
        expect(shape.properties.name).toEqual({
          type: "literal",
          value: "override",
        });
        expect(shape.properties.id).toEqual({ type: "text" });
        expect(shape.spreads).toBeUndefined();
      }
    });

    it("unresolvable spread remains in spreads[]", () => {
      expect(
        extractShape(parseExpression("({ ...rest, admin: true })")),
      ).toEqual({
        type: "record",
        properties: { admin: { type: "literal", value: true } },
        spreads: [{ sourceText: "rest" }],
      });
    });

    it("spread of typed record merges with explicit property in source order", () => {
      const expr = parseExpressionWithPrelude(
        "declare const defaults: { role: string };\ndeclare const user: { id: string };",
        "({ ...defaults, ...user, admin: true })",
      );
      expect(extractShape(expr)).toEqual({
        type: "record",
        properties: {
          role: { type: "text" },
          id: { type: "text" },
          admin: { type: "literal", value: true },
        },
      });
    });
  });

  // -------------------------------------------------------------------------
  // Literal narrowness preservation (aspiration verification)
  // -------------------------------------------------------------------------

  describe("literal narrowness without as const", () => {
    it("preserves string literal in direct object literal (no as const needed)", () => {
      // The syntactic pass reads the AST node, not the type.
      // { status: "deleted" } → literal("deleted"), not text.
      expect(extractShape(parseExpression('({ status: "deleted" })'))).toEqual({
        type: "record",
        properties: {
          status: { type: "literal", value: "deleted" },
        },
      });
    });

    it("preserves literal through variable binding to object literal", () => {
      // const result = { status: "deleted" }; → resolves through variable
      const expr = parseExpressionWithPrelude(
        'const result = { status: "deleted" };',
        "result",
      );
      expect(extractShape(expr)).toEqual({
        type: "record",
        properties: {
          status: { type: "literal", value: "deleted" },
        },
      });
    });

    it("preserves literal through single-return local function", () => {
      // function build() { return { status: "deleted" }; }
      // extractShape(build()) → literal preserved via resolveCall
      const expr = parseExpressionWithPrelude(
        'function buildDeleted() { return { status: "deleted" }; }',
        "buildDeleted()",
      );
      expect(extractShape(expr)).toEqual({
        type: "record",
        properties: {
          status: { type: "literal", value: "deleted" },
        },
      });
    });

    it("expands named interface to record (not ref)", () => {
      // interface User { id: string; name: string }
      // declare const user: User → record, not ref
      const expr = parseExpressionWithPrelude(
        "interface User { id: string; name: string; }\ndeclare const user: User;",
        "user",
      );
      const shape = extractShape(expr);
      expect(shape?.type).toBe("record");
      if (shape?.type === "record") {
        expect(shape.properties.id).toEqual({ type: "text" });
        expect(shape.properties.name).toEqual({ type: "text" });
      }
    });

    it("loses literal narrowness through typed variable binding", () => {
      // When a variable has an explicit type annotation that widens the literal,
      // the AST resolver still walks to the initializer and preserves the literal.
      const expr = parseExpressionWithPrelude(
        'const result: { status: string } = { status: "deleted" };',
        "result",
      );
      // The initializer IS the object literal, so syntactic pass catches it
      expect(extractShape(expr)).toEqual({
        type: "record",
        properties: {
          status: { type: "literal", value: "deleted" },
        },
      });
    });
  });
});
