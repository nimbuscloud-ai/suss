import { describe, expect, it } from "vitest";

import {
  declaredEnvVars,
  readCodeScopeMetadata,
  readGraphqlMetadata,
  readHttpMetadata,
  readLibraryEnvReads,
  readMessageBusMetadata,
  readMetricContractMetadata,
  readMetricReadingMetadata,
  readModuleImports,
  readMountMetadata,
  readProcessMetadata,
  readReactMetadata,
  readRequestSpellingMetadata,
  readRoutingMetadata,
  readRuntimeContractMetadata,
  readServedBesideMetadata,
  readSourceDocumentMetadata,
  readStorageContractMetadata,
  readStorybookMetadata,
  readTestMetadata,
  readUnsettledKeys,
  readWrapperMetadata,
  withAppliedWrappers,
  withCodeScopeWorkspace,
  withGraphqlMetadata,
  withHttpMetadata,
  withMessageBusMetadata,
  withMountMetadata,
  withRequestSpellingMetadata,
  withRoutingMetadata,
  withRpcMetadata,
  withRuntimeContractMetadata,
  withServedBesideMetadata,
  withSourceDocumentMetadata,
  withTestMetadata,
  withWrapperMetadata,
} from "./index.js";

import type { BehavioralSummary, Transition } from "./index.js";

