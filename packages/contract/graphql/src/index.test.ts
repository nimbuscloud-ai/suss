import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  readGraphqlMetadata,
  readSourceDocumentMetadata,
} from "@suss/behavioral-ir";

import {
  declaredValueTypes,
  describesOperations,
  describesTypes,
  graphqlSdlFileToSummaries,
  graphqlSdlToSummaries,
  loadSdlFile,
} from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

function resolvers(summaries: BehavioralSummary[]): BehavioralSummary[] {
  return summaries.filter((s) => s.kind === "resolver");
}

describe("graphqlSdlToSummaries", () => {
  it("emits one resolver summary per Query field", () => {
    const sdl = `
      type Query {
        user(id: ID!): User
        users: [User!]!
      }
      type User { id: ID! name: String! }
    `;
    const summaries = resolvers(graphqlSdlToSummaries(sdl));
    expect(summaries.map((s) => s.identity.name).sort()).toEqual([
      "Query.user",
      "Query.users",
    ]);
  });

  it("emits separate summaries for Query / Mutation / Subscription", () => {
    const sdl = `
      type Query { a: String }
      type Mutation { b: String }
      type Subscription { c: String }
    `;
    const summaries = resolvers(graphqlSdlToSummaries(sdl));
    const names = summaries.map((s) => s.identity.name).sort();
    expect(names).toEqual(["Mutation.b", "Query.a", "Subscription.c"]);
  });

  it("merges fields across `extend type` declarations", () => {
    const sdl = `
      type Query { a: String }
      extend type Query { b: String }
    `;
    const summaries = resolvers(graphqlSdlToSummaries(sdl));
    expect(summaries.map((s) => s.identity.name).sort()).toEqual([
      "Query.a",
      "Query.b",
    ]);
  });

  it("derives input shapes from field arguments", () => {
    const sdl = `
      type Query {
        post(id: ID!, includeDeleted: Boolean): Post
      }
      type Post { id: ID! }
    `;
    const summaries = graphqlSdlToSummaries(sdl);
    const post = summaries.find((s) => s.identity.name === "Query.post");
    const params = post?.inputs.filter(
      (i): i is Extract<typeof i, { type: "parameter" }> =>
        i.type === "parameter",
    );
    expect(params?.map((i) => i.name)).toEqual(["id", "includeDeleted"]);
    expect(params?.[0]?.shape).toEqual({ type: "text" }); // ID!
    expect(params?.[1]?.shape).toEqual({ type: "boolean" });
  });

  it("derives the return shape from the field type", () => {
    const sdl = `
      type Query {
        count: Int!
        names: [String!]!
        maybeUser: User
      }
      type User { id: ID! }
    `;
    const summaries = graphqlSdlToSummaries(sdl);
    const count = summaries.find((s) => s.identity.name === "Query.count");
    expect(count?.transitions[0]?.output).toMatchObject({
      type: "return",
      value: { type: "number" },
    });
    const names = summaries.find((s) => s.identity.name === "Query.names");
    expect(names?.transitions[0]?.output).toMatchObject({
      type: "return",
      value: { type: "array", items: { type: "text" } },
    });
    const maybeUser = summaries.find(
      (s) => s.identity.name === "Query.maybeUser",
    );
    expect(maybeUser?.transitions[0]?.output).toMatchObject({
      type: "return",
      value: { type: "ref", name: "User" },
    });
  });

  it("each summary carries graphql-resolver binding with type+field", () => {
    const sdl = "type Query { ping: String }";
    const summaries = resolvers(graphqlSdlToSummaries(sdl));
    const ping = summaries[0];
    expect(ping?.identity.boundaryBinding?.semantics).toEqual({
      name: "graphql-resolver",
      typeName: "Query",
      fieldName: "ping",
    });
  });

  it("each summary has a success + throw transition", () => {
    const sdl = "type Query { ping: String }";
    const summaries = resolvers(graphqlSdlToSummaries(sdl));
    const ping = summaries[0];
    expect(ping?.transitions).toHaveLength(2);
    expect(ping?.transitions[0]?.output.type).toBe("return");
    expect(ping?.transitions[1]?.output.type).toBe("throw");
  });

  it("returns no summaries for invalid SDL (does not throw)", () => {
    expect(graphqlSdlToSummaries("this is not graphql")).toEqual([]);
  });

  it("returns no summaries for SDL without root types", () => {
    const sdl = "type User { id: ID! }";
    expect(graphqlSdlToSummaries(sdl)).toEqual([]);
  });
});

