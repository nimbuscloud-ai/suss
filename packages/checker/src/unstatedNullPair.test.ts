import { describe, expect, it } from "vitest";

import {
  consumer,
  provider,
  response,
  statusEq,
  transition,
  withContractBodies,
} from "./__fixtures__/pairs.js";
import { describeShape } from "./body/shapeDifferences.js";
import { checkPair } from "./index.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";

const UNSTATED: TypeShape = { type: "null", unstated: true };
const ABSENT: TypeShape = { type: "undefined" };
const integer: TypeShape = { type: "integer" };
const text: TypeShape = { type: "text" };
const unknown: TypeShape = { type: "unknown" };
const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});
const union = (...variants: TypeShape[]): TypeShape => ({
  type: "union",
  variants,
});

const courier = record({ name: text });
/** A parcel read from a 3.0 document, where each bare `$ref` gets an unstated null. */
const PARCEL_30 = union(
  record({ id: integer, courier: union(courier, UNSTATED, ABSENT) }),
  UNSTATED,
);
/** The same parcel without those nulls. */
const PARCEL = record({ id: integer, courier: union(courier, ABSENT) });

function showParcel(body: TypeShape): BehavioralSummary {
  return withContractBodies(
    provider("showParcel", [
      transition("t-200", { output: response(200, body), isDefault: true }),
    ]),
    [{ statusCode: 200, body }],
  );
}

/** A consumer that reads `fields` off the 200 body. */
function reading(fields: Record<string, TypeShape>): BehavioralSummary {
  const page = consumer("ParcelPage", [
    transition("ct", {
      conditions: [statusEq(200)],
      output: { type: "return", value: null },
    }),
  ]);
  return {
    ...page,
    transitions: page.transitions.map((t) => ({
      ...t,
      expectedInput: record({ body: record(fields) }),
    })),
  };
}

describe("a provider response with a null the document leaves unstated", () => {
  const reads: Record<string, Record<string, TypeShape>> = {
    "a declared field": { id: unknown },
    "a field under a bare $ref": { courier: record({ name: unknown }) },
    "a field the document leaves out": { label: unknown },
  };

  for (const [what, fields] of Object.entries(reads)) {
    it(`gives a consumer that reads ${what} the findings it gets without those nulls`, () => {
      expect(checkPair(showParcel(PARCEL_30), reading(fields))).toEqual(
        checkPair(showParcel(PARCEL), reading(fields)),
      );
    });
  }

  it("says which field a consumer reads that the document leaves out", () => {
    const said = checkPair(showParcel(PARCEL_30), reading({ label: unknown }));

    expect(said.some((f) => f.description.includes('"label"'))).toBe(true);
  });
});

describe("describeShape with an unstated null", () => {
  it("leaves the unstated null out", () => {
    expect(describeShape(union(courier, UNSTATED))).toBe("an object");
    expect(describeShape(union(courier, UNSTATED, ABSENT))).toBe(
      "an object, or nothing",
    );
  });

  it("keeps a stated null", () => {
    expect(describeShape(union(courier, { type: "null" }))).toBe(
      "an object or null",
    );
  });
});
