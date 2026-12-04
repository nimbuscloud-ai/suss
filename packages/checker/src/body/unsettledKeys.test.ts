import { describe, expect, it } from "vitest";

import {
  consumer,
  provider,
  response,
  statusEq,
  transition,
  withContractBodies,
} from "../__fixtures__/pairs.js";
import { checkPair, summaryWithDefinitionsInlined } from "../index.js";
import { lowWhereKeysUnsettled } from "./unsettledKeys.js";

import type {
  BehavioralSummary,
  Finding,
  TypeShape,
  UnsettledKey,
} from "@suss/behavioral-ir";

const text: TypeShape = { type: "text" };
const integer: TypeShape = { type: "integer" };
const unknown: TypeShape = { type: "unknown" };

const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});

const optional = (shape: TypeShape): TypeShape => ({
  type: "union",
  variants: [shape, { type: "undefined" }],
});

const PARCEL = "Parcel@1:response";
const OWNER = "Owner@2:response";
const parcel: TypeShape = { type: "ref", name: "Parcel", def: PARCEL };
const owner: TypeShape = { type: "ref", name: "Owner", def: OWNER };

const GENERATOR =
  "the model's alias generator, `shouted`, is a function suss doesn't run";
const SERIALIZER = "`size_text` doesn't say what type it sends";
const EXCLUDE = "`exclude` is written in a way suss can't read";
const HANDLER_WROTE =
  "a handler returns a value the route's response model doesn't accept, and the body is what the handler wrote";

const generated = (key: string): UnsettledKey => ({
  definition: PARCEL,
  key,
  about: "name",
  reason: GENERATOR,
});

interface Route {
  body: TypeShape;
  definitions?: Record<string, TypeShape>;
  unsettled: UnsettledKey[];
  /** The body a document declares for the 200, when the route is checked against one. */
  declared?: TypeShape;
}

function route({
  body,
  definitions,
  unsettled,
  declared,
}: Route): BehavioralSummary {
  const base = provider("showParcel", [
    transition("t-200", { output: response(200, body), isDefault: true }),
  ]);
  const read: BehavioralSummary = {
    ...base,
    ...(definitions === undefined ? {} : { definitions }),
    metadata: { unsettledKeys: unsettled },
  };
  return declared === undefined
    ? read
    : withContractBodies(read, [{ statusCode: 200, body: declared }]);
}

/** A client that reads these keys off the body of a 200. */
function client(...keys: string[]): BehavioralSummary {
  return consumer("ParcelPage", [
    {
      ...transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
      expectedInput: record({
        body: record(Object.fromEntries(keys.map((key) => [key, unknown]))),
      }),
    },
  ]);
}

function only(findings: Finding[], kind: Finding["kind"]): Finding {
  const found = findings.filter((finding) => finding.kind === kind);
  expect(found).toHaveLength(1);
  return found[0] as Finding;
}

