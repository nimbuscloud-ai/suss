import { describe, expect, it } from "vitest";

import {
  graphqlOperationBinding,
  graphqlResolverBinding,
  withGraphqlMetadata,
  withSourceDocumentMetadata,
} from "@suss/behavioral-ir";

import { checkGraphqlContractAgreement } from "../contract/graphqlContractAgreement.js";
import { pairGraphqlOperations } from "./graphqlPairing.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";

/** Where code is: the package's name when its language has one, and its folder in the repository. */
interface Place {
  workspace?: string;
  folder: string;
}

const A: Place = { workspace: "svc-a", folder: "services/a" };
const B: Place = { workspace: "svc-b", folder: "services/b" };
const WEB: Place = { workspace: "web", folder: "services/web" };

const FEDERATION =
  'extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])';

function summary(
  kind: BehavioralSummary["kind"],
  name: string,
  file: string,
  { workspace, folder }: Place,
): BehavioralSummary {
  return {
    kind,
    location: {
      file,
      range: { start: 1, end: 1 },
      exportName: null,
      repository: { name: "shop", path: folder },
      ...(workspace === undefined ? {} : { workspace }),
    },
    identity: { name, exportPath: null, boundaryBinding: null },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function resolving(base: BehavioralSummary, field: string): BehavioralSummary {
  return {
    ...base,
    identity: {
      ...base.identity,
      boundaryBinding: graphqlResolverBinding({
        transport: "http",
        recognition: "test",
        typeName: "Query",
        fieldName: field,
      }),
    },
  };
}

/** A resolver whose schema suss couldn't read from the code. */
function resolver(place: Place, field = "user"): BehavioralSummary {
  return resolving(
    summary("resolver", `Query.${field}`, "src/server.ts", place),
    field,
  );
}

/** A server with its schema in the code. The label is measured from the package's folder. */
function serverWith(place: Place, sdl: string): BehavioralSummary[] {
  const label = "src/server.ts";
  const metadata = withSourceDocumentMetadata(undefined, { label });
  return [
    { ...resolver(place), metadata },
    {
      ...summary("library", label, label, place),
      metadata: withGraphqlMetadata(metadata, { schemaSdl: sdl }),
    },
  ];
}

/** What the reader writes for a schema file: the schema, and a resolver for each root field. A null place is a file no package contains. */
function schemaFile(
  file: string,
  place: Place | null,
  sdl: string,
  returns: TypeShape = { type: "ref", name: "User" },
): BehavioralSummary[] {
  const top: Place = { folder: "" };
  const metadata = withSourceDocumentMetadata(undefined, {
    label: file,
    ...(place === null ? {} : { service: place }),
  });
  const fields = ["user", "topUser"].filter((name) =>
    new RegExp(`\\b${name}\\b`).test(sdl),
  );
  return [
    {
      ...summary("library", file, file, top),
      metadata: withGraphqlMetadata(metadata, { schemaSdl: sdl }),
    },
    ...fields.map((field) => ({
      ...resolving(
        summary("resolver", `Query.${field}`, `${file}:Query.${field}`, top),
        field,
      ),
      metadata: withGraphqlMetadata(metadata, {
        declaredContract: {
          returnType: returns,
          args: [],
          provenance: "derived",
        },
      }),
    })),
  ];
}

function client(name: string, place: Place, fields: string) {
  return {
    ...summary("client", name, "src/client.tsx", place),
    identity: {
      name,
      exportPath: null,
      boundaryBinding: graphqlOperationBinding({
        transport: "http",
        recognition: "test",
        operationType: "query",
        operationName: name,
      }),
    },
    metadata: withGraphqlMetadata(undefined, {
      document: `query ${name} { user(id: "1") { id ${fields} } }`,
    }),
  } satisfies BehavioralSummary;
}

function userWith(field: string): string {
  return `type Query { user(id: ID!): User }\ntype User { id: ID! ${field}: String }`;
}

/** Each finding as its kind and, for an unknown field, the client and the field. */
function foundIn(run: BehavioralSummary[]): string[] {
  return pairGraphqlOperations(run)
    .findings.map(({ kind, provider, consumer }) =>
      kind === "boundaryFieldUnknown"
        ? `${consumer.summary.split("::").pop()} ${provider.summary}`
        : `${consumer.summary.split("::").pop()} ${kind}`,
    )
    .sort();
}

/** What a client was paired with: a schema file by its path, and code by its package. */
function pairedWith(name: string, run: BehavioralSummary[]): string[] {
  return pairGraphqlOperations(run)
    .pairs.filter(({ consumer }) => consumer.identity.name === name)
    .map(({ provider: { location } }) =>
      location.workspace === undefined ? location.file : location.workspace,
    )
    .sort();
}

const SCHEMA_A = schemaFile("services/a/schema.graphql", A, userWith("name"));
const SCHEMA_B = schemaFile("services/b/schema.graphql", B, userWith("uptime"));

describe("two services with a schema file each", () => {
  const services = [resolver(A), ...SCHEMA_A, resolver(B), ...SCHEMA_B];

  it("compares a client inside each one with that service's schema", () => {
    const run = [
      client("InA", A, "name"),
      client("InB", B, "uptime"),
      ...services,
    ];

    expect(foundIn(run)).toEqual([]);
    expect(pairedWith("InA", run)).toEqual([
      "services/a/schema.graphql:Query.user",
      "svc-a",
    ]);
  });

  it("still reports a field the client's own service doesn't declare", () => {
    const run = [client("InA", A, "uptime"), ...services];

    expect(foundIn(run)).toEqual(["InA User.uptime (undeclared)"]);
  });

  it("gives a client in a third package a warning, and no error for a field one of them has", () => {
    const run = [client("Load", WEB, "name"), ...services];

    expect(foundIn(run)).toEqual(["Load ambiguousProvider"]);
    expect(pairedWith("Load", run)).toHaveLength(4);
  });

  it("still reports a field in no candidate service as an error", () => {
    const run = [client("Load", WEB, "gone"), ...services];
    const { findings } = pairGraphqlOperations(run);

    expect(foundIn(run)).toEqual([
      "Load User.gone (undeclared)",
      "Load ambiguousProvider",
    ]);
    expect(
      findings.find(({ kind }) => kind === "boundaryFieldUnknown"),
    ).toMatchObject({ severity: "error" });
  });

  it("can't say a field is missing when one candidate has no schema in the run", () => {
    const run = [
      client("Load", WEB, "gone"),
      resolver(A),
      ...SCHEMA_A,
      resolver(B),
    ];

    expect(foundIn(run)).toEqual(["Load ambiguousProvider"]);
  });

  it("doesn't take the schema of a third package for the candidates' own", () => {
    const reports: Place = { workspace: "reports", folder: "services/reports" };
    const run = [
      client("Load", WEB, "name gone"),
      client("InReports", reports, "rows"),
      ...services,
      ...schemaFile(
        "services/reports/schema.graphql",
        reports,
        userWith("rows"),
      ),
    ];

    expect(foundIn(run).filter((one) => one.startsWith("Load"))).toEqual([
      "Load User.gone (undeclared)",
      "Load ambiguousProvider",
    ]);
  });

  it("does the same when suss didn't read either server", () => {
    const code = [client("InA", A, "name"), client("InB", B, "uptime")];
    const run = [
      client("Load", WEB, "name"),
      ...code,
      ...SCHEMA_A,
      ...SCHEMA_B,
    ];

    expect(foundIn(run)).toEqual(["Load ambiguousProvider"]);
  });

  it("doesn't compare the two schemas with each other", () => {
    const text = "type Query { user(id: ID!): String }";
    const count = "type Query { user(id: ID!): Int }";

    expect(
      checkGraphqlContractAgreement([
        resolver(A),
        ...schemaFile("services/a/schema.graphql", A, text, { type: "text" }),
        resolver(B),
        ...schemaFile("services/b/schema.graphql", B, count, {
          type: "number",
        }),
      ]),
    ).toEqual([]);
  });
});

describe("two services with a schema in the code", () => {
  const services = [
    ...serverWith(A, userWith("name")),
    ...serverWith(B, userWith("uptime")),
  ];

  it("reads both, although both files are called src/server.ts", () => {
    const run = [
      client("InA", A, "gone"),
      client("InB", B, "uptime"),
      ...services,
    ];

    expect(foundIn(run)).toEqual(["InA User.gone (undeclared)"]);
  });
});

describe("the subgraphs of a federated graph", () => {
  const products = schemaFile(
    "services/a/schema.graphql",
    A,
    `${FEDERATION}\ntype Query { user(id: ID!): User }\ntype User @key(fields: "id") { id: ID! name: String }`,
  );
  const reviews = schemaFile(
    "services/b/schema.graphql",
    B,
    `${FEDERATION}\ntype Query { user(id: ID!): User topUser: User }\ntype User @key(fields: "id") { id: ID! reviews: Int }`,
  );
  const graph = [resolver(A), ...products, resolver(B), ...reviews];

  it("are one service to a client, with the fields of all of them", () => {
    const run = [
      client("Load", WEB, "name reviews"),
      client("InB", B, "name reviews"),
      ...graph,
    ];

    expect(foundIn(run)).toEqual([]);
    expect(pairedWith("Load", run)).toEqual(pairedWith("InB", run));
  });

  it("still report a field that none of them declares", () => {
    const run = [client("Load", WEB, "name gone"), ...graph];

    expect(foundIn(run)).toEqual(["Load User.gone (undeclared)"]);
  });

  it("are recognized by @key alone, as in the first version of federation", () => {
    const keyed = (field: string) =>
      `type Query { user(id: ID!): User }\ntype User @key(fields: "id") { id: ID! ${field}: String }`;
    const run = [
      client("Load", WEB, "name reviews"),
      ...schemaFile("services/a/schema.graphql", A, keyed("name")),
      ...schemaFile("services/b/schema.graphql", B, keyed("reviews")),
    ];

    expect(foundIn(run)).toEqual([]);
  });

  it("go with a composed schema at the top of the repository", () => {
    const composed = schemaFile(
      "schema.graphql",
      null,
      "type Query { user(id: ID!): User topUser: User }\ntype User { id: ID! name: String reviews: Int }",
    );
    const run = [client("Load", WEB, "name reviews"), ...graph, ...composed];

    expect(foundIn(run)).toEqual([]);
  });

  it("are kept apart from a service outside the graph", () => {
    const admin: Place = { workspace: "admin", folder: "services/admin" };
    const run = [
      client("InAdmin", admin, "uptime"),
      client("InB", B, "name reviews"),
      client("Load", WEB, "name"),
      ...graph,
      resolver(admin),
      ...schemaFile("services/admin/schema.graphql", admin, userWith("uptime")),
    ];

    expect(foundIn(run)).toEqual(["Load ambiguousProvider"]);
  });

  it("are compared with each other, since a shared field has one type", () => {
    const text = `${FEDERATION}\ntype Query { user(id: ID!): String }`;
    const count = `${FEDERATION}\ntype Query { user(id: ID!): Int }`;
    const run = [
      ...schemaFile("services/a/schema.graphql", A, text, { type: "text" }),
      ...schemaFile("services/b/schema.graphql", B, count, { type: "number" }),
    ];

    expect(checkGraphqlContractAgreement(run).map(({ kind }) => kind)).toEqual([
      "contractDisagreement",
    ]);
  });
});

describe("a schema file that isn't beside the server", () => {
  it("counts for every service at the top of the repository", () => {
    const top = schemaFile("schema.graphql", null, userWith("name"));
    const run = [
      client("InA", A, "name"),
      client("InB", B, "gone"),
      client("Load", WEB, "gone"),
      resolver(A),
      resolver(B),
      ...top,
    ];

    expect(foundIn(run)).toEqual([
      "InB User.gone (undeclared)",
      "Load User.gone (undeclared)",
      "Load ambiguousProvider",
    ]);
  });

  it("describes the server of another package when its own has only the schema", () => {
    const specs: Place = { workspace: "specs", folder: "services/specs" };
    const run = [
      client("InA", A, "name"),
      client("Load", WEB, "gone"),
      resolver(A),
      ...schemaFile("services/specs/schema.graphql", specs, userWith("name")),
    ];

    expect(foundIn(run)).toEqual(["Load User.gone (undeclared)"]);
  });
});

describe("a copy of the schema in the client's package", () => {
  const copyWith = (field: string) =>
    schemaFile("services/web/schema.graphql", WEB, userWith(field));
  const api = [resolver(A), ...SCHEMA_A];

  function descriptionsIn(run: BehavioralSummary[]): string[] {
    return pairGraphqlOperations(run).findings.map(
      ({ description }) => description,
    );
  }

  it("gives no finding when it is up to date", () => {
    const run = [client("Load", WEB, "name"), ...api, ...copyWith("name")];

    expect(foundIn(run)).toEqual([]);
  });

  it("is what the finding points at when only the copy lacks the field", () => {
    const run = [client("Load", WEB, "name"), ...api, ...copyWith("old")];

    expect(descriptionsIn(run)).toEqual([
      'GraphQL operation "Load" selects "User.name" but services/web/schema.graphql, the schema in the client\'s own package, doesn\'t declare that field on "User". Either that file is out of date, or the selection is left over from before a schema change.',
    ]);
  });

  it("gives one finding against the provider when both lack the field", () => {
    const run = [client("Load", WEB, "gone"), ...copyWith("name"), ...api];

    expect(descriptionsIn(run)).toEqual([
      expect.stringContaining("but the provider's schema doesn't declare"),
    ]);
  });

  it("settles which of two services the client reaches", () => {
    const run = [
      client("Load", WEB, "name"),
      ...api,
      resolver(B),
      ...SCHEMA_B,
      ...copyWith("name"),
    ];

    expect(foundIn(run)).toEqual([]);
    expect(pairedWith("Load", run)).toEqual([
      "services/web/schema.graphql:Query.user",
    ]);
  });
});

describe("a service whose language has no workspaces", () => {
  it("keeps the schema in its folder", () => {
    const ruby: Place = { folder: "services/b" };
    const run = [
      client("InA", A, "name"),
      resolver(A),
      ...SCHEMA_A,
      resolver(ruby),
      ...schemaFile("services/b/schema.graphql", ruby, userWith("uptime")),
    ];

    expect(foundIn(run)).toEqual([]);
  });
});
