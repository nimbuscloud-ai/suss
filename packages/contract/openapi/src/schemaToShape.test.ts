import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { openApiFileToSummaries, openApiToSummaries } from "./index.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { OpenApiSpec } from "./index.js";

type Version = { openapi: string } | { swagger: string };

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const V30 = { openapi: "3.0.3" };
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

const courier = {
  type: "object",
  required: ["name"],
  properties: { name: { type: "string" } },
};
const courierShape: TypeShape = {
  type: "record",
  properties: { name: { type: "text" } },
};
const UNSTATED: TypeShape = { type: "null", unstated: true };
const STATED: TypeShape = { type: "null" };
const COURIER = { $ref: "#/components/schemas/CourierRead" };

/** A 3.x parcel whose required `courier` property is written as `courierSchema`. */
function parcelWith(version: Version, courierSchema: unknown): OpenApiSpec {
  const parcel = {
    type: "object",
    required: ["courier"],
    properties: { courier: courierSchema },
  };
  return documentWith(version, parcel, { CourierRead: courier });
}

function courierOf(spec: OpenApiSpec): TypeShape | undefined {
  const body = responseShape(spec);
  return body?.type === "record" ? body.properties.courier : undefined;
}

describe("nullability a 3.0 document can't state", () => {
  it("gives a bare $ref property an unstated null", () => {
    expect(courierOf(parcelWith(V30, COURIER))).toEqual({
      type: "union",
      variants: [courierShape, UNSTATED],
    });
  });

  it("gives a bare $ref in items an unstated null", () => {
    expect(
      responseShape(
        documentWith(
          V30,
          { type: "array", items: COURIER },
          { CourierRead: courier },
        ),
      ),
    ).toEqual({
      type: "array",
      items: { type: "union", variants: [courierShape, UNSTATED] },
    });
  });

  it("gives a bare $ref in additionalProperties an unstated null", () => {
    expect(
      responseShape(
        documentWith(
          V30,
          { type: "object", additionalProperties: COURIER },
          { CourierRead: courier },
        ),
      ),
    ).toEqual({
      type: "dictionary",
      values: { type: "union", variants: [courierShape, UNSTATED] },
    });
  });

  it("gives a bare $ref response schema an unstated null", () => {
    expect(
      responseShape(documentWith(V30, COURIER, { CourierRead: courier })),
    ).toEqual({ type: "union", variants: [courierShape, UNSTATED] });
  });

  it("ignores nullable: true written beside a $ref, as 3.0 does", () => {
    expect(courierOf(parcelWith(V30, { ...COURIER, nullable: true }))).toEqual({
      type: "union",
      variants: [courierShape, UNSTATED],
    });
  });

  it("reads allOf around a $ref with nullable: true as a stated null", () => {
    expect(
      courierOf(parcelWith(V30, { allOf: [COURIER], nullable: true })),
    ).toEqual({ type: "union", variants: [courierShape, STATED] });
  });

  it("reads allOf around a $ref without nullable as never null", () => {
    expect(courierOf(parcelWith(V30, { allOf: [COURIER] }))).toEqual(
      courierShape,
    );
  });

  it("gives a $ref inside oneOf no unstated null, since the oneOf can say nullable", () => {
    expect(courierOf(parcelWith(V30, { oneOf: [COURIER] }))).toEqual({
      type: "union",
      variants: [courierShape],
    });
  });

  it("adds no null where the target already allows one", () => {
    const spec = documentWith(
      V30,
      {
        type: "object",
        required: ["courier"],
        properties: { courier: COURIER },
      },
      { CourierRead: { ...courier, nullable: true } },
    );
    expect(courierOf(spec)).toEqual({
      type: "union",
      variants: [courierShape, STATED],
    });
  });

  it("gives a parameter's bare $ref schema an unstated null", () => {
    const spec = {
      openapi: "3.0.3",
      paths: {
        "/parcels": {
          get: {
            operationId: "listParcels",
            parameters: [
              {
                name: "status",
                in: "query",
                schema: { $ref: "#/components/schemas/Status" },
              },
            ],
            responses: { "204": { description: "none" } },
          },
        },
      },
      components: { schemas: { Status: { type: "string" } } },
    } as OpenApiSpec;
    const input = openApiToSummaries(spec)[0]?.inputs[0];
    expect(input?.type === "parameter" ? input.shape : undefined).toEqual({
      type: "union",
      variants: [{ type: "text" }, UNSTATED],
    });
  });

  it("reads a file a $ref reaches under the root document's version", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-openapi-null-"));
    tempDirs.push(dir);
    const root = (version: string) =>
      [
        `openapi: ${version}`,
        "paths:",
        "  /parcels:",
        "    get:",
        "      operationId: getParcel",
        "      responses:",
        '        "200":',
        "          description: ok",
        "          content:",
        "            application/json:",
        "              schema:",
        "                $ref: ./parcel.yaml#/ParcelRead",
      ].join("\n");
    fs.writeFileSync(
      path.join(dir, "parcel.yaml"),
      [
        "ParcelRead:",
        "  type: object",
        "  required: [courier]",
        "  properties:",
        "    courier:",
        "      $ref: '#/CourierRead'",
        "CourierRead:",
        "  type: object",
      ].join("\n"),
    );
    const courierIn = (version: string): TypeShape | undefined => {
      const file = path.join(dir, `openapi-${version}.yaml`);
      fs.writeFileSync(file, root(version));
      const transition = openApiFileToSummaries(file, { warnings: [] })[0]
        ?.transitions[0];
      const body =
        transition?.output.type === "response" ? transition.output.body : null;
      const parcel = body?.type === "union" ? body.variants[0] : body;
      return parcel?.type === "record" ? parcel.properties.courier : undefined;
    };
    expect(courierIn("3.0.3")).toEqual({
      type: "union",
      variants: [{ type: "record", properties: {} }, UNSTATED],
    });
    expect(courierIn("3.1.0")).toEqual({ type: "record", properties: {} });
  });
});

describe("nullability a 3.1 document states", () => {
  it("reads a bare $ref as never null", () => {
    expect(courierOf(parcelWith(V31, COURIER))).toEqual(courierShape);
  });

  it("reads anyOf with a null type as a stated null", () => {
    expect(
      courierOf(parcelWith(V31, { anyOf: [COURIER, { type: "null" }] })),
    ).toEqual({ type: "union", variants: [courierShape, STATED] });
  });
});

describe("nullability in a 2.0 document", () => {
  it("gives a typed schema an unstated null", () => {
    expect(responseShape(documentWith(V20, { type: "string" }))).toEqual({
      type: "union",
      variants: [{ type: "text" }, UNSTATED],
    });
  });

  it("reads x-nullable: false as never null", () => {
    expect(
      responseShape(documentWith(V20, { type: "string", "x-nullable": false })),
    ).toEqual({ type: "text" });
  });

  it("reads x-nullable: true as a stated null", () => {
    expect(
      responseShape(documentWith(V20, { type: "string", "x-nullable": true })),
    ).toEqual({ type: "union", variants: [{ type: "text" }, STATED] });
  });

  it("gives a $ref an unstated null whatever is written beside it", () => {
    const spec = documentWith(
      V20,
      { $ref: "#/definitions/CourierRead", "x-nullable": false },
      { CourierRead: { type: "object" } },
    );
    expect(responseShape(spec)).toEqual({
      type: "union",
      variants: [{ type: "record", properties: {} }, UNSTATED],
    });
  });
});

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