describe("a client reads a key the body leaves out", () => {
  it("is low confidence when the name of a key in the body didn't settle", () => {
    const findings = checkPair(
      route({
        body: parcel,
        definitions: {
          [PARCEL]: record({ tracking_code: text, courier: text }),
        },
        unsettled: [generated("tracking_code"), generated("courier")],
      }),
      client("trackingCode"),
    );
    const misread = only(findings, "misreadProviderResponse");
    expect(misread.severity).toBe("error");
    expect(misread.confidence).toEqual({
      level: "low",
      reasons: [
        `suss couldn't settle the name of a key in Parcel, which may be "trackingCode": ${GENERATOR}`,
      ],
    });
  });

  it("is the same for a route its caller spelled out first, as `check` does", () => {
    const read = route({
      body: parcel,
      definitions: { [PARCEL]: record({ tracking_code: text }) },
      unsettled: [generated("tracking_code")],
    });
    const findings = checkPair(
      summaryWithDefinitionsInlined(read),
      client("trackingCode"),
    );
    expect(only(findings, "misreadProviderResponse").confidence?.level).toBe(
      "low",
    );
  });

  it("stays as it was when only a key's type or whether it's sent didn't settle", () => {
    const findings = checkPair(
      route({
        body: parcel,
        definitions: { [PARCEL]: record({ size: unknown, code: text }) },
        unsettled: [
          {
            definition: PARCEL,
            key: "size",
            about: "value",
            reason: SERIALIZER,
          },
          { definition: PARCEL, key: "code", about: "sent", reason: EXCLUDE },
        ],
      }),
      client("trackingCode"),
    );
    expect(only(findings, "misreadProviderResponse").confidence).toBe(
      undefined,
    );
  });

  it("is low confidence under a method that decides every key", () => {
    const serializer: UnsettledKey = {
      definition: PARCEL,
      about: "name",
      reason:
        "`sent` decides what the model is sent as, and suss doesn't run it",
    };
    const findings = checkPair(
      route({
        body: parcel,
        definitions: { [PARCEL]: record({ tracking_code: text }) },
        unsettled: [serializer],
      }),
      client("trackingCode"),
    );
    expect(
      only(findings, "misreadProviderResponse").confidence?.reasons,
    ).toEqual([
      `suss couldn't settle the name of a key in Parcel, which may be "trackingCode": ${serializer.reason}`,
    ]);
  });

  it("applies a reason without a definition to a body the summary writes out, and not to a model's", () => {
    const written: UnsettledKey = { about: "name", reason: HANDLER_WROTE };
    const inline = checkPair(
      route({ body: record({ tracking_code: text }), unsettled: [written] }),
      client("trackingCode"),
    );
    expect(only(inline, "misreadProviderResponse").confidence?.reasons).toEqual(
      [
        `suss couldn't settle the name of a key in the body, which may be "trackingCode": ${written.reason}`,
      ],
    );
    const modelled = checkPair(
      route({
        body: parcel,
        definitions: { [PARCEL]: record({ tracking_code: text }) },
        unsettled: [written],
      }),
      client("trackingCode"),
    );
    expect(only(modelled, "misreadProviderResponse").confidence).toBe(
      undefined,
    );
  });
});

