import { describe, expect, it } from "vitest";

import {
  bodyFieldTruthy,
  consumer,
  opaqueResponse,
  provider,
  rangeResponse,
  response,
  statusEq,
  successFlag,
  transition,
} from "../__fixtures__/pairs.js";
import { checkResponseMisread } from "./responseMisread.js";

import type { Predicate, TypeShape, ValueRef } from "@suss/behavioral-ir";

const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});

const unknown: TypeShape = { type: "unknown" };
const text: TypeShape = { type: "text" };

function reading(
  id: string,
  opts: {
    conditions?: Parameters<typeof transition>[1]["conditions"];
    isDefault?: boolean;
    fields: string[];
  },
) {
  const t = transition(id, {
    ...(opts.conditions !== undefined ? { conditions: opts.conditions } : {}),
    output: { type: "return", value: null },
    ...(opts.isDefault !== undefined ? { isDefault: opts.isDefault } : {}),
  });
  return {
    ...t,
    expectedInput: record({
      body: record(Object.fromEntries(opts.fields.map((f) => [f, unknown]))),
    }),
  };
}

describe("checkResponseMisread — provider ranges", () => {
  it("reports a branch on 404 that reads a field the 4XX body does not carry", () => {
    const p = provider("api", [
      transition("t-4xx", {
        output: rangeResponse(record({ error: text })),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
      transition("t-200", {
        output: response(200, record({ message: text })),
      }),
    ]);
    const c = consumer("client", [
      reading("ct-404", { conditions: [statusEq(404)], fields: ["message"] }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("misreadProviderResponse");
    expect(findings[0].severity).toBe("error");
    expect(findings[0].provider.transitionId).toBe("t-4xx");
    expect(findings[0].description).toContain('reads "message"');
    expect(findings[0].description).toContain("the 4XX body");
    expect(findings[0].description).toContain("apart from the 200");
  });

  it("reports a fall-through path against a 2XX range body", () => {
    const p = provider("api", [
      transition("t-2xx", {
        output: rangeResponse(record({ name: text })),
        range: { min: 200, max: 299, spec: "2XX" },
      }),
    ]);
    const c = consumer("client", [
      reading("ct-default", { isDefault: true, fields: ["email"] }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("the 2XX body");
    expect(findings[0].description).toContain("neither does any other response");
  });

  it("says nothing when the range's body carries the field", () => {
    const p = provider("api", [
      transition("t-4xx", {
        output: rangeResponse(record({ error: text })),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
    ]);
    const c = consumer("client", [
      reading("ct-404", { conditions: [statusEq(404)], fields: ["error"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("treats a field a guard tests as a discriminator on a range body too", () => {
    const p = provider("api", [
      transition("t-2xx", {
        output: rangeResponse(record({ link: text })),
        range: { min: 200, max: 299, spec: "2XX" },
      }),
      transition("t-4xx", {
        output: rangeResponse(record({ error: text })),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
    ]);
    const c = consumer("client", [
      reading("ct-error", {
        conditions: [bodyFieldTruthy("error")],
        fields: ["error"],
      }),
      reading("ct-default", { isDefault: true, fields: ["link"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("claims an arrival once, under a literal before the range that also spans it", () => {
    const p = provider("api", [
      transition("t-404", { output: response(404, record({ error: text })) }),
      transition("t-4xx", {
        output: rangeResponse(record({ error: text })),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
    ]);
    const c = consumer("client", [
      reading("ct-404", { conditions: [statusEq(404)], fields: ["message"] }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("the 404 body");
  });
});

describe("checkResponseMisread", () => {
  it("reports a branch that reads a field the status it runs on does not carry", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ name: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-200", { conditions: [statusEq(200)], fields: ["email"] }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("misreadProviderResponse");
    expect(findings[0].severity).toBe("error");
    expect(findings[0].aspect).toBe("read");
    expect(findings[0].provider.transitionId).toBe("t-200");
    expect(findings[0].consumer.transitionId).toBe("ct-200");
    expect(findings[0].description).toContain('reads "email"');
    expect(findings[0].description).toContain("the 200 body");
    expect(findings[0].description).toContain("does not include it");
  });

  it("keeps the else of a status test off the status it tests", () => {
    // `if (res.status === 200) { ... } else { show((await res.json()).error) }`
    // against a provider whose failures come from a handler suss did not read.
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ slug: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-200", { conditions: [statusEq(200)], fields: [] }),
      reading("ct-else", {
        conditions: [{ type: "negation", operand: statusEq(200) }],
        fields: ["error"],
      }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("keeps the path after `if (res.ok) return` off the 2xx class", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ slug: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-rest", {
        isDefault: true,
        conditions: [successFlag(true)],
        fields: ["error"],
      }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("still judges the path after `if (res.ok) return` against a failure body", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ slug: text })) }),
      transition("t-404", { output: response(404, record({ message: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-rest", {
        isDefault: true,
        conditions: [successFlag(true)],
        fields: ["error"],
      }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings.map((f) => f.provider.transitionId)).toEqual(["t-404"]);
  });

  it("keeps the path after `if (res.status === 404) return` off the 404", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ items: text })) }),
      transition("t-404", { output: response(404, record({ message: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-rest", {
        isDefault: true,
        conditions: [{ type: "negation", operand: statusEq(404) }],
        fields: ["items"],
      }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("checks each status a consumer branches on independently", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ data: text })) }),
      transition("t-404", { output: response(404, record({ error: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-200", { conditions: [statusEq(200)], fields: ["result"] }),
      reading("ct-404", { conditions: [statusEq(404)], fields: ["error"] }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain('reads "result"');
    expect(findings[0].description).toContain("the 200 body");
  });

  it("says which other response does include the field", () => {
    const p = provider("api", [
      transition("t-404", { output: response(404, record({ code: text })) }),
      transition("t-400", { output: response(400, record({ error: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-404", { conditions: [statusEq(404)], fields: ["error"] }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain(
      "tells the 404 apart from the 400",
    );
  });

  it("reports the fall-through path against the 2xx body it runs on", () => {
    const p = provider("api", [
      transition("t-201", { output: response(201, record({ name: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-default", { isDefault: true, fields: ["email"] }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("fall-through path");
    expect(findings[0].description).toContain("the 201 body");
    expect(findings[0].description).toContain(
      "neither does any other response",
    );
  });

  it("does not report a field the consumer's own guards test", () => {
    // dub's refresh-domain: `if (res.error)` against a provider whose only
    // response is a 200 without error. Testing the field is telling the
    // cases apart, so reading it is not a misread on any of the paths.
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ success: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-default", { isDefault: true, fields: ["error"] }),
      reading("ct-error", {
        conditions: [bodyFieldTruthy("error")],
        fields: ["error"],
      }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("keeps the fall-through path off the failure statuses", () => {
    const p = provider("api", [
      transition("t-404", { output: response(404, record({ name: text })) }),
      transition("t-500", { output: response(500, record({ name: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-default", { isDefault: true, fields: ["missing"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("lets the fall-through path read a field only a failing body returns", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ name: text })) }),
      transition("t-404", { output: response(404, record({ error: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-default", { isDefault: true, fields: ["name", "error"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("skips a response a body-field guard keeps the branch off", () => {
    // `if (!res.ok && res.error) show(res.message)` never runs on the 404
    // whose body has no error to be truthy, so only the 400 is judged.
    const p = provider("api", [
      transition("t-400", { output: response(400, record({ error: text })) }),
      transition("t-404", { output: response(404, record({ code: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-failure", {
        conditions: [successFlag(true), bodyFieldTruthy("error")],
        fields: ["message"],
      }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("the 400 body");
  });

  it("claims nothing about a body with spreads or an opaque shape", () => {
    const spreadBody: TypeShape = {
      type: "record",
      properties: { name: text },
      spreads: [{ sourceText: "...rest" }],
    };
    const p = provider("api", [
      transition("t-200", { output: response(200, spreadBody) }),
      transition("t-201", {
        output: response(201, { type: "ref", name: "User" }),
      }),
    ]);
    const c = consumer("client", [
      reading("ct-default", { isDefault: true, fields: ["email"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("reports a field no union variant has at high confidence and a partial-variant field at low confidence", () => {
    const union = (...variants: TypeShape[]): TypeShape => ({
      type: "union",
      variants,
    });
    const p = provider("api", [
      transition("t-200", {
        output: response(200, union(record({ a: text }), record({ b: text }))),
      }),
    ]);
    const c = consumer("client", [
      reading("ct-200", {
        conditions: [statusEq(200)],
        fields: ["a", "missing"],
      }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(2);
    expect(findings[0].severity).toBe("error");
    expect(findings[0].description).toBe(
      'This consumer branch reads "a", which only some variants of the 200 body the provider sends include.',
    );
    expect(findings[0].confidence).toEqual({
      level: "low",
      reasons: [
        'only some variants of the 200 body union have "a", and suss couldn\'t tell whether this path narrows to them',
      ],
    });
    expect(findings[1].severity).toBe("error");
    expect(findings[1].confidence).toBeUndefined();
    expect(findings[1].description).toContain('reads "missing"');
  });

  describe("a body declared as a union (oneOf) of objects", () => {
    const bodyRef: ValueRef = {
      type: "dependency",
      name: "res",
      accessChain: ["body"],
    };
    const fieldRef = (...path: string[]): ValueRef =>
      path.reduce<ValueRef>(
        (from, property) => ({
          type: "derived",
          from,
          derivation: { type: "propertyAccess", property },
        }),
        bodyRef,
      );
    const note = record({
      kind: { type: "literal", value: "note" },
      name: text,
    });
    const link = record({
      kind: { type: "literal", value: "link" },
      url: text,
    });
    const noteOrLink: TypeShape = { type: "union", variants: [note, link] };

    it("stays quiet when every variant has the field", () => {
      const p = provider("api", [
        transition("t-200", { output: response(200, noteOrLink) }),
      ]);
      const c = consumer("client", [
        reading("ct-200", { conditions: [statusEq(200)], fields: ["kind"] }),
      ]);

      expect(checkResponseMisread(p, c)).toEqual([]);
    });

    it("stays quiet when the client narrows by a discriminator equality or in-check first", () => {
      const p = provider("api", [
        transition("t-200", { output: response(200, noteOrLink) }),
      ]);
      const kindIsLink: Predicate = {
        type: "comparison",
        left: fieldRef("kind"),
        op: "eq",
        right: { type: "literal", value: "link" },
      };
      const hasUrl: Predicate = {
        type: "propertyExists",
        subject: bodyRef,
        property: "url",
        negated: false,
      };
      const c = consumer("client", [
        reading("ct-link", {
          conditions: [statusEq(200), kindIsLink],
          fields: ["kind", "url"],
        }),
        reading("ct-note", {
          conditions: [statusEq(200), { type: "negation", operand: kindIsLink }],
          fields: ["kind", "name"],
        }),
        reading("ct-in", {
          conditions: [statusEq(200), hasUrl],
          fields: ["url"],
        }),
        reading("ct-not-in", {
          conditions: [statusEq(200), { type: "negation", operand: hasUrl }],
          fields: ["name"],
        }),
      ]);

      expect(checkResponseMisread(p, c)).toEqual([]);
    });

    it("reports a high-confidence error when the client narrows to a variant that lacks the field", () => {
      const p = provider("api", [
        transition("t-200", { output: response(200, noteOrLink) }),
      ]);
      const kindIsNote: Predicate = {
        type: "comparison",
        left: fieldRef("kind"),
        op: "eq",
        right: { type: "literal", value: "note" },
      };
      const c = consumer("client", [
        reading("ct-wrong", {
          conditions: [statusEq(200), kindIsNote],
          fields: ["url"],
        }),
      ]);

      const findings = checkResponseMisread(p, c);
      expect(findings).toHaveLength(1);
      expect(findings[0].confidence).toBeUndefined();
      expect(findings[0].description).toContain('reads "url"');
      expect(findings[0].description).toContain("does not include it");
    });

    it("handles a nested union field with and without narrowing", () => {
      const p = provider("api", [
        transition("t-200", {
          output: response(200, record({ item: noteOrLink })),
        }),
      ]);
      const unnarrowed = consumer("client", [
        {
          ...transition("ct-200", {
            conditions: [statusEq(200)],
            output: { type: "return", value: null },
          }),
          expectedInput: record({
            body: record({ item: record({ url: unknown }) }),
          }),
        },
      ]);
      const findings = checkResponseMisread(p, unnarrowed);
      expect(findings).toHaveLength(1);
      expect(findings[0].severity).toBe("error");
      expect(findings[0].confidence?.level).toBe("low");
      expect(findings[0].description).toContain('reads "item.url"');

      const narrowed = consumer("client", [
        {
          ...transition("ct-200", {
            conditions: [
              statusEq(200),
              {
                type: "comparison",
                left: fieldRef("item", "kind"),
                op: "eq",
                right: { type: "literal", value: "link" },
              },
            ],
            output: { type: "return", value: null },
          }),
          expectedInput: record({
            body: record({ item: record({ url: unknown }) }),
          }),
        },
      ]);
      expect(checkResponseMisread(p, narrowed)).toEqual([]);
    });
  });

  describe("a body declared as an object or null", () => {
    const bodyRef: ValueRef = {
      type: "dependency",
      name: "res",
      accessChain: ["body"],
    };
    const courierRef: ValueRef = {
      type: "derived",
      from: bodyRef,
      derivation: { type: "propertyAccess", property: "courier" },
    };
    const existsRef: ValueRef = {
      type: "derived",
      from: bodyRef,
      derivation: { type: "propertyAccess", property: "exists" },
    };
    const orNull = (shape: TypeShape): TypeShape => ({
      type: "union",
      variants: [shape, { type: "null" }],
    });

    it("reports a field the object lacks at high confidence and an unguarded nullable read at low confidence", () => {
      const p = provider("api", [
        transition("t-200", {
          output: response(200, orNull(record({ id: text }))),
        }),
      ]);
      const c = consumer("client", [
        reading("ct-200", {
          conditions: [statusEq(200)],
          fields: ["id", "label"],
        }),
      ]);

      const findings = checkResponseMisread(p, c);
      expect(
        findings.map((f) => [f.confidence?.level ?? "high", f.description]),
      ).toEqual([
        [
          "high",
          'This consumer branch reads "label", but the 200 body the provider sends does not include it, and neither does any other response.',
        ],
        [
          "low",
          'This consumer branch reads "id", "label" off the 200 body, which the provider allows to be null.',
        ],
      ]);
      expect(findings[1].confidence?.reasons).toEqual([
        "suss couldn't tell whether this path checks that the 200 body isn't null first",
      ]);

      // Reading more than three fields off a nullable body summarizes the rest.
      const many = consumer("client", [
        reading("ct-many", {
          conditions: [statusEq(200)],
          fields: ["id", "a", "b", "c"],
        }),
      ]);
      const manyNull = checkResponseMisread(
        provider("api", [
          transition("t-200", {
            output: response(
              200,
              orNull(record({ id: text, a: text, b: text, c: text })),
            ),
          }),
        ]),
        many,
      );
      expect(manyNull.map((f) => f.description)).toEqual([
        'This consumer branch reads "id", "a", "b" and 1 more off the 200 body, which the provider allows to be null.',
      ]);
    });

    it("stays quiet on a nullable body when the branch checks for null first", () => {
      const p = provider("api", [
        transition("t-200", {
          output: response(200, orNull(record({ id: text }))),
        }),
      ]);
      const notNull: Predicate = {
        type: "nullCheck",
        subject: bodyRef,
        negated: true,
      };
      const truthy: Predicate = {
        type: "truthinessCheck",
        subject: bodyRef,
        negated: false,
      };
      const c = consumer("client", [
        reading("ct-notnull", {
          conditions: [statusEq(200), notNull],
          fields: ["id"],
        }),
        reading("ct-truthy", {
          conditions: [statusEq(200), truthy],
          fields: ["id"],
        }),
      ]);

      expect(checkResponseMisread(p, c)).toEqual([]);
    });

    it("reports an unguarded nested read under a nullable field and stays quiet when checked or read as a leaf", () => {
      const p = provider("api", [
        transition("t-200", {
          output: response(
            200,
            record({ courier: orNull(record({ name: text })) }),
          ),
        }),
      ]);
      const unguarded = consumer("client", [
        {
          ...transition("ct-200", {
            conditions: [statusEq(200)],
            output: { type: "return", value: null },
          }),
          expectedInput: record({
            body: record({ courier: record({ name: unknown }) }),
          }),
        },
      ]);
      const findings = checkResponseMisread(p, unguarded);
      expect(findings).toHaveLength(1);
      expect(findings[0].severity).toBe("error");
      expect(findings[0].description).toBe(
        'This consumer branch reads "courier.name" off "courier" in the 200 body, which the provider allows to be null.',
      );
      expect(findings[0].confidence).toEqual({
        level: "low",
        reasons: [
          'suss couldn\'t tell whether this path checks that "courier" isn\'t null first',
        ],
      });

      // Reading `body.courier` as a leaf doesn't dereference null.
      const leafRead = consumer("client", [
        reading("ct-leaf", { conditions: [statusEq(200)], fields: ["courier"] }),
      ]);
      expect(checkResponseMisread(p, leafRead)).toEqual([]);

      // Checking `body.courier !== null` clears the finding.
      const checked = consumer("client", [
        {
          ...transition("ct-checked", {
            conditions: [
              statusEq(200),
              { type: "nullCheck", subject: courierRef, negated: true },
            ],
            output: { type: "return", value: null },
          }),
          expectedInput: record({
            body: record({ courier: record({ name: unknown }) }),
          }),
        },
      ]);
      expect(checkResponseMisread(p, checked)).toEqual([]);
    });

    it("doesn't report a nullable body on the else arm of `if (body && body.courier)`", () => {
      const p = provider("api", [
        transition("t-200", {
          output: response(
            200,
            orNull(record({ courier: orNull(record({ name: text })) })),
          ),
        }),
      ]);
      const bothTruthy: Predicate = {
        type: "compound",
        op: "and",
        operands: [
          { type: "truthinessCheck", subject: bodyRef, negated: false },
          { type: "truthinessCheck", subject: courierRef, negated: false },
        ],
      };
      const c = consumer("client", [
        {
          ...transition("ct-if", {
            conditions: [statusEq(200), bothTruthy],
            output: { type: "return", value: null },
          }),
          expectedInput: record({
            body: record({ courier: record({ name: unknown }) }),
          }),
        },
        {
          ...transition("ct-else", {
            conditions: [statusEq(200), { type: "negation", operand: bothTruthy }],
            output: { type: "return", value: null },
          }),
          expectedInput: record({ body: record({ courier: unknown }) }),
        },
      ]);

      expect(checkResponseMisread(p, c)).toEqual([]);
    });

    it("reports a falsy-field guard reading off a nullable failure body when there is no null check", () => {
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
        operand: { type: "truthinessCheck", subject: existsRef, negated: false },
      };
      const unguarded = consumer("client", [
        transition("ct-else", {
          conditions: [notExists],
          output: { type: "return", value: null },
        }),
      ]);

      const findings = checkResponseMisread(p, unguarded);
      expect(findings).toHaveLength(1);
      expect(findings[0].severity).toBe("error");
      expect(findings[0].description).toBe(
        'This consumer branch reads "exists" off the 500 body, which the provider allows to be null.',
      );
      expect(findings[0].confidence?.level).toBe("low");

      // With `if (data && data.exists)`, `data.exists` is short-circuit guarded.
      const guarded = consumer("client", [
        transition("ct-else", {
          conditions: [
            {
              type: "negation",
              operand: {
                type: "compound",
                op: "and",
                operands: [
                  { type: "truthinessCheck", subject: bodyRef, negated: false },
                  { type: "truthinessCheck", subject: existsRef, negated: false },
                ],
              },
            },
          ],
          output: { type: "return", value: null },
        }),
      ]);
      expect(checkResponseMisread(p, guarded)).toEqual([]);
    });

    it("keeps a body-field guard off a body whose object lacks the field", () => {
      // `if (!res.ok && res.error) show(res.message)` never runs on a 404
      // whose object has no error, and the null can't make it truthy either.
      const p = provider("api", [
        transition("t-400", { output: response(400, record({ error: text })) }),
        transition("t-404", {
          output: response(404, orNull(record({ code: text }))),
        }),
      ]);
      const c = consumer("client", [
        reading("ct-failure", {
          conditions: [successFlag(true), bodyFieldTruthy("error")],
          fields: ["message"],
        }),
      ]);

      const findings = checkResponseMisread(p, c);
      expect(findings.map((f) => f.description)).toEqual([
        expect.stringContaining("the 400 body"),
      ]);
    });

    it("doesn't name a body whose object lacks the field as one that has it", () => {
      const p = provider("api", [
        transition("t-409", {
          output: response(409, orNull(record({ code: text }))),
        }),
        transition("t-400", { output: response(400, record({ error: text })) }),
        transition("t-404", {
          output: response(404, orNull(record({ code: text }))),
        }),
      ]);
      const c = consumer("client", [
        reading("ct-404", { conditions: [statusEq(404)], fields: ["error"] }),
      ]);

      const findings = checkResponseMisread(p, c);
      expect(
        findings
          .filter((f) => f.confidence === undefined)
          .map((f) => f.description),
      ).toEqual([expect.stringContaining("apart from the 400 whose body")]);
    });
  });

  it("stays quiet when another response with the same status carries the field", () => {
    const p = provider("api", [
      transition("t-200a", { output: response(200, record({ a: text })) }),
      transition("t-200b", {
        output: response(200, record({ a: text, b: text })),
      }),
    ]);
    const c = consumer("client", [
      reading("ct-200", { conditions: [statusEq(200)], fields: ["b"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("does not read the accessor a client reaches the body through as a body field", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ name: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-default", { isDefault: true, fields: ["name", "body"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("returns nothing when the provider has no readable response bodies", () => {
    const p = provider("api", [
      transition("t-204", { output: response(204, null) }),
      transition("t-opaque", { output: opaqueResponse() }),
    ]);
    const c = consumer("client", [
      reading("ct-default", { isDefault: true, fields: ["name"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("skips a consumer transition with no body reads", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ name: text })) }),
    ]);
    const bare = transition("ct-bare", {
      output: { type: "return", value: null },
      isDefault: true,
    });
    const opaqueRead = {
      ...transition("ct-opaque", { output: { type: "return", value: null } }),
      expectedInput: { type: "unknown" } as TypeShape,
    };
    const c = consumer("client", [bare, opaqueRead]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("reads a guard through a destructured, input or dependency reference", () => {
    // `const { error } = await res.json()` and friends spell the same
    // discriminator through other reference forms.
    const destructured: Predicate = {
      type: "truthinessCheck",
      subject: {
        type: "derived",
        from: { type: "dependency", name: "res.json", accessChain: [] },
        derivation: { type: "destructured", field: "error" },
      },
      negated: false,
    };
    const inputRef: Predicate = {
      type: "truthinessCheck",
      subject: { type: "input", path: ["payload", "error"] } as ValueRef,
      negated: false,
    };
    const dependencyRef: Predicate = {
      type: "truthinessCheck",
      subject: {
        type: "dependency",
        name: "res.json",
        accessChain: ["error"],
      } as ValueRef,
      negated: false,
    };
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ success: text })) }),
    ]);
    const c = consumer("client", [
      reading("ct-a", { conditions: [destructured], fields: ["error"] }),
      reading("ct-b", { conditions: [inputRef], fields: ["error"] }),
      reading("ct-c", { conditions: [dependencyRef], fields: ["error"] }),
    ]);

    expect(checkResponseMisread(p, c)).toEqual([]);
  });

  it("keeps a branch off responses that cannot satisfy its equality guard", () => {
    // `if (res.code === "NOT_FOUND") show(res.hint)`: the 200 body has no
    // code to compare, so the branch is not judged against it.
    const codeEq: Predicate = {
      type: "comparison",
      left: {
        type: "derived",
        from: { type: "dependency", name: "fetch", accessChain: [] },
        derivation: { type: "propertyAccess", property: "code" },
      },
      op: "eq",
      right: { type: "literal", value: "NOT_FOUND" },
    };
    const p = provider("api", [
      transition("t-404", {
        output: response(404, record({ code: text })),
      }),
    ]);
    const c = consumer("client", [
      reading("ct-code", {
        conditions: [successFlag(true), codeEq],
        fields: ["hint"],
      }),
    ]);

    const findings = checkResponseMisread(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain('reads "hint"');
    expect(findings[0].description).toContain("the 404 body");
  });
});