describe("graphqlSdlToSummaries: the schema document", () => {
  const sdl = `
    type Query { user(id: ID!): User }
    type User { id: ID! name: String! }
  `;

  it("states the SDL once, on a summary for the document", () => {
    const summaries = graphqlSdlToSummaries(sdl, { source: "schema.graphql" });
    const withSdl = summaries.filter(
      (s) => readGraphqlMetadata(s)?.schemaSdl !== undefined,
    );
    expect(withSdl).toHaveLength(1);
    expect(
      readGraphqlMetadata(withSdl[0] as BehavioralSummary)?.schemaSdl,
    ).toBe(sdl);
    expect(withSdl[0]?.identity.boundaryBinding).toBeNull();
  });

  it("labels the resolvers with the document they came from", () => {
    const summaries = graphqlSdlToSummaries(sdl, { source: "schema.graphql" });
    for (const summary of summaries) {
      expect(readSourceDocumentMetadata(summary)?.label).toBe("schema.graphql");
    }
  });
});

describe("graphqlSdlFileToSummaries", () => {
  it("labels the document by its path from the project root, wherever the checkout is", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suss-graphql-"));
    const file = path.join(tmp, "api", "schema.graphql");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, "type Query { ping: String }");
    try {
      const summaries = graphqlSdlFileToSummaries(file, { projectRoot: tmp });
      for (const summary of summaries) {
        expect(readSourceDocumentMetadata(summary)?.label).toBe(
          "api/schema.graphql",
        );
      }
      expect(summaries[0]?.identity.name).toBe("api/schema.graphql");
    } finally {
      fs.rmSync(tmp, { recursive: true });
    }
  });

  it("records the package the document is in, unless the caller labels it", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suss-graphql-"));
    const file = path.join(tmp, "services", "a", "schema.graphql");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "type Query { ping: String }");
    const servicesOf = (source?: string) =>
      graphqlSdlFileToSummaries(file, {
        projectRoot: tmp,
        ...(source === undefined ? {} : { source }),
      }).map((summary) => readSourceDocumentMetadata(summary)?.service);
    try {
      expect(servicesOf()).toEqual([undefined, undefined]);

      fs.writeFileSync(
        path.join(tmp, "services", "a", "package.json"),
        '{"name":"svc-a"}',
      );
      const service = { folder: "services/a", workspace: "svc-a" };
      expect(servicesOf()).toEqual([service, service]);
      expect(servicesOf("accounts")).toEqual([undefined, undefined]);
    } finally {
      fs.rmSync(tmp, { recursive: true });
    }
  });
});

describe("loadSdlFile", () => {
  it("returns the file text when the SDL file exists", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "suss-graphql-"));
    const file = path.join(tmp, "schema.graphql");
    fs.writeFileSync(file, "type Query { ping: String }");
    try {
      expect(loadSdlFile(file)).toBe("type Query { ping: String }");
    } finally {
      fs.rmSync(tmp, { recursive: true });
    }
  });

  it("returns null when the file can't be read", () => {
    expect(loadSdlFile("/no/such/schema.graphql")).toBeNull();
  });
});

describe("the types a field's contract names", () => {
  it("writes out the record behind each one, so a comparison has structure", () => {
    const summaries = graphqlSdlToSummaries(
      `
      type Query { order(id: ID!): Order }
      type Order { id: ID!, total: Int!, buyer: User }
      type User { id: ID!, email: String }
    `,
      { source: "schema.graphql" },
    );

    const order = resolvers(summaries)[0];
    expect(order?.definitions?.Order).toEqual({
      type: "record",
      properties: {
        id: { type: "text" },
        total: { type: "number" },
        buyer: { type: "ref", name: "User" },
      },
    });
    expect(Object.keys(order?.definitions ?? {})).toContain("User");
  });
});

