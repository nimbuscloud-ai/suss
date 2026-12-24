import { describe, expect, it } from "vitest";

import { optionalShape } from "@suss/behavioral-ir";

import {
  consumer,
  provider,
  rangeResponse,
  response,
  statusEq,
  transition,
} from "../__fixtures__/pairs.js";
import {
  analyzeConsumerFields,
  checkBodyCompatibility,
  findOptionalAccesses,
} from "./bodyCompatibility.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";

// Helpers for building shapes
const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});

const text: TypeShape = { type: "text" };
const num: TypeShape = { type: "number" };

describe("checkBodyCompatibility", () => {
  it("returns no findings when consumer has no expectedInput", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ name: text, email: text })),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);

    expect(checkBodyCompatibility(p, c)).toEqual([]);
  });

  it("returns no findings when provider body matches consumer expected fields", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ name: text, email: text, age: num })),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    // Consumer reads body.name and body.email
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({ name: { type: "unknown" }, email: { type: "unknown" } }),
      }),
    };

    const findings = checkBodyCompatibility(p, c);
    expect(findings).toEqual([]);
  });

  it("leaves the read of a provably missing field to checkResponseMisread", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ name: text })),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    // Consumer reads body.name AND body.email, but provider only has name
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({
          name: { type: "unknown" },
          email: { type: "unknown" },
        }),
      }),
    };

    expect(checkBodyCompatibility(p, c)).toEqual([]);
  });

  it("leaves a read a 4XX range's body provably lacks to checkResponseMisread", () => {
    const p = provider("api", [
      transition("t-4xx", {
        output: rangeResponse(record({ error: text })),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
      transition("t-200", {
        output: response(200, record({ name: text })),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
    ]);
    // Consumer reads body.message on 404, but a 4XX body only has error.
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({ message: { type: "unknown" } }),
      }),
    };

    expect(checkBodyCompatibility(p, c)).toEqual([]);
  });

  it("compares a branch on 404 against a 4XX range body for optional reads", () => {
    const optionalError: TypeShape = {
      type: "union",
      variants: [text, { type: "undefined" }],
    };
    const p = provider("api", [
      transition("t-4xx", {
        output: rangeResponse(record({ error: optionalError })),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
    ]);
    const c = consumer("client", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
    ]);
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({ error: { type: "unknown" } }),
      }),
    };

    const findings = checkBodyCompatibility(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("consumerContractViolation");
    expect(findings[0].severity).toBe("info");
    expect(findings[0].description).toContain("declares it optional");
  });

  it("emits lowConfidence when provider body has unknown/ref shapes", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, { type: "ref", name: "User" }),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({ name: { type: "unknown" } }),
      }),
    };

    const findings = checkBodyCompatibility(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("lowConfidence");
    expect(findings[0].severity).toBe("info");
  });

  it("reports nothing when the only mismatch is a provably missing field", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ data: text })),
      }),
      transition("t-404", {
        output: response(404, record({ error: text })),
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
    ]);

    // Consumer reads data.result from 200 (missing) and error from 404 (present)
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({ result: { type: "unknown" } }),
      }),
    };
    c.transitions[1] = {
      ...c.transitions[1],
      expectedInput: record({
        body: record({ error: { type: "unknown" } }),
      }),
    };

    // The 200's missing "result" is checkResponseMisread's finding, and the
    // 404's "error" is present, so nothing is reported here either way.
    expect(checkBodyCompatibility(p, c)).toEqual([]);
  });

  it("handles consumer expectedInput without body wrapper", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ name: text })),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    // Direct access without body wrapper (e.g. result.name)
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        name: { type: "unknown" },
        missing: { type: "unknown" },
      }),
    };

    expect(checkBodyCompatibility(p, c)).toEqual([]);
  });

  it("emits info when consumer reads a field the provider declares optional", () => {
    // Provider's `name` is required, `email` is optional (modeled as
    // union<text, undefined>). Consumer reads both.
    const optionalText: TypeShape = {
      type: "union",
      variants: [text, { type: "undefined" }],
    };
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ name: text, email: optionalText })),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({
          name: { type: "unknown" },
          email: { type: "unknown" },
        }),
      }),
    };

    const findings = checkBodyCompatibility(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("consumerContractViolation");
    expect(findings[0].severity).toBe("info");
    expect(findings[0].description).toContain("email");
    expect(findings[0].description).toContain("optional");
  });

  it("does not emit a missing-field error for required fields wrapped in optional unions", () => {
    // Regression: when analyzeConsumerFields encounters a
    // union<T, undefined> wrapping a record, it must unwrap and recurse
    // rather than treating the union as a non-record mismatch.
    const optionalRecord: TypeShape = {
      type: "union",
      variants: [record({ name: text }), { type: "undefined" }],
    };
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ profile: optionalRecord })),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({
          profile: record({ name: { type: "unknown" } }),
        }),
      }),
    };

    const findings = checkBodyCompatibility(p, c);
    // Two findings: profile is optional (info), and we descend into profile
    // and find name is required so no nomatch.
    const errorFindings = findings.filter((f) => f.severity === "error");
    expect(errorFindings).toHaveLength(0);
    const optionalFindings = findings.filter(
      (f) => f.kind === "consumerContractViolation",
    );
    expect(optionalFindings).toHaveLength(1);
    expect(optionalFindings[0].description).toContain("profile");
  });

  it("skips comparison when provider has no body shape", () => {
    const p = provider("api", [
      transition("t-200", {
        output: response(200),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({
        body: record({ name: { type: "unknown" } }),
      }),
    };

    // No body on provider → nothing to compare
    expect(checkBodyCompatibility(p, c)).toEqual([]);
  });

  it("treats a non-record consumer expectedInput as opaque (no comparison, no findings)", () => {
    // expectedInput is a bare leaf rather than a `{ body: ... }` record.
    // unwrapBodyField returns it untouched and analyzeConsumerFields
    // accepts an unknown consumer leaf, so the provider is never inspected.
    const p = provider("api", [
      transition("t-200", {
        output: response(200, record({ name: text })),
        isDefault: true,
      }),
    ]);
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: { type: "unknown" },
    };

    expect(checkBodyCompatibility(p, c)).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Default-branch matching: a consumer transition with `isDefault: true`
  // and no status conditions is compared against every provider 2xx body.
  // -------------------------------------------------------------------------
  describe("default consumer branch", () => {
    const defaultConsumer = (expectedBody: TypeShape): BehavioralSummary => {
      const c = consumer("client", [
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]);
      c.transitions[0] = {
        ...c.transitions[0],
        expectedInput: record({ body: expectedBody }),
      };
      return c;
    };

    it("leaves a default-branch read of a missing field to checkResponseMisread", () => {
      const p = provider("api", [
        transition("t-201", {
          output: response(201, record({ name: text })),
        }),
      ]);
      const c = defaultConsumer(record({ email: { type: "unknown" } }));

      expect(checkBodyCompatibility(p, c)).toEqual([]);
    });

    it("lets the default branch read a field only a failing body returns", () => {
      const p = provider("api", [
        transition("t-200", {
          output: response(200, record({ name: text })),
        }),
        transition("t-404", {
          output: response(404, record({ error: text })),
        }),
      ]);
      const c = defaultConsumer(
        record({ name: { type: "unknown" }, error: { type: "unknown" } }),
      );

      expect(checkBodyCompatibility(p, c)).toEqual([]);
    });

    it("does not read the accessor a client reaches the body through as a body field", () => {
      const p = provider("api", [
        transition("t-200", {
          output: response(200, record({ name: text })),
        }),
      ]);
      // `.then((r) => r.json()).then((r) => ...)` records the accessor
      // again inside the shape it already unwrapped once.
      const c = defaultConsumer(
        record({ name: { type: "unknown" }, body: { type: "unknown" } }),
      );

      expect(checkBodyCompatibility(p, c)).toEqual([]);
    });

    it("emits a default-branch optional finding when the 2xx body declares the field optional", () => {
      const optionalText: TypeShape = {
        type: "union",
        variants: [text, { type: "undefined" }],
      };
      const p = provider("api", [
        transition("t-200", {
          output: response(200, record({ email: optionalText })),
        }),
      ]);
      const c = defaultConsumer(record({ email: { type: "unknown" } }));

      const findings = checkBodyCompatibility(p, c);
      expect(findings).toHaveLength(1);
      expect(findings[0].kind).toBe("consumerContractViolation");
      expect(findings[0].severity).toBe("info");
      expect(findings[0].description).toContain("default branch");
      expect(findings[0].description).toContain("email");
      expect(findings[0].description).toContain("optional");
    });

    it("ignores non-2xx provider transitions in the default branch", () => {
      const p = provider("api", [
        transition("t-404", {
          output: response(404, record({ name: text })),
        }),
        transition("t-500", {
          output: response(500, record({ name: text })),
        }),
      ]);
      // Consumer reads a field absent from both 4xx/5xx bodies, but the
      // default branch only compares 2xx responses, so nothing is reported.
      const c = defaultConsumer(record({ missing: { type: "unknown" } }));

      expect(checkBodyCompatibility(p, c)).toEqual([]);
    });

    it("skips a 2xx provider transition whose body is null in the default branch", () => {
      const p = provider("api", [
        transition("t-204", {
          output: response(204, null),
        }),
      ]);
      const c = defaultConsumer(record({ name: { type: "unknown" } }));

      expect(checkBodyCompatibility(p, c)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------
// analyzeConsumerFields on the edge shapes the checks above don't reach.
// ---------------------------------------------------------------------------
describe("analyzeConsumerFields", () => {
  it("returns unknown when a provider record omits a key but carries spreads", () => {
    const provider: TypeShape = {
      type: "record",
      properties: { name: text },
      spreads: [{ sourceText: "...rest" }],
    };
    const consumer = record({ email: { type: "unknown" } });

    // The key isn't present, but a spread could supply it → can't be sure.
    expect(analyzeConsumerFields(provider, consumer).result).toBe("unknown");
  });

  it("returns nomatch and names the read keys when the provider is a scalar", () => {
    const consumer = record({ name: { type: "unknown" } });
    expect(analyzeConsumerFields(text, consumer)).toEqual({
      result: "nomatch",
      missingEverywhere: ["name"],
      missingInSome: [],
    });
  });

  it("counts the length of a string or an array as covered, and nothing else under them", () => {
    const read: TypeShape = { type: "unknown" };
    const body = record({
      language: text,
      code: { type: "literal", value: "en" },
      tags: { type: "array", items: text },
    });

    expect(
      analyzeConsumerFields(
        body,
        record({
          language: record({ length: read }),
          code: record({ length: read }),
          tags: record({ length: read }),
        }),
      ),
    ).toEqual({ result: "match", missingEverywhere: [], missingInSome: [] });
    expect(
      analyzeConsumerFields(
        body,
        record({ language: record({ name: read, length: read }) }),
      ),
    ).toEqual({
      result: "nomatch",
      missingEverywhere: ["language.name"],
      missingInSome: [],
    });
  });

  it("checks every variant of a union and splits missing fields by whether any variant has them", () => {
    const note = record({ kind: text, name: text });
    const link = record({ kind: text, url: text });
    const body: TypeShape = { type: "union", variants: [note, link] };
    const read: TypeShape = { type: "unknown" };

    expect(analyzeConsumerFields(body, record({ kind: read }))).toEqual({
      result: "match",
      missingEverywhere: [],
      missingInSome: [],
    });

    expect(
      analyzeConsumerFields(
        body,
        record({ kind: read, url: read, bogus: read }),
      ),
    ).toEqual({
      result: "nomatch",
      missingEverywhere: ["bogus"],
      missingInSome: ["url"],
    });
  });

  it("lets the narrowed body clear a field only some variants have, and nothing else", () => {
    const note = record({ name: text });
    const link = record({ url: text });
    const body: TypeShape = { type: "union", variants: [note, link] };
    const read: TypeShape = { type: "unknown" };

    expect(analyzeConsumerFields(body, record({ url: read }), link)).toEqual({
      result: "match",
      missingEverywhere: [],
      missingInSome: [],
    });
    // A branch narrowed to the note still reads `url` that the link has, so
    // the read may come before the guard: it stays a field some variants lack.
    expect(analyzeConsumerFields(body, record({ url: read }), note)).toEqual({
      result: "nomatch",
      missingEverywhere: [],
      missingInSome: ["url"],
    });
    expect(analyzeConsumerFields(body, record({ bogus: read }), link)).toEqual({
      result: "nomatch",
      missingEverywhere: ["bogus"],
      missingInSome: [],
    });
  });

  it("returns unknown when a union has an opaque variant and no variant provably lacks the field", () => {
    const body: TypeShape = {
      type: "union",
      variants: [record({ kind: text }), { type: "ref", name: "Other" }],
    };
    const read: TypeShape = { type: "unknown" };

    expect(analyzeConsumerFields(body, record({ kind: read }))).toEqual({
      result: "unknown",
      missingEverywhere: [],
      missingInSome: [],
    });
    expect(analyzeConsumerFields(body, record({ missing: read }))).toEqual({
      result: "nomatch",
      missingEverywhere: [],
      missingInSome: ["missing"],
    });

    // A concrete scalar consumer leaf inside a record stays unknown.
    expect(
      analyzeConsumerFields(record({ a: text }), record({ a: num })),
    ).toEqual({ result: "unknown", missingEverywhere: [], missingInSome: [] });
  });

  it("returns match when the consumer expects a record and the provider is a dictionary", () => {
    const provider: TypeShape = { type: "dictionary", values: text };
    const consumer = record({ name: { type: "unknown" } });
    expect(analyzeConsumerFields(provider, consumer).result).toBe("match");
  });

  it("returns unknown for a non-record, non-unknown consumer leaf", () => {
    // Consumer leaf is a concrete scalar (not `unknown`, not a record):
    // field-presence tracking can't say anything, so it falls through to
    // unknown rather than asserting a match or mismatch.
    expect(analyzeConsumerFields(record({ a: text }), num).result).toBe(
      "unknown",
    );
  });

  it("propagates nomatch from a nested record up through combineResults", () => {
    // First key matches, second nested key is missing → overall nomatch.
    const provider = record({
      ok: record({ id: text }),
      nested: record({ present: text }),
    });
    const consumer = record({
      ok: record({ id: { type: "unknown" } }),
      nested: record({ absent: { type: "unknown" } }),
    });
    expect(analyzeConsumerFields(provider, consumer).result).toBe("nomatch");
  });

  it("propagates unknown (without nomatch) from a nested record up through combineResults", () => {
    // One nested branch is opaque (ref) → unknown; the sibling matches.
    // combineResults must surface unknown, not match.
    const provider = record({
      ok: record({ id: text }),
      opaque: { type: "ref", name: "Thing" },
    });
    const consumer = record({
      ok: record({ id: { type: "unknown" } }),
      opaque: record({ field: { type: "unknown" } }),
    });
    expect(analyzeConsumerFields(provider, consumer).result).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// findOptionalAccesses: dot-paths where the consumer reads a provider field
// declared optional.
// ---------------------------------------------------------------------------
describe("findOptionalAccesses", () => {
  it("unwraps a multi-variant optional union and recurses into the union (no leaf path)", () => {
    // `union<recordA, recordB, undefined>`: unwrapOptional keeps the two
    // non-undefined variants as a union, which is not a record, so recursion
    // into the nested field stops. Only the optional field itself is reported.
    const optionalUnion: TypeShape = {
      type: "union",
      variants: [
        record({ name: text }),
        record({ name: num }),
        { type: "undefined" },
      ],
    };
    const provider = record({ profile: optionalUnion });
    const consumer = record({
      profile: record({ name: { type: "unknown" } }),
    });

    expect(findOptionalAccesses(provider, consumer)).toEqual([["profile"]]);
  });

  it("finds an optional field declared inside one variant of a union", () => {
    const optionalPhone: TypeShape = {
      type: "union",
      variants: [text, { type: "undefined" }],
    };
    const body: TypeShape = {
      type: "union",
      variants: [
        record({ kind: text, phone: optionalPhone }),
        record({ kind: text, url: text }),
      ],
    };
    expect(
      findOptionalAccesses(body, record({ phone: { type: "unknown" } })),
    ).toEqual([["phone"]]);
  });
});

describe("a field the consumer can do without", () => {
  const needed: TypeShape = { type: "unknown" };
  const optional = optionalShape(needed);
  const oneOf = (...keys: string[]): TypeShape => ({
    type: "record",
    properties: Object.fromEntries(keys.map((key) => [key, optional])),
    requiredAnyOf: [{ keys }],
  });
  const missing = (reads: TypeShape): string[] =>
    analyzeConsumerFields(
      record({ error: record({ code: text }) }),
      record({ error: reads }),
    ).missingEverywhere;

  it("isn't missing", () => {
    expect(missing(record({ message: optional }))).toEqual([]);
    expect(missing(optionalShape(record({ message: needed })))).toEqual([]);
  });

  it("is missing when the body has none of the fields it takes one of", () => {
    expect(missing(oneOf("code", "text"))).toEqual([]);
    expect(missing(oneOf("title", "text"))).toEqual([
      "error.title",
      "error.text",
    ]);
  });

  it("may be optional on the provider", () => {
    const sent = record({
      message: optionalShape(text),
      problem: optionalShape(record({ title: text })),
    });
    expect(
      findOptionalAccesses(
        sent,
        record({
          message: optional,
          problem: optionalShape(record({ title: needed })),
        }),
      ),
    ).toEqual([]);
    expect(
      findOptionalAccesses(
        sent,
        record({ message: needed, problem: record({ title: needed }) }),
      ),
    ).toEqual([["message"], ["problem"]]);
  });
});

describe("a body or field the provider declares as an object or null", () => {
  const NULL: TypeShape = { type: "null" };
  const ABSENT: TypeShape = { type: "undefined" };
  const nullable = (...variants: TypeShape[]): TypeShape => ({
    type: "union",
    variants,
  });
  const courier = record({
    name: text,
    phone: nullable(text, ABSENT),
  });
  const read: TypeShape = { type: "unknown" };

  it.each<[string, TypeShape]>([
    ["a nullable field", record({ courier: nullable(courier, NULL) })],
    [
      "a nullable field that may be left out",
      record({ courier: nullable(courier, NULL, ABSENT) }),
    ],
    ["a nullable body", nullable(record({ courier }), NULL)],
  ])("finds the object's fields under %s", (_label, provider) => {
    const consumer = record({ courier: record({ name: read }) });
    expect(analyzeConsumerFields(provider, consumer)).toEqual({
      result: "match",
      missingEverywhere: [],
      missingInSome: [],
    });
  });

  it("says which field the object leaves out", () => {
    const provider = nullable(
      record({ courier: nullable(courier, NULL) }),
      NULL,
    );
    const consumer = record({ courier: record({ label: read }) });
    expect(analyzeConsumerFields(provider, consumer)).toEqual({
      result: "nomatch",
      missingEverywhere: ["courier.label"],
      missingInSome: [],
    });
  });

  it("finds an optional field inside the object", () => {
    const consumer = record({ courier: record({ phone: read }) });
    expect(
      findOptionalAccesses(
        record({ courier: nullable(courier, NULL) }),
        consumer,
      ),
    ).toEqual([["courier", "phone"]]);
    expect(
      findOptionalAccesses(nullable(record({ courier }), NULL), consumer),
    ).toEqual([["courier", "phone"]]);
  });
});

describe("what body comparison takes for granted", () => {
  const readsUserId = (): BehavioralSummary => {
    const c = consumer("client", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: record({ body: record({ id: { type: "unknown" } }) }),
    };
    return c;
  };

  const returns = (body: TypeShape): BehavioralSummary =>
    provider("api", [
      transition("t-200", { output: response(200, body), isDefault: true }),
    ]);

  it("agrees whatever type the provider gives a field the consumer reads", () => {
    expect(
      checkBodyCompatibility(returns(record({ id: num })), readsUserId()),
    ).toEqual([]);
    expect(
      checkBodyCompatibility(returns(record({ id: text })), readsUserId()),
    ).toEqual([]);
  });

  it("agrees on a field the provider only ever sends as null", () => {
    expect(
      checkBodyCompatibility(
        returns(record({ id: { type: "null" } })),
        readsUserId(),
      ),
    ).toEqual([]);
  });

  it("counts a field as present when a dictionary could supply any key", () => {
    expect(
      checkBodyCompatibility(
        returns({ type: "dictionary", values: { type: "unknown" } }),
        readsUserId(),
      ),
    ).toEqual([]);
  });
});
