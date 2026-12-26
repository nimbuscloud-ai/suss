import { describe, expect, it } from "vitest";

import {
  containerAllowsStatedNull,
  narrowShape,
  readsInConditions,
} from "./narrowUnion.js";

import type { Predicate, TypeShape, ValueRef } from "@suss/behavioral-ir";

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

describe("narrowShape", () => {
  it("returns the shape unchanged when there are no conditions", () => {
    expect(narrowShape(noteOrLink, [], ACCESSORS)).toBe(noteOrLink);
  });

  it("drops only the variants a strict null check excludes", () => {
    const parent = record({ name: text });
    const child = record({ parent: union(parent, NULL) });
    const root = record({ id: text });
    const tree = union(child, root);
    const check = (
      negated: boolean,
      strictly?: "null" | "undefined",
    ): Predicate => ({
      type: "nullCheck",
      subject: bodyField("parent"),
      negated,
      ...(strictly === undefined ? {} : { strictly }),
    });

    // `parent !== null` is true on a variant with no parent, since the read gives undefined.
    expect(narrowShape(tree, [check(true, "null")], ACCESSORS)).toEqual(
      union(record({ parent }), root),
    );
    // `parent !== undefined` drops the variant with no parent and keeps a null parent.
    expect(narrowShape(tree, [check(true, "undefined")], ACCESSORS)).toEqual(
      child,
    );
    expect(narrowShape(tree, [check(true)], ACCESSORS)).toEqual(
      record({ parent }),
    );
    // `parent === null` runs only on a null parent; `=== undefined` only on no parent.
    expect(narrowShape(tree, [check(false, "null")], ACCESSORS)).toEqual(
      record({ parent: NULL }),
    );
    expect(narrowShape(tree, [check(false, "undefined")], ACCESSORS)).toEqual(
      root,
    );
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

  it("can't tell which variant a guard with a hidden value passes", () => {
    const eqHidden: Predicate = {
      type: "comparison",
      left: bodyField("kind"),
      op: "eq",
      right: { type: "unresolved", sourceText: "<hidden>" },
    };
    const flipped: Predicate = {
      type: "comparison",
      left: { type: "unresolved", sourceText: "<hidden>" },
      op: "neq",
      right: bodyField("kind"),
    };
    const elsewhere: Predicate = {
      ...eqHidden,
      left: { type: "dependency", name: "settings", accessChain: ["key"] },
    };

    for (const guard of [
      eqHidden,
      flipped,
      { type: "negation" as const, operand: eqHidden },
      { type: "compound" as const, op: "or" as const, operands: [eqHidden] },
    ]) {
      expect(narrowShape(noteOrLink, [guard], ACCESSORS)).toEqual(UNKNOWN);
    }
    expect(narrowShape(noteOrLink, [elsewhere], ACCESSORS)).toEqual(noteOrLink);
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

describe("readsInConditions", () => {
  it("splits reads behind a null check in the condition from unguarded reads", () => {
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
    const guarded = readsInConditions([guardedAnd], ACCESSORS);
    expect(guarded.behindNullCheck.has("\0exists")).toBe(true);
    expect(guarded.unguarded).toEqual([]);

    // The negated `else` of `if (data && data.exists)` reads it behind the check too.
    const negatedGuarded = readsInConditions(
      [{ type: "negation", operand: guardedAnd }],
      ACCESSORS,
    );
    expect(negatedGuarded.behindNullCheck.has("\0exists")).toBe(true);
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
    expect(readsInConditions([guardedOr], ACCESSORS).unguarded).toEqual([]);

    // Unguarded `if (data.exists)` reports `["exists"]` as unguarded.
    const unguarded = readsInConditions(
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
    expect(unguarded.behindNullCheck.size).toBe(0);

    // Separate conditions in sequence: earlier condition guards later condition.
    const sequential = readsInConditions(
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
    expect(sequential.behindNullCheck.has("\0url")).toBe(true);
  });

  it("counts `!== null` as a null check and `!== undefined` as none", () => {
    const thenName = (check: Predicate): Predicate => ({
      type: "compound",
      op: "and",
      operands: [
        check,
        {
          type: "truthinessCheck",
          subject: bodyField("parent", "name"),
          negated: false,
        },
      ],
    });
    const notNull = readsInConditions(
      [
        thenName({
          type: "nullCheck",
          subject: bodyField("parent"),
          negated: true,
          strictly: "null",
        }),
      ],
      ACCESSORS,
    );
    expect(notNull.behindNullCheck.has("parent\0name")).toBe(true);

    const notUndefined = readsInConditions(
      [
        thenName({
          type: "nullCheck",
          subject: bodyField("parent"),
          negated: true,
          strictly: "undefined",
        }),
      ],
      ACCESSORS,
    );
    expect(notUndefined.behindNullCheck.size).toBe(0);
    expect(notUndefined.unguarded).toContainEqual(["parent", "name"]);
  });
});
