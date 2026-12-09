import { describe, expect, it } from "vitest";

import {
  analyzeConditionReads,
  bodyPathOf,
  containerAllowsStatedNull,
  narrowShape,
  transitionsForDefaultCheck,
} from "./narrowUnion.js";

import type {
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

const text: TypeShape = { type: "text" };
const num: TypeShape = { type: "number" };
const integer: TypeShape = { type: "integer" };
const bool: TypeShape = { type: "boolean" };
const NULL: TypeShape = { type: "null" };
const UNSTATED_NULL: TypeShape = { type: "null", unstated: true };
const UNDEF: TypeShape = { type: "undefined" };
const UNKNOWN: TypeShape = { type: "unknown" };
const REF: TypeShape = { type: "ref", name: "Other" };

const record = (
  properties: Record<string, TypeShape>,
  spreads?: Array<{ sourceText: string }>,
): TypeShape => ({
  type: "record",
  properties,
  ...(spreads !== undefined ? { spreads } : {}),
});
const union = (...variants: TypeShape[]): TypeShape => ({
  type: "union",
  variants,
});
const lit = (value: string | number | boolean): TypeShape => ({
  type: "literal",
  value,
});

const ACCESSORS = new Set(["json", "body"]);

const bodyRoot: ValueRef = {
  type: "dependency",
  name: "res.json",
  accessChain: [],
};
const bodyField = (...path: string[]): ValueRef =>
  path.reduce<ValueRef>(
    (from, property) => ({
      type: "derived",
      from,
      derivation: { type: "propertyAccess", property },
    }),
    bodyRoot,
  );

const note = record({ kind: lit("note"), name: text });
const link = record({ kind: lit("link"), url: text });
const noteOrLink = union(note, link);

describe("bodyPathOf", () => {
  it("extracts paths through dependency, derived propertyAccess, destructured, awaited and input refs", () => {
    expect(bodyPathOf(bodyRoot, ACCESSORS)).toEqual([]);
    expect(bodyPathOf(bodyField("kind"), ACCESSORS)).toEqual(["kind"]);
    expect(bodyPathOf(bodyField("item", "url"), ACCESSORS)).toEqual([
      "item",
      "url",
    ]);
    expect(
      bodyPathOf(
        {
          type: "derived",
          from: {
            type: "derived",
            from: bodyRoot,
            derivation: { type: "awaited" },
          },
          derivation: { type: "destructured", field: "name" },
        },
        ACCESSORS,
      ),
    ).toEqual(["name"]);
    expect(
      bodyPathOf(
        { type: "input", inputRef: "res", path: ["body", "courier", "name"] },
        ACCESSORS,
      ),
    ).toEqual(["courier", "name"]);
  });

  it("returns null for non-body refs, literals, and method calls", () => {
    expect(bodyPathOf({ type: "literal", value: "x" }, ACCESSORS)).toBeNull();
    expect(
      bodyPathOf(
        { type: "dependency", name: "session", accessChain: ["user"] },
        ACCESSORS,
      ),
    ).toBeNull();
    expect(
      bodyPathOf(
        {
          type: "derived",
          from: bodyRoot,
          derivation: { type: "methodCall", method: "toString", args: [] },
        },
        ACCESSORS,
      ),
    ).toBeNull();
  });
});

describe("narrowShape", () => {
  it("returns the shape unchanged when there are no conditions", () => {
    expect(narrowShape(noteOrLink, [], ACCESSORS)).toBe(noteOrLink);
  });

  it("narrows a discriminated union on equality and negated equality", () => {
    const eqLink: Predicate = {
      type: "comparison",
      left: bodyField("kind"),
      op: "eq",
      right: { type: "literal", value: "link" },
    };
    const flipped: Predicate = {
      type: "comparison",
      left: { type: "literal", value: "link" },
      op: "eq",
      right: bodyField("kind"),
    };
    const neqLink: Predicate = {
      type: "comparison",
      left: bodyField("kind"),
      op: "neq",
      right: { type: "literal", value: "link" },
    };

    expect(narrowShape(noteOrLink, [eqLink], ACCESSORS)).toEqual(link);
    expect(narrowShape(noteOrLink, [flipped], ACCESSORS)).toEqual(link);
    expect(
      narrowShape(
        noteOrLink,
        [{ type: "negation", operand: eqLink }],
        ACCESSORS,
      ),
    ).toEqual(note);
    expect(narrowShape(noteOrLink, [neqLink], ACCESSORS)).toEqual(note);
  });

  it("narrows on numeric and boolean literals, and keeps wide or unknown variants", () => {
    const codeUnion = union(
      record({ code: integer, label: text }),
      record({ code: num, amount: num }),
      record({ code: bool, ok: bool }),
      record({ code: text, raw: text }),
      record({ code: REF, extra: text }),
    );
    const eqInt: Predicate = {
      type: "comparison",
      left: bodyField("code"),
      op: "eq",
      right: { type: "literal", value: 2 },
    };
    expect(narrowShape(codeUnion, [eqInt], ACCESSORS)).toEqual(
      union(
        record({ code: integer, label: text }),
        record({ code: num, amount: num }),
        record({ code: REF, extra: text }),
      ),
    );

    const eqFloat: Predicate = {
      type: "comparison",
      left: bodyField("code"),
      op: "eq",
      right: { type: "literal", value: 1.5 },
    };
    expect(narrowShape(codeUnion, [eqFloat], ACCESSORS)).toEqual(
      union(
        record({ code: num, amount: num }),
        record({ code: REF, extra: text }),
      ),
    );

    const eqBool: Predicate = {
      type: "comparison",
      left: bodyField("code"),
      op: "eq",
      right: { type: "literal", value: true },
    };
    expect(narrowShape(codeUnion, [eqBool], ACCESSORS)).toEqual(
      union(
        record({ code: bool, ok: bool }),
        record({ code: REF, extra: text }),
      ),
    );
  });

  it("narrows on propertyExists both positively and negated", () => {
    const hasUrl: Predicate = {
      type: "propertyExists",
      subject: bodyRoot,
      property: "url",
      negated: false,
    };
    expect(narrowShape(noteOrLink, [hasUrl], ACCESSORS)).toEqual(link);
    expect(
      narrowShape(
        noteOrLink,
        [{ type: "negation", operand: hasUrl }],
        ACCESSORS,
      ),
    ).toEqual(note);

    // Optional property may be absent, so negated propertyExists keeps the variant.
    const maybeUrl = record({ url: union(text, UNDEF) });
    expect(
      narrowShape(
        union(note, maybeUrl),
        [{ type: "negation", operand: hasUrl }],
        ACCESSORS,
      ),
    ).toEqual(union(note, maybeUrl));

    // Spreads and dictionaries may carry any key.
    const spreadRec = record({ kind: text }, [{ sourceText: "...rest" }]);
    const dict: TypeShape = { type: "dictionary", values: text };
    expect(
      narrowShape(union(note, spreadRec, dict), [hasUrl], ACCESSORS),
    ).toEqual(union(spreadRec, dict));

    // `"url" in body` throws on null rather than narrowing null out.
    expect(narrowShape(union(link, NULL), [hasUrl], ACCESSORS)).toEqual(
      union(link, NULL),
    );
  });

  it("narrows on truthinessCheck and nullCheck", () => {
    const bodyTruthy: Predicate = {
      type: "truthinessCheck",
      subject: bodyRoot,
      negated: false,
    };
    const bodyNotNull: Predicate = {
      type: "nullCheck",
      subject: bodyRoot,
      negated: true,
    };
    const bodyIsNull: Predicate = {
      type: "nullCheck",
      subject: bodyRoot,
      negated: false,
    };
    const eqNull: Predicate = {
      type: "comparison",
      left: bodyRoot,
      op: "eq",
      right: { type: "literal", value: null },
    };
    const neqNull: Predicate = {
      type: "comparison",
      left: bodyRoot,
      op: "neq",
      right: { type: "literal", value: null },
    };

    const nullable = union(note, NULL);
    expect(narrowShape(nullable, [bodyTruthy], ACCESSORS)).toEqual(note);
    expect(narrowShape(nullable, [bodyNotNull], ACCESSORS)).toEqual(note);
    expect(narrowShape(nullable, [bodyIsNull], ACCESSORS)).toEqual(NULL);
    expect(narrowShape(nullable, [neqNull], ACCESSORS)).toEqual(note);
    expect(narrowShape(nullable, [eqNull], ACCESSORS)).toEqual(NULL);
    expect(
      narrowShape(
        nullable,
        [
          {
            type: "negation",
            operand: {
              type: "truthinessCheck",
              subject: bodyRoot,
              negated: true,
            },
          },
        ],
        ACCESSORS,
      ),
    ).toEqual(note);

    // Truthiness on a field present only on one variant excludes the other.
    const urlTruthy: Predicate = {
      type: "truthinessCheck",
      subject: bodyField("url"),
      negated: false,
    };
    expect(narrowShape(noteOrLink, [urlTruthy], ACCESSORS)).toEqual(link);

    // Falsy check on a literal-true field drops that variant.
    const litTrue = record({ ok: lit(true), data: text });
    const litFalse = record({ ok: lit(false), error: text });
    const okFalsy: Predicate = {
      type: "truthinessCheck",
      subject: bodyField("ok"),
      negated: true,
    };
    expect(narrowShape(union(litTrue, litFalse), [okFalsy], ACCESSORS)).toEqual(
      litFalse,
    );
  });

  it("narrows on typeCheck while remembering typeof null === 'object'", () => {
    const textOrRecordOrNull = union(text, note, NULL, num, bool, UNDEF);
    const isString: Predicate = {
      type: "typeCheck",
      subject: bodyRoot,
      expectedType: "string",
    };
    const isObject: Predicate = {
      type: "typeCheck",
      subject: bodyRoot,
      expectedType: "object",
    };
    const notString: Predicate = { type: "negation", operand: isString };

    expect(narrowShape(textOrRecordOrNull, [isString], ACCESSORS)).toEqual(
      text,
    );
    expect(narrowShape(textOrRecordOrNull, [isObject], ACCESSORS)).toEqual(
      union(note, NULL),
    );
    expect(narrowShape(union(text, note), [notString], ACCESSORS)).toEqual(
      note,
    );
    expect(
      narrowShape(
        union(text, note),
        [{ type: "typeCheck", subject: bodyRoot, expectedType: "CustomClass" }],
        ACCESSORS,
      ),
    ).toEqual(union(text, note));

    // Number, boolean, undefined, unknown, and absent-field type checks.
    const mixed = union(
      record({ val: integer }),
      record({ val: bool }),
      record({ val: UNKNOWN }),
      record({ other: text }),
    );
    expect(
      narrowShape(
        mixed,
        [
          {
            type: "typeCheck",
            subject: bodyField("val"),
            expectedType: "number",
          },
        ],
        ACCESSORS,
      ),
    ).toEqual(union(record({ val: integer }), record({ val: UNKNOWN })));
    expect(
      narrowShape(
        mixed,
        [
          {
            type: "typeCheck",
            subject: bodyField("val"),
            expectedType: "boolean",
          },
        ],
        ACCESSORS,
      ),
    ).toEqual(union(record({ val: bool }), record({ val: UNKNOWN })));
    expect(
      narrowShape(
        mixed,
        [
          {
            type: "typeCheck",
            subject: bodyField("val"),
            expectedType: "undefined",
          },
        ],
        ACCESSORS,
      ),
    ).toEqual(union(record({ val: UNKNOWN }), record({ other: text })));
  });

  it("steps through nested unions, dictionaries, and opaque variants during path lookup", () => {
    const wrappedUnion = union(
      record({
        meta: union(record({ tag: lit("a") }), record({ other: text })),
      }),
      record({ meta: { type: "dictionary", values: text } }),
      record({ meta: REF }),
      record({ meta: NULL }),
      record({ meta: union(record({ tag: lit("b") }), UNKNOWN) }),
      record({ meta: union(text, NULL) }),
    );
    const tagIsA: Predicate = {
      type: "comparison",
      left: bodyField("meta", "tag"),
      op: "eq",
      right: { type: "literal", value: "a" },
    };
    const narrowed = narrowShape(wrappedUnion, [tagIsA], ACCESSORS);
    expect(narrowed.type).toBe("union");
    if (narrowed.type === "union") {
      // Every variant that could have tag === "a" or is opaque/non-object stays.
      expect(narrowed.variants.length).toBe(6);
    }

    // Absent field in nullCheck, propertyExists, and literal comparison.
    const withOrWithout = union(record({ tag: text }), record({ other: text }));
    expect(
      narrowShape(
        withOrWithout,
        [{ type: "nullCheck", subject: bodyField("tag"), negated: true }],
        ACCESSORS,
      ),
    ).toEqual(record({ tag: text }));
    expect(
      narrowShape(
        union(
          record({ tag: NULL }),
          record({ tag: text }),
          record({ tag: lit("ok") }),
        ),
        [
          {
            type: "comparison",
            left: bodyField("tag"),
            op: "eq",
            right: { type: "literal", value: "ok" },
          },
        ],
        ACCESSORS,
      ),
    ).toEqual(union(record({ tag: text }), record({ tag: lit("ok") })));
    expect(
      narrowShape(
        union(
          record({ items: { type: "array", items: text } }),
          record({ items: text }),
        ),
        [
          {
            type: "comparison",
            left: bodyField("items"),
            op: "eq",
            right: { type: "literal", value: "x" },
          },
        ],
        ACCESSORS,
      ),
    ).toEqual(record({ items: text }));

    // Unrelated non-body subject or shorter path than basePath is ignored.
    const unrelated: Predicate = {
      type: "nullCheck",
      subject: { type: "dependency", name: "other", accessChain: [] },
      negated: true,
    };
    const rootCheck: Predicate = {
      type: "nullCheck",
      subject: bodyRoot,
      negated: true,
    };
    expect(
      narrowShape(
        record({ nested: union(note, link) }),
        [unrelated, rootCheck],
        ACCESSORS,
      ),
    ).toEqual(record({ nested: union(note, link) }));
  });

  it("handles compound and/or, nested unions, and opaque/unrelated predicates", () => {
    const a = record({ kind: lit("a"), x: text });
    const b = record({ kind: lit("b"), x: text });
    const c = record({ kind: lit("c"), z: text });
    const abc = union(a, b, c);

    const orAB: Predicate = {
      type: "compound",
      op: "or",
      operands: [
        {
          type: "comparison",
          left: bodyField("kind"),
          op: "eq",
          right: { type: "literal", value: "a" },
        },
        {
          type: "comparison",
          left: bodyField("kind"),
          op: "eq",
          right: { type: "literal", value: "b" },
        },
      ],
    };
    expect(narrowShape(abc, [orAB], ACCESSORS)).toEqual(union(a, b));
    expect(
      narrowShape(abc, [{ type: "negation", operand: orAB }], ACCESSORS),
    ).toEqual(c);

    // Nested union inside a record property.
    const wrapped = record({
      item: noteOrLink,
      courier: union(record({ name: text }), NULL),
    });
    const nestedGuards: Predicate[] = [
      {
        type: "comparison",
        left: bodyField("item", "kind"),
        op: "eq",
        right: { type: "literal", value: "link" },
      },
      { type: "nullCheck", subject: bodyField("courier"), negated: true },
    ];
    expect(narrowShape(wrapped, nestedGuards, ACCESSORS)).toEqual(
      record({ item: link, courier: record({ name: text }) }),
    );

    // Contradictory guard keeps the original union rather than producing an empty one.
    const impossible: Predicate = {
      type: "comparison",
      left: bodyField("kind"),
      op: "eq",
      right: { type: "literal", value: "other" },
    };
    expect(narrowShape(noteOrLink, [impossible], ACCESSORS)).toEqual(
      noteOrLink,
    );

    // Opaque, call, and non-eq comparisons leave the union intact.
    expect(
      narrowShape(
        noteOrLink,
        [
          {
            type: "opaque",
            sourceText: "check(body)",
            reason: "complexExpression",
          },
          { type: "call", callee: "isLink", args: [bodyRoot] },
          {
            type: "comparison",
            left: bodyField("kind"),
            op: "gt",
            right: { type: "literal", value: "a" },
          },
          {
            type: "comparison",
            left: bodyField("kind"),
            op: "eq",
            right: { type: "dependency", name: "expected", accessChain: [] },
          },
        ],
        ACCESSORS,
      ),
    ).toEqual(noteOrLink);
  });

  it("does not drop a root null when only a nested field is tested", () => {
    const nullableBody = union(
      record({ courier: union(record({ name: text }), NULL) }),
      NULL,
    );
    const guard: Predicate = {
      type: "nullCheck",
      subject: bodyField("courier"),
      negated: true,
    };
    const narrowed = narrowShape(nullableBody, [guard], ACCESSORS);
    expect(containerAllowsStatedNull(narrowed, [])).toBe(true);
    expect(containerAllowsStatedNull(narrowed, ["courier"])).toBe(false);
  });
});

describe("containerAllowsStatedNull", () => {
  it("distinguishes stated null from unstated null, at root and nested paths", () => {
    expect(containerAllowsStatedNull(union(note, NULL), [])).toBe(true);
    expect(containerAllowsStatedNull(union(note, UNSTATED_NULL), [])).toBe(
      false,
    );
    expect(containerAllowsStatedNull(note, [])).toBe(false);
    expect(
      containerAllowsStatedNull(
        record({ courier: union(record({ name: text }), NULL) }),
        ["courier"],
      ),
    ).toBe(true);
    expect(
      containerAllowsStatedNull(
        record({ courier: union(record({ name: text }), UNSTATED_NULL) }),
        ["courier"],
      ),
    ).toBe(false);
    expect(containerAllowsStatedNull(record({ id: text }), ["missing"])).toBe(
      false,
    );
    expect(containerAllowsStatedNull(UNKNOWN, ["courier"])).toBe(false);
  });
});

describe("analyzeConditionReads", () => {
  it("distinguishes short-circuit guarded reads from unguarded reads", () => {
    const guardedAnd: Predicate = {
      type: "compound",
      op: "and",
      operands: [
        { type: "truthinessCheck", subject: bodyRoot, negated: false },
        {
          type: "truthinessCheck",
          subject: bodyField("exists"),
          negated: false,
        },
      ],
    };
    const guarded = analyzeConditionReads([guardedAnd], ACCESSORS);
    expect(guarded.shortCircuitGuarded.has("\0exists")).toBe(true);
    expect(guarded.unguarded).toEqual([]);

    // The negated `else` of `if (data && data.exists)` is still short-circuit guarded.
    const negatedGuarded = analyzeConditionReads(
      [{ type: "negation", operand: guardedAnd }],
      ACCESSORS,
    );
    expect(negatedGuarded.shortCircuitGuarded.has("\0exists")).toBe(true);
    expect(negatedGuarded.unguarded).toEqual([]);

    // `if (!data || !data.exists)` guards `data.exists` via `or` short-circuiting.
    const guardedOr: Predicate = {
      type: "compound",
      op: "or",
      operands: [
        {
          type: "comparison",
          left: bodyRoot,
          op: "eq",
          right: { type: "literal", value: null },
        },
        {
          type: "truthinessCheck",
          subject: bodyField("exists"),
          negated: true,
        },
      ],
    };
    expect(analyzeConditionReads([guardedOr], ACCESSORS).unguarded).toEqual([]);

    // Unguarded `if (data.exists)` reports `["exists"]` as unguarded.
    const unguarded = analyzeConditionReads(
      [
        {
          type: "truthinessCheck",
          subject: bodyField("exists"),
          negated: false,
        },
      ],
      ACCESSORS,
    );
    expect(unguarded.unguarded).toEqual([["exists"]]);
    expect(unguarded.shortCircuitGuarded.size).toBe(0);

    // Separate conditions in sequence: earlier condition guards later condition.
    const sequential = analyzeConditionReads(
      [
        { type: "nullCheck", subject: bodyRoot, negated: true },
        {
          type: "propertyExists",
          subject: bodyRoot,
          property: "url",
          negated: false,
        },
      ],
      ACCESSORS,
    );
    expect(sequential.unguarded).toEqual([]);
    expect(sequential.shortCircuitGuarded.has("\0url")).toBe(true);
  });
});

describe("transitionsForDefaultCheck", () => {
  const mk = (
    id: string,
    conditions: Predicate[],
    isDefault = false,
  ): Transition => ({
    id,
    conditions,
    output: { type: "return", value: null },
    effects: [],
    location: { start: 1, end: 5 },
    isDefault,
  });

  it("replaces a synthetic default with the two written complementary arms", () => {
    const cond: Predicate = {
      type: "comparison",
      left: bodyField("kind"),
      op: "eq",
      right: { type: "literal", value: "link" },
    };
    const tIf = mk("if", [cond]);
    const tElse = mk("else", [{ type: "negation", operand: cond }]);
    const tStatus = mk("status", [
      {
        type: "comparison",
        left: {
          type: "derived",
          from: { type: "dependency", name: "fetch", accessChain: [] },
          derivation: { type: "propertyAccess", property: "status" },
        },
        op: "eq",
        right: { type: "literal", value: 404 },
      },
    ]);
    const tDefault = mk("default", [], true);

    const result = transitionsForDefaultCheck(
      [tStatus, tIf, tElse, tDefault],
      (p) =>
        p.type === "comparison" &&
        p.right.type === "literal" &&
        p.right.value === 404,
    );
    expect(result.map((t) => [t.id, t.isDefault])).toEqual([
      ["status", false],
      ["if", true],
      ["else", true],
    ]);
  });

  it("leaves transitions alone when there is no complementary non-status pair", () => {
    const tDefault = mk("default", [], true);
    expect(transitionsForDefaultCheck([tDefault], () => false)).toEqual([
      tDefault,
    ]);
  });
});
