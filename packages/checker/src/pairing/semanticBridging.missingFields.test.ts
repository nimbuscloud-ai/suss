/**
 * What the check says about a field that one response has and another
 * with the same status lacks, given what the consumer's reads and tests
 * do when it isn't there.
 */

import { describe, expect, it } from "vitest";

import { optionalShape } from "@suss/behavioral-ir";

import {
  consumer,
  provider,
  response,
  statusEq,
  transition,
} from "../__fixtures__/pairs.js";
import { checkSemanticBridging } from "./semanticBridging.js";

import type {
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

const record = (
  properties: Record<string, TypeShape>,
  more: { nullSafe?: true; readsWithDefault?: { paths: string[][] }[] } = {},
): TypeShape => ({ type: "record", properties, ...more });
const read: TypeShape = { type: "unknown" };
const text: TypeShape = { type: "text" };
const literal = (value: string): TypeShape => ({ type: "literal", value });

const bodyField = (...fields: string[]): ValueRef => ({
  type: "dependency",
  name: "res.json",
  accessChain: fields,
});
const isThere = (
  strictly?: "null" | "undefined",
  ...fields: string[]
): Predicate => ({
  type: "nullCheck",
  subject: bodyField(...fields),
  negated: true,
  ...(strictly === undefined ? {} : { strictly }),
});

/** One consumer branch: its conditions, and the fields it reads off the body. */
const branch = (
  reads: TypeShape | null,
  conditions: Predicate[] = [],
  isDefault = conditions.length === 0,
): Transition => ({
  ...transition(`ct-${conditions.length}-${isDefault}`, {
    conditions,
    output: { type: "return", value: null },
    isDefault,
  }),
  ...(reads === null ? {} : { expectedInput: record({ json: reads }) }),
});

/** What the check says about a page with this body beside a last page with only `items`. */
function untestedIn(
  page: Record<string, TypeShape>,
  branches: Transition[],
  lastPage: Record<string, TypeShape> = { items: text },
): string[] {
  const pages = provider("pages", [
    transition("page", { output: response(200, record(page)) }),
    transition("last", {
      output: response(200, record(lastPage)),
      isDefault: true,
    }),
  ]);
  const client = consumer("client", branches, {
    http: { bodyAccessors: ["json"] },
  });
  return checkSemanticBridging(pages, client).map(
    ({ description }) =>
      / (next|total)\S* /.exec(description)?.[0].trim() ?? "",
  );
}

const PAGE = { items: text, next: record({ cursor: text }) };

describe("a field one response has and another lacks", () => {
  it("is handled by a consumer that reads it with a default and has no branch", () => {
    const withDefault = record(
      { next: record({ cursor: read }) },
      { readsWithDefault: [{ paths: [["next"]] }] },
    );
    expect(untestedIn(PAGE, [branch(withDefault)])).toEqual([]);
  });

  it("isn't handled by a default for the member read off it", () => {
    const next = record(
      { cursor: optionalShape(read) },
      { readsWithDefault: [{ paths: [["cursor"]] }] },
    );
    expect(untestedIn(PAGE, [branch(record({ next }))])).toEqual(["next"]);
  });

  it("isn't handled when one branch copes and another reads a member off it", () => {
    const copes = branch(record({ next: optionalShape(read) }));
    const throws = branch(
      record({ next: record({ cursor: read }) }),
      [isThere(undefined, "items")],
      false,
    );
    expect(untestedIn(PAGE, [copes])).toEqual([]);
    expect(untestedIn(PAGE, [copes, throws])).toEqual(["next"]);
  });

  it("isn't about a branch that only runs on another status", () => {
    const copes = branch(record({ next: optionalShape(read) }), [
      statusEq(200),
    ]);
    const throws = branch(record({ next: record({ cursor: read }) }), [
      statusEq(404),
    ]);
    expect(untestedIn(PAGE, [copes, throws])).toEqual([]);
  });

  it("is still reported when the consumer never reads it, or takes it as it is", () => {
    expect(untestedIn(PAGE, [branch(record({ items: read }))])).toEqual([
      "next",
    ]);
    expect(untestedIn(PAGE, [branch(record({ next: read }))])).toEqual([
      "next",
    ]);
  });
});

describe("two fields one response has and another lacks", () => {
  const page = { ...PAGE, total: record({ count: text }) };
  const readsBoth = record({
    next: optionalShape(record({ cursor: read })),
    total: record({ count: read }),
  });

  it("are both handled by a test of one of them", () => {
    const tested = [
      branch(readsBoth, [isThere(undefined, "next")]),
      branch(record({ next: optionalShape(read) })),
    ];
    expect(untestedIn(page, tested)).toEqual([]);
  });

  it("aren't handled by a consumer that copes without one and needs the other", () => {
    expect(untestedIn(page, [branch(readsBoth)])).toEqual(["total"]);
  });
});

describe("a test for a field that isn't there", () => {
  const takesNext = record({ next: read });

  it("counts for `!== undefined`, and not for `!== null`, which is true without the field", () => {
    const testedFor = (strictly: "null" | "undefined") => [
      branch(takesNext, [isThere(strictly, "next")]),
      branch(null),
    ];
    expect(untestedIn(PAGE, testedFor("undefined"))).toEqual([]);
    expect(untestedIn(PAGE, testedFor("null"))).toEqual(["next"]);
  });

  it("says nothing about the value where both responses send one", () => {
    const withNext = (value: string) => ({ items: text, next: literal(value) });
    const tested = [
      branch(takesNext, [isThere(undefined, "next")]),
      branch(null),
    ];
    expect(untestedIn(withNext("a"), tested, withNext("b"))).toEqual([
      "next",
      "next",
    ]);
    expect(untestedIn(withNext("a"), tested)).toEqual([]);
  });
});

describe("an object both responses send, with a member only one has", () => {
  const page = { items: text, next: record({ cursor: literal("b") }) };
  const lastPage = { items: text, next: record({}) };

  it("isn't handled by a test of the object", () => {
    const next = record({ cursor: read }, { nullSafe: true });
    const readsNext = [branch(record({ next: optionalShape(next) }))];
    expect(untestedIn(page, readsNext)).toEqual([]);
    expect(untestedIn(page, readsNext, lastPage)).toEqual(["next.cursor"]);
  });

  it("is handled by a consumer that copes without the member", () => {
    const next = record({ cursor: optionalShape(read) });
    expect(untestedIn(page, [branch(record({ next }))], lastPage)).toEqual([]);
  });
});
