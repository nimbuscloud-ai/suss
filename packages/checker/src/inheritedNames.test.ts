/**
 * Every object inherits members such as `constructor` and `toString`, so
 * a lookup of a name a record doesn't have can find one of those. These
 * tests use such names as the field and parameter names suss reads.
 */

import { describe, expect, it } from "vitest";

import {
  consumer,
  provider,
  response,
  statusEq,
  transition,
} from "./__fixtures__/pairs.js";
import { readPathStatus } from "./body/bodyCompatibility.js";
import { narrowShape } from "./body/narrowUnion.js";
import { lowWhereKeysUnsettled } from "./body/unsettledKeys.js";
import { findDistinguishingLiterals } from "./coverage/bodyDifferences.js";
import { fieldIsFalsy } from "./coverage/contentDiscrimination.js";
import { pathAbsent } from "./coverage/sentResponses.js";
import { checkPair } from "./index.js";

import type {
  BehavioralSummary,
  Finding,
  Predicate,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

const text: TypeShape = { type: "text" };
const unknown: TypeShape = { type: "unknown" };
const NULL: TypeShape = { type: "null" };

type RecordShape = Extract<TypeShape, { type: "record" }>;

/** `Object.fromEntries` makes `__proto__` a key of its own, as `JSON.parse` does. */
const rec = (...fields: Array<[string, TypeShape]>): RecordShape => ({
  type: "record",
  properties: Object.fromEntries(fields),
});

const union = (...variants: TypeShape[]): TypeShape => ({
  type: "union",
  variants,
});

const INHERITED = ["constructor", "toString", "__proto__"];

const ACCESSORS = new Set(["json", "body"]);
const body: ValueRef = {
  type: "dependency",
  name: "res.json",
  accessChain: [],
};
const bodyField = (property: string): ValueRef => ({
  type: "derived",
  from: body,
  derivation: { type: "propertyAccess", property },
});

/** A handler that sends one body with a 200. */
const sends = (shape: TypeShape): BehavioralSummary =>
  provider("showOrder", [
    transition("t-200", { output: response(200, shape), isDefault: true }),
  ]);

/** A client that reads one field off the body of a 200. */
const reads = (name: string): BehavioralSummary =>
  consumer("OrderPage", [
    {
      ...transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
      expectedInput: rec(["body", rec([name, unknown])]),
    },
  ]);

describe.each(INHERITED)("a client reading a field called %s", (name) => {
  it("gets a finding when the handler doesn't send it", () => {
    const kinds = checkPair(sends(rec(["id", text])), reads(name)).map(
      (finding) => finding.kind,
    );
    const ordinary = checkPair(sends(rec(["id", text])), reads("total")).map(
      (finding) => finding.kind,
    );
    expect(ordinary.length).toBeGreaterThan(0);
    expect(kinds).toEqual(ordinary);
  });

  it("gets none when the handler sends it", () => {
    expect(checkPair(sends(rec([name, text])), reads(name))).toEqual([]);
  });

  it("is told which key the handler's body may be missing", () => {
    const route: BehavioralSummary = {
      ...sends(rec(["id", text])),
      metadata: {
        unsettledKeys: [
          { key: "id", about: "name", reason: "`shouted` doesn't run" },
        ],
      },
    };
    const [finding] = checkPair(sends(rec(["id", text])), reads("total"));
    const reasons = (read: string) =>
      lowWhereKeysUnsettled(finding as Finding, route, [
        { transitionId: "t-200", path: [], keys: [read] },
      ]).confidence?.reasons ?? [];

    expect(reasons("total").join()).toContain('may be "total"');
    expect(reasons(name)).toEqual(
      reasons("total").map((reason) => reason.replaceAll("total", name)),
    );
  });
});

describe.each(INHERITED)("a body without a field called %s", (name) => {
  const plain = rec(["id", text]);

  it("doesn't cover a read of it", () => {
    expect(readPathStatus(plain, [name])).toBe("nomatch");
    expect(readPathStatus(rec([name, text]), [name])).toBe("match");
  });

  it("proves the path absent", () => {
    expect(pathAbsent(plain, [name])).toBe(true);
    expect(pathAbsent(rec([name, text]), [name])).toBe(false);
  });

  it("proves the field falsy", () => {
    expect(fieldIsFalsy(plain, name)).toBe(true);
    expect(fieldIsFalsy(rec([name, text]), name)).toBe(false);
  });

  it("is told apart from a sibling whose body has it", () => {
    const having = transition("t-a", {
      output: response(400, rec([name, { type: "literal", value: "x" }])),
    });
    const without = transition("t-b", { output: response(400, plain) });
    expect(findDistinguishingLiterals(having, [having, without])).toEqual([
      { path: [name], value: "x", missingAt: [[name]] },
    ]);
  });
});

describe.each(INHERITED)("a guard on a body field called %s", (name) => {
  const having = rec([name, text]);
  const plain = rec(["id", text]);
  const either = union(having, plain);
  const inBody = (negated: boolean): Predicate => ({
    type: "propertyExists",
    subject: body,
    property: name,
    negated,
  });

  it("drops the variant without it when the guard wants it there", () => {
    expect(narrowShape(either, [inBody(false)], ACCESSORS)).toEqual(having);
  });

  it("keeps the variant without it when the guard wants it gone", () => {
    expect(narrowShape(either, [inBody(true)], ACCESSORS)).toEqual(plain);
  });

  it("drops the variant without it when the guard tests its value", () => {
    const truthy: Predicate = {
      type: "truthinessCheck",
      subject: bodyField(name),
      negated: false,
    };
    expect(narrowShape(either, [truthy], ACCESSORS)).toEqual(having);
  });

  it("keeps the field when a guard narrows another one", () => {
    const outer = rec([name, text], ["status", union(text, NULL)]);
    const present: Predicate = {
      type: "nullCheck",
      subject: bodyField("status"),
      negated: true,
    };
    expect(narrowShape(outer, [present], ACCESSORS)).toEqual(
      rec([name, text], ["status", text]),
    );
  });
});
