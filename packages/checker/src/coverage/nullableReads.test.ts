import { describe, expect, it } from "vitest";

import { optionalShape } from "@suss/behavioral-ir";

import {
  consumer,
  provider,
  response,
  statusEq,
  transition,
} from "../__fixtures__/pairs.js";
import { checkNullableReads } from "./nullableReads.js";

import type {
  Finding,
  Predicate,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

const record = (
  properties: Record<string, TypeShape>,
  nullSafe?: true,
): TypeShape => ({
  type: "record",
  properties,
  ...(nullSafe === undefined ? {} : { nullSafe }),
});
const orNull = (shape: TypeShape): TypeShape => ({
  type: "union",
  variants: [shape, { type: "null" }],
});

const unknown: TypeShape = { type: "unknown" };
const text: TypeShape = { type: "text" };

const bodyRef: ValueRef = {
  type: "dependency",
  name: "res",
  accessChain: ["body"],
};
const field = (...path: string[]): ValueRef =>
  path.reduce<ValueRef>(
    (from, property) => ({
      type: "derived",
      from,
      derivation: { type: "propertyAccess", property },
    }),
    bodyRef,
  );

/** A branch with `conditions` that reads `body` (a tree of reads) off the response. */
function reads(id: string, conditions: Predicate[], body: TypeShape) {
  return {
    ...transition(id, { conditions, output: { type: "return", value: null } }),
    expectedInput: record({ body }),
  };
}

function leaves(...fields: string[]): TypeShape {
  return record(Object.fromEntries(fields.map((f) => [f, unknown])));
}

function said(findings: Finding[]): Array<[string, string, string[]]> {
  return findings.map((f) => [
    f.confidence?.level ?? "high",
    f.description,
    (f.confidence?.reasons ?? []).map(String),
  ]);
}

describe("checkNullableReads", () => {
  it("counts no field the path only hands on, since nothing here reads it", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, orNull(record({ id: text, label: text }))),
      }),
    ]);
    const body = record({
      id: unknown,
      label: optionalShape(unknown),
    });
    const handsOn = (handedOn: string[]) =>
      consumer("client", [
        reads("ct-200", [statusEq(200)], { ...body, handedOn } as TypeShape),
      ]);

    expect(checkNullableReads(p, handsOn(["id", "label"]))).toEqual([]);
    expect(
      checkNullableReads(p, handsOn(["label"])).map((f) => f.description),
    ).toEqual([expect.stringContaining('reads "id" off the 200 body')]);
  });

  it("reports an unguarded read off a nullable body at low confidence", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, orNull(record({ id: text }))),
      }),
    ]);
    const c = consumer("client", [
      reads("ct-200", [statusEq(200)], leaves("id", "label")),
    ]);

    expect(said(checkNullableReads(p, c))).toEqual([
      [
        "low",
        'This consumer branch reads "id", "label" off the 200 body, which the provider allows to be null.',
        [
          "suss couldn't tell whether this path checks that the 200 body isn't null first",
        ],
      ],
    ]);
  });

  it("reports a read off a nullable object the branch has a default for, unless it tests the object", () => {
    // Python's `body.get("error", {}).get("code", "")` still gets the null.
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ error: orNull(record({ code: text })) })),
      }),
    ]);
    const found = (nullSafe?: true) =>
      checkNullableReads(
        p,
        consumer("client", [
          reads(
            "ct-200",
            [statusEq(200)],
            record({
              error: optionalShape(
                record({ code: optionalShape(unknown) }, nullSafe),
              ),
            }),
          ),
        ]),
      ).map((f) => f.description);

    expect(found()).toEqual([
      'This consumer branch reads "error.code" off "error" in the 200 body, which the provider allows to be null.',
    ]);
    expect(found(true)).toEqual([]);
  });

  it("summarizes past three fields", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(
          200,
          orNull(record({ id: text, a: text, b: text, c: text })),
        ),
      }),
    ]);
    const c = consumer("client", [
      reads("ct-many", [statusEq(200)], leaves("id", "a", "b", "c")),
    ]);

    expect(checkNullableReads(p, c).map((f) => f.description)).toEqual([
      'This consumer branch reads "id", "a", "b" and 1 more off the 200 body, which the provider allows to be null.',
    ]);
  });

  it("stays quiet when the branch's guards rule the null out", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, orNull(record({ id: text }))),
      }),
    ]);
    const c = consumer("client", [
      reads(
        "ct-loose",
        [statusEq(200), { type: "nullCheck", subject: bodyRef, negated: true }],
        leaves("id"),
      ),
      reads(
        "ct-strict",
        [
          statusEq(200),
          {
            type: "nullCheck",
            subject: bodyRef,
            negated: true,
            strictly: "null",
          },
        ],
        leaves("id"),
      ),
      reads(
        "ct-truthy",
        [
          statusEq(200),
          { type: "truthinessCheck", subject: bodyRef, negated: false },
        ],
        leaves("id"),
      ),
    ]);

    expect(checkNullableReads(p, c)).toEqual([]);
  });

  it("still reports a read after `!== undefined`, which lets a null through", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ parent: orNull(record({ name: text })) })),
      }),
    ]);
    const c = consumer("client", [
      reads(
        "ct-200",
        [
          statusEq(200),
          {
            type: "nullCheck",
            subject: field("parent"),
            negated: true,
            strictly: "undefined",
          },
        ],
        record({ parent: leaves("name") }),
      ),
    ]);

    expect(said(checkNullableReads(p, c))).toEqual([
      [
        "low",
        'This consumer branch reads "parent.name" off "parent" in the 200 body, which the provider allows to be null.',
        [
          'suss couldn\'t tell whether this path checks that "parent" isn\'t null first',
        ],
      ],
    ]);
  });

  it("reports a nested read under a nullable field, and not a read of the field itself", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ courier: orNull(record({ name: text })) })),
      }),
    ]);

    expect(
      checkNullableReads(
        p,
        consumer("client", [
          reads("ct-200", [statusEq(200)], record({ courier: leaves("name") })),
        ]),
      ).map((f) => f.description),
    ).toEqual([
      'This consumer branch reads "courier.name" off "courier" in the 200 body, which the provider allows to be null.',
    ]);
    expect(
      checkNullableReads(
        p,
        consumer("client", [
          reads("ct-leaf", [statusEq(200)], leaves("courier")),
        ]),
      ),
    ).toEqual([]);
    expect(
      checkNullableReads(
        p,
        consumer("client", [
          reads(
            "ct-checked",
            [
              statusEq(200),
              { type: "nullCheck", subject: field("courier"), negated: true },
            ],
            record({ courier: leaves("name") }),
          ),
        ]),
      ),
    ).toEqual([]);
  });

  it("leaves out a value every read takes with `?.`", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(
          200,
          orNull(record({ parent: orNull(record({ name: text })) })),
        ),
      }),
    ]);

    // `body?.parent?.name`: the body and the parent are both read null-safe.
    expect(
      checkNullableReads(
        p,
        consumer("client", [
          reads(
            "ct-safe",
            [statusEq(200)],
            record({ parent: record({ name: unknown }, true) }, true),
          ),
        ]),
      ),
    ).toEqual([]);
    // `body?.parent.name` still throws when the parent is null.
    expect(
      checkNullableReads(
        p,
        consumer("client", [
          reads(
            "ct-half",
            [statusEq(200)],
            record({ parent: record({ name: unknown }) }, true),
          ),
        ]),
      ).map((f) => f.description),
    ).toEqual([
      'This consumer branch reads "parent.name" off "parent" in the 200 body, which the provider allows to be null.',
    ]);
  });

  it("gives its own reason for a read the condition makes right after a null check", () => {
    // `if (body.parent && body.parent.name) return 1; return body.parent.name;`
    // The condition's read is safe, and the one after it throws.
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ parent: orNull(record({ name: text })) })),
      }),
    ]);
    const both: Predicate = {
      type: "compound",
      op: "and",
      operands: [
        { type: "truthinessCheck", subject: field("parent"), negated: false },
        {
          type: "truthinessCheck",
          subject: field("parent", "name"),
          negated: false,
        },
      ],
    };
    const c = consumer("client", [
      reads("ct-if", [statusEq(200), both], record({ parent: leaves("name") })),
      reads(
        "ct-after",
        [statusEq(200), { type: "negation", operand: both }],
        record({ parent: leaves("name") }),
      ),
    ]);

    expect(said(checkNullableReads(p, c))).toEqual([
      [
        "low",
        'This consumer branch reads "parent.name" off "parent" in the 200 body, which the provider allows to be null.',
        [
          'the condition reads "parent.name" only after checking that "parent" isn\'t null, and suss couldn\'t tell whether this path reads them again after the condition',
        ],
      ],
    ]);
    expect(checkNullableReads(p, c)[0]?.consumer.transitionId).toBe("ct-after");
  });

  it("gives the same reason on the else arm of `if (body && body.courier)`", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, orNull(record({ courier: text }))),
      }),
    ]);
    const both: Predicate = {
      type: "compound",
      op: "and",
      operands: [
        { type: "truthinessCheck", subject: bodyRef, negated: false },
        { type: "truthinessCheck", subject: field("courier"), negated: false },
      ],
    };
    const c = consumer("client", [
      reads(
        "ct-else",
        [statusEq(200), { type: "negation", operand: both }],
        leaves("courier"),
      ),
    ]);

    expect(said(checkNullableReads(p, c))).toEqual([
      [
        "low",
        'This consumer branch reads "courier" off the 200 body, which the provider allows to be null.',
        [
          'the condition reads "courier" only after checking that the 200 body isn\'t null, and suss couldn\'t tell whether this path reads them again after the condition',
        ],
      ],
    ]);
  });

  it("reports a falsy-field guard reading off a nullable failure body", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ exists: text, url: text })),
      }),
      transition("t-500", {
        output: response(500, orNull(record({ error: text }))),
      }),
    ]);
    const notExists: Predicate = {
      type: "negation",
      operand: {
        type: "truthinessCheck",
        subject: field("exists"),
        negated: false,
      },
    };
    const c = consumer("client", [
      transition("ct-else", {
        conditions: [notExists],
        output: { type: "return", value: null },
      }),
    ]);

    expect(said(checkNullableReads(p, c))).toEqual([
      [
        "low",
        'This consumer branch reads "exists" off the 500 body, which the provider allows to be null.',
        [
          "suss couldn't tell whether this path checks that the 500 body isn't null first",
        ],
      ],
    ]);
  });

  it("stays quiet when the falsy-field guard checks the body for null first", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ exists: text, url: text })),
      }),
      transition("t-500", {
        output: response(500, orNull(record({ error: text }))),
      }),
    ]);
    const c = consumer("client", [
      transition("ct-else", {
        conditions: [
          {
            type: "negation",
            operand: {
              type: "compound",
              op: "and",
              operands: [
                { type: "truthinessCheck", subject: bodyRef, negated: false },
                {
                  type: "truthinessCheck",
                  subject: field("exists"),
                  negated: false,
                },
              ],
            },
          },
        ],
        output: { type: "return", value: null },
      }),
    ]);

    expect(checkNullableReads(p, c)).toEqual([]);
  });

  it("reads each arm of a closing if/else in place of the path they rejoin into", () => {
    // `const { error } = await res.json(); if (error) { show(error.message) } else { show(null) }`
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ error: orNull(record({ message: text })) })),
      }),
    ]);
    const hasError: Predicate = {
      type: "truthinessCheck",
      subject: field("error"),
      negated: false,
    };
    const rejoinedWith = (elseReads: TypeShape) =>
      consumer("client", [
        {
          ...reads("ct-end", [], record({ error: leaves("message") })),
          isDefault: true,
        },
        reads("ct-error", [hasError], record({ error: leaves("message") })),
        reads("ct-none", [{ type: "negation", operand: hasError }], elseReads),
      ]);

    expect(checkNullableReads(p, rejoinedWith(leaves("error")))).toEqual([]);
    expect(
      said(
        checkNullableReads(p, rejoinedWith(record({ error: leaves("message") }))),
      ).map(([level, description]) => [level, description]),
    ).toEqual([
      [
        "low",
        'The consumer\'s fall-through path reads "error.message" off "error" in the 200 body, which the provider allows to be null.',
      ],
    ]);
  });

  it("returns nothing when the provider has no readable response bodies", () => {
    const p = provider("api", [
      transition("t-204", { output: response(204, null) }),
    ]);
    const c = consumer("client", [
      reads("ct-200", [statusEq(200)], leaves("id")),
    ]);

    expect(checkNullableReads(p, c)).toEqual([]);
  });
});
