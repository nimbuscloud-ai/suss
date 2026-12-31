import { describe, expect, it } from "vitest";

import {
  graphqlOperationBinding,
  graphqlResolverBinding,
} from "@suss/behavioral-ir";

import { checkAll } from "../index.js";
import { pairGraphqlOperations } from "./graphqlPairing.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

/** What a reader emits for the schema document its resolvers came from. */
function schemaDocument(label: string, schemaSdl: string): BehavioralSummary {
  return {
    kind: "library",
    location: { file: label, range: { start: 0, end: 0 }, exportName: null },
    identity: { name: label, exportPath: null, boundaryBinding: null },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "derived", level: "high" },
    metadata: { sourceDocument: { label }, graphql: { schemaSdl } },
  };
}

function resolver(
  typeName: string,
  fieldName: string,
  recognition = "apollo",
  opts: { schemaSdl?: string; document?: string } = {},
): BehavioralSummary {
  const ownerKey = `${typeName}.${fieldName}`;
  return {
    kind: "resolver",
    location: {
      file: `server/${typeName}.ts`,
      range: { start: 1, end: 5 },
      exportName: null,
    },
    identity: {
      name: ownerKey,
      exportPath: null,
      boundaryBinding: graphqlResolverBinding({
        transport: "http",
        recognition,
        typeName,
        fieldName,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    ...(opts.schemaSdl !== undefined || opts.document !== undefined
      ? {
          metadata: {
            ...(opts.schemaSdl !== undefined
              ? { graphql: { schemaSdl: opts.schemaSdl } }
              : {}),
            ...(opts.document !== undefined
              ? { sourceDocument: { label: opts.document } }
              : {}),
          },
        }
      : {}),
  };
}

const petSchemaSdl = `
  type Pet { id: ID!  name: String!  species: String! }
  type Query { pet(id: ID!): Pet  pets: [Pet!]! }
  type Mutation { createPet(name: String!): Pet! }
`;

function operation(
  callerName: string,
  operationName: string | undefined,
  operationType: "query" | "mutation" | "subscription",
  document: string,
): BehavioralSummary {
  const name =
    operationName !== undefined
      ? `${callerName}.${operationName}`
      : `${callerName}.<anon-${operationType}>`;
  return {
    kind: "client",
    location: {
      file: `client/${callerName}.ts`,
      range: { start: 1, end: 10 },
      exportName: callerName,
    },
    identity: {
      name,
      exportPath: [callerName],
      boundaryBinding: graphqlOperationBinding({
        transport: "http",
        recognition: "apollo-client",
        operationType,
        ...(operationName !== undefined ? { operationName } : {}),
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: {
      graphql: { document },
    },
  };
}

/** The same operation with more set in its graphql metadata. */
function withGraphql(
  summary: BehavioralSummary,
  more: Record<string, unknown>,
): BehavioralSummary {
  return {
    ...summary,
    metadata: {
      ...summary.metadata,
      graphql: {
        ...(summary.metadata?.graphql as Record<string, unknown>),
        ...more,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------

describe("pairGraphqlOperations", () => {
  it("pairs a single-field query with its root-type resolver", () => {
    const petResolver = resolver("Query", "pet");
    const getPet = operation(
      "usePet",
      "GetPet",
      "query",
      "query GetPet($id: ID!) { pet(id: $id) { id name } }",
    );
    const result = pairGraphqlOperations([petResolver, getPet]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].key).toBe("gql:Query.pet");
    expect(result.pairs[0].provider).toBe(petResolver);
    expect(result.pairs[0].consumer).toBe(getPet);
    expect(result.findings).toEqual([]);
  });

  it("pairs each root-level field in a multi-selection query", () => {
    const petResolver = resolver("Query", "pet");
    const petsResolver = resolver("Query", "pets");
    const op = operation(
      "useDashboard",
      "Dashboard",
      "query",
      `query Dashboard { pet(id: "1") { id } pets { id } }`,
    );
    const result = pairGraphqlOperations([petResolver, petsResolver, op]);
    const keys = result.pairs.map((p) => p.key).sort();
    expect(keys).toEqual(["gql:Query.pet", "gql:Query.pets"]);
    expect(result.findings).toEqual([]);
  });

  it("leaves a resolver with no type argument out of the index rather than keying it under null", () => {
    const base = resolver("Query", "pet");
    const orphan: BehavioralSummary = {
      ...base,
      identity: {
        ...base.identity,
        boundaryBinding: graphqlResolverBinding({
          transport: "http",
          recognition: "apollo",
          typeName: null,
          fieldName: "pet",
        }),
      },
    };
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      "query GetPet { pet { id } }",
    );
    const result = pairGraphqlOperations([orphan, op]);
    expect(result.pairs).toEqual([]);
    expect(result.findings.map((f) => f.kind)).toEqual([
      "boundaryFieldUnknown",
    ]);
  });

  it("keys mutations under Mutation.<field>, not Query", () => {
    const createPet = resolver("Mutation", "createPet");
    const op = operation(
      "useCreatePet",
      "CreatePet",
      "mutation",
      `mutation CreatePet { createPet(name: "Rex") { id } }`,
    );
    const result = pairGraphqlOperations([createPet, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].key).toBe("gql:Mutation.createPet");
  });

  it("keys subscriptions under Subscription.<field>", () => {
    const onTick = resolver("Subscription", "tick");
    const op = operation(
      "useTicks",
      "OnTick",
      "subscription",
      "subscription OnTick { tick }",
    );
    const result = pairGraphqlOperations([onTick, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].key).toBe("gql:Subscription.tick");
  });

  it("fans a consumer out over every matching provider (N×M)", () => {
    // Two overlapping providers: e.g. Apollo resolver + AppSync stub
    // both describing Query.pet, pair with the same consumer.
    const apolloPet = resolver("Query", "pet", "apollo");
    const appsyncPet = resolver("Query", "pet", "appsync");
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }`,
    );
    const result = pairGraphqlOperations([apolloPet, appsyncPet, op]);
    expect(result.pairs).toHaveLength(2);
    const recognitions = result.pairs.map(
      (p) => p.provider.identity.boundaryBinding?.recognition,
    );
    expect(recognitions.sort()).toEqual(["apollo", "appsync"]);
  });

  it("flags one key matching resolvers in two workspaces as an ambiguous provider", () => {
    const railsPet = {
      ...resolver("Query", "pet"),
      location: {
        file: "server/Query.ts",
        range: { start: 1, end: 5 },
        exportName: null,
        workspace: "rails-api",
      },
    };
    const servicePet = {
      ...resolver("Query", "pet"),
      location: {
        file: "service/Query.ts",
        range: { start: 1, end: 5 },
        exportName: null,
        workspace: "second-service",
      },
    };
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }`,
    );
    const result = pairGraphqlOperations([railsPet, servicePet, op]);
    expect(result.pairs).toHaveLength(2);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].kind).toBe("ambiguousProvider");
    expect(result.findings[0].severity).toBe("warning");
    expect(result.findings[0].description).toContain("rails-api");
    expect(result.findings[0].description).toContain("second-service");
  });

  it("keeps only the bound service's resolvers when the client is grounded", () => {
    const railsPet = {
      ...resolver("Query", "pet"),
      location: {
        file: "server/Query.ts",
        range: { start: 1, end: 5 },
        exportName: null,
        workspace: "rails-api",
      },
    };
    const appsyncPet = {
      ...resolver("Query", "pet"),
      location: {
        file: "stack/Query.ts",
        range: { start: 1, end: 5 },
        exportName: null,
        workspace: "appsync-stack",
      },
    };
    const base = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }`,
    );
    const op = {
      ...base,
      metadata: {
        graphql: {
          ...(base.metadata?.graphql as Record<string, unknown>),
          client: {
            uri: null,
            uriRef: "import.meta.env.VITE_GRAPHQL_URL",
            workspace: "appsync-stack",
          },
        },
      },
    };
    const result = pairGraphqlOperations([railsPet, appsyncPet, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].provider).toBe(appsyncPet);
    expect(result.findings).toEqual([]);
  });

  it("leaves an operation unchecked when nothing in the run describes its bound service", () => {
    const railsPet = {
      ...resolver("Query", "pet"),
      location: {
        file: "server/Query.ts",
        range: { start: 1, end: 5 },
        exportName: null,
        workspace: "rails-api",
      },
    };
    const op = withGraphql(
      operation(
        "usePet",
        "GetPet",
        "query",
        `query GetPet { pet(id: "1") { id } }`,
      ),
      { client: { uri: null, uriRef: "X", workspace: "appsync-stack" } },
    );
    const result = pairGraphqlOperations([railsPet, op]);
    expect(result.pairs).toEqual([]);
    expect(result.findings).toEqual([]);
    expect(result.unchecked).toEqual([
      {
        summary: op,
        reason:
          "its client is bound to appsync-stack, and this run has no description of appsync-stack",
      },
    ]);
  });

  it("reports a field the bound service does not declare against that service alone", () => {
    const legacy = resolver("Query", "pet", "graphql", {
      document: "schema/legacy.graphql",
    });
    const appsyncListing = resolver("Query", "listing", "graphql", {
      document: "schema/appsync.graphql",
    });
    const op = withGraphql(
      operation(
        "usePet",
        "GetPet",
        "query",
        `query GetPet { pet(id: "1") { id } }`,
      ),
      {
        client: {
          uri: "https://appsync.example.com/graphql",
          uriRef: null,
          workspace: "schema/appsync.graphql",
        },
      },
    );
    const result = pairGraphqlOperations([legacy, appsyncListing, op]);
    expect(result.pairs).toEqual([]);
    expect(result.findings.map((f) => f.provider.summary)).toEqual([
      "Query.pet (unresolved)",
    ]);
  });

  it("pairs a client bound to a schema file with that file's resolvers only", () => {
    const legacySdl =
      "type Listing { id: ID! } type Query { listing: Listing }";
    const appsyncSdl =
      "type Listing { id: ID! venue: String } type Query { listing: Listing }";
    const summaries = [
      schemaDocument("schema/legacy.graphql", legacySdl),
      resolver("Query", "listing", "graphql", {
        document: "schema/legacy.graphql",
      }),
      schemaDocument("schema/appsync.graphql", appsyncSdl),
      resolver("Query", "listing", "graphql", {
        document: "schema/appsync.graphql",
      }),
    ];
    const op = withGraphql(
      operation(
        "useListing",
        "Listing",
        "query",
        "query Listing { listing { id venue } }",
      ),
      {
        client: {
          uri: "https://appsync.example.com/graphql",
          uriRef: null,
          chosenAtCall: true,
          workspace: "schema/appsync.graphql",
        },
      },
    );
    const result = pairGraphqlOperations([...summaries, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].provider).toBe(summaries[3]);
    // The legacy schema would have said venue is undeclared.
    expect(result.findings).toEqual([]);
  });

  it("leaves an operation unchecked when the client its call passes stayed open", () => {
    const op = withGraphql(
      operation(
        "useListing",
        "Listing",
        "query",
        "query Listing { listing { id venue } }",
      ),
      {
        unresolvedClient: {
          reference: "nextGen ? appSyncClient : railsClient",
          reason: "the client it passes can be any of 2 clients",
        },
      },
    );
    const result = checkAll([
      resolver("Query", "listing", "graphql", {
        document: "schema/legacy.graphql",
        schemaSdl: "type Listing { id: ID! } type Query { listing: Listing }",
      }),
      op,
    ]);
    expect(result.pairs).toEqual([]);
    expect(result.findings).toEqual([]);
    expect(result.unmatched.consumers).toEqual([]);
    expect(
      result.unmatched.unpairable.filter(
        (u) => u.name === "useListing.Listing",
      ),
    ).toEqual([
      expect.objectContaining({
        reason: "unknownService",
        detail: "the client it passes can be any of 2 clients",
      }),
    ]);
  });

  it("pairs an open client with every schema and warns when the project asked for every match", () => {
    const summaries = [
      schemaDocument(
        "schema/legacy.graphql",
        "type Listing { id: ID! } type Query { listing: Listing }",
      ),
      resolver("Query", "listing", "graphql", {
        document: "schema/legacy.graphql",
      }),
      schemaDocument(
        "schema/appsync.graphql",
        "type Listing { id: ID! venue: String } type Query { listing: Listing }",
      ),
      resolver("Query", "listing", "graphql", {
        document: "schema/appsync.graphql",
      }),
    ];
    const op = withGraphql(
      operation(
        "useListing",
        "Listing",
        "query",
        "query Listing { listing { id } }",
      ),
      {
        unresolvedClient: {
          reference: "nextGen ? appSyncClient : railsClient",
          reason: "the client it passes can be any of 2 clients",
          pairWithAll: true,
        },
      },
    );
    const result = pairGraphqlOperations([...summaries, op]);
    expect(result.unchecked).toEqual([]);
    expect(result.pairs.map((pair) => pair.provider)).toEqual([
      summaries[1],
      summaries[3],
    ]);
    expect(result.findings.map((finding) => finding.kind)).toEqual([
      "ambiguousProvider",
    ]);
    expect(result.findings[0]?.description).toContain(
      "(schema/appsync.graphql, schema/legacy.graphql)",
    );
  });

  it("stays quiet when the matching resolvers share one workspace", () => {
    const first = {
      ...resolver("Query", "pet", "apollo"),
      location: {
        file: "server/a.ts",
        range: { start: 1, end: 5 },
        exportName: null,
        workspace: "api",
      },
    };
    const second = {
      ...resolver("Query", "pet", "appsync"),
      location: {
        file: "server/b.ts",
        range: { start: 1, end: 5 },
        exportName: null,
        workspace: "api",
      },
    };
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }`,
    );
    const result = pairGraphqlOperations([first, second, op]);
    expect(result.pairs).toHaveLength(2);
    expect(result.findings).toEqual([]);
  });

  it("does not count a schema file with no workspace as a second service", () => {
    const served = {
      ...resolver("Query", "pet", "nestjs"),
      location: {
        file: "src/pet.resolver.ts",
        range: { start: 1, end: 5 },
        exportName: null,
        workspace: "api",
      },
    };
    // A generated copy of the schema checked into the client.
    const generated = {
      ...resolver("Query", "pet", "graphql"),
      location: {
        file: "src/generated/schema.graphql",
        range: { start: 1, end: 5 },
        exportName: null,
      },
    };
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }`,
    );
    const result = pairGraphqlOperations([served, generated, op]);
    expect(result.pairs).toHaveLength(2);
    expect(result.findings).toEqual([]);
  });

  it("handles anonymous queries — no operation name, still maps by root type", () => {
    const pingResolver = resolver("Query", "ping");
    const op = operation("usePing", undefined, "query", "query { ping }");
    const result = pairGraphqlOperations([pingResolver, op]);
    expect(result.pairs).toHaveLength(1);
  });

  it("handles shorthand `{ ... }` anonymous queries", () => {
    const pingResolver = resolver("Query", "ping");
    const op = operation("usePing", undefined, "query", "{ ping }");
    const result = pairGraphqlOperations([pingResolver, op]);
    expect(result.pairs).toHaveLength(1);
  });

  it("emits graphqlFieldNotImplemented when a selection has no provider in the run's service", () => {
    const petResolver = resolver("Query", "pet");
    const op = operation(
      "useDeletedAt",
      "GetDeletedAt",
      "query",
      "query GetDeletedAt { deletedAt }",
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].kind).toBe("boundaryFieldUnknown");
    expect(result.findings[0].description).toContain("Query.deletedAt");
  });

  it("says nothing about root fields when the run has no GraphQL server or schema", () => {
    const op = operation(
      "useProducts",
      "ProductList",
      "query",
      "query ProductList { products { id } }",
    );
    const result = pairGraphqlOperations([op]);
    expect(result).toEqual({
      pairs: [],
      findings: [],
      unchecked: [],
      uncheckedFields: [],
    });
  });

  it("still pairs the matched fields when one is unimplemented", () => {
    const petResolver = resolver("Query", "pet");
    const op = operation(
      "usePartial",
      "Partial",
      "query",
      `query Partial { pet(id: "1") { id } missingField }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].key).toBe("gql:Query.pet");
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].description).toContain("Query.missingField");
  });

  it("ignores operations whose document is missing or invalid", () => {
    const withoutDoc: BehavioralSummary = {
      ...operation("useBroken", "Broken", "query", ""),
      metadata: undefined,
    };
    const invalid = operation(
      "useInvalid",
      "Invalid",
      "query",
      "query Invalid { not valid graphql",
    );
    const result = pairGraphqlOperations([withoutDoc, invalid]);
    expect(result.pairs).toEqual([]);
    expect(result.findings).toEqual([]);
  });

  it("returns empty results when no graphql-operation summaries are present", () => {
    const result = pairGraphqlOperations([resolver("Query", "pet")]);
    expect(result.pairs).toEqual([]);
    expect(result.findings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Nested selection walking against the resolver's SDL
// ---------------------------------------------------------------------------

describe("pairGraphqlOperations — meta-fields and fragments", () => {
  it("does not report __typename at the root as unimplemented", () => {
    const petsResolver = resolver("Query", "pets");
    const op = operation(
      "usePets",
      "GetPets",
      "query",
      "query GetPets { __typename pets { id } }",
    );
    const result = pairGraphqlOperations([petsResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });

  it("accepts __typename on a nested selection the schema never declares", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { __typename id } }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.findings).toEqual([]);
  });

  it("follows a fragment spread and accepts its declared fields", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields } }
       fragment PetFields on Pet { id name __typename }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });

  it("takes a field an extend interface block adds", () => {
    const extended = `
      interface Node { id: ID! }
      extend interface Node { createdAt: String! }
      type Pet implements Node { id: ID!  createdAt: String!  name: String! }
      type Query { node(id: ID!): Node }
    `;
    const nodeResolver = resolver("Query", "node", "apollo", {
      schemaSdl: extended,
    });
    const op = operation(
      "useNode",
      "GetNode",
      "query",
      `query GetNode { node(id: "1") { id createdAt } }`,
    );

    const result = pairGraphqlOperations([nodeResolver, op]);

    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });

  it("still flags a field no interface or extension declares", () => {
    const extended = `
      interface Node { id: ID! }
      extend interface Node { createdAt: String! }
      type Query { node(id: ID!): Node }
    `;
    const nodeResolver = resolver("Query", "node", "apollo", {
      schemaSdl: extended,
    });
    const op = operation(
      "useNode",
      "GetNode",
      "query",
      `query GetNode { node(id: "1") { id deletedAt } }`,
    );

    const result = pairGraphqlOperations([nodeResolver, op]);

    expect(
      result.findings.filter((f) => f.description.includes("deletedAt")),
    ).toHaveLength(1);
  });

  it("flags an undeclared field inside a fragment spread against the fragment's type", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields } }
       fragment PetFields on Pet { id deletedAt }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].description).toContain("Pet.deletedAt");
    expect(result.findings[0].severity).toBe("error");
  });

  it("checks an inline fragment's fields against its type condition", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ... on Pet { species missing } } }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].description).toContain("Pet.missing");
  });

  it("pairs root fields a fragment on the root type contributes", () => {
    const petsResolver = resolver("Query", "pets");
    const op = operation(
      "usePets",
      "GetPets",
      "query",
      `query GetPets { ...RootStuff }
       fragment RootStuff on Query { pets { id } }`,
    );
    const result = pairGraphqlOperations([petsResolver, op]);
    expect(result.pairs).toHaveLength(1);
  });

  it("reports selections through an unresolved fragment as unchecked", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields } }`,
    );
    op.metadata = {
      graphql: {
        document: `query GetPet { pet(id: "1") { ...PetFields } }`,
        unresolvedFragments: ["PetFields"],
      },
    };
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    const unchecked = result.findings.filter(
      (finding) => finding.kind === "lowConfidence",
    );
    expect(unchecked).toHaveLength(1);
    expect(unchecked[0].severity).toBe("info");
    expect(unchecked[0].description).toContain('"...PetFields"');
    expect(unchecked[0].description).toContain("were not checked");
  });

  it("keeps the info finding for an ambiguous spread with no registry", () => {
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields ...OwnerFields } }`,
    );
    op.metadata = {
      graphql: {
        document: `query GetPet { pet(id: "1") { ...PetFields ...OwnerFields } }`,
        unresolvedFragments: ["OwnerFields", "PetFields"],
        ambiguousFragments: ["PetFields"],
        fragmentRegistry: "absent",
      },
    };
    const result = pairGraphqlOperations([op]);
    const thrown = result.findings.filter(
      (finding) => finding.kind === "graphqlUnknownFragment",
    );
    expect(thrown).toHaveLength(1);
    expect(thrown[0].description).toContain("Unknown fragment: OwnerFields");
    expect(thrown[0].description).not.toContain("PetFields");
    const unchecked = result.findings.filter(
      (finding) => finding.kind === "lowConfidence",
    );
    expect(unchecked).toHaveLength(1);
    expect(unchecked[0].description).toContain(
      '"...PetFields" is defined more than once in the project',
    );
  });

  it("says so when the project defines the spread more than one way", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields } }`,
    );
    op.metadata = {
      graphql: {
        document: `query GetPet { pet(id: "1") { ...PetFields } }`,
        unresolvedFragments: ["PetFields"],
        ambiguousFragments: ["PetFields"],
      },
    };
    const result = pairGraphqlOperations([petResolver, op]);
    const unchecked = result.findings.filter(
      (finding) => finding.kind === "lowConfidence",
    );
    expect(unchecked).toHaveLength(1);
    expect(unchecked[0].description).toContain(
      '"...PetFields" is defined more than once in the project, with different bodies',
    );
  });

  it("tells an ambiguous spread from an undefined one in the same finding", () => {
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields ...OwnerFields } }`,
    );
    op.metadata = {
      graphql: {
        document: `query GetPet { pet(id: "1") { ...PetFields ...OwnerFields } }`,
        unresolvedFragments: ["OwnerFields", "PetFields"],
        ambiguousFragments: ["PetFields"],
        fragmentRegistry: "unknown",
      },
    };
    const result = pairGraphqlOperations([op]);
    const unchecked = result.findings.filter(
      (finding) => finding.kind === "lowConfidence",
    );
    expect(unchecked).toHaveLength(1);
    expect(unchecked[0].description).toContain(
      '"...PetFields" is defined more than once in the project, with different bodies, and suss didn\'t find a definition of "...OwnerFields"',
    );
  });

  it("reports a dangling spread as an error when no fragment registry is configured", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields } }`,
    );
    op.metadata = {
      graphql: {
        document: `query GetPet { pet(id: "1") { ...PetFields } }`,
        unresolvedFragments: ["PetFields"],
        fragmentRegistry: "absent",
      },
    };
    const result = pairGraphqlOperations([petResolver, op]);
    const errors = result.findings.filter(
      (finding) => finding.kind === "graphqlUnknownFragment",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].severity).toBe("error");
    expect(errors[0].description).toContain(
      "throws `Unknown fragment: PetFields` when it runs",
    );
    expect(
      result.findings.filter((finding) => finding.kind === "lowConfidence"),
    ).toEqual([]);
  });

  it("keeps the info finding when a fragment registry is configured", () => {
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields } }`,
    );
    op.metadata = {
      graphql: {
        document: `query GetPet { pet(id: "1") { ...PetFields } }`,
        unresolvedFragments: ["PetFields"],
        fragmentRegistry: "configured",
      },
    };
    const result = pairGraphqlOperations([op]);
    expect(result.findings.map((finding) => finding.kind)).toContain(
      "lowConfidence",
    );
    expect(result.findings.map((finding) => finding.kind)).not.toContain(
      "graphqlUnknownFragment",
    );
  });

  it("keeps the info finding when the client construction could not be read", () => {
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields } }`,
    );
    op.metadata = {
      graphql: {
        document: `query GetPet { pet(id: "1") { ...PetFields } }`,
        unresolvedFragments: ["PetFields"],
        fragmentRegistry: "unknown",
      },
    };
    const result = pairGraphqlOperations([op]);
    expect(result.findings.map((finding) => finding.kind)).toContain(
      "lowConfidence",
    );
    expect(result.findings.map((finding) => finding.kind)).not.toContain(
      "graphqlUnknownFragment",
    );
  });

  it("stays quiet about fragments the document itself defines", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...PetFields } }
       fragment PetFields on Pet { id name }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(
      result.findings.filter((finding) => finding.kind === "lowConfidence"),
    ).toEqual([]);
  });

  it("survives a fragment cycle without recursing forever", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ...A } }
       fragment A on Pet { id ...B }
       fragment B on Pet { name ...A }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });
});

describe("pairGraphqlOperations — nested selections", () => {
  it("skips nested walks when no SDL is attached to the resolver", () => {
    const petResolver = resolver("Query", "pet"); // no schemaSdl
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id junkField } }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    // Pairs at the root level; nested selections untouched without
    // a schema. No graphqlSelectionFieldUnknown findings emitted.
    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });

  it("accepts nested selections that exist on the return type", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id name species } }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(
      result.findings.filter((f) => f.kind === "boundaryFieldUnknown"),
    ).toEqual([]);
  });

  it("flags a nested selection that the return type doesn't declare", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "useStale",
      "Stale",
      "query",
      `query Stale { pet(id: "1") { id deletedAt } }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    const unknowns = result.findings.filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(unknowns).toHaveLength(1);
    expect(unknowns[0].description).toContain("Pet.deletedAt");
    expect(unknowns[0].description).toContain("Stale");
  });

  it("walks nested selections recursively", () => {
    const sdl = `
      type Owner { id: ID!  name: String! }
      type Pet { id: ID!  owner: Owner! }
      type Query { pet(id: ID!): Pet }
    `;
    const petResolver = resolver("Query", "pet", "apollo", { schemaSdl: sdl });
    const op = operation(
      "useNested",
      "Nested",
      "query",
      `query Nested { pet(id: "1") { owner { name bogus } } }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    const unknowns = result.findings.filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(unknowns).toHaveLength(1);
    expect(unknowns[0].description).toContain("Owner.bogus");
  });

  it("doesn't descend into scalar / enum / union return types", () => {
    const sdl = `
      scalar DateTime
      type Query { timestamp: DateTime }
    `;
    const timeResolver = resolver("Query", "timestamp", "apollo", {
      schemaSdl: sdl,
    });
    const op = operation(
      "useTimestamp",
      "Now",
      "query",
      // Selecting fields on a scalar is illegal in real GraphQL;
      // graphql-js parser accepts this for our regex-light flow.
      // The walker must not emit findings for this shape. We
      // don't know the type layout beyond "not an object".
      "query Now { timestamp }",
    );
    const result = pairGraphqlOperations([timeResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });

  it("handles list return types (unwraps to the named type)", () => {
    const sdl = `
      type Pet { id: ID!  name: String! }
      type Query { pets: [Pet!]! }
    `;
    const petsResolver = resolver("Query", "pets", "apollo", {
      schemaSdl: sdl,
    });
    const op = operation(
      "usePets",
      "AllPets",
      "query",
      "query AllPets { pets { id name bogus } }",
    );
    const result = pairGraphqlOperations([petsResolver, op]);
    const unknowns = result.findings.filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(unknowns).toHaveLength(1);
    expect(unknowns[0].description).toContain("Pet.bogus");
  });

  it("reuses parsed SDL across multiple operations (correctness-check)", () => {
    // Not a perf assertion, just confirms a single cached SDL
    // produces consistent findings for many operations.
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const ops = [
      operation("a", "A", "query", `query A { pet(id: "1") { id } }`),
      operation("b", "B", "query", `query B { pet(id: "1") { bogus } }`),
      operation(
        "c",
        "C",
        "query",
        `query C { pet(id: "1") { name also_bogus } }`,
      ),
    ];
    const result = pairGraphqlOperations([petResolver, ...ops]);
    const unknowns = result.findings.filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(unknowns).toHaveLength(2);
  });

  it("tolerates malformed SDL (parse failure) — no crash, no findings", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: "type Pet { // bogus",
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id bogus } }`,
    );
    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(
      result.findings.filter((f) => f.kind === "boundaryFieldUnknown"),
    ).toEqual([]);
  });
});