describe("a body checked against the document it should match", () => {
  it("cites the key that didn't settle, and not the others", () => {
    const findings = checkPair(
      route({
        body: parcel,
        definitions: { [PARCEL]: record({ code: integer, label: text }) },
        unsettled: [
          generated("code"),
          { definition: PARCEL, key: "label", about: "sent", reason: EXCLUDE },
        ],
        declared: record({ code: text, label: text }),
      }),
      client(),
    );
    const violation = only(findings, "providerContractViolation");
    expect(violation.description).toContain("code");
    expect(violation.confidence?.reasons).toEqual([
      `suss couldn't settle the name of "code" in Parcel: ${GENERATOR}`,
    ]);
  });

  it("cites every key whose name didn't settle for a required key the code leaves out", () => {
    const findings = checkPair(
      route({
        body: parcel,
        definitions: { [PARCEL]: record({ tracking_code: text }) },
        unsettled: [generated("tracking_code")],
        declared: record({ trackingCode: text, isLate: text }),
      }),
      client(),
    );
    expect(
      only(findings, "providerContractViolation").confidence?.reasons,
    ).toEqual([
      `suss couldn't settle the name of a key in Parcel, which may be "trackingCode" or "isLate": ${GENERATOR}`,
    ]);
  });

  it("follows the path into the definition a key's value refers to", () => {
    const findings = checkPair(
      route({
        body: { type: "array", items: parcel },
        definitions: {
          [PARCEL]: record({ owner, name: text }),
          [OWNER]: record({ name: integer }),
        },
        unsettled: [
          generated("name"),
          {
            definition: OWNER,
            key: "name",
            about: "value",
            reason: SERIALIZER,
          },
        ],
        declared: {
          type: "array",
          items: record({ owner: record({ name: text }), name: text }),
        },
      }),
      client(),
    );
    expect(
      only(findings, "providerContractViolation").confidence?.reasons,
    ).toEqual([
      `suss couldn't settle the type of "name" in Owner: ${SERIALIZER}`,
    ]);
  });

  it("cites a set of keys the document requires one of", () => {
    const findings = checkPair(
      route({
        body: parcel,
        definitions: { [PARCEL]: record({ tracking_code: text }) },
        unsettled: [generated("tracking_code")],
        declared: {
          type: "record",
          properties: {
            trackingCode: optional(text),
            tracking: optional(text),
          },
          requiredAnyOf: [{ keys: ["trackingCode", "tracking"] }],
        },
      }),
      client(),
    );
    expect(
      only(findings, "providerContractViolation").confidence?.reasons,
    ).toEqual([
      `suss couldn't settle the name of a key in Parcel, which may be "trackingCode" or "tracking": ${GENERATOR}`,
    ]);
  });

  it("reaches a model under a map's values, and counts the keys past three", () => {
    const findings = checkPair(
      route({
        body: { type: "dictionary", values: parcel },
        definitions: { [PARCEL]: record({ tracking_code: text }) },
        unsettled: [generated("tracking_code")],
        declared: {
          type: "dictionary",
          values: record({
            trackingCode: text,
            isLate: text,
            courier: text,
            weight: text,
          }),
        },
      }),
      client(),
    );
    expect(
      only(findings, "providerContractViolation").confidence?.reasons,
    ).toEqual([
      `suss couldn't settle the name of a key in Parcel, which may be "trackingCode", "isLate", "courier" or 1 more: ${GENERATOR}`,
    ]);
  });

  it("follows each variant of a union, past one that doesn't have the key", () => {
    const findings = checkPair(
      route({
        body: {
          type: "union",
          variants: [record({ owner }), record({ ref: text })],
        },
        definitions: { [OWNER]: record({ name: integer }) },
        unsettled: [
          {
            definition: OWNER,
            key: "name",
            about: "value",
            reason: SERIALIZER,
          },
        ],
        declared: record({ owner: record({ name: text }) }),
      }),
      client(),
    );
    expect(
      only(findings, "providerContractViolation").confidence?.reasons,
    ).toEqual([
      `suss couldn't settle the type of "name" in Owner: ${SERIALIZER}`,
    ]);
  });

  it("leaves a difference at a list's items as it was, since it cites no key", () => {
    const findings = checkPair(
      route({
        body: { type: "array", items: integer },
        unsettled: [{ about: "name", reason: HANDLER_WROTE }],
        declared: { type: "array", items: text },
      }),
      client(),
    );
    expect(only(findings, "providerContractViolation").confidence).toBe(
      undefined,
    );
  });
});

describe("the walk to the record a finding cites", () => {
  const cited = [{ transitionId: "t-200", path: [], keys: ["trackingCode"] }];
  const misread = (): Finding =>
    only(
      checkPair(
        route({ body: record({ code: text }), unsettled: [] }),
        client("trackingCode"),
      ),
      "misreadProviderResponse",
    );

  it("stops at a ref that leads back to itself", () => {
    const looped = route({
      body: parcel,
      definitions: { [PARCEL]: owner, [OWNER]: parcel },
      unsettled: [generated("tracking_code")],
    });
    expect(lowWhereKeysUnsettled(misread(), looped, cited).confidence).toBe(
      undefined,
    );
  });

  it("finds no record in a response without a body", () => {
    const empty: BehavioralSummary = {
      ...provider("showParcel", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      metadata: { unsettledKeys: [{ about: "name", reason: HANDLER_WROTE }] },
    };
    expect(lowWhereKeysUnsettled(misread(), empty, cited).confidence).toBe(
      undefined,
    );
  });
});

describe("a client reads a key the body may leave out", () => {
  it("says the route may not send the key", () => {
    const findings = checkPair(
      route({
        body: parcel,
        definitions: { [PARCEL]: record({ code: optional(text) }) },
        unsettled: [
          { definition: PARCEL, key: "code", about: "sent", reason: EXCLUDE },
        ],
      }),
      client("code"),
    );
    const optionalRead = only(findings, "consumerContractViolation");
    expect(optionalRead.severity).toBe("info");
    expect(optionalRead.confidence?.reasons).toEqual([
      `suss couldn't settle whether Parcel sends "code": ${EXCLUDE}`,
    ]);
  });
});