describe("the types a schema splits or takes as input", () => {
  it("merges what an extension adds to a type it already defined", () => {
    const summaries = graphqlSdlToSummaries(
      `
      type Query { order(id: ID!): Order }
      type Order { id: ID! }
      extend type Order { total: Int! }
    `,
      { source: "schema.graphql" },
    );

    expect(resolvers(summaries)[0]?.definitions?.Order).toEqual({
      type: "record",
      properties: { id: { type: "text" }, total: { type: "number" } },
    });
  });

  it("states an input type the same way as an output one", () => {
    const summaries = graphqlSdlToSummaries(
      `
      type Mutation { placeOrder(input: PlaceOrderInput!): Order }
      type Order { id: ID! }
      input PlaceOrderInput { sku: String!, quantity: Int }
      interface Node { id: ID! }
    `,
      { source: "schema.graphql" },
    );

    const definitions = resolvers(summaries)[0]?.definitions;
    expect(definitions?.PlaceOrderInput).toEqual({
      type: "record",
      properties: { sku: { type: "text" }, quantity: { type: "number" } },
    });
    expect(definitions?.Node).toEqual({
      type: "record",
      properties: { id: { type: "text" } },
    });
  });

  it("leaves a schema with no named types alone", () => {
    const summaries = graphqlSdlToSummaries("type Query { ok: Boolean }", {
      source: "schema.graphql",
    });

    expect(resolvers(summaries)[0]?.definitions).toEqual({
      Query: { properties: { ok: { type: "boolean" } }, type: "record" },
    });
  });
});

describe("what a graphql file describes", () => {
  it("calls a file with a type definition a schema", () => {
    expect(describesTypes("type Query { ok: Boolean }")).toBe(true);
    expect(describesTypes("extend type Query { ok: Boolean }")).toBe(true);
    expect(describesTypes("input Filter { name: String }")).toBe(true);
  });

  it("does not call a query whose field is named type a schema", () => {
    const query = "query Items { items { id type } }";
    expect(describesTypes(query)).toBe(false);
    expect(describesOperations(query)).toBe(true);
  });

  it("does not call a fragment on its own an operation", () => {
    const fragment = "fragment Row on Item { id }";
    expect(describesOperations(fragment)).toBe(false);
    expect(describesTypes(fragment)).toBe(false);
  });

  it("describes nothing when the text does not parse", () => {
    expect(describesTypes("type {")).toBe(false);
    expect(describesOperations("query {")).toBe(false);
  });
});

describe("where a schema declares a field", () => {
  it("records the line of each root field", () => {
    const sdl = [
      "type Query {",
      "  note(id: ID!): Note",
      "  notes: [Note!]!",
      "}",
    ].join("\n");
    const lines = new Map(
      resolvers(graphqlSdlToSummaries(sdl)).map((s) => [
        s.identity.name,
        s.location.range.start,
      ]),
    );

    expect(lines.get("Query.note")).toBe(2);
    expect(lines.get("Query.notes")).toBe(3);
  });
});

describe("declaredValueTypes", () => {
  it("lists enums with their values, unions with their members, and custom scalars", () => {
    const sdl = `
      scalar DateTime
      enum Status { ACTIVE ARCHIVED }
      extend enum Status { DELETED }
      union SearchResult = Note | Folder
      type Note { id: ID! }
      type Folder { id: ID! }
    `;

    expect(declaredValueTypes(sdl)).toEqual([
      { name: "DateTime", kind: "scalar", members: [] },
      {
        name: "Status",
        kind: "enum",
        members: ["ACTIVE", "ARCHIVED", "DELETED"],
      },
      { name: "SearchResult", kind: "union", members: ["Note", "Folder"] },
    ]);
  });

  it("gives nothing for SDL that does not parse", () => {
    expect(declaredValueTypes("type {")).toEqual([]);
  });

  it("adds a union's extension to its members, and keeps a scalar an extension only annotates", () => {
    const sdl = `
      directive @tagged on SCALAR | ENUM
      scalar DateTime
      extend scalar DateTime @tagged
      enum Status { ACTIVE }
      extend enum Status @tagged
      union SearchResult = Note
      extend union SearchResult = Folder
      type Note { id: ID! }
      type Folder { id: ID! }
    `;

    expect(declaredValueTypes(sdl)).toEqual([
      { name: "DateTime", kind: "scalar", members: [] },
      { name: "Status", kind: "enum", members: ["ACTIVE"] },
      { name: "SearchResult", kind: "union", members: ["Note", "Folder"] },
    ]);
  });
});