function summaryWith(
  metadata: Record<string, unknown> | undefined,
): BehavioralSummary {
  return {
    kind: "consumer",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: "OrderConsumer",
      exportPath: null,
      boundaryBinding: null,
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function transitionWith(
  metadata: Record<string, unknown> | undefined,
): Transition {
  return {
    id: "t-2xx",
    conditions: [],
    output: { type: "response", statusCode: null, body: null, headers: {} },
    effects: [],
    location: { start: 0, end: 0 },
    isDefault: false,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

describe("the project a code scope is measured from", () => {
  it("is recorded on a scope that gives a path or an entry", () => {
    const summary = withCodeScopeWorkspace(
      summaryWith({ codeScope: { kind: "codeUri", path: "src" } }),
      "@acme/api",
    );
    expect(readCodeScopeMetadata(summary)).toEqual({
      kind: "codeUri",
      path: "src",
      workspace: "@acme/api",
    });
  });

  it("leaves a summary alone when there is no project, scope, or path to measure", () => {
    const scoped = summaryWith({ codeScope: { kind: "codeUri", path: "src" } });
    const unknown = summaryWith({ codeScope: { kind: "unknown" } });
    const none = summaryWith(undefined);

    expect(withCodeScopeWorkspace(scoped, null)).toBe(scoped);
    expect(withCodeScopeWorkspace(unknown, "@acme/api")).toBe(unknown);
    expect(withCodeScopeWorkspace(none, "@acme/api")).toBe(none);
  });
});

describe("the test metadata namespace", () => {
  it("reads what a test pack recorded, and keeps the fields that parse", () => {
    const summary = summaryWith({
      test: {
        skipped: true,
        mocks: [{ module: "src/orders.ts", written: 'vi.mock("./orders")' }],
        unresolvedTitle: 7,
      },
    });
    expect(readTestMetadata(summary)).toEqual({
      skipped: true,
      mocks: [{ module: "src/orders.ts", written: 'vi.mock("./orders")' }],
    });
    expect(readTestMetadata(summaryWith(undefined))).toBeUndefined();
  });

  it("writes the namespace beside what the bag already has, and refuses a field the schema does not declare", () => {
    const metadata = withTestMetadata(
      { http: { declaredContract: null } },
      { skipped: true },
    );
    expect(metadata).toEqual({
      http: { declaredContract: null },
      test: { skipped: true },
    });
    expect(
      readTestMetadata(summaryWith(withTestMetadata(undefined, {}))),
    ).toEqual({});
    expect(() =>
      withTestMetadata(undefined, { skipped: true, flaky: true } as never),
    ).toThrow();
  });
});

describe("the mount metadata namespace", () => {
  it("round-trips the sibling count and the prefix", () => {
    const summary = summaryWith(
      withMountMetadata(undefined, { siblings: 2, prefix: "/v1" }),
    );
    expect(readMountMetadata(summary)).toEqual({
      siblings: 2,
      prefix: "/v1",
    });
  });

  it("throws on a field the schema does not declare", () => {
    expect(() =>
      withMountMetadata(undefined, {
        siblings: 2,
        prefix: "/v1",
        extra: true,
      } as never),
    ).toThrow();
  });
});

describe("the requestSpelling metadata namespace", () => {
  it("round-trips where a handler reads each part of the request", () => {
    const summary = summaryWith(
      withRequestSpellingMetadata(undefined, {
        headers: { path: ["request", "headers"], saysWhichField: true },
        body: { path: ["event", "body"], saysWhichField: false },
      }),
    );
    expect(readRequestSpellingMetadata(summary)).toEqual({
      headers: { path: ["request", "headers"], saysWhichField: true },
      body: { path: ["event", "body"], saysWhichField: false },
    });
  });

  it("gives nothing for a summary whose pack never said", () => {
    expect(readRequestSpellingMetadata(summaryWith(undefined))).toBeUndefined();
  });

  it("throws on a section the schema does not declare", () => {
    expect(() =>
      withRequestSpellingMetadata(undefined, {
        cookies: { path: ["request", "cookies"], saysWhichField: true },
      } as never),
    ).toThrow();
  });
});

describe("the wrappers metadata namespace", () => {
  it("round-trips a reference to each wrapper around the unit", () => {
    const summary = summaryWith(
      withWrapperMetadata(undefined, {
        applied: [
          { file: "src/requireCaller.ts", name: "requireCaller", scope: "/v1" },
          { file: "src/app.ts", name: "onError", onThrow: true },
        ],
      }),
    );

    expect(readWrapperMetadata(summary)?.applied).toEqual([
      { file: "src/requireCaller.ts", name: "requireCaller", scope: "/v1" },
      { file: "src/app.ts", name: "onError", onThrow: true },
    ]);
  });

  it("throws on a field the schema does not declare", () => {
    expect(() =>
      withWrapperMetadata(undefined, {
        applied: [],
        extra: true,
      } as never),
    ).toThrow();
  });

  it("round-trips the wrapper a transition came from", () => {
    const transition = transitionWith(
      withWrapperMetadata(undefined, {
        from: { file: "src/requireCaller.ts", name: "requireCaller" },
      }),
    );

    expect(readWrapperMetadata(transition)?.from).toEqual({
      file: "src/requireCaller.ts",
      name: "requireCaller",
    });
  });

  it("gives back nothing when the summary has no wrappers", () => {
    expect(readWrapperMetadata(summaryWith(undefined))).toBeUndefined();
  });

  it("keeps what becomes of a unit's rejections when its list of wrappers is replaced", () => {
    const rejections = {
      reachHandlers: "maybe" as const,
      reason: "a wrapper may catch it",
    };
    const metadata = withWrapperMetadata(
      { moduleImports: ["src/app.ts"] },
      {
        applied: [
          { file: "/repo/src/requireCaller.ts", name: "requireCaller" },
        ],
        rejections,
      },
    );

    const replaced = withAppliedWrappers(metadata, [
      { file: "src/requireCaller.ts", name: "requireCaller" },
    ]);

    expect(replaced.moduleImports).toEqual(["src/app.ts"]);
    expect(readWrapperMetadata(summaryWith(replaced))).toEqual({
      applied: [{ file: "src/requireCaller.ts", name: "requireCaller" }],
      rejections,
    });
  });
});

describe("the messageBus metadata namespace", () => {
  it("round-trips what a writer sets", () => {
    const metadata = withMessageBusMetadata(
      { codeScope: { kind: "codeUri", path: "src/consumer/" } },
      { queue: "OrdersQueue", patternResolution: "exact" },
    );
    const read = readMessageBusMetadata(summaryWith(metadata));
    expect(read?.queue).toBe("OrdersQueue");
    expect(read?.patternResolution).toBe("exact");
    // Neighboring namespaces survive the merge.
    expect(metadata.codeScope).toEqual({
      kind: "codeUri",
      path: "src/consumer/",
    });
  });

  it("answers undefined when the namespace is absent or not an object", () => {
    expect(readMessageBusMetadata(summaryWith(undefined))).toBeUndefined();
    expect(
      readMessageBusMetadata(summaryWith({ messageBus: 42 })),
    ).toBeUndefined();
  });

  it("drops a field that does not parse and keeps its siblings", () => {
    const read = readMessageBusMetadata(
      summaryWith({
        messageBus: { queue: "OrdersQueue", patternResolution: "unresolved" },
      }),
    );
    expect(read?.queue).toBe("OrdersQueue");
    expect(read?.patternResolution).toBeUndefined();
  });

  it("refuses a value the schema does not name at write time", () => {
    expect(() =>
      withMessageBusMetadata(undefined, {
        // @ts-expect-error a renamed field fails to compile; the parse
        // catches a caller that casts around the type.
        queueLogicalId: "OrdersQueue",
      }),
    ).toThrow();
  });
});

describe("the runtimeContract metadata namespace", () => {
  it("round-trips what a writer sets", () => {
    const metadata = withRuntimeContractMetadata(
      { codeScope: { kind: "codeUri", path: "src/consumer/" } },
      {
        envVars: ["ORDERS_QUEUE_URL"],
        envVarSources: { ORDERS_QUEUE_URL: "template" },
      },
    );
    const read = readRuntimeContractMetadata(summaryWith(metadata));
    expect(read?.envVars).toEqual(["ORDERS_QUEUE_URL"]);
    expect(read?.envVarSources).toEqual({ ORDERS_QUEUE_URL: "template" });
    // Neighboring namespaces survive the merge.
    expect(metadata.codeScope).toEqual({
      kind: "codeUri",
      path: "src/consumer/",
    });
  });

  it("answers undefined when the namespace is absent or not an object", () => {
    expect(readRuntimeContractMetadata(summaryWith(undefined))).toBeUndefined();
    expect(
      readRuntimeContractMetadata(summaryWith({ runtimeContract: 42 })),
    ).toBeUndefined();
  });

  it("drops a field that does not parse and keeps its siblings", () => {
    const read = readRuntimeContractMetadata(
      summaryWith({
        runtimeContract: {
          envVars: ["ORDERS_QUEUE_URL"],
          envVarTargets: {
            ORDERS_QUEUE_URL: { kind: "getAtt", logicalId: "OrdersQueue" },
          },
        },
      }),
    );
    expect(read?.envVars).toEqual(["ORDERS_QUEUE_URL"]);
    expect(read?.envVarTargets).toBeUndefined();
  });

  it("drops envVarSources when a value falls outside the enum, and envVars survives", () => {
    const read = readRuntimeContractMetadata(
      summaryWith({
        runtimeContract: {
          envVars: ["ORDERS_QUEUE_URL"],
          envVarSources: { ORDERS_QUEUE_URL: "carrier-pigeon" },
        },
      }),
    );
    expect(read?.envVars).toEqual(["ORDERS_QUEUE_URL"]);
    expect(read?.envVarSources).toBeUndefined();
  });

  it("refuses a value the schema does not name at write time", () => {
    expect(() =>
      withRuntimeContractMetadata(undefined, {
        // @ts-expect-error a renamed field fails to compile; the parse
        // catches a caller that casts around the type.
        envVariables: ["ORDERS_QUEUE_URL"],
      }),
    ).toThrow();
  });
});

describe("declaredEnvVars", () => {
  it("lists what the template sets, with the resource a value comes from, and leaves out the platform's", () => {
    const declared = declaredEnvVars(
      summaryWith(
        withRuntimeContractMetadata(undefined, {
          envVars: ["ORDERS_QUEUE_URL", "LOG_LEVEL", "AWS_REGION"],
          envVarSources: {
            ORDERS_QUEUE_URL: "template",
            LOG_LEVEL: "globals",
            AWS_REGION: "platform",
          },
          envVarTargets: {
            ORDERS_QUEUE_URL: { kind: "ref", logicalId: "OrdersQueue" },
          },
        }),
      ),
    );

    expect([...declared]).toEqual([
      ["ORDERS_QUEUE_URL", "OrdersQueue"],
      ["LOG_LEVEL", undefined],
    ]);
  });

  it("lists nothing for a summary with no runtime contract", () => {
    expect(declaredEnvVars(summaryWith(undefined)).size).toBe(0);
  });
});

describe("the routing metadata namespace", () => {
  it("round-trips what a writer sets", () => {
    const metadata = withRoutingMetadata(undefined, {
      edge: "routesTo",
      router: "ShopHttpsListener",
      target: "OrdersTargetGroup",
      matchId: "OrdersListenerRule",
      priority: 10,
      conditions: [
        { field: "path-pattern", values: ["/api/orders/*"], evaluated: true },
      ],
    });
    const read = readRoutingMetadata(summaryWith(metadata));
    expect(read?.edge).toBe("routesTo");
    expect(read?.target).toBe("OrdersTargetGroup");
    expect(read?.priority).toBe(10);
    expect(read?.conditions).toEqual([
      { field: "path-pattern", values: ["/api/orders/*"], evaluated: true },
    ]);
  });

  it("answers undefined when the namespace is absent or not an object", () => {
    expect(readRoutingMetadata(summaryWith(undefined))).toBeUndefined();
    expect(readRoutingMetadata(summaryWith({ routing: 42 }))).toBeUndefined();
  });

  it("drops a field that does not parse and keeps its siblings", () => {
    const read = readRoutingMetadata(
      summaryWith({
        routing: {
          edge: "fronts",
          target: "OrdersTargetGroup",
          resource: 42,
        },
      }),
    );
    expect(read?.edge).toBe("fronts");
    expect(read?.target).toBe("OrdersTargetGroup");
    expect(read?.resource).toBeUndefined();
  });

  it("refuses a value the schema does not name at write time", () => {
    expect(() =>
      withRoutingMetadata(undefined, {
        edge: "fronts",
        target: "OrdersTargetGroup",
        // @ts-expect-error a renamed field fails to compile; the parse
        // catches a caller that casts around the type.
        backedBy: "OrdersTaskDefinition/orders-app",
      }),
    ).toThrow();
  });
});

describe("the graphql metadata namespace", () => {
  it("round-trips what a writer sets", () => {
    const metadata = withGraphqlMetadata(
      { codeScope: { kind: "codeUri", path: "src/resolvers/" } },
      {
        rootType: "Query",
        fieldName: "user",
        document: "query GetUser { user { id } }",
      },
    );
    const read = readGraphqlMetadata(summaryWith(metadata));
    expect(read?.rootType).toBe("Query");
    expect(read?.fieldName).toBe("user");
    expect(read?.document).toBe("query GetUser { user { id } }");
    // Neighboring namespaces survive the merge.
    expect(metadata.codeScope).toEqual({
      kind: "codeUri",
      path: "src/resolvers/",
    });
  });

  it("answers undefined when the namespace is absent or not an object", () => {
    expect(readGraphqlMetadata(summaryWith(undefined))).toBeUndefined();
    expect(readGraphqlMetadata(summaryWith({ graphql: 42 }))).toBeUndefined();
  });

  it("drops a field that does not parse and keeps its siblings", () => {
    const read = readGraphqlMetadata(
      summaryWith({
        graphql: {
          document: "query GetUser { user { id } }",
          rootType: "Query",
          declaredContract: {
            // `returnType` is missing, so the whole nested field fails
            // to parse and drops, while `document` and `rootType` stay.
            args: [],
            provenance: "derived",
          },
        },
      }),
    );
    expect(read?.document).toBe("query GetUser { user { id } }");
    expect(read?.rootType).toBe("Query");
    expect(read?.declaredContract).toBeUndefined();
  });

  it("refuses a value the schema does not name at write time", () => {
    expect(() =>
      withGraphqlMetadata(undefined, {
        // @ts-expect-error a renamed field fails to compile; the parse
        // catches a caller that casts around the type.
        fieldname: "user",
      }),
    ).toThrow();
  });
});

describe("the sourceDocument metadata namespace", () => {
  it("round-trips the label a reader sets", () => {
    const metadata = withSourceDocumentMetadata(
      { graphql: { rootType: "Query" } },
      { label: "services/api/schema.graphql" },
    );
    expect(readSourceDocumentMetadata(summaryWith(metadata))?.label).toBe(
      "services/api/schema.graphql",
    );
    expect(metadata.graphql).toEqual({ rootType: "Query" });
  });

  it("reads nothing when the namespace is absent or has no label", () => {
    expect(readSourceDocumentMetadata(summaryWith(undefined))).toBeUndefined();
    expect(
      readSourceDocumentMetadata(summaryWith({ sourceDocument: {} })),
    ).toBeUndefined();
    expect(
      readSourceDocumentMetadata(summaryWith({ sourceDocument: 42 })),
    ).toBeUndefined();
  });
});

describe("the http metadata namespace", () => {
  it("round-trips what a writer sets on a summary", () => {
    const metadata = withHttpMetadata(
      { codeScope: { kind: "codeUri", path: "src/handlers/" } },
      {
        declaredContract: {
          framework: "openapi",
          provenance: "derived",
          responses: [{ statusCode: 200 }, { statusCode: 404 }],
        },
        bodyAccessors: ["data"],
      },
    );
    const read = readHttpMetadata(summaryWith(metadata));
    expect(read?.declaredContract?.responses).toEqual([
      { statusCode: 200 },
      { statusCode: 404 },
    ]);
    expect(read?.bodyAccessors).toEqual(["data"]);
    // Neighboring namespaces survive the merge.
    expect(metadata.codeScope).toEqual({
      kind: "codeUri",
      path: "src/handlers/",
    });
  });

  it("round-trips what a writer sets on a transition, not just a summary", () => {
    // statusRange describes one response, so a range-coded OpenAPI
    // operation writes it on the transition itself rather than the
    // summary. One reader handles both.
    const metadata = withHttpMetadata(undefined, {
      statusRange: { min: 200, max: 299, spec: "2XX" },
    });
    const read = readHttpMetadata(transitionWith(metadata));
    expect(read?.statusRange).toEqual({ min: 200, max: 299, spec: "2XX" });
  });

  it("defaults declaredContract.provenance to independent when a writer omits it", () => {
    const read = readHttpMetadata(
      summaryWith({
        http: {
          declaredContract: {
            framework: "apigateway",
            responses: [{ statusCode: 200 }],
          },
        },
      }),
    );
    expect(read?.declaredContract?.provenance).toBe("independent");
  });

  it("still answers responses when a writer omits framework", () => {
    // A writer that leaves framework unset shouldn't lose the whole
    // contract to the field-level drop; framework is informational,
    // not required to trust the responses it lists.
    const read = readHttpMetadata(
      summaryWith({
        http: {
          declaredContract: { responses: [{ statusCode: 200 }] },
        },
      }),
    );
    expect(read?.declaredContract?.responses).toEqual([{ statusCode: 200 }]);
    expect(read?.declaredContract?.framework).toBeUndefined();
  });

  it("answers undefined when the namespace is absent or not an object", () => {
    expect(readHttpMetadata(summaryWith(undefined))).toBeUndefined();
    expect(readHttpMetadata(summaryWith({ http: 42 }))).toBeUndefined();
  });

  it("drops a field that does not parse and keeps its siblings", () => {
    const read = readHttpMetadata(
      summaryWith({
        http: {
          bodyAccessors: ["data"],
          declaredContract: { framework: "cfn", responses: "not-an-array" },
        },
      }),
    );
    expect(read?.bodyAccessors).toEqual(["data"]);
    expect(read?.declaredContract).toBeUndefined();
  });

  it("refuses a value the schema does not name at write time", () => {
    expect(() =>
      withHttpMetadata(undefined, {
        // @ts-expect-error a renamed field fails to compile; the parse
        // catches a caller that casts around the type.
        declaredResponses: [{ statusCode: 200 }],
      }),
    ).toThrow();
  });
});

describe("the rpc metadata namespace", () => {
  it("takes what a .proto reader writes on a method and on its file", () => {
    const metadata = withRpcMetadata(
      { sourceDocument: { label: "protos/cart.proto" } },
      {
        streaming: "unary",
        declaredContract: {
          provenance: "derived",
          request: "shop.v1.AddItemRequest",
          reply: "shop.v1.Cart",
          statuses: "unstated",
        },
        messages: {
          "shop.v1.Cart": {
            fields: {
              unit_price: {
                number: 3,
                kind: "message",
                type: "shop.v1.Money",
                repeated: false,
                presence: "explicit",
              },
              line_items: {
                number: 4,
                kind: "message",
                type: "shop.v1.LineItem",
                repeated: true,
                presence: "implicit",
                oneof: "contents",
              },
            },
          },
        },
      },
    );
    expect(metadata.sourceDocument).toEqual({ label: "protos/cart.proto" });
    expect(metadata.rpc).toMatchObject({
      streaming: "unary",
      declaredContract: { reply: "shop.v1.Cart", statuses: "unstated" },
    });
  });

  it("takes what a client and a handler say about their library and registration", () => {
    const metadata = withRpcMetadata(undefined, {
      fieldSpelling: ["declared"],
      readFrom: { file: "src/cart.js", line: 4, stated: "keepCase: true" },
      loadedFrom: "protos/cart.proto",
      registration: {
        site: { file: "src/server.js", line: 12 },
        service: "shop.v1.CartService",
        readInFull: false,
      },
      replyHandedOn: ["resolve"],
    });
    expect(metadata.rpc).toMatchObject({
      fieldSpelling: ["declared"],
      registration: { service: "shop.v1.CartService", readInFull: false },
    });
  });

  it("throws on a field the namespace does not declare, or a spelling no library uses", () => {
    expect(() =>
      withRpcMetadata(undefined, {
        streaming: "unary",
        package: "shop.v1",
      } as never),
    ).toThrow();
    expect(() =>
      withRpcMetadata(undefined, { fieldSpelling: ["snake"] } as never),
    ).toThrow();
  });
});

describe("readModuleImports", () => {
  it("returns the recorded file list and refuses other shapes", () => {
    expect(
      readModuleImports(summaryWith({ moduleImports: ["src/helper.ts"] })),
    ).toEqual(["src/helper.ts"]);
    expect(readModuleImports(summaryWith(undefined))).toBeUndefined();
    expect(
      readModuleImports(summaryWith({ moduleImports: "src/helper.ts" })),
    ).toBeUndefined();
  });
});

describe("readUnsettledKeys", () => {
  it("returns the keys and refuses a list with an entry that doesn't say what didn't settle", () => {
    const generated = {
      definition: "Parcel@1:response",
      key: "tracking_code",
      about: "name",
      reason: "the model's alias generator is a function suss doesn't run",
    };
    expect(
      readUnsettledKeys(summaryWith({ unsettledKeys: [generated] })),
    ).toEqual([generated]);
    expect(readUnsettledKeys(summaryWith(undefined))).toEqual([]);
    expect(
      readUnsettledKeys(
        summaryWith({ unsettledKeys: [{ key: "code", reason: "unread" }] }),
      ),
    ).toEqual([]);
  });
});

describe("readLibraryEnvReads", () => {
  it("returns the declaration and refuses other shapes", () => {
    expect(
      readLibraryEnvReads(
        summaryWith({
          libraryEnvReads: {
            module: "@aws-lambda-powertools/",
            prefixes: ["POWERTOOLS_"],
          },
        }),
      ),
    ).toEqual({ module: "@aws-lambda-powertools/", prefixes: ["POWERTOOLS_"] });
    expect(
      readLibraryEnvReads(summaryWith({ libraryEnvReads: "POWERTOOLS_" })),
    ).toBeUndefined();
  });
});

describe("typed metadata namespaces", () => {
  const carrier = (metadata: Record<string, unknown>): BehavioralSummary =>
    ({
      kind: "library",
      location: { file: "a.ts", range: { start: 1, end: 2 }, exportName: null },
      identity: { name: "x", exportPath: null, boundaryBinding: null },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "declared", level: "high" },
      metadata,
    }) as BehavioralSummary;

  it("reads a storage contract and refuses a misspelled key", () => {
    expect(
      readStorageContractMetadata(
        carrier({ storageContract: { fields: [{ name: "id" }] } }),
      ),
    ).toEqual({ fields: [{ name: "id" }] });
    // A writer that renames the namespace stops being read, rather
    // than handing back a cast that quietly says nothing.
    expect(
      readStorageContractMetadata(
        carrier({ storage_contract: { fields: [{ name: "id" }] } }),
      ),
    ).toBeUndefined();
  });

  it("reads what a metric measures and what a reading needs", () => {
    expect(
      readMetricContractMetadata(
        carrier({
          metricContract: { values: "histogram", accumulates: "gauge" },
        }),
      ),
    ).toEqual({ values: "histogram", accumulates: "gauge" });
    expect(
      readMetricReadingMetadata(
        carrier({
          metricReading: {
            comparesTo: "number",
            reduction: { setting: "reducer", leaves: { MEDIAN: "number" } },
          },
        }),
      ),
    ).toEqual({
      comparesTo: "number",
      reduction: { setting: "reducer", leaves: { MEDIAN: "number" } },
    });
  });

  it("drops a metric field written as a word neither side has", () => {
    expect(
      readMetricContractMetadata(
        carrier({ metricContract: { values: "DISTRIBUTION" } }),
      ),
    ).toEqual({});
    expect(readMetricReadingMetadata(carrier({}))).toBeUndefined();
  });

  it("reads a code scope and a react sub-unit", () => {
    expect(
      readCodeScopeMetadata(
        carrier({ codeScope: { kind: "codeUri", path: "src" } }),
      ),
    ).toEqual({ kind: "codeUri", path: "src" });
    expect(
      readReactMetadata(carrier({ react: { kind: "effect", deps: ["id"] } })),
    ).toEqual({ kind: "effect", deps: ["id"] });
  });

  it("reads a story off the component namespace", () => {
    expect(
      readStorybookMetadata(
        carrier({
          component: { storybook: { story: "Primary", component: "Button" } },
        }),
      ),
    ).toEqual({ story: "Primary", component: "Button" });
    expect(readStorybookMetadata(carrier({ component: {} }))).toBeUndefined();
    expect(readStorybookMetadata(carrier({}))).toBeUndefined();
  });

  it("reads whether a unit's return becomes the exit code", () => {
    expect(
      readProcessMetadata(carrier({ process: { exitCodeFrom: "return" } })),
    ).toEqual({ exitCodeFrom: "return" });
    expect(readProcessMetadata(carrier({}))).toBeUndefined();
  });
});

describe("what a pack read beside its routes", () => {
  const statement = {
    pack: "shop-framework",
    entries: [
      { by: "rewrite" as const, path: "/old/{path*}", file: "a.ts", line: 2 },
      { by: "unread" as const, file: "b.ts", line: 1, written: "basePath" },
    ],
  };

  it("reads back what was written", () => {
    expect(
      readServedBesideMetadata(
        summaryWith(withServedBesideMetadata(undefined, statement)),
      ),
    ).toEqual(statement);
  });

  it("validates one statement once for all the routes it's written on", () => {
    let reads = 0;
    const counted = {
      pack: "shop-framework",
      get entries() {
        reads += 1;
        return statement.entries;
      },
    };

    const routes = [1, 2, 3].map(() =>
      summaryWith(withServedBesideMetadata(undefined, counted)),
    );

    const [first, second, third] = routes.map(readServedBesideMetadata);
    expect(first).toEqual(statement);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(reads).toBe(1);
  });

  it("reads nothing when the pack or its entries are missing", () => {
    expect(readServedBesideMetadata(summaryWith(undefined))).toBeUndefined();
    expect(
      readServedBesideMetadata(
        summaryWith({ servedBeside: { pack: "shop-framework" } }),
      ),
    ).toBeUndefined();
  });

  it("refuses a field the namespace does not declare", () => {
    expect(() =>
      withServedBesideMetadata(undefined, {
        ...statement,
        extra: true,
      } as typeof statement),
    ).toThrow();
  });

  it("round-trips routeOrder on http metadata", () => {
    const carried = summaryWith(
      withHttpMetadata(undefined, { routeOrder: { router: "app", at: 2 } }),
    );
    expect(readHttpMetadata(carried)?.routeOrder).toEqual({
      router: "app",
      at: 2,
    });
  });
});
