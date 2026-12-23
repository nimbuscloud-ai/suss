import { describe, expect, it } from "vitest";

import {
  optionalShape,
  withWrapperMetadata,
  wrapperIndex,
} from "@suss/behavioral-ir";

import {
  bodyFieldTruthy,
  consumer,
  opaqueResponse,
  provider,
  response,
  successFlag,
  transition,
  unreadOutcomeGap,
} from "../__fixtures__/pairs.js";
import { checkResponseMisread } from "./responseMisread.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

const unknown: TypeShape = { type: "unknown" };
const text: TypeShape = { type: "text" };
const list: TypeShape = { type: "array", items: text };
const optional = optionalShape(unknown);

const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});

/** What a client reads with `body.a ?? body.b ?? []`, for the choices given. */
function withDefaults(...choices: string[][]): TypeShape {
  return {
    type: "record",
    properties: Object.fromEntries(
      choices.flat().map((field) => [field, optional]),
    ),
    readsWithDefault: choices.map((fields) => ({
      paths: fields.map((field) => [field]),
    })),
  };
}

function client(
  body: TypeShape,
  conditions: Predicate[] = [],
  others: Transition[] = [],
): BehavioralSummary {
  const path = transition("ct", {
    conditions,
    output: { type: "return", value: null },
    isDefault: conditions.length === 0,
  });
  return consumer("client", [
    { ...path, expectedInput: record({ body }) },
    ...others,
  ]);
}

/** A route that sends `{ results }`, and a 404 with an `error`. */
const route = (...more: Transition[]): BehavioralSummary =>
  provider("api", [
    transition("t-200", { output: response(200, record({ results: list })) }),
    transition("t-404", { output: response(404, record({ error: text })) }),
    ...more,
  ]);

describe("a field with a default that no response includes", () => {
  it("warns that the default is always used", () => {
    expect(
      checkResponseMisread(route(), client(withDefaults(["items"]))),
    ).toEqual([
      expect.objectContaining({
        kind: "misreadProviderResponse",
        severity: "warning",
        provider: expect.objectContaining({ transitionId: "t-200" }),
        description:
          'The consumer\'s fall-through path reads "items" with a default to fall back on, but no response the provider sends includes it, so the default is always used.',
      }),
    ]);
  });

  it("warns about several fields together, when none of them is sent", () => {
    const [finding, ...rest] = checkResponseMisread(
      route(),
      client(withDefaults(["items", "rows"])),
    );
    expect(rest).toEqual([]);
    expect(finding.description).toContain(
      'reads "items" or "rows" with a default to fall back on, but no response the provider sends includes any of them',
    );
  });

  it("warns once about an object and the field read off it", () => {
    const body: TypeShape = {
      type: "record",
      properties: {
        page: optionalShape({
          type: "record",
          properties: { total: optional },
          readsWithDefault: [{ paths: [["total"]] }],
        }),
      },
      readsWithDefault: [{ paths: [["page"]] }],
    };
    expect(
      checkResponseMisread(route(), client(body)).map((f) => f.description),
    ).toEqual([expect.stringContaining('reads "page" with a default')]);
  });

  it("gives the error alone when the path also needs the field", () => {
    const body: TypeShape = {
      type: "record",
      properties: { items: unknown },
      readsWithDefault: [{ paths: [["items"]] }],
    };
    expect(
      checkResponseMisread(route(), client(body)).map((f) => f.severity),
    ).toEqual(["error"]);
  });

  it.each<[string, BehavioralSummary, BehavioralSummary]>([
    ["the field is sent", route(), client(withDefaults(["results"]))],
    [
      "one of the choice's fields is sent",
      route(),
      client(withDefaults(["items", "results"])),
    ],
    [
      "only a failure sends the field",
      route(),
      client(withDefaults(["error"])),
    ],
    [
      "the path runs only on a failure",
      route(),
      client(withDefaults(["message"]), [successFlag(true)]),
    ],
    [
      "the consumer tests the field on another path",
      route(),
      client(
        withDefaults(["items"]),
        [],
        [
          transition("ct-items", {
            conditions: [bodyFieldTruthy("items")],
            output: { type: "return", value: null },
          }),
        ],
      ),
    ],
  ])("says nothing when %s", (_, sends, reads) => {
    expect(checkResponseMisread(sends, reads)).toEqual([]);
  });

  const items = client(withDefaults(["items"]));

  it.each<[string, Transition]>([
    [
      "a body has a shape suss couldn't read",
      transition("t-409", { output: response(409, unknown) }),
    ],
    [
      "a success has no body on record",
      transition("t-201", { output: response(201) }),
    ],
    [
      "a status suss couldn't read has no body on record",
      transition("t-any", { output: opaqueResponse() }),
    ],
    [
      "a throw leaves the body to the framework",
      transition("t-throw", {
        output: { type: "throw", exceptionType: "Error", message: null },
      }),
    ],
  ])("says nothing when %s", (_, more) => {
    expect(checkResponseMisread(route(more), items)).toEqual([]);
  });

  it("still warns beside a response that never has a body", () => {
    const more = [
      transition("t-204", { output: response(204) }),
      transition("t-307", { output: response(307) }),
    ];
    expect(checkResponseMisread(route(...more), items)).toHaveLength(1);
  });

  it("says nothing when part of the route went unread", () => {
    const partly = { ...route(), gaps: [unreadOutcomeGap("One return")] };
    expect(checkResponseMisread(partly, items)).toEqual([]);

    const applied = [
      { file: "proxy.ts", name: "proxy", unresolved: true as const },
    ];
    const behind = {
      ...route(),
      metadata: withWrapperMetadata(undefined, { applied }),
    };
    expect(checkResponseMisread(behind, items, wrapperIndex([]))).toEqual([]);
  });
});
