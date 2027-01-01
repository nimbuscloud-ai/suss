import { describe, expect, it } from "vitest";

import {
  optionalShape,
  withWrapperMetadata,
  wrapperIndex,
} from "@suss/behavioral-ir";

import {
  bodyFieldTruthy,
  catchEntry,
  consumer,
  failureMayGoEitherWay,
  opaqueResponse,
  provider,
  rangeResponse,
  response,
  statusEq,
  successFlag,
  throwsOnFailure,
  transition,
  unreadOutcomeGap,
} from "../__fixtures__/pairs.js";
import { checkResponseMisread } from "./responseMisread.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
  WrapperIndex,
  WrapperReference,
} from "@suss/behavioral-ir";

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

  describe("a route with two successes", () => {
    const p = provider("api", [
      transition("t-200", { output: response(200, record({ title: text })) }),
      transition("t-202", { output: response(202, record({ job: text })) }),
      transition("t-404", { output: response(404, record({ error: text })) }),
    ]);
    const notLater: Predicate = { type: "negation", operand: statusEq(202) };
    const rest = (
      field: string,
      { isDefault, caught }: { isDefault: boolean; caught?: boolean },
    ) =>
      consumer("client", [
        reading("ct-rest", {
          isDefault,
          conditions: caught === true ? [catchEntry(), notLater] : [notLater],
          fields: [field],
        }),
      ]);
    const misread = (c: BehavioralSummary) =>
      checkResponseMisread(p, c).map((f) => f.provider.transitionId);

    it("keeps the path after `if (res.status === 202) return` off the 202", () => {
      expect(misread(rest("title", { isDefault: true }))).toEqual([]);
      expect(misread(rest("job", { isDefault: true }))).toEqual(["t-200"]);
    });

    it("keeps a failure off a path when the client throws for one, except in a catch", () => {
      const elseArm = rest("title", { isDefault: false });
      expect(misread(elseArm)).toEqual(["t-404"]);
      expect(misread(throwsOnFailure(elseArm))).toEqual([]);
      expect(
        misread(
          throwsOnFailure(rest("title", { isDefault: false, caught: true })),
        ),
      ).toEqual(["t-404"]);
    });

    it("reports nothing for a failure when failures may go either way, while keeping 2xx misreads", () => {
      const elseArm = rest("title", { isDefault: false });
      expect(misread(failureMayGoEitherWay(elseArm))).toEqual([]);
      expect(
        misread(
          failureMayGoEitherWay(
            rest("title", { isDefault: false, caught: true }),
          ),
        ),
      ).toEqual([]);
      expect(
        misread(failureMayGoEitherWay(rest("job", { isDefault: true }))),
      ).toEqual(["t-200"]);
    });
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

    it("keeps a field some variant has at low confidence when the branch narrows to one without it", () => {
      // `const url = body.url; if (body.kind === "note") return url;` reads
      // `url` before the guard, and the branch's conditions can't say so.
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
        reading("ct-note", {
          conditions: [statusEq(200), kindIsNote],
          fields: ["url"],
        }),
      ]);

      const findings = checkResponseMisread(p, c);
      expect(
        findings.map((f) => [f.confidence?.level ?? "high", f.description]),
      ).toEqual([
        [
          "low",
          'This consumer branch reads "url", which only some variants of the 200 body the provider sends include.',
        ],
      ]);
    });

    it("reports a field no variant has at high confidence whatever the branch narrows to", () => {
      const p = provider("api", [
        transition("t-200", { output: response(200, noteOrLink) }),
      ]);
      const kindIsLink: Predicate = {
        type: "comparison",
        left: fieldRef("kind"),
        op: "eq",
        right: { type: "literal", value: "link" },
      };
      const c = consumer("client", [
        reading("ct-link", {
          conditions: [statusEq(200), kindIsLink],
          fields: ["url", "bogus"],
        }),
      ]);

      const findings = checkResponseMisread(p, c);
      expect(
        findings.map((f) => [f.confidence?.level ?? "high", f.description]),
      ).toEqual([
        [
          "high",
          'This consumer branch reads "bogus", but the 200 body the provider sends does not include it, and neither does any other response.',
        ],
      ]);
    });

    it("reads each arm of a closing if/else in place of the path they rejoin into", () => {
      // `if (item.kind === "link") { show(item.url) } else { show(item.name) }`
      // at the end of the function: the rejoined path reads both fields.
      const p = provider("api", [
        transition("t-200", { output: response(200, noteOrLink) }),
      ]);
      const kindIsLink: Predicate = {
        type: "comparison",
        left: fieldRef("kind"),
        op: "eq",
        right: { type: "literal", value: "link" },
      };
      const c = consumer("client", [
        reading("ct-end", { isDefault: true, fields: ["url", "name"] }),
        reading("ct-link", { conditions: [kindIsLink], fields: ["url"] }),
        reading("ct-note", {
          conditions: [{ type: "negation", operand: kindIsLink }],
          fields: ["name"],
        }),
      ]);

      expect(checkResponseMisread(p, c)).toEqual([]);
    });

    it("drops only the variants a strict null check excludes", () => {
      // `if (body.parent !== null) return body.parent.name` still runs on a
      // root node, which has no parent at all.
      const parent = record({ name: text });
      const tree: TypeShape = {
        type: "union",
        variants: [
          record({
            parent: { type: "union", variants: [parent, { type: "null" }] },
          }),
          record({ id: text }),
        ],
      };
      const p = provider("api", [
        transition("t-200", { output: response(200, tree) }),
      ]);
      const parentCheck = (strictly: "null" | "undefined"): Predicate => ({
        type: "nullCheck",
        subject: fieldRef("parent"),
        negated: true,
        strictly,
      });
      const readsName = (id: string, strictly: "null" | "undefined") => ({
        ...transition(id, {
          conditions: [statusEq(200), parentCheck(strictly)],
          output: { type: "return", value: null },
        }),
        expectedInput: record({
          body: record({ parent: record({ name: unknown }) }),
        }),
      });

      expect(
        checkResponseMisread(
          p,
          consumer("client", [readsName("ct-not-null", "null")]),
        ).map((f) => [f.confidence?.level ?? "high", f.description]),
      ).toEqual([
        [
          "low",
          'This consumer branch reads "parent.name", which only some variants of the 200 body the provider sends include.',
        ],
      ]);
      expect(
        checkResponseMisread(
          p,
          consumer("client", [readsName("ct-not-undefined", "undefined")]),
        ),
      ).toEqual([]);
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
    const orNull = (shape: TypeShape): TypeShape => ({
      type: "union",
      variants: [shape, { type: "null" }],
    });

    it("reports a field the object lacks", () => {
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
      expect(findings.map((f) => f.description)).toEqual([
        'This consumer branch reads "label", but the 200 body the provider sends does not include it, and neither does any other response.',
      ]);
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
      expect(findings.map((f) => f.description)).toEqual([
        expect.stringContaining("apart from the 400 whose body"),
      ]);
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

const optional: TypeShape = {
  type: "union",
  variants: [unknown, { type: "undefined" }],
};

/** A consumer whose `!res.ok` branch reads this off the body. */
function failureReading(body: TypeShape): BehavioralSummary {
  const branch = reading("ct", { conditions: [successFlag(true)], fields: [] });
  return consumer("client", [{ ...branch, expectedInput: record({ body }) }]);
}

describe("a read the consumer has something to use in place of", () => {
  const p = provider("api", [
    transition("t-401", { output: response(401, record({ message: text })) }),
    transition("t-404", { output: response(404, record({ error: text })) }),
  ]);

  /** What a client reads that ends in `throw new Error(body.message ?? body.error)`. */
  const eitherOf = (...keys: string[]): TypeShape => ({
    type: "record",
    properties: Object.fromEntries(keys.map((key) => [key, optional])),
    requiredAnyOf: [{ keys }],
  });

  it("needs one of the fields it takes the first of", () => {
    expect(
      checkResponseMisread(p, failureReading(eitherOf("message", "error"))),
    ).toEqual([]);

    const findings = checkResponseMisread(
      p,
      failureReading(eitherOf("message", "detail")),
    );
    expect(findings.map((f) => f.description)).toEqual([
      'This consumer branch reads "message" or "detail", but the 404 body the provider sends includes none of them, and nothing on the path tells the 404 apart from the 401 whose body does include one of them.',
    ]);
  });

  it("needs nothing where a literal takes the field's place", () => {
    expect(
      checkResponseMisread(p, failureReading(record({ reason: optional }))),
    ).toEqual([]);
  });

  it("still needs the object an optional field is read off, unless that read is null-safe", () => {
    // `body.problem.title ?? "failed"`, then `body.problem?.title ?? "failed"`.
    const problem = record({ title: optional });
    const plain = failureReading(record({ problem }));
    const nullSafe = failureReading(
      record({ problem: { ...problem, nullSafe: true } as TypeShape }),
    );

    expect(
      checkResponseMisread(p, plain).map((f) => f.provider.transitionId),
    ).toEqual(["t-401", "t-404"]);
    expect(checkResponseMisread(p, nullSafe)).toEqual([]);
  });

  describe("fields it only hands on", () => {
    // `if (res.ok) { return order; }`, where an order has these fields.
    const handingOn = (properties: Record<string, TypeShape>): TypeShape => ({
      type: "record",
      properties,
      handedOn: Object.keys(properties),
    });
    const returning = (body: TypeShape): BehavioralSummary =>
      consumer("client", [
        {
          ...reading("ct", { conditions: [successFlag(false)], fields: [] }),
          expectedInput: record({ body }),
        },
      ]);
    const sends = provider("api", [
      transition("t-200", {
        output: response(200, record({ title: text, data: record({}) })),
      }),
      transition("t-404", { output: response(404, record({ error: text })) }),
    ]);
    const said = (body: TypeShape) =>
      checkResponseMisread(sends, returning(body)).map((finding) => [
        finding.severity,
        finding.confidence?.level ?? "high",
        finding.description.match(/reads (".*?")/)?.[1],
      ]);

    it("reports one that no response has at low confidence, and says why", () => {
      const findings = checkResponseMisread(
        sends,
        returning(handingOn({ title: optional, total: optional })),
      );

      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        kind: "misreadProviderResponse",
        severity: "error",
        confidence: {
          level: "low",
          reasons: [
            'the consumer returns, stores or passes on the whole object "total" is in, and suss can\'t see whether anybody reads this field',
          ],
        },
      });
      expect(findings[0]?.description).toContain(
        'reads "total", but the 200 body the provider sends does not include it, and neither does any other response',
      );
    });

    it("says nothing about one that another response has", () => {
      expect(said(handingOn({ error: optional }))).toEqual([]);
    });

    it("is sure of one the path also reads", () => {
      expect(
        said({
          ...handingOn({ title: optional }),
          properties: { title: optional, total: unknown },
        } as TypeShape),
      ).toEqual([["error", "high", '"total"']]);
    });

    it("looks inside an object the response has, and reports one it lacks once", () => {
      const inside = handingOn({ size: optional });
      expect(
        said(
          handingOn({
            data: optionalShape(inside),
            owner: optionalShape(inside),
          }),
        ),
      ).toEqual([
        ["error", "low", '"data.size"'],
        ["error", "low", '"owner"'],
      ]);
      // `return order.Data` needs the data and hands on what's in it.
      expect(said(record({ data: inside }))).toEqual([
        ["error", "low", '"data.size"'],
      ]);
    });
  });

  describe("fields of an object it tests first", () => {
    // `if (body.problem) { show(body.problem.title); }`
    const tested = failureReading(
      record({
        problem: optionalShape({
          ...record({ title: unknown }),
          nullSafe: true,
        } as TypeShape),
      }),
    );
    const sending = (...bodies: TypeShape[]) =>
      provider(
        "api",
        bodies.map((body, at) =>
          transition(`t-${400 + at}`, { output: response(400 + at, body) }),
        ),
      );
    const withCode = record({ problem: record({ code: text }) });
    const withTitle = record({ problem: record({ title: text }) });

    it("needs them of a response that has the object, and of no other", () => {
      expect(
        checkResponseMisread(sending(record({ message: text })), tested),
      ).toEqual([]);
      expect(checkResponseMisread(sending(withTitle), tested)).toEqual([]);

      const findings = checkResponseMisread(
        sending(record({ message: text }), withCode),
        tested,
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.provider.transitionId).toBe("t-401");
      expect(findings[0]?.confidence?.level ?? "high").toBe("high");
      expect(findings[0]?.description).toContain('reads "problem.title"');
      expect(findings[0]?.description).toContain("the 401 body");
    });

    it("looks at the variants of a body that have the object, and at no others", () => {
      const either = (...variants: TypeShape[]) =>
        sending({ type: "union", variants });

      expect(
        checkResponseMisread(
          either(record({ message: text }), withTitle),
          tested,
        ),
      ).toEqual([]);
      const [finding, ...others] = checkResponseMisread(
        either(record({ message: text }), withCode),
        tested,
      );
      expect(others).toEqual([]);
      expect(finding?.confidence?.level ?? "high").toBe("high");
      expect(finding?.description).toContain('reads "problem.title"');
    });
  });
});

describe("a wrapper in front of the route", () => {
  const applied = { file: "proxy.ts", name: "proxy" };
  const route = (reference: WrapperReference): BehavioralSummary => ({
    ...provider("api", [
      transition("t-404", { output: response(404, record({ error: text })) }),
    ]),
    metadata: withWrapperMetadata(undefined, { applied: [reference] }),
  });
  const wrapper = (gaps: BehavioralSummary["gaps"]): WrapperIndex => {
    const summary = provider("proxy", []);
    return wrapperIndex([
      {
        ...summary,
        location: { ...summary.location, file: "proxy.ts" },
        gaps,
      },
    ]);
  };
  const readsMessage = failureReading(record({ message: unknown }));
  const readsNothingSent = {
    kind: "lowConfidence",
    severity: "info",
    description:
      'This consumer branch reads "message", which isn\'t in any response suss read. proxy (proxy.ts) runs before the route and may send it, and suss couldn\'t read everything it sends.',
  };

  it("gives no error for a field a wrapper suss couldn't read may send", () => {
    expect(
      checkResponseMisread(route({ ...applied, unresolved: true }), readsMessage),
    ).toEqual([expect.objectContaining(readsNothingSent)]);
    expect(
      checkResponseMisread(
        route(applied),
        readsMessage,
        wrapper([unreadOutcomeGap("One return went unread")]),
      ),
    ).toEqual([expect.objectContaining(readsNothingSent)]);
  });

  const guardNobodyRead: WrapperReference = {
    ...applied,
    unread: { callee: "proxy", kind: "guard", runs: "before" },
  };

  it("gives no error for a field a guard nobody could read may send with a refusal", () => {
    expect(
      checkResponseMisread(route(guardNobodyRead), readsMessage),
    ).toEqual([expect.objectContaining(readsNothingSent)]);
  });

  it("still gives the error about a success, which a guard doesn't send", () => {
    const succeeds: BehavioralSummary = {
      ...route(guardNobodyRead),
      transitions: [
        transition("t-200", {
          output: response(200, record({ name: text })),
          isDefault: true,
        }),
      ],
    };
    const readsTitle = consumer("page", [
      reading("ct-200", { conditions: [statusEq(200)], fields: ["title"] }),
    ]);

    expect(
      checkResponseMisread(succeeds, readsTitle).map((f) => f.kind),
    ).toEqual(["misreadProviderResponse"]);
  });

  it("gives the error when suss read all of the wrapper, or it comes from a library", () => {
    for (const wrappers of [wrapper([]), wrapperIndex([])]) {
      expect(
        checkResponseMisread(route(applied), readsMessage, wrappers).map(
          (f) => f.kind,
        ),
      ).toEqual(["misreadProviderResponse"]);
    }
  });

  it("marks a misread low when the response it's about may never be sent", () => {
    const reason = "proxy tests the request's path first";
    const maybe: Transition = {
      ...transition("proxy:401", {
        output: response(401, record({ message: text })),
      }),
      confidence: { source: "inferred_static", level: "low", reason },
    };
    const own = transition("t-404", {
      output: response(404, record({ error: text })),
    });
    const [finding] = checkResponseMisread(
      provider("api", [maybe, own]),
      failureReading(record({ error: unknown })),
    );

    expect(finding.provider.transitionId).toBe("proxy:401");
    expect(finding.confidence).toEqual({ level: "low", reasons: [reason] });
  });
});
