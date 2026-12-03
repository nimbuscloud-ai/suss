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

function requestShape(spec: OpenApiSpec): TypeShape | null | undefined {
  const input = openApiToSummaries(spec)[0]?.inputs.find(
    (one) => one.type === "parameter" && one.role === "requestBody",
  );
  return input?.type === "parameter" ? input.shape : undefined;
}

/** A 3.1 operation that takes `schema` as its request body and returns it. */
function sentAndReturned(
  schema: unknown,
  schemas: Record<string, unknown> = {},
): OpenApiSpec {
  const content = { "application/json": { schema } };
  return {
    openapi: "3.1.0",
    paths: {
      "/accounts": {
        post: {
          operationId: "createAccount",
          requestBody: { content },
          responses: { "201": { description: "created", content } },
        },
      },
    },
    components: { schemas },
  } as OpenApiSpec;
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

describe("an enum with a value that isn't a scalar", () => {
  it("reads an enum of objects as unknown", () => {
    expect(
      responseShape(documentWith(V31, { enum: [{ kind: "a" }, [1, 2]] })),
    ).toEqual({ type: "unknown" });
  });

  it("reads an enum with one object among strings as unknown", () => {
    expect(
      responseShape(documentWith(V31, { enum: ["queued", { kind: "a" }] })),
    ).toEqual({ type: "unknown" });
  });

  it("reads a const object as unknown", () => {
    expect(responseShape(documentWith(V31, { const: { kind: "a" } }))).toEqual({
      type: "unknown",
    });
  });
});

describe("readOnly and writeOnly with required", () => {
  const account = {
    type: "object",
    required: ["id", "password"],
    properties: {
      id: { type: "integer", readOnly: true },
      password: { type: "string", writeOnly: true },
    },
  };
  const optional = (shape: TypeShape): TypeShape => ({
    type: "union",
    variants: [shape, { type: "undefined" }],
  });

  it("makes a required writeOnly property optional in a response and keeps it required in a request", () => {
    const spec = sentAndReturned(account);
    expect(responseShape(spec)).toMatchObject({
      properties: { password: optional({ type: "text" }) },
    });
    expect(requestShape(spec)).toMatchObject({
      properties: { password: { type: "text" } },
    });
  });

  it("makes a required readOnly property optional in a request and keeps it required in a response", () => {
    const spec = sentAndReturned(account);
    expect(requestShape(spec)).toMatchObject({
      properties: { id: optional({ type: "integer" }) },
    });
    expect(responseShape(spec)).toMatchObject({
      properties: { id: { type: "integer" } },
    });
  });

  it("reads the flag on the schema a property refers to", () => {
    const spec = sentAndReturned(
      {
        type: "object",
        required: ["id"],
        properties: { id: { $ref: "#/components/schemas/AccountId" } },
      },
      { AccountId: { type: "integer", readOnly: true } },
    );
    expect(requestShape(spec)).toMatchObject({
      properties: { id: optional({ type: "integer" }) },
    });
    expect(responseShape(spec)).toMatchObject({
      properties: { id: { type: "integer" } },
    });
  });
});
