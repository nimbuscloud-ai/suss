import { describe, expect, it } from "vitest";

import { openApiToSummaries } from "./index.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { OpenApiSpec } from "./index.js";

type Version = { openapi: string } | { swagger: string };

const V31 = { openapi: "3.1.0" };
const V20 = { swagger: "2.0" };

/** A document with one operation whose 200 response has `schema`. */
function documentWith(
  version: Version,
  schema: unknown,
  schemas: Record<string, unknown> = {},
): OpenApiSpec {
  const response =
    "swagger" in version
      ? { description: "ok", schema }
      : { description: "ok", content: { "application/json": { schema } } };
  return {
    ...version,
    paths: {
      "/parcels": {
        get: { operationId: "getParcel", responses: { "200": response } },
      },
    },
    ...("swagger" in version
      ? { definitions: schemas }
      : { components: { schemas } }),
  } as OpenApiSpec;
}

function responseShape(spec: OpenApiSpec): TypeShape | null {
  const transition = openApiToSummaries(spec)[0]?.transitions[0];
  if (transition?.output.type !== "response") {
    throw new Error("expected a response");
  }
  return transition.output.body;
}

describe("a 3.1 type list", () => {
  it("reads two non-null types as a union of both", () => {
    expect(
      responseShape(documentWith(V31, { type: ["string", "integer"] })),
    ).toEqual({
      type: "union",
      variants: [{ type: "text" }, { type: "integer" }],
    });
  });

  it("keeps null beside two non-null types", () => {
    expect(
      responseShape(documentWith(V31, { type: ["string", "integer", "null"] })),
    ).toEqual({
      type: "union",
      variants: [{ type: "text" }, { type: "integer" }, { type: "null" }],
    });
  });

  it("reads a type name OpenAPI doesn't define as unknown", () => {
    expect(responseShape(documentWith(V20, { type: "file" }))).toEqual({
      type: "unknown",
    });
  });
});