describe("pairGraphqlOperations: the schema on the document summary", () => {
  const staleQuery = `query Stale { pet(id: "1") { id deletedAt } }`;

  it("reads the schema through the label the resolver shares with it", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      document: "schema.graphql",
    });
    const op = operation("useStale", "Stale", "query", staleQuery);
    const result = pairGraphqlOperations([
      schemaDocument("schema.graphql", petSchemaSdl),
      petResolver,
      op,
    ]);
    expect(
      result.findings
        .filter((f) => f.kind === "boundaryFieldUnknown")
        .map((f) => f.provider.summary),
    ).toEqual(["Pet.deletedAt (undeclared)"]);
  });

  it("checks nothing when two documents claim one label", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      document: "schema.graphql",
    });
    const op = operation("useStale", "Stale", "query", staleQuery);
    const result = pairGraphqlOperations([
      schemaDocument("schema.graphql", petSchemaSdl),
      schemaDocument("schema.graphql", "type Query { pet(id: ID!): Pet }"),
      petResolver,
      op,
    ]);
    expect(result.pairs).toHaveLength(1);
    expect(
      result.findings.filter((f) => f.kind === "boundaryFieldUnknown"),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Integration with checkAll
// ---------------------------------------------------------------------------

describe("a root field with no resolver in the run", () => {
  const hours = operation(
    "useDeskHours",
    "DeskHours",
    "query",
    "query DeskHours { deskHours }",
  );
  /** What the TypeScript adapter emits for resolvers it couldn't read: a resolver with no field. */
  const unreadResolvers = (
    typeName: string | null,
    more: { document?: string; workspace?: string } = {},
  ): BehavioralSummary => {
    const made = resolver("Query", "", "apollo", more);
    return {
      ...made,
      location: {
        ...made.location,
        file: "server/desk.ts",
        range: { start: 12, end: 12 },
        ...(more.workspace === undefined ? {} : { workspace: more.workspace }),
      },
      identity: {
        ...made.identity,
        boundaryBinding: graphqlResolverBinding({
          transport: "http",
          recognition: "apollo",
          typeName,
          fieldName: "",
        }),
      },
    };
  };
  const unchecked = (...providers: BehavioralSummary[]) => {
    const result = checkAll([resolver("Query", "pet"), ...providers, hours]);
    return {
      findings: result.findings.map((f) => f.kind),
      fields: result.unchecked.graphqlFields,
    };
  };

  it("is unchecked when the schema declares it", () => {
    expect(
      unchecked(
        schemaDocument("server.ts", "type Query { deskHours: String }"),
      ),
    ).toEqual({
      findings: [],
      fields: [
        {
          consumer: "client/useDeskHours.ts::useDeskHours",
          name: "useDeskHours.DeskHours",
          field: "Query.deskHours",
          reason:
            "the schema in server.ts declares it, but suss didn't find its resolver",
        },
      ],
    });
  });

  it("is unchecked when the schema is written beside another resolver", () => {
    const beside = resolver("Query", "desks", "apollo", {
      schemaSdl: "type Query { desks: [String] deskHours: String }",
    });
    expect(unchecked(beside).findings).toEqual([]);
  });

  it("is reported when the schema in the run doesn't declare it", () => {
    expect(
      unchecked(schemaDocument("server.ts", "type Query { pet: String }")),
    ).toEqual({ findings: ["boundaryFieldUnknown"], fields: [] });
  });

  it("is unchecked when resolvers of its type went unread", () => {
    expect(unchecked(unreadResolvers("Query"))).toEqual({
      findings: [],
      fields: [
        expect.objectContaining({
          field: "Query.deskHours",
          reason:
            "suss couldn't read all the Query resolvers at server/desk.ts:12, and this may be one of them",
        }),
      ],
    });
  });

  it("is unchecked when resolvers of an unknown type went unread", () => {
    expect(unchecked(unreadResolvers(null)).fields).toEqual([
      expect.objectContaining({
        reason:
          "suss couldn't read all the resolvers at server/desk.ts:12, and this may be one of them",
      }),
    ]);
  });

  it("is reported when only another type's resolvers went unread", () => {
    expect(unchecked(unreadResolvers("Mutation")).findings).toEqual([
      "boundaryFieldUnknown",
    ]);
  });

  it("is reported when the server with the unread resolvers has a schema without it", () => {
    expect(
      unchecked(
        schemaDocument("server.ts", "type Query { pet: String }"),
        unreadResolvers("Query", { document: "server.ts" }),
      ).findings,
    ).toEqual(["boundaryFieldUnknown"]);
  });

  const bound = withGraphql(hours, {
    client: { uri: null, uriRef: "MUSEUM_URL", workspace: "museum" },
  });

  it("is reported when the unread resolvers are in another service than the client's", () => {
    const museum = resolver("Query", "pet");
    const result = checkAll([
      { ...museum, location: { ...museum.location, workspace: "museum" } },
      unreadResolvers("Query", { workspace: "archive" }),
      bound,
    ]);
    expect(result.findings.map((f) => f.kind)).toEqual([
      "boundaryFieldUnknown",
    ]);
  });

  it("is unchecked when all the run has of the client's service is unread resolvers", () => {
    const result = checkAll([
      unreadResolvers("Query", { workspace: "museum" }),
      bound,
    ]);
    expect(result.findings).toEqual([]);
    expect(result.unchecked.graphqlFields).toHaveLength(1);
  });

  it("doesn't keep the other fields of the operation from pairing", () => {
    const both = operation(
      "useDesk",
      "Desk",
      "query",
      `query Desk { pet(id: "1") { id } deskHours }`,
    );
    const result = checkAll([
      resolver("Query", "pet"),
      unreadResolvers("Query"),
      both,
    ]);
    expect(result.pairs.map((pair) => pair.key)).toEqual(["gql:Query.pet"]);
    expect(result.findings).toEqual([]);
    expect(result.unchecked.graphqlFields).toHaveLength(1);
  });
});

describe("checkAll — graphql pairing integration", () => {
  it("surfaces graphql pairs in `pairs` alongside REST pairs", () => {
    const petResolver = resolver("Query", "pet");
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }`,
    );
    const result = checkAll([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].key).toBe("gql:Query.pet");
    expect(result.pairs[0].provider).toBe("server/Query.ts::Query.pet");
    expect(result.pairs[0].consumer).toBe("client/usePet.ts::usePet");
  });

  it("does not list graphql-matched summaries as unmatched", () => {
    const petResolver = resolver("Query", "pet");
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }`,
    );
    const result = checkAll([petResolver, op]);
    expect(result.unmatched.providers).toEqual([]);
    expect(result.unmatched.consumers).toEqual([]);
    expect(result.unmatched.unpairable).toEqual([]);
  });

  it("includes graphqlFieldNotImplemented findings in the top-level findings list", () => {
    const petResolver = resolver("Query", "pet");
    const op = operation("useGone", "Gone", "query", "query Gone { gone }");
    const result = checkAll([petResolver, op]);
    const kinds = result.findings.map((f) => f.kind);
    expect(kinds).toContain("boundaryFieldUnknown");
  });

  it("emits no boundaryFieldUnknown when checkAll has no GraphQL server or schema", () => {
    const op = operation("useGone", "Gone", "query", "query Gone { gone }");
    const result = checkAll([op]);
    expect(result.findings).toEqual([]);
  });

  it("does not run the REST per-pair checks against graphql pairs", () => {
    const petResolver = resolver("Query", "pet");
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }`,
    );
    // The REST checks emit findings for provider/consumer status
    // mismatches. On a graphql pair (no status codes, no response
    // outputs, no declaredContract), those checks should produce
    // nothing.
    const result = checkAll([petResolver, op]);
    expect(result.findings).toEqual([]);
  });
});

describe("what GraphQL pairing takes for granted", () => {
  it("stops at a union field and reports nothing about the selection under it", () => {
    const sdl = `
      type Pet { id: ID!  name: String! }
      type Failure { message: String! }
      union PetResult = Pet | Failure
      type Query { pet(id: ID!): PetResult }
    `;
    const petResolver = resolver("Query", "pet", "apollo", { schemaSdl: sdl });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { nickname } }`,
    );

    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });

  it("stops at a fragment condition the schema never declares", () => {
    const sdl = `
      type Pet { id: ID!  name: String! }
      type Query { pet(id: ID!): Pet }
    `;
    const petResolver = resolver("Query", "pet", "apollo", { schemaSdl: sdl });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { ... on Doge { nickname } } }`,
    );

    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });

  it("reads only the first operation a document defines", () => {
    const petResolver = resolver("Query", "pet", "apollo", {
      schemaSdl: petSchemaSdl,
    });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { id } }
       query GetStale { pet(id: "1") { nickname } }`,
    );

    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.findings).toEqual([]);
  });

  it("takes a schema's root types to be named Query, Mutation and Subscription", () => {
    const sdl = `
      schema { query: RootQuery }
      type Pet { id: ID! }
      type RootQuery { pet(id: ID!): Pet }
    `;
    const petResolver = resolver("Query", "pet", "apollo", { schemaSdl: sdl });
    const op = operation(
      "usePet",
      "GetPet",
      "query",
      `query GetPet { pet(id: "1") { nickname } }`,
    );

    const result = pairGraphqlOperations([petResolver, op]);
    expect(result.pairs).toHaveLength(1);
    expect(result.findings).toEqual([]);
  });
});
