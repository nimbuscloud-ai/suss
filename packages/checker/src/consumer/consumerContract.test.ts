import { describe, expect, it } from "vitest";

import {
  consumer,
  provider,
  response,
  statusEq,
  transition,
  withContractBodies,
  withRangeContract,
} from "../__fixtures__/pairs.js";
import { checkConsumerContract } from "./consumerContract.js";

import type {
  BehavioralSummary,
  Predicate,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

const record = (props: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties: props,
});
const text: TypeShape = { type: "text" };
const unknown: TypeShape = { type: "unknown" };

function consumerWithFields(
  name: string,
  statusCode: number,
  _fields: Record<string, TypeShape>,
) {
  return consumer(name, [
    transition("ct", {
      conditions: [statusEq(statusCode)],
      output: { type: "return", value: null },
    }),
  ]);
}

function withExpectedInput(
  summary: ReturnType<typeof consumer>,
  transitionIndex: number,
  fields: Record<string, TypeShape>,
) {
  const updated = { ...summary };
  updated.transitions = summary.transitions.map((t, i) => {
    if (i !== transitionIndex) {
      return t;
    }
    return {
      ...t,
      expectedInput: record({ body: record(fields) }),
    };
  });
  return updated;
}

describe("checkConsumerContract", () => {
  it("emits no findings when consumer fields are all in the declared schema", () => {
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [
        {
          statusCode: 200,
          body: record({ id: text, name: text, email: text }),
        },
      ],
    );
    const c = withExpectedInput(consumerWithFields("UserPage", 200, {}), 0, {
      id: unknown,
      name: unknown,
    });

    expect(checkConsumerContract(p, c)).toEqual([]);
  });

  it("emits consumerContractViolation when consumer reads an undeclared field", () => {
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [{ statusCode: 200, body: record({ id: text, name: text }) }],
    );
    // Consumer reads `role` which is not in the declared schema
    const c = withExpectedInput(consumerWithFields("UserPage", 200, {}), 0, {
      id: unknown,
      name: unknown,
      role: unknown,
    });

    const findings = checkConsumerContract(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("consumerContractViolation");
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].description).toBe(
      'Consumer reads "role" on status 200, which the declared contract does not promise, so it relies on something the provider never agreed to keep',
    );
  });

  it("emits no findings when no declared contract exists", () => {
    const p = provider("getUser", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = withExpectedInput(consumerWithFields("UserPage", 200, {}), 0, {
      id: unknown,
      role: unknown,
    });

    expect(checkConsumerContract(p, c)).toEqual([]);
  });

  it("emits no findings when declared response has no body schema", () => {
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [{ statusCode: 200, body: null }],
    );
    const c = withExpectedInput(consumerWithFields("UserPage", 200, {}), 0, {
      id: unknown,
    });

    expect(checkConsumerContract(p, c)).toEqual([]);
  });

  it("emits no findings when consumer has no expectedInput", () => {
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [{ statusCode: 200, body: record({ id: text }) }],
    );
    const c = consumerWithFields("UserPage", 200, {});

    expect(checkConsumerContract(p, c)).toEqual([]);
  });

  it("checks default consumer branch against 2xx declared statuses", () => {
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [{ statusCode: 200, body: record({ id: text, name: text }) }],
    );
    // Default branch reads `role`, not in declared schema
    const c = consumer("UserPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const updated = withExpectedInput(c, 0, { id: unknown, role: unknown });

    const findings = checkConsumerContract(p, updated);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("consumerContractViolation");
  });

  it("checks a branch on 404 against the body a declared 4XX range promises", () => {
    const p = withRangeContract(provider("getPet", []), {
      responseRanges: [
        { min: 400, max: 499, spec: "4XX", body: record({ error: text }) },
      ],
    });
    // Consumer reads `message` on 404; the 4XX body only promises error.
    const c = withExpectedInput(consumerWithFields("PetPage", 404, {}), 0, {
      message: unknown,
    });

    const findings = checkConsumerContract(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("consumerContractViolation");
    expect(findings[0].description).toContain("status 404");
  });

  it("checks a default branch against the body a declared 2XX range promises", () => {
    const p = withRangeContract(provider("getPet", []), {
      responseRanges: [
        { min: 200, max: 299, spec: "2XX", body: record({ name: text }) },
      ],
    });
    const c = consumer("PetPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const updated = withExpectedInput(c, 0, { email: unknown });

    const findings = checkConsumerContract(p, updated);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("consumerContractViolation");
    expect(findings[0].description).toContain("status 2XX");
  });

  it("emits lowConfidence when declared body is opaque (ref type)", () => {
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [{ statusCode: 200, body: { type: "ref", name: "User" } }],
    );
    const c = withExpectedInput(consumerWithFields("UserPage", 200, {}), 0, {
      id: unknown,
    });

    const findings = checkConsumerContract(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("lowConfidence");
  });

  it("checks the path after `if (res.status === 404) return` against the 2xx body, not the 404 one", () => {
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [
        { statusCode: 200, body: record({ id: text, email: text }) },
        { statusCode: 404, body: record({ error: text }) },
      ],
    );
    const c = consumer("UserPage", [
      {
        ...transition("ct-rest", {
          conditions: [{ type: "negation", operand: statusEq(404) }],
          output: { type: "return", value: null },
          isDefault: true,
        }),
        expectedInput: record({ body: record({ email: unknown }) }),
      },
    ]);

    expect(checkConsumerContract(p, c)).toEqual([]);
  });

  it("handles declared dictionary body (any field access is valid)", () => {
    const p = withContractBodies(
      provider("getConfig", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [{ statusCode: 200, body: { type: "dictionary", values: text } }],
    );
    const c = withExpectedInput(consumerWithFields("ConfigPage", 200, {}), 0, {
      anyField: unknown,
      anotherField: unknown,
    });

    expect(checkConsumerContract(p, c)).toEqual([]);
  });

  it("reads the fields of an object the contract allows to be null", () => {
    const orNull = (shape: TypeShape): TypeShape => ({
      type: "union",
      variants: [shape, { type: "null" }],
    });
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [
        {
          statusCode: 200,
          body: orNull(
            record({ id: text, team: orNull(record({ name: text })) }),
          ),
        },
      ],
    );
    const reading = (team: Record<string, TypeShape>) =>
      checkConsumerContract(
        p,
        withExpectedInput(consumerWithFields("UserPage", 200, {}), 0, {
          id: unknown,
          team: record(team),
        }),
      ).map((f) => f.description);

    expect(reading({ name: unknown })).toEqual([]);
    expect(reading({ size: unknown })).toEqual([
      'Consumer reads "team.size" on status 200, which the declared contract does not promise, so it relies on something the provider never agreed to keep',
    ]);
  });

  describe("a declared union (oneOf) of objects", () => {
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
    const thingUnion: TypeShape = { type: "union", variants: [note, link] };

    const providerWithUnion = (body: TypeShape) =>
      withContractBodies(
        provider("showThing", [
          transition("t-200", { output: response(200), isDefault: true }),
        ]),
        [{ statusCode: 200, body }],
      );

    const branch = (
      conditions: Predicate[],
      fields: Record<string, TypeShape>,
    ) =>
      consumer("ThingPage", [
        {
          ...transition("ct", {
            conditions,
            output: { type: "return", value: null },
          }),
          expectedInput: record({ body: record(fields) }),
        },
      ]);

    it("covers a field every variant has", () => {
      const p = providerWithUnion(thingUnion);
      const c = branch([statusEq(200)], { kind: unknown });
      expect(checkConsumerContract(p, c)).toEqual([]);
    });

    it("covers a variant-specific field when the client narrows to that variant first", () => {
      const p = providerWithUnion(thingUnion);
      const kindIsLink: Predicate = {
        type: "comparison",
        left: fieldRef("kind"),
        op: "eq",
        right: { type: "literal", value: "link" },
      };
      const linkBranch = branch([statusEq(200), kindIsLink], {
        kind: unknown,
        url: unknown,
      });
      const noteBranch = branch(
        [statusEq(200), { type: "negation", operand: kindIsLink }],
        { kind: unknown, name: unknown },
      );

      expect(checkConsumerContract(p, linkBranch)).toEqual([]);
      expect(checkConsumerContract(p, noteBranch)).toEqual([]);
    });

    it("reports a field only some variants have at low confidence when the client doesn't narrow", () => {
      const p = providerWithUnion(thingUnion);
      const c = branch([statusEq(200)], { url: unknown });

      const findings = checkConsumerContract(p, c);
      expect(findings).toHaveLength(1);
      expect(findings[0].kind).toBe("consumerContractViolation");
      expect(findings[0].severity).toBe("warning");
      expect(findings[0].description).toBe(
        'Consumer reads "url" on status 200, which only some variants of the declared contract promise',
      );
      expect(findings[0].confidence).toEqual({
        level: "low",
        reasons: [
          'only some variants of the union have "url", and suss couldn\'t tell whether this branch narrows to them',
        ],
      });
    });

    it("keeps a field some variant has at low confidence when the branch narrows to one without it", () => {
      // The read may come before the guard, as in
      // `const url = body.url; if (body.kind === "note") return url;`.
      const p = providerWithUnion(thingUnion);
      const kindIsNote: Predicate = {
        type: "comparison",
        left: fieldRef("kind"),
        op: "eq",
        right: { type: "literal", value: "note" },
      };
      const findings = checkConsumerContract(
        p,
        branch([statusEq(200), kindIsNote], { url: unknown }),
      );
      expect(
        findings.map((f) => [f.confidence?.level ?? "high", f.description]),
      ).toEqual([
        [
          "low",
          'Consumer reads "url" on status 200, which only some variants of the declared contract promise',
        ],
      ]);
    });

    it("ignores the else arm's null check of a field only some variants have", () => {
      const p = providerWithUnion({
        type: "union",
        variants: [
          record({
            parent: {
              type: "union",
              variants: [record({ name: text }), { type: "null" }],
            },
          }),
          record({ id: text }),
        ],
      });
      const elseOf = (strictly?: "null"): BehavioralSummary =>
        consumer("TreePage", [
          {
            ...transition("ct-else", {
              conditions: [
                statusEq(200),
                {
                  type: "negation",
                  operand: {
                    type: "nullCheck",
                    subject: fieldRef("parent"),
                    negated: true,
                    ...(strictly === undefined ? {} : { strictly }),
                  },
                },
              ],
              output: { type: "return", value: null },
            }),
            expectedInput: record({ body: record({ parent: unknown }) }),
          },
        ]);

      expect(checkConsumerContract(p, elseOf())).toEqual([]);
      expect(checkConsumerContract(p, elseOf("null"))).toEqual([]);
    });

    it("reports a field no variant has at high confidence and names it", () => {
      const p = providerWithUnion(thingUnion);
      const c = branch([statusEq(200)], { missing: unknown });

      const findings = checkConsumerContract(p, c);
      expect(findings).toHaveLength(1);
      expect(findings[0].kind).toBe("consumerContractViolation");
      expect(findings[0].severity).toBe("warning");
      expect(findings[0].confidence).toBeUndefined();
      expect(findings[0].description).toBe(
        'Consumer reads "missing" on status 200, which the declared contract does not promise, so it relies on something the provider never agreed to keep',
      );
    });

    it("ignores the false arm's discriminator test of a variant field", () => {
      const p = providerWithUnion({
        type: "union",
        variants: [
          record({ kind: text, name: text }),
          record({ kind: text, url: record({ href: text }) }),
        ],
      });
      const urlTruthy: Predicate = {
        type: "truthinessCheck",
        subject: fieldRef("url"),
        negated: false,
      };
      const c = consumer("ThingPage", [
        {
          ...transition("ct-if", {
            conditions: [statusEq(200), urlTruthy],
            output: { type: "return", value: null },
          }),
          expectedInput: record({
            body: record({ url: record({ href: unknown }) }),
          }),
        },
        {
          ...transition("ct-else", {
            conditions: [
              statusEq(200),
              { type: "negation", operand: urlTruthy },
            ],
            output: { type: "return", value: null },
          }),
          expectedInput: record({
            body: record({ url: unknown, name: unknown }),
          }),
        },
      ]);

      expect(checkConsumerContract(p, c)).toEqual([]);
    });

    it("needs one of the fields the client takes the first of, and none beside a literal", () => {
      const p = providerWithUnion(record({ message: text }));
      const optional: TypeShape = {
        type: "union",
        variants: [unknown, { type: "undefined" }],
      };
      const reading = (keys: string[], oneOf: boolean): BehavioralSummary => ({
        ...branch([statusEq(200)], {}),
        transitions: branch([statusEq(200)], {}).transitions.map((t) => ({
          ...t,
          expectedInput: record({
            body: {
              ...record(Object.fromEntries(keys.map((k) => [k, optional]))),
              ...(oneOf ? { requiredAnyOf: [{ keys }] } : {}),
            } as TypeShape,
          }),
        })),
      });
      const found = (keys: string[], oneOf: boolean) =>
        checkConsumerContract(p, reading(keys, oneOf)).map(
          (f) => f.description,
        );

      expect(found(["message", "error"], true)).toEqual([]);
      expect(found(["error"], false)).toEqual([]);
      expect(found(["error", "detail"], true)).toEqual([
        expect.stringContaining('Consumer reads "error", "detail" on status'),
      ]);
    });

    it("names the read field when the declared body is a scalar instead of an object", () => {
      const p = providerWithUnion(text);
      const c = branch([statusEq(200)], { id: unknown });

      const findings = checkConsumerContract(p, c);
      expect(findings.map((f) => f.description)).toEqual([
        'Consumer reads "id" on status 200, which the declared contract does not promise, so it relies on something the provider never agreed to keep',
      ]);
    });
  });
});
