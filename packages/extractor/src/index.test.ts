import { describe, expect, it } from "vitest";

import {
  messageBusBinding,
  readHttpMetadata,
  readWrapperMetadata,
} from "@suss/behavioral-ir";

import {
  absentReading,
  ambiguousReading,
  assembleSummary,
  assessConfidence,
  type DefaultedReading,
  detectGaps,
  effectToIR,
  makeTransitionId,
  paramToInput,
  type RawBranch,
  type RawCodeStructure,
  type RawEffect,
  type RawParameter,
  type RawTerminal,
  type RequestClaim,
  requestFieldsOf,
  type SourceSpelling,
  sourceRefsOf,
  terminalToOutput,
  throwHandedOn,
  unreadableReading,
  type WalkEnd,
  writtenReading,
} from "./index.js";

import type {
  CaughtBy,
  Effect,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

const makeTerminal = (overrides: Partial<RawTerminal>): RawTerminal => ({
  kind: "void",
  statusCode: null,
  body: null,
  exceptionType: null,
  message: null,
  component: null,
  renderTree: null,
  delegateTarget: null,
  emitEvent: null,
  location: { start: 0, end: 0 },
  ...overrides,
});

const twoPathRaw: RawCodeStructure = {
  identity: {
    name: "getUser",
    kind: "handler",
    file: "src/handlers/users.ts",
    range: { start: 10, end: 25 },
    exportName: "getUser",
    exportPath: ["getUser"],
  },
  boundaryBinding: {
    transport: "http",
    semantics: { name: "rest", method: "GET", path: "/users/:id" },
    recognition: "express",
  },
  parameters: [
    { name: "req", position: 0, role: "request", typeText: "Request" },
    { name: "res", position: 1, role: "response", typeText: "Response" },
  ],
  branches: [
    {
      conditions: [
        {
          sourceText: "!user",
          structured: {
            type: "truthinessCheck",
            subject: {
              type: "dependency",
              name: "db.findById",
              accessChain: [],
            },
            negated: true,
          },
          polarity: "positive",
          source: "explicit",
        },
      ],
      terminal: {
        kind: "response",
        statusCode: { type: "literal", value: 404 },
        body: {
          typeText: null,
          shape: {
            type: "record",
            properties: { error: { type: "text" } },
          },
        },
        exceptionType: null,
        message: null,
        component: null,
        delegateTarget: null,
        emitEvent: null,
        renderTree: null,
        location: { start: 16, end: 16 },
      },
      effects: [],
      location: { start: 15, end: 17 },
      isDefault: false,
    },
    {
      conditions: [],
      terminal: {
        kind: "response",
        statusCode: { type: "literal", value: 200 },
        body: { typeText: "User", shape: null },
        exceptionType: null,
        message: null,
        component: null,
        delegateTarget: null,
        emitEvent: null,
        renderTree: null,
        location: { start: 20, end: 20 },
      },
      effects: [],
      location: { start: 18, end: 22 },
      isDefault: true,
    },
  ],
  dependencyCalls: [
    {
      name: "db.findById",
      assignedTo: "user",
      async: true,
      returnType: "User | null",
      location: { start: 12, end: 12 },
    },
  ],
  declaredContract: null,
};

const restHandlerWithDeclaredStatuses: RawCodeStructure = {
  ...twoPathRaw,
  branches: [
    ...twoPathRaw.branches.slice(1),
    {
      conditions: [],
      terminal: makeTerminal({
        kind: "return",
        location: { start: 23, end: 23 },
      }),
      effects: [],
      location: { start: 23, end: 23 },
      isDefault: false,
    },
  ],
  declaredContract: {
    framework: "ts-rest",
    responses: [{ statusCode: 200 }, { statusCode: 404 }],
  },
};

describe("assembleSummary: optional metadata plumbing", () => {
  it("threads expectedInput, accessors, graphql, and invocation preconditions through", () => {
    const raw: RawCodeStructure = {
      identity: {
        name: "search",
        kind: "handler",
        file: "src/handlers/search.ts",
        range: { start: 1, end: 30 },
        exportName: "search",
        exportPath: ["search"],
      },
      boundaryBinding: {
        transport: "http",
        semantics: { name: "rest", method: "POST", path: "/search" },
        recognition: "express",
      },
      parameters: [],
      branches: [
        {
          conditions: [],
          terminal: {
            kind: "response",
            statusCode: { type: "literal", value: 200 },
            body: { typeText: "Result", shape: null },
            exceptionType: null,
            message: null,
            component: null,
            delegateTarget: null,
            emitEvent: null,
            renderTree: null,
            location: { start: 20, end: 20 },
          },
          expectedInput: {
            type: "record",
            properties: { q: { type: "text" } },
          },
          effects: [
            {
              type: "invocation",
              callee: "audit.log",
              args: [],
              async: false,
              preconditions: [
                {
                  sourceText: "user.isAdmin",
                  structured: {
                    type: "truthinessCheck",
                    subject: {
                      type: "dependency",
                      name: "user.isAdmin",
                      accessChain: [],
                    },
                    negated: false,
                  },
                  polarity: "positive",
                  source: "explicit",
                },
              ],
            },
          ],
          location: { start: 10, end: 25 },
          isDefault: true,
        },
      ],
      dependencyCalls: [],
      declaredContract: null,
      bodyAccessors: ["body"],
      statusAccessors: ["statusCode"],
      successAccessors: ["ok"],
      failureDelivery: "response",
      redirectDelivery: "followed",
      declaredStatuses: [400, 401],
      requestMethod: [["request", "method"]],
      requestRoute: { key: [["event", "routeKey"]] },
      graphqlDocument: "query Q { me { id } }",
      graphqlSchemaSdl: "type Query { me: User }",
      sourceDocumentLabel: "server.ts",
      mount: { siblings: 2, prefix: "/v1" },
      wrappers: [
        {
          file: "src/requireCaller.ts",
          name: "requireCaller",
          scope: "/search/*",
        },
        {
          file: "src/requireAdmin.ts",
          name: "requireAdmin",
          scope: "/admin/*",
        },
      ],
      requestSpelling: {
        headers: { path: ["request", "headers"], saysWhichField: true },
      },
      packMetadata: { awsLambda: { handler: "app.handler" } },
    };

    const summary = assembleSummary(raw);
    expect(summary.metadata?.awsLambda).toEqual({ handler: "app.handler" });

    expect(summary.transitions[0].expectedInput).toEqual({
      type: "record",
      properties: { q: { type: "text" } },
    });
    expect(summary.metadata?.http).toMatchObject({
      bodyAccessors: ["body"],
      statusAccessors: ["statusCode"],
      successAccessors: ["ok"],
      failureDelivery: "response",
      redirectDelivery: "followed",
      declaredStatuses: [400, 401],
      requestMethod: [["request", "method"]],
      requestRoute: { key: [["event", "routeKey"]] },
    });
    expect(summary.metadata?.graphql).toMatchObject({
      document: "query Q { me { id } }",
      schemaSdl: "type Query { me: User }",
    });
    expect(summary.metadata?.sourceDocument).toEqual({ label: "server.ts" });
    expect(summary.metadata?.mount).toEqual({ siblings: 2, prefix: "/v1" });
    // The one registered under another path never runs for this route.
    expect(summary.metadata?.wrappers).toEqual({
      applied: [
        {
          file: "src/requireCaller.ts",
          name: "requireCaller",
          scope: "/search/*",
        },
      ],
    });
    expect(summary.metadata?.requestSpelling).toEqual({
      headers: { path: ["request", "headers"], saysWhichField: true },
    });
    const effect = summary.transitions[0].effects[0];
    expect(effect.type).toBe("invocation");
    if (effect.type === "invocation") {
      expect(effect.preconditions).toHaveLength(1);
    }
  });

  it("passes declaredContract and unresolvedDocument through to graphql metadata without reporting a status gap on a resolver", () => {
    const raw: RawCodeStructure = {
      identity: {
        name: "me",
        kind: "resolver",
        file: "src/resolvers.ts",
        range: { start: 1, end: 10 },
        exportName: "me",
        exportPath: ["me"],
      },
      boundaryBinding: {
        transport: "graphql",
        semantics: {
          name: "graphql-resolver",
          typeName: "Query",
          fieldName: "me",
        },
        recognition: "apollo",
      },
      parameters: [],
      branches: [
        {
          conditions: [],
          terminal: {
            kind: "response",
            statusCode: { type: "literal", value: 200 },
            body: { typeText: "", shape: null },
            exceptionType: null,
            message: null,
            component: null,
            delegateTarget: null,
            emitEvent: null,
            renderTree: null,
            location: { start: 5, end: 5 },
          },
          expectedInput: null,
          effects: [],
          location: { start: 5, end: 5 },
          isDefault: false,
        },
        {
          conditions: [],
          terminal: {
            kind: "return",
            statusCode: null,
            body: null,
            exceptionType: null,
            message: null,
            component: null,
            delegateTarget: null,
            emitEvent: null,
            renderTree: null,
            location: { start: 8, end: 8 },
          },
          expectedInput: null,
          effects: [],
          location: { start: 8, end: 8 },
          isDefault: true,
        },
      ],
      dependencyCalls: [],
      declaredContract: {
        framework: "test",
        responses: [{ statusCode: 200 }, { statusCode: 404 }],
      },
      graphqlDeclaredContract: {
        returnType: { type: "ref", name: "User" },
        args: [],
        provenance: "derived",
      },
      graphqlUnresolvedFragments: ["OwnerFields", "PetFields"],
      graphqlAmbiguousFragments: ["PetFields"],
      graphqlUnresolvedDocument: {
        reference: "SomeDocument",
        reason: "imported from a module the adapter could not resolve",
      },
      graphqlClient: { uri: "/graphql", uriRef: null, chosenAtCall: true },
      graphqlUnresolvedClient: {
        reference: "flag ? a : b",
        reason: "can be any of 2 clients",
      },
    };

    const summary = assembleSummary(raw);

    expect(summary.metadata?.graphql).toMatchObject({
      declaredContract: {
        returnType: { type: "ref", name: "User" },
        provenance: "derived",
      },
      unresolvedFragments: ["OwnerFields", "PetFields"],
      ambiguousFragments: ["PetFields"],
      unresolvedDocument: { reference: "SomeDocument" },
      client: { uri: "/graphql", chosenAtCall: true },
      unresolvedClient: { reference: "flag ? a : b" },
    });
    expect(summary.transitions[0].output).toMatchObject({
      type: "response",
      body: null,
    });
    expect(summary.gaps.some((g) => g.description.includes("404"))).toBe(false);
  });

  it("tells a handler which declared status it never produces", () => {
    const summary = assembleSummary(restHandlerWithDeclaredStatuses);

    expect(summary.gaps.map((gap) => gap.description).join("\n")).toContain(
      "Declared response 404 is never produced",
    );
  });

  it("reads declared responses as HTTP ones and compares them when nothing named the boundary", () => {
    const summary = assembleSummary({
      ...restHandlerWithDeclaredStatuses,
      boundaryBinding: null,
    });

    expect(summary.gaps.map((gap) => gap.description).join("\n")).toContain(
      "Declared response 404 is never produced",
    );
  });

  it("says nothing about statuses on a boundary that answers no request", () => {
    const summary = assembleSummary({
      ...restHandlerWithDeclaredStatuses,
      boundaryBinding: {
        transport: "queue",
        semantics: {
          name: "message-bus",
          messageBus: "aws_sqs",
          channel: "OrdersQueue",
        },
        recognition: "aws-sqs",
      },
    });

    expect(summary.gaps.map((gap) => gap.description).join("\n")).not.toContain(
      "Declared response",
    );
  });
});

describe("assembleSummary: one entry per effect", () => {
  const branchWith = (effects: RawEffect[]): RawCodeStructure => ({
    ...twoPathRaw,
    declaredContract: null,
    branches: [
      {
        conditions: [],
        terminal: makeTerminal({ kind: "void" }),
        effects,
        location: { start: 0, end: 4 },
        isDefault: true,
      },
    ],
  });

  const validate = (callee: string): RawEffect => ({
    type: "invocation",
    callee,
    args: [],
    async: false,
  });

  it("counts an effect three sites produced and lists it once", () => {
    const summary = assembleSummary(
      branchWith([validate("check"), validate("check"), validate("check")]),
    );

    expect(summary.transitions[0]?.effects).toEqual([
      { type: "invocation", callee: "check", args: [], async: false, count: 3 },
    ]);
  });

  it("leaves three distinct effects as three, with no count", () => {
    const summary = assembleSummary(
      branchWith([validate("check"), validate("save"), validate("load")]),
    );

    expect(summary.transitions[0]?.effects).toEqual([
      { type: "invocation", callee: "check", args: [], async: false },
      { type: "invocation", callee: "save", args: [], async: false },
      { type: "invocation", callee: "load", args: [], async: false },
    ]);
  });

  it("folds a chain broken across lines into its one-line spelling", () => {
    const summary = assembleSummary(
      branchWith([validate("tx\n      .select"), validate("tx.select")]),
    );

    expect(summary.transitions[0]?.effects).toEqual([
      {
        type: "invocation",
        callee: "tx.select",
        args: [],
        async: false,
        count: 2,
      },
    ]);
  });

  it("counts an effect that has no callee to normalize", () => {
    const read: Effect = {
      type: "interaction",
      binding: {
        transport: "in-process",
        semantics: {
          name: "runtime-config",
          deploymentTarget: "lambda",
          instanceName: "orders",
        },
        recognition: "node",
      },
      interaction: {
        class: "config-read",
        name: "ORDERS_TABLE",
        defaulted: false,
      },
    };
    const raw = branchWith([
      { type: "mutation", target: "orders", operation: "create" },
    ]);
    const branch = raw.branches[0] as RawBranch;
    branch.extraEffects = [read, read];

    expect(assembleSummary(raw).transitions[0]?.effects).toEqual([
      { type: "mutation", target: "orders", operation: "create" },
      { ...read, count: 2 },
    ]);
  });
});

describe("assembleSummary: a call that ends a path", () => {
  type Call = Extract<RawEffect, { type: "invocation" }>;

  const callOf = (callee: string, more: Partial<Call> = {}): Call => ({
    type: "invocation",
    callee,
    args: [],
    async: false,
    ...more,
  });

  const branchOf = (
    kind: RawTerminal["kind"],
    line: number,
    more: Partial<RawBranch>,
  ): RawBranch => ({
    conditions: [],
    terminal: makeTerminal({ kind, location: { start: line, end: line } }),
    effects: [],
    location: { start: line, end: line },
    isDefault: false,
    ...more,
  });

  /** The callees on each path, with a mark on the call a path ends at. */
  const calleesOf = (branches: RawBranch[]): string[][] =>
    assembleSummary({
      ...twoPathRaw,
      declaredContract: null,
      branches,
    }).transitions.map(({ effects }) =>
      effects.flatMap((one) =>
        one.type === "invocation"
          ? [`${one.callee}${one.neverReturns ? " ends it" : ""}`]
          : [],
      ),
    );

  it("lists the call on the path that ends there and on no path that goes on", () => {
    const [load, refuse, save] = ["load", "refuse", "save"].map((one) =>
      callOf(one),
    );
    const effects = [load, refuse, save] as RawEffect[];

    expect(
      calleesOf([
        branchOf("throw", 3, {
          effects: effects.slice(0, 2),
          endedBy: refuse,
          raisedAtCalls: true,
        }),
        branchOf("return", 5, { effects }),
      ]),
    ).toEqual([
      ["load", "refuse ends it"],
      ["load", "save"],
    ]);
  });

  it("lists it on its own path also when the walk left it out there", () => {
    const refuse = callOf("refuse");

    expect(
      calleesOf([
        branchOf("throw", 3, { endedBy: refuse, raisedAtCalls: true }),
      ]),
    ).toEqual([["refuse ends it"]]);
  });

  it("keeps it on a path through the handler that caught what it threw", () => {
    const refuse = callOf("refuse", { caughtBy: [{ clauses: [{}] }] });

    expect(
      calleesOf([
        branchOf("throw", 3, {
          effects: [refuse],
          endedBy: refuse,
          raisedAtCalls: true,
        }),
        branchOf("return", 5, { effects: [refuse] }),
      ]),
    ).toEqual([["refuse ends it"], ["refuse"]]);
  });
});

describe("assembleSummary: where a slot's value came from", () => {
  /** A read of `orders` picked by `tenant_id`, at one call site. */
  const read = (callee: string): Effect => ({
    type: "interaction",
    binding: {
      transport: "postgresql",
      semantics: {
        name: "storage",
        storageSystem: "postgresql",
        scope: "default",
        container: "orders",
        accessPath: null,
      },
      recognition: "pg",
    },
    callee,
    interaction: {
      class: "storage-access",
      kind: "read",
      fields: ["id"],
      selector: ["tenant_id"],
    },
  });
  const header = {
    type: "input" as const,
    inputRef: "req",
    path: ["headers", "x-tenant-id"],
  };
  const body = {
    type: "input" as const,
    inputRef: "req",
    path: ["body", "tenantId"],
  };

  const withReads = (branch: Partial<RawBranch>): RawCodeStructure => ({
    ...twoPathRaw,
    declaredContract: null,
    branches: [
      {
        conditions: [],
        terminal: makeTerminal({ kind: "void" }),
        effects: [],
        location: { start: 0, end: 4 },
        isDefault: true,
        ...branch,
      },
    ],
  });

  it("points each entry at the effect's place once repeats are folded", () => {
    const first = read("pool.query");
    const again = read("pool\n  .query");
    const raw = withReads({
      extraEffects: [first, again],
      provenance: [
        { effect: first, slot: "selector", name: "tenant_id", from: [header] },
        { effect: again, slot: "selector", name: "tenant_id", from: [body] },
      ],
    });

    const [transition] = assembleSummary(raw).transitions;
    expect(transition?.effects).toHaveLength(1);
    expect(transition?.provenance).toEqual([
      {
        at: { slot: "selector", effect: 0, name: "tenant_id" },
        from: [header, body],
      },
    ]);
  });

  it("lists a source once, and drops an entry whose effect is not on the transition", () => {
    const kept = read("pool.query");
    const raw = withReads({
      extraEffects: [kept],
      provenance: [
        { effect: kept, slot: "selector", name: "tenant_id", from: [header] },
        { effect: kept, slot: "selector", name: "tenant_id", from: [header] },
        {
          effect: read("other.query"),
          slot: "selector",
          name: "tenant_id",
          from: [body],
        },
      ],
    });

    expect(assembleSummary(raw).transitions[0]?.provenance).toEqual([
      {
        at: { slot: "selector", effect: 0, name: "tenant_id" },
        from: [header],
      },
    ]);
  });

  it("leaves the field off a transition with no slot anybody stated", () => {
    const raw = withReads({ extraEffects: [read("pool.query")] });
    expect(assembleSummary(raw).transitions[0]).not.toHaveProperty(
      "provenance",
    );
  });
});

describe("sourceRefsOf", () => {
  const spelling: SourceSpelling<WalkEnd> = {
    inputOf: (leaf) =>
      leaf.end.is === "parameter"
        ? { type: "input", inputRef: "req", path: [...leaf.path] }
        : null,
    literalAt: (key) => (key === "literal" ? "open" : undefined),
    textAt: (key) => (key === "call" ? "verify(\n  token)" : null),
  };

  /** A place a walk ended, with nothing read or converted on the way unless the test says. */
  const walked = (over: Partial<WalkEnd> & Pick<WalkEnd, "key" | "end">) => ({
    path: [],
    computedAt: null,
    conversions: [],
    ...over,
  });

  it("writes an input, a literal and where a walk stopped, once each", () => {
    expect(
      sourceRefsOf(
        [
          walked({ key: "req", path: ["body"], end: { is: "parameter" } }),
          walked({ key: "literal", end: { is: "written" } }),
          walked({ key: "call", end: { is: "call" } }),
          walked({ key: "call", end: { is: "call" } }),
        ],
        spelling,
      ),
    ).toEqual([
      { type: "input", inputRef: "req", path: ["body"] },
      { type: "literal", value: "open" },
      { type: "unresolved", sourceText: "verify( token)" },
    ]);
  });

  it("quotes the computed read rather than the input when a key was computed", () => {
    expect(
      sourceRefsOf(
        [walked({ key: "req", computedAt: "call", end: { is: "parameter" } })],
        spelling,
      ),
    ).toEqual([{ type: "unresolved", sourceText: "verify( token)" }]);
  });

  it("quotes a name key by the name after its scope", () => {
    expect(
      sourceRefsOf(
        [walked({ key: "/app/x.py:1-9#tenant", end: { is: "other" } })],
        spelling,
      ),
    ).toEqual([{ type: "unresolved", sourceText: "tenant" }]);
  });

  it("writes String(Number(req.params.id)) as a String of a Number of the input", () => {
    expect(
      sourceRefsOf(
        [
          walked({
            key: "req",
            path: ["params", "id"],
            conversions: ["String", "Number"],
            end: { is: "parameter" },
          }),
        ],
        spelling,
      ),
    ).toEqual([
      {
        type: "derived",
        derivation: { type: "methodCall", method: "String", args: [] },
        from: {
          type: "derived",
          derivation: { type: "methodCall", method: "Number", args: [] },
          from: { type: "input", inputRef: "req", path: ["params", "id"] },
        },
      },
    ]);
  });
});

describe("assembleSummary: collapsing a status reading", () => {
  const range = { start: 0, end: 4 };
  const responseBranch = (
    statusCodeReading: DefaultedReading<number>,
  ): RawCodeStructure => ({
    ...twoPathRaw,
    declaredContract: null,
    branches: [
      {
        conditions: [],
        terminal: makeTerminal({ kind: "response" }),
        statusCodeReading,
        effects: [],
        location: { start: 0, end: 4 },
        isDefault: true,
      },
    ],
  });

  it("claims the status the source states", () => {
    const summary = assembleSummary(
      responseBranch({ reading: writtenReading(201, range) }),
    );
    expect(summary.transitions[0]?.output).toMatchObject({
      statusCode: { type: "literal", value: 201 },
    });
    expect(summary.gaps).toEqual([]);
  });

  it("takes the pack's declared default when the source states nothing", () => {
    const summary = assembleSummary(
      responseBranch({ reading: absentReading, libraryDefault: 200 }),
    );
    expect(summary.transitions[0]?.output).toMatchObject({
      statusCode: { type: "literal", value: 200 },
    });
  });

  it("claims nothing when the source states nothing and no pack declared a default", () => {
    const summary = assembleSummary(responseBranch({ reading: absentReading }));
    expect(summary.transitions[0]?.output).toMatchObject({ statusCode: null });
    expect(summary.gaps).toEqual([]);
  });

  it("claims nothing and says why when the source states a status nobody could read", () => {
    const summary = assembleSummary(
      responseBranch({
        reading: unreadableReading(
          "status_code is a name, not a number",
          range,
        ),
        libraryDefault: 200,
      }),
    );
    expect(summary.transitions[0]?.output).toMatchObject({ statusCode: null });
    expect(summary.gaps.map((gap) => gap.description)).toEqual([
      "status_code is a name, not a number",
    ]);
  });

  it("claims nothing and says why when several statuses could be the answer", () => {
    const summary = assembleSummary(
      responseBranch({
        reading: ambiguousReading(
          [200, 204],
          "two decorators state a status",
          range,
        ),
        libraryDefault: 200,
      }),
    );
    expect(summary.transitions[0]?.output).toMatchObject({ statusCode: null });
    expect(summary.gaps.map((gap) => gap.description)).toEqual([
      "two decorators state a status",
    ]);
  });

  it("gives a transition the same identity a stated status would have", () => {
    const read = assembleSummary(
      responseBranch({ reading: absentReading, libraryDefault: 200 }),
    );
    const stated = assembleSummary(
      responseBranch({ reading: writtenReading(200, range) }),
    );
    expect(read.transitions[0]?.id).toBe(stated.transitions[0]?.id);
  });
});

describe("assembleSummary: collapsing a body shape reading", () => {
  const range = { start: 0, end: 4 };
  const shape: TypeShape = { type: "ref", name: "Todo" };
  const responseBranch = (
    bodyShapeReading: DefaultedReading<TypeShape>,
  ): RawCodeStructure => ({
    ...twoPathRaw,
    declaredContract: null,
    branches: [
      {
        conditions: [],
        terminal: makeTerminal({
          kind: "response",
          body: { typeText: null, shape: null },
        }),
        bodyShapeReading,
        effects: [],
        location: { start: 0, end: 4 },
        isDefault: true,
      },
    ],
  });

  it("claims the shape the source states", () => {
    const summary = assembleSummary(
      responseBranch({ reading: writtenReading(shape, range) }),
    );
    expect(summary.transitions[0]?.output).toMatchObject({ body: shape });
    expect(summary.gaps).toEqual([]);
  });

  it("claims nothing and says why when the source states a shape nobody could read", () => {
    const summary = assembleSummary(
      responseBranch({
        reading: unreadableReading(
          "response_model is a call, not a name",
          range,
        ),
      }),
    );
    expect(summary.transitions[0]?.output).toMatchObject({ body: null });
    expect(summary.gaps.map((gap) => gap.description)).toEqual([
      "response_model is a call, not a name",
    ]);
  });

  it("leaves the terminal's type text alone", () => {
    const raw = responseBranch({ reading: writtenReading(shape, range) });
    raw.branches[0].terminal.body = { typeText: "Todo", shape: null };
    const summary = assembleSummary(raw);
    expect(summary.transitions[0]?.output).toMatchObject({ body: shape });
  });
});

describe("assembleSummary", () => {
  it("produces a valid summary from a two-branch handler", () => {
    const summary = assembleSummary(twoPathRaw);
    expect(summary.kind).toBe("handler");
    expect(summary.transitions).toHaveLength(2);
    expect(summary.transitions[0].output.type).toBe("response");
    expect(summary.transitions[1].isDefault).toBe(true);
    expect(summary.gaps).toHaveLength(0);
    expect(summary.confidence.level).toBe("high");
  });

  it("wraps null-structured conditions as opaque predicates: never drops them", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [
        {
          ...twoPathRaw.branches[0],
          conditions: [
            {
              sourceText: "someComplexCheck()",
              structured: null, // adapter couldn't parse this
              polarity: "positive",
              source: "explicit",
            },
          ],
        },
        twoPathRaw.branches[1],
      ],
    };
    const summary = assembleSummary(raw);
    expect(summary.transitions[0].conditions).toHaveLength(1);
    expect(summary.transitions[0].conditions[0].type).toBe("opaque");
  });

  it("wraps negative polarity null-structured conditions as negation of opaque", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [
        {
          ...twoPathRaw.branches[0],
          conditions: [
            {
              sourceText: "!complexCheck()",
              structured: null,
              polarity: "negative",
              source: "earlyReturn",
            },
          ],
        },
        twoPathRaw.branches[1],
      ],
    };
    const summary = assembleSummary(raw);
    expect(summary.transitions[0].conditions[0].type).toBe("negation");
    if (summary.transitions[0].conditions[0].type === "negation") {
      expect(summary.transitions[0].conditions[0].operand.type).toBe("opaque");
    }
  });

  it("degrades confidence to low when all conditions are opaque", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [
        {
          ...twoPathRaw.branches[0],
          conditions: [
            {
              sourceText: "someComplexCheck()",
              structured: {
                type: "opaque",
                sourceText: "someComplexCheck()",
                reason: "complexExpression",
              },
              polarity: "positive",
              source: "explicit",
            },
          ],
        },
        twoPathRaw.branches[1],
      ],
    };
    const summary = assembleSummary(raw);
    expect(summary.confidence.level).toBe("low");
  });

  it("detects a gap when declared contract declares a status never produced", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: {
        framework: "ts-rest",
        responses: [
          { statusCode: 200 },
          { statusCode: 404 },
          { statusCode: 500 }, // never produced
        ],
      },
    };
    const summary = assembleSummary(raw, { gapHandling: "strict" });
    expect(summary.gaps).toHaveLength(1);
    expect(summary.gaps[0].description).toContain("500");
    expect(summary.gaps[0].consequence).toBe("frameworkDefault");
  });

  it("detects a gap when handler produces a status not declared in the contract", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: {
        framework: "ts-rest",
        responses: [{ statusCode: 200 }],
      },
    };
    const summary = assembleSummary(raw, { gapHandling: "strict" });
    const violation = summary.gaps.find((g) => g.description.includes("404"));
    expect(violation).toBeDefined();
    expect(violation?.description).toContain("not declared");
  });

  it("returns no gaps when gapHandling is silent", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: {
        framework: "ts-rest",
        responses: [{ statusCode: 200 }, { statusCode: 500 }],
      },
    };
    const summary = assembleSummary(raw, { gapHandling: "silent" });
    expect(summary.gaps).toHaveLength(0);
  });

  it("marks the default transition (empty conditions array)", () => {
    const summary = assembleSummary(twoPathRaw);
    const def = summary.transitions.find((t) => t.isDefault);
    expect(def).toBeDefined();
    expect(def?.conditions).toHaveLength(0);
  });

  it("output statusCode is a ValueRef literal, not a raw number", () => {
    const summary = assembleSummary(twoPathRaw);
    const t = summary.transitions[0];
    expect(t.output.type).toBe("response");
    if (t.output.type === "response") {
      expect(t.output.statusCode?.type).toBe("literal");
      if (t.output.statusCode?.type === "literal") {
        expect(t.output.statusCode.value).toBe(404);
      }
    }
  });
});

describe("makeTransitionId", () => {
  const makeBranch = (overrides: Partial<RawBranch>): RawBranch => ({
    conditions: [],
    terminal: makeTerminal({ kind: "void" }),
    effects: [],
    location: { start: 0, end: 0 },
    isDefault: false,
    ...overrides,
  });

  it("is deterministic: same input, same ID", () => {
    const branch = makeBranch({
      conditions: [
        {
          sourceText: "!user",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
      ],
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 404 },
      }),
    });
    expect(makeTransitionId("getUser", branch)).toBe(
      makeTransitionId("getUser", branch),
    );
  });

  it("is stable under branch reordering: sibling branches do not affect each other's IDs", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [twoPathRaw.branches[0], twoPathRaw.branches[1]],
    };
    const reordered: RawCodeStructure = {
      ...twoPathRaw,
      branches: [twoPathRaw.branches[1], twoPathRaw.branches[0]],
    };
    const original = assembleSummary(raw);
    const swapped = assembleSummary(reordered);

    const originalIds = new Set(original.transitions.map((t) => t.id));
    const swappedIds = new Set(swapped.transitions.map((t) => t.id));
    expect(originalIds).toEqual(swappedIds);
  });

  it("adding a new branch leaves existing branches' IDs unchanged", () => {
    const before = assembleSummary(twoPathRaw);
    const withExtra = assembleSummary({
      ...twoPathRaw,
      branches: [
        ...twoPathRaw.branches,
        {
          conditions: [
            {
              sourceText: "someOther",
              structured: null,
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({
            kind: "response",
            statusCode: { type: "literal", value: 500 },
          }),
          effects: [],
          location: { start: 30, end: 32 },
          isDefault: false,
        },
      ],
    });
    for (const original of before.transitions) {
      const matching = withExtra.transitions.find((t) => t.id === original.id);
      expect(matching).toBeDefined();
    }
  });

  it("different terminal kind mints a different ID", () => {
    const response = makeBranch({
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 200 },
      }),
    });
    const thrown = makeBranch({
      terminal: makeTerminal({ kind: "throw" }),
    });
    expect(makeTransitionId("f", response)).not.toBe(
      makeTransitionId("f", thrown),
    );
  });

  it("different literal status code mints a different ID", () => {
    const ok = makeBranch({
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 200 },
      }),
    });
    const notFound = makeBranch({
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 404 },
      }),
    });
    expect(makeTransitionId("f", ok)).not.toBe(makeTransitionId("f", notFound));
  });

  it("different condition source text mints a different ID", () => {
    const a = makeBranch({
      conditions: [
        {
          sourceText: "!user",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
      ],
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 404 },
      }),
    });
    const b = makeBranch({
      conditions: [
        {
          sourceText: "!admin",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
      ],
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 404 },
      }),
    });
    expect(makeTransitionId("f", a)).not.toBe(makeTransitionId("f", b));
  });

  it("different condition polarity mints a different ID", () => {
    const positive = makeBranch({
      conditions: [
        {
          sourceText: "user.active",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
      ],
      terminal: makeTerminal({ kind: "void" }),
    });
    const negative = makeBranch({
      conditions: [
        {
          sourceText: "user.active",
          structured: null,
          polarity: "negative",
          source: "explicit",
        },
      ],
      terminal: makeTerminal({ kind: "void" }),
    });
    expect(makeTransitionId("f", positive)).not.toBe(
      makeTransitionId("f", negative),
    );
  });

  it("condition order is part of identity: short-circuit semantics differ", () => {
    const ab = makeBranch({
      conditions: [
        {
          sourceText: "a",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
        {
          sourceText: "b",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
      ],
      terminal: makeTerminal({ kind: "void" }),
    });
    const ba = makeBranch({
      conditions: [
        {
          sourceText: "b",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
        {
          sourceText: "a",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
      ],
      terminal: makeTerminal({ kind: "void" }),
    });
    expect(makeTransitionId("f", ab)).not.toBe(makeTransitionId("f", ba));
  });

  it("dynamic status codes keyed by source text (two distinct dynamics → different IDs)", () => {
    const codeA = makeBranch({
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "dynamic", sourceText: "computeStatus(a)" },
      }),
    });
    const codeB = makeBranch({
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "dynamic", sourceText: "computeStatus(b)" },
      }),
    });
    expect(makeTransitionId("f", codeA)).not.toBe(makeTransitionId("f", codeB));
  });

  it("function name is part of identity: same branch in two functions mints distinct IDs", () => {
    const branch = makeBranch({
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 200 },
      }),
    });
    expect(makeTransitionId("getUser", branch)).not.toBe(
      makeTransitionId("getAdmin", branch),
    );
  });

  it("relocating a branch (changing its location range) leaves the ID intact", () => {
    const original = makeBranch({
      conditions: [
        {
          sourceText: "!user",
          structured: null,
          polarity: "positive",
          source: "explicit",
        },
      ],
      terminal: makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 404 },
        location: { start: 16, end: 16 },
      }),
      location: { start: 15, end: 17 },
    });
    const moved = makeBranch({
      ...original,
      terminal: { ...original.terminal, location: { start: 99, end: 99 } },
      location: { start: 98, end: 100 },
    });
    expect(makeTransitionId("f", original)).toBe(makeTransitionId("f", moved));
  });
});

describe("terminalToOutput", () => {
  it("converts a response with a literal status code to a ValueRef literal", () => {
    const out = terminalToOutput(
      makeTerminal({
        kind: "response",
        statusCode: { type: "literal", value: 201 },
        body: { typeText: "CreatedUser", shape: null },
      }),
    );
    expect(out.type).toBe("response");
    if (out.type === "response") {
      expect(out.statusCode).toEqual({ type: "literal", value: 201 });
      expect(out.body).toEqual({ type: "ref", name: "CreatedUser" });
      expect(out.headers).toEqual({});
    }
  });

  it("converts a response with a dynamic status code to a ValueRef unresolved", () => {
    const out = terminalToOutput(
      makeTerminal({
        kind: "response",
        statusCode: { type: "dynamic", sourceText: "computeStatus(user)" },
      }),
    );
    if (out.type === "response") {
      expect(out.statusCode).toEqual({
        type: "unresolved",
        sourceText: "computeStatus(user)",
      });
      expect(out.body).toBeNull();
    }
  });

  it("converts an exit with the code it hands over, or the text a reader could not settle", () => {
    expect(
      terminalToOutput(
        makeTerminal({
          kind: "exit",
          statusCode: { type: "literal", value: 2 },
        }),
      ),
    ).toEqual({ type: "exit", code: { type: "literal", value: 2 } });
    expect(
      terminalToOutput(
        makeTerminal({
          kind: "exit",
          statusCode: { type: "dynamic", sourceText: "code" },
        }),
      ),
    ).toEqual({
      type: "exit",
      code: { type: "unresolved", sourceText: "code" },
    });
  });

  it("converts a response with null status code and null body", () => {
    const out = terminalToOutput(makeTerminal({ kind: "response" }));
    if (out.type === "response") {
      expect(out.statusCode).toBeNull();
      expect(out.body).toBeNull();
    }
  });

  it("converts a throw terminal preserving exceptionType and message", () => {
    const out = terminalToOutput(
      makeTerminal({
        kind: "throw",
        exceptionType: "NotFoundError",
        message: "User not found",
      }),
    );
    expect(out).toEqual({
      type: "throw",
      exceptionType: "NotFoundError",
      message: "User not found",
    });
  });

  it("converts a declared throw-with-status to a response output", () => {
    const out = terminalToOutput(
      makeTerminal({
        kind: "throw",
        exceptionType: "HttpError",
        message: "Not found",
        statusCode: { type: "literal", value: 404 },
        producesResponse: true,
      }),
    );
    expect(out).toEqual({
      type: "response",
      statusCode: { type: "literal", value: 404 },
      body: null,
      headers: {},
    });
  });

  it("converts a declared throw-with-dynamic-status to response with unresolved statusCode", () => {
    const out = terminalToOutput(
      makeTerminal({
        kind: "throw",
        statusCode: { type: "dynamic", sourceText: "errorCode" },
        producesResponse: true,
      }),
    );
    expect(out).toEqual({
      type: "response",
      statusCode: { type: "unresolved", sourceText: "errorCode" },
      body: null,
      headers: {},
    });
  });

  it("keeps an undeclared throw-with-status a throw, whatever code space the status is from", () => {
    const out = terminalToOutput(
      makeTerminal({
        kind: "throw",
        exceptionType: "GrpcError",
        message: "NOT_FOUND",
        statusCode: { type: "literal", value: 5 },
      }),
    );
    expect(out).toEqual({
      type: "throw",
      exceptionType: "GrpcError",
      message: "NOT_FOUND",
    });
  });

  it("keeps throw-without-status as a throw output", () => {
    const out = terminalToOutput(
      makeTerminal({
        kind: "throw",
        exceptionType: "Error",
        message: "oops",
      }),
    );
    expect(out).toEqual({
      type: "throw",
      exceptionType: "Error",
      message: "oops",
    });
  });

  it("converts a render terminal, preserving component name", () => {
    const out = terminalToOutput(
      makeTerminal({ kind: "render", component: "UserCard" }),
    );
    expect(out).toEqual({ type: "render", component: "UserCard" });
  });

  it("falls back to 'unknown' when render terminal has no component", () => {
    const out = terminalToOutput(makeTerminal({ kind: "render" }));
    expect(out).toEqual({ type: "render", component: "unknown" });
  });

  it("converts a delegate terminal, preserving target", () => {
    const out = terminalToOutput(
      makeTerminal({ kind: "delegate", delegateTarget: "next()" }),
    );
    expect(out).toEqual({ type: "delegate", to: "next()" });
  });

  it("falls back to 'unknown' when delegate terminal has no target", () => {
    const out = terminalToOutput(makeTerminal({ kind: "delegate" }));
    expect(out).toEqual({ type: "delegate", to: "unknown" });
  });

  it("converts an emit terminal, preserving event name", () => {
    const out = terminalToOutput(
      makeTerminal({ kind: "emit", emitEvent: "user.created" }),
    );
    expect(out).toEqual({ type: "emit", event: "user.created" });
  });

  it("falls back to 'unknown' when emit terminal has no event", () => {
    const out = terminalToOutput(makeTerminal({ kind: "emit" }));
    expect(out).toEqual({ type: "emit", event: "unknown" });
  });

  it("converts a return terminal carrying a typed body to a TypeShape ref", () => {
    const out = terminalToOutput(
      makeTerminal({
        kind: "return",
        body: { typeText: "User", shape: null },
      }),
    );
    expect(out).toEqual({
      type: "return",
      value: { type: "ref", name: "User" },
    });
  });

  it("converts a return terminal with no body to a null value", () => {
    const out = terminalToOutput(makeTerminal({ kind: "return" }));
    expect(out).toEqual({ type: "return", value: null });
  });

  it("converts a void terminal", () => {
    const out = terminalToOutput(makeTerminal({ kind: "void" }));
    expect(out).toEqual({ type: "void" });
  });
});

describe("effectToIR", () => {
  it("converts a mutation effect", () => {
    const effect: RawEffect = {
      type: "mutation",
      target: "users",
      operation: "update",
    };
    expect(effectToIR(effect)).toEqual({
      type: "mutation",
      target: "users",
      operation: "update",
    });
  });

  it("converts an invocation effect, passing args through", () => {
    const effect: RawEffect = {
      type: "invocation",
      callee: "sendEmail",
      args: [
        { kind: "string", value: "welcome" },
        { kind: "object", fields: { to: { kind: "string", value: "x@y.z" } } },
      ],
      async: true,
    };
    expect(effectToIR(effect)).toEqual({
      type: "invocation",
      callee: "sendEmail",
      args: [
        { kind: "string", value: "welcome" },
        { kind: "object", fields: { to: { kind: "string", value: "x@y.z" } } },
      ],
      async: true,
    });
  });

  it("puts the handlers around a call on the invocation, as the list for its one place", () => {
    const around = [{ clauses: [{ catches: ["NotFound"] }] }];
    const effect: RawEffect = {
      type: "invocation",
      callee: "findUser",
      args: [],
      async: false,
      caughtBy: around,
    };
    expect(effectToIR(effect)).toMatchObject({ caughtBy: [around] });
  });

  it("converts an emission effect", () => {
    const effect: RawEffect = { type: "emission", event: "user.created" };
    expect(effectToIR(effect)).toEqual({
      type: "emission",
      event: "user.created",
    });
  });

  it("converts a stateChange effect", () => {
    const effect: RawEffect = { type: "stateChange", variable: "isLoading" };
    expect(effectToIR(effect)).toEqual({
      type: "stateChange",
      variable: "isLoading",
    });
  });
});

describe("requestFieldsOf", () => {
  const claim: RequestClaim = {
    method: "POST",
    path: "/orders",
    host: undefined,
    read: { entry: null, url: { at: 0 }, method: "POST" },
  };

  it("takes only the fields the request states", () => {
    expect(requestFieldsOf(claim)).toEqual({});
    expect(
      requestFieldsOf({
        ...claim,
        redirectDelivery: "response",
        failureDelivery: "exception",
        urlPartUnread: true,
        methodMayBeReplaced: true,
      }),
    ).toEqual({
      redirectDelivery: "response",
      failureDelivery: "exception",
      urlPartUnread: true,
      methodMayBeReplaced: true,
    });
  });
});

describe("assembleSummary: a request the framework refuses", () => {
  it("says on the transition which parts of the request it was refused for", () => {
    const [refused, ok] = twoPathRaw.branches as [RawBranch, RawBranch];
    const summary = assembleSummary({
      ...twoPathRaw,
      branches: [{ ...refused, refusedInputs: ["pathParams", "unread"] }, ok],
    });
    expect(summary.transitions.map((one) => one.metadata)).toEqual([
      { refusedInputs: ["pathParams", "unread"] },
      undefined,
    ]);
  });
});

describe("assembleSummary: handlers around a raise", () => {
  /** A unit whose 404 comes from raising Missing under these handlers, and a 200 otherwise. */
  function raisesUnder(
    caughtBy: CaughtBy[][],
    raised?: RawBranch["raised"],
  ): RawCodeStructure {
    const [notFound, ok] = twoPathRaw.branches as [RawBranch, RawBranch];
    return {
      ...twoPathRaw,
      branches: [
        {
          ...notFound,
          terminal: {
            ...notFound.terminal,
            exceptionType: "Missing",
            exceptionAncestry: { ancestors: ["NotFound"], incomplete: false },
          },
          caughtBy,
          ...(raised === undefined ? {} : { raised }),
        },
        ok,
      ],
    };
  }

  const statusesOf = (transitions: Transition[]) =>
    transitions.map((t) =>
      t.output.type === "response" ? t.output.statusCode : null,
    );

  it("drops a raise a handler written around it surely catches", () => {
    const summary = assembleSummary(
      raisesUnder([[{ clauses: [{ catches: ["NotFound"] }] }]]),
    );
    expect(statusesOf(summary.transitions)).toEqual([
      { type: "literal", value: 200 },
    ]);
  });

  it("keeps a raise a handler may catch, and marks it uncertain", () => {
    const summary = assembleSummary(
      raisesUnder([[{ clauses: [{ mayCatchAny: true }] }]]),
    );
    expect(summary.transitions).toHaveLength(2);
    expect(
      readWrapperMetadata(summary.transitions[0] as Transition)?.catchUncertain,
    ).toBe(true);
    expect(summary.transitions[0]?.confidence).toBeUndefined();
  });

  it("marks a raise low confidence with the reason a handler may not see it", () => {
    const summary = assembleSummary(
      raisesUnder([
        [
          {
            clauses: [{ catches: ["NotFound"] }],
            thrown: "may",
            reason: "the gem's version wasn't read",
          },
        ],
      ]),
    );
    const [raised] = summary.transitions;
    expect(readWrapperMetadata(raised as Transition)?.catchUncertain).toBe(
      true,
    );
    expect(raised?.confidence).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "the gem's version wasn't read",
    });
  });

  it("asks about the class the branch says it raised, over the terminal's", () => {
    const summary = assembleSummary(
      raisesUnder([[{ clauses: [{ catches: ["Gone"] }] }]], {
        exceptionType: "Gone",
        exceptionAncestors: [],
      }),
    );
    expect(statusesOf(summary.transitions)).toEqual([
      { type: "literal", value: 200 },
    ]);
  });

  it("keeps the raised class on a raise that gets out, for composition to read", () => {
    const summary = assembleSummary(
      raisesUnder([[{ clauses: [{ catches: ["KeyError"] }] }]], {
        exceptionType: "Missing",
        exceptionAncestors: ["NotFound"],
      }),
    );
    expect(summary.transitions[0]?.raised).toEqual({
      exceptionType: "Missing",
      exceptionAncestors: ["NotFound"],
    });
    expect(summary.transitions[0]?.metadata).toBeUndefined();
  });
});

describe("paramToInput", () => {
  it("converts a typed parameter to an Input with a ref shape", () => {
    const param: RawParameter = {
      name: "req",
      position: 0,
      role: "request",
      typeText: "Request",
    };
    expect(paramToInput(param)).toEqual({
      type: "parameter",
      name: "req",
      position: 0,
      role: "request",
      shape: { type: "ref", name: "Request" },
    });
  });

  it("converts an untyped parameter to an Input with a null shape", () => {
    const param: RawParameter = {
      name: "opts",
      position: 2,
      role: "options",
      typeText: null,
    };
    expect(paramToInput(param)).toEqual({
      type: "parameter",
      name: "opts",
      position: 2,
      role: "options",
      shape: null,
    });
  });
});

describe("assessConfidence", () => {
  const baseRaw: RawCodeStructure = {
    ...twoPathRaw,
    branches: [],
  };

  const GUESSED_MIDDLEWARE = {
    why: "suss took `cors()` to be middleware",
    missingPrefix: false,
  };

  it("returns 'high' when there are no conditions at all", () => {
    expect(assessConfidence(baseRaw)).toEqual({
      source: "inferred_static",
      level: "high",
    });
  });

  it("returns 'low' when a return went unread", () => {
    expect(assessConfidence({ ...baseRaw, unmatchedReturns: 1 })).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "one of its returns doesn't match anything its pack reads",
    });
  });

  it("returns 'low' when something suss couldn't read may replace the method", () => {
    expect(assessConfidence({ ...baseRaw, methodMayBeReplaced: true })).toEqual(
      {
        source: "inferred_static",
        level: "low",
        reason:
          "something suss couldn't read is written after the method this call sends and may replace it",
      },
    );
  });

  it("returns 'low' with the adapter's reason when it couldn't tell which platform the project runs on", () => {
    const reason =
      "no package.json at or above the project lists a or b, so suss read the response object as a sends it";
    expect(assessConfidence({ ...baseRaw, platformUnsettled: reason })).toEqual(
      { source: "inferred_static", level: "low", reason },
    );
  });

  it("gives the doubt about the path, and records the other one as a gap", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      uncertainPath: GUESSED_MIDDLEWARE,
      platformUnsettled: "no package.json lists a or b",
    };
    const summary = assembleSummary(raw);
    expect(summary.confidence).toEqual({
      source: "inferred_static",
      level: "low",
      reason: GUESSED_MIDDLEWARE.why,
    });
    expect(readHttpMetadata(summary)?.pathUncertain).toBe(true);
    expect(summary.gaps.map((gap) => gap.description)).toContain(
      "This unit wasn't read in full: no package.json lists a or b",
    );
  });

  it.each([
    ["/:id", null],
    ["/", null],
    ["/:id/history", "/:id/history"],
    ["/api/:id", "/api/:id"],
  ])(
    "gives a route written %s below an unread prefix the path %s",
    (path, kept) => {
      const why = "the mount at app.ts:4 has a prefix suss couldn't read";
      const summary = assembleSummary({
        ...twoPathRaw,
        boundaryBinding: {
          transport: "http",
          semantics: { name: "rest", method: "GET", path },
          recognition: "express",
        },
        uncertainPath: { why, missingPrefix: true },
      });

      expect(summary.identity.boundaryBinding?.semantics).toEqual({
        name: "rest",
        method: "GET",
        path: kept,
      });
      expect(readHttpMetadata(summary)?.pathUncertain).toBe(
        kept === null ? undefined : true,
      );
      expect(readHttpMetadata(summary)?.unreadPath).toEqual({
        why,
        fits: [`/{path*}${path}`],
      });
      expect(summary.confidence.level === "low").toBe(kept !== null);
      expect(
        summary.gaps.some((gap) =>
          gap.description.includes(`${why}. The part suss read is \`${path}\``),
        ),
      ).toBe(kept === null);
    },
  );

  it.each([
    ["the path isn't in doubt", undefined, "high"],
    ["suss read every prefix but isn't sure of one", GUESSED_MIDDLEWARE, "low"],
  ])(
    "keeps a path of parameters alone when %s",
    (_when, uncertainPath, level) => {
      const semantics = { name: "rest" as const, method: "GET", path: "/:id" };
      const summary = assembleSummary({
        ...twoPathRaw,
        boundaryBinding: {
          transport: "http",
          semantics,
          recognition: "express",
        },
        ...(uncertainPath === undefined ? {} : { uncertainPath }),
      });

      expect(summary.identity.boundaryBinding?.semantics).toEqual(semantics);
      expect(summary.confidence.level).toBe(level);
      expect(readHttpMetadata(summary)?.unreadPath).toBeUndefined();
    },
  );

  it("keeps what the adapter knows of a path it couldn't read", () => {
    const unreadPath = { why: "it's a constant", fits: ["/admin/{path*}"] };
    const summary = assembleSummary({ ...twoPathRaw, unreadPath });
    expect(readHttpMetadata(summary)?.unreadPath).toEqual(unreadPath);
  });

  describe("a route whose path has a value suss couldn't read in it", () => {
    const at = (path: string, more: Partial<RawCodeStructure>) =>
      assembleSummary({
        ...twoPathRaw,
        boundaryBinding: {
          transport: "http",
          semantics: { name: "rest", method: "GET", path },
          recognition: "express",
        },
        ...more,
      });

    it("keeps its path and its confidence, and says which paths it may have", () => {
      const summary = at("/pages{name}/:id", { unreadPathParts: ["name"] });

      expect(summary.identity.boundaryBinding?.semantics).toMatchObject({
        path: "/pages{name}/:id",
      });
      expect(summary.confidence.level).toBe("high");
      expect(readHttpMetadata(summary)?.unreadPath).toEqual({
        why: "suss couldn't read `name` in this route's path, and the value may contain a slash",
        fits: ["/pages*/:id"],
      });
    });

    it.each([
      ["/pages{name}", "/pages*"],
      ["/pages/{name}", "/pages/{name*}"],
    ])("says that one at the end of %s may be empty too", (path, fit) => {
      const summary = at(path, { unreadPathParts: ["name"] });
      expect(readHttpMetadata(summary)?.unreadPath).toEqual({
        why: "suss couldn't read `name` in this route's path, and the value may be empty or contain a slash",
        fits: [fit],
      });
    });

    it("says nothing when the only one is the base in front of the path", () => {
      const summary = at("{BASE}/orders", { unreadPathParts: ["BASE"] });
      expect(readHttpMetadata(summary)?.unreadPath).toBeUndefined();
    });

    it.each([
      [["value"], "a part of this route's path"],
      [["param"], "a part of this route's path"],
      [["A", "B"], "`A` and `B` in this route's path"],
    ])("words %j as %s", (unreadPathParts, said) => {
      const summary = at("/{value}/{param}/{A}/{B}", { unreadPathParts });
      expect(readHttpMetadata(summary)?.unreadPath?.why).toContain(
        `suss couldn't read ${said}`,
      );
    });

    it.each([
      ["AREA", "`AREA`"],
      ["value", "a part of this call's path"],
    ])(
      "says for a call that the deployment sets %s, since its adapter gives no other part",
      (part, said) => {
        const summary = at(`/api/{${part}}/orders`, {
          identity: { ...twoPathRaw.identity, kind: "client" },
          unreadPathParts: [part],
        });
        expect(summary.confidence.level).toBe("high");
        expect(readHttpMetadata(summary)?.unreadPath).toEqual({
          why: `the deployment sets ${said}, and the value may contain a slash`,
          fits: [`/api/{${part}+}/orders`],
        });
      },
    );

    it("leaves the base in front of a call's path out of the reason", () => {
      const summary = at("{API_URL}/{AREA}/orders", {
        identity: { ...twoPathRaw.identity, kind: "client" },
        unreadPathParts: ["API_URL", "AREA"],
      });
      expect(readHttpMetadata(summary)?.unreadPath).toEqual({
        why: "the deployment sets `AREA`, and the value may contain a slash",
        fits: ["{API_URL}/{AREA+}/orders"],
      });
    });

    it("counts a prefix that is missing as well", () => {
      const why = "the mount at app.ts:4 has a prefix suss couldn't read";
      const summary = at("/orders/{X}", {
        unreadPathParts: ["X"],
        uncertainPath: { why, missingPrefix: true },
      });
      expect(readHttpMetadata(summary)?.unreadPath).toEqual({
        why,
        fits: ["/{path*}/orders/{X*}"],
      });
    });

    it("copies routeOrder onto http metadata when set", () => {
      const summary = at("/orders/:id", {
        routeOrder: { router: "express:app:0", at: 1 },
      });
      expect(readHttpMetadata(summary)?.routeOrder).toEqual({
        router: "express:app:0",
        at: 1,
      });
    });
  });

  it("doesn't record an unread return twice when the path is in doubt too", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      uncertainPath: GUESSED_MIDDLEWARE,
    };
    const gapsOf = (one: RawCodeStructure) => assembleSummary(one).gaps.length;
    expect(gapsOf({ ...raw, unmatchedReturns: 1 })).toBe(gapsOf(raw) + 1);
  });

  it("returns 'low' when code suss didn't read sends a response", () => {
    const sent = twoPathRaw.branches[1] as RawBranch;
    const unread: RawBranch = {
      ...sent,
      terminal: {
        ...sent.terminal,
        statusCode: { type: "dynamic", sourceText: "res" },
        body: null,
        unreadSend: true,
      },
    };
    expect(assessConfidence({ ...baseRaw, branches: [unread] })).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "it sends its response through code suss didn't read",
    });
  });

  it("says how many returns went unread when it was more than one", () => {
    expect(assessConfidence({ ...baseRaw, unmatchedReturns: 3 }).reason).toBe(
      "3 of its returns don't match anything its pack reads",
    );
  });

  it("gives the first line of what stopped the read, cut to fit", () => {
    const failed = (readFailure: string) =>
      assessConfidence({ ...baseRaw, bodyContent: "statements", readFailure })
        .reason;

    expect(failed("boom\n  at line 3")).toBe(
      'reading its body failed with "boom"',
    );
    expect(failed("x".repeat(90))).toBe(
      `reading its body failed with "${"x".repeat(77)}..."`,
    );
  });

  it("returns 'high' for a body with nothing in it", () => {
    expect(assessConfidence({ ...baseRaw, bodyContent: "empty" })).toEqual({
      source: "inferred_static",
      level: "high",
    });
  });

  it("returns 'low' when there was no body to read", () => {
    expect(assessConfidence({ ...baseRaw, bodyContent: "absent" })).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "it is a declaration without a body to read",
    });
  });

  it("returns 'low' when the body is not in what was read", () => {
    expect(assessConfidence({ ...baseRaw, bodyContent: "elsewhere" })).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "its body is outside the code that was read",
    });
  });

  it("returns 'low' when a body full of work produced no transition", () => {
    expect(assessConfidence({ ...baseRaw, bodyContent: "statements" })).toEqual(
      {
        source: "inferred_static",
        level: "low",
        reason: "what its body does doesn't match anything its pack reads",
      },
    );
  });

  it("leaves a body full of work at 'high' once something matched", () => {
    const raw: RawCodeStructure = { ...twoPathRaw, bodyContent: "statements" };
    expect(assessConfidence(raw).level).toBe("high");
  });

  it("returns 'medium' when fewer than half of conditions are opaque", () => {
    const raw: RawCodeStructure = {
      ...baseRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "a",
              structured: {
                type: "truthinessCheck",
                subject: { type: "input", inputRef: "a", path: [] },
                negated: false,
              },
              polarity: "positive",
              source: "explicit",
            },
            {
              sourceText: "b",
              structured: {
                type: "truthinessCheck",
                subject: { type: "input", inputRef: "b", path: [] },
                negated: false,
              },
              polarity: "positive",
              source: "explicit",
            },
            {
              sourceText: "complex()",
              structured: {
                type: "opaque",
                sourceText: "complex()",
                reason: "complexExpression",
              },
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({ kind: "void" }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: false,
        },
      ],
    };
    expect(assessConfidence(raw)).toEqual({
      source: "inferred_static",
      level: "medium",
      reason:
        "suss could not read 1 of the 3 conditions it tests, such as `complex()`",
    });
  });

  it("counts a null-structured condition as opaque", () => {
    const raw: RawCodeStructure = {
      ...baseRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "mystery()",
              structured: null,
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({ kind: "void" }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: false,
        },
      ],
    };
    expect(assessConfidence(raw).level).toBe("low");
  });

  it("leaves out a condition the framework tests before the unit runs", () => {
    const raw: RawCodeStructure = {
      ...baseRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "request input fails validation",
              structured: null,
              polarity: "positive",
              source: "earlyThrow",
              testedByFramework: true,
            },
          ],
          terminal: makeTerminal({ kind: "response" }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: false,
        },
      ],
    };
    expect(assessConfidence(raw)).toEqual({
      source: "inferred_static",
      level: "high",
    });
  });
});

describe("detectGaps", () => {
  function sendTransition(
    messageBus: "activejob" | "aws_sqs",
    channel: string | null,
    callee: string | undefined,
  ): Transition {
    return {
      id: `t-${callee}`,
      conditions: [],
      output: { type: "void" },
      effects: [
        {
          type: "interaction",
          binding: messageBusBinding({
            recognition: "test",
            messageBus,
            channel,
          }),
          ...(callee === undefined ? {} : { callee }),
          interaction: { class: "message-send" },
        },
      ],
      location: { start: 1, end: 1 },
      isDefault: true,
    };
  }

  it("leaves a gap once for each call that enqueues a job nothing settled", () => {
    const raw: RawCodeStructure = { ...twoPathRaw, declaredContract: null };
    const gaps = detectGaps(
      raw,
      [
        sendTransition("activejob", null, "klass.perform_later"),
        sendTransition("activejob", null, "klass.perform_later"),
        sendTransition("activejob", "ReportJob", "ReportJob.perform_later"),
        sendTransition("aws_sqs", null, "client.send"),
      ],
      { gapHandling: "permissive" },
    );
    expect(gaps).toEqual([
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "klass.perform_later",
      }),
    ]);
  });

  it("says which boundary an unsettled enqueue was on when it recorded no call", () => {
    const raw: RawCodeStructure = { ...twoPathRaw, declaredContract: null };
    const gaps = detectGaps(
      raw,
      [sendTransition("activejob", null, undefined)],
      { gapHandling: "permissive" },
    );
    expect(gaps).toEqual([
      expect.objectContaining({ callee: expect.stringContaining("activejob") }),
    ]);
  });

  it("returns no gaps when there is no declared contract", () => {
    const raw: RawCodeStructure = { ...twoPathRaw, declaredContract: null };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });
    expect(gaps).toEqual([]);
  });

  it("says so when one return matched none of the terminals", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      unmatchedReturns: 1,
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.description).toContain("One return");
    expect(gaps[0]?.consequence).toBe("unknown");
  });

  it("counts them when several returns matched nothing", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      unmatchedReturns: 3,
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps[0]?.description).toContain("3 returns");
  });

  it("carries through what the reader could not make out about the boundary", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      unreadBinding: "The type whose field widget belongs to is not stated",
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.type).toBe("unreadOutcome");
    expect(gaps[0]?.description).toContain("widget");
  });

  it("gives the error once for a body that threw while it was read", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [],
      bodyContent: "statements",
      declaredContract: null,
      readFailure: 'Reading this unit\'s body failed with "boom"',
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps.map((g) => [g.type, g.description])).toEqual([
      ["unreadOutcome", 'Reading this unit\'s body failed with "boom"'],
    ]);
    expect(assessConfidence(raw).level).toBe("low");
  });

  it("states the reason on a reading the adapter handed over unread", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      readings: [
        unreadableReading("The path here is not a string literal", {
          start: 0,
          end: 4,
        }),
        ambiguousReading(["/a", "/b"], "Two routers mount this path", {
          start: 0,
          end: 4,
        }),
        writtenReading("/users", { start: 0, end: 4 }),
        absentReading,
      ],
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps.map((gap) => gap.description)).toEqual([
      "The path here is not a string literal",
      "Two routers mount this path",
    ]);
    expect(gaps.every((gap) => gap.type === "unreadOutcome")).toBe(true);
  });

  it("says so when there was no body behind the declaration", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      branches: [],
      bodyContent: "absent",
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.type).toBe("unreadOutcome");
    expect(gaps[0]?.description).toContain("without a body");
  });

  it("says so when the body is not in what was read", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      branches: [],
      bodyContent: "elsewhere",
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.type).toBe("unreadOutcome");
    expect(gaps[0]?.description).toContain("comes from outside");
  });

  it("says so when nothing in a body full of work matched", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      branches: [],
      bodyContent: "statements",
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.type).toBe("unreadOutcome");
    expect(gaps[0]?.description).toContain("not described here");
  });

  it("says nothing about a body with nothing in it", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      branches: [],
      bodyContent: "empty",
    };

    expect(detectGaps(raw, [], { gapHandling: "permissive" })).toEqual([]);
  });

  it("does not repeat itself when unmatched returns already said it", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      branches: [],
      bodyContent: "statements",
      unmatchedReturns: 2,
    };
    const gaps = detectGaps(raw, [], { gapHandling: "permissive" });

    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.description).toContain("2 returns");
  });

  it("stays quiet when every return matched", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      unmatchedReturns: 0,
    };

    expect(detectGaps(raw, [], { gapHandling: "permissive" })).toEqual([]);
  });

  it("says nothing at all when gaps are silenced", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      declaredContract: null,
      unmatchedReturns: 2,
    };

    expect(detectGaps(raw, [], { gapHandling: "silent" })).toEqual([]);
  });

  it("reports every declared response as never produced when the handler produces only a dynamic status code", () => {
    const summary = assembleSummary(
      {
        ...twoPathRaw,
        branches: [
          {
            conditions: [],
            terminal: makeTerminal({
              kind: "response",
              statusCode: { type: "dynamic", sourceText: "code" },
            }),
            effects: [],
            location: { start: 0, end: 0 },
            isDefault: true,
          },
        ],
        declaredContract: {
          framework: "ts-rest",
          responses: [{ statusCode: 200 }, { statusCode: 404 }],
        },
      },
      { gapHandling: "strict" },
    );
    const unproduced = summary.gaps.filter((g) =>
      g.description.includes("never produced"),
    );
    expect(unproduced).toHaveLength(2);
  });

  it("detects multiple concurrent gaps (declared 200,404,500 but only produces 200)", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [
        {
          conditions: [],
          terminal: makeTerminal({
            kind: "response",
            statusCode: { type: "literal", value: 200 },
          }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: true,
        },
      ],
      declaredContract: {
        framework: "ts-rest",
        responses: [
          { statusCode: 200 },
          { statusCode: 404 },
          { statusCode: 500 },
        ],
      },
    };
    const summary = assembleSummary(raw, { gapHandling: "strict" });
    const unproduced = summary.gaps.filter((g) =>
      g.description.includes("never produced"),
    );
    expect(unproduced).toHaveLength(2);
    const descriptions = unproduced.map((g) => g.description).join(", ");
    expect(descriptions).toContain("404");
    expect(descriptions).toContain("500");
  });

  it("detects both undeclared-production AND unproduced-declaration simultaneously", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw, // produces 404 and 200
      declaredContract: {
        framework: "ts-rest",
        responses: [{ statusCode: 200 }, { statusCode: 500 }],
      },
    };
    const summary = assembleSummary(raw, { gapHandling: "strict" });
    expect(summary.gaps).toHaveLength(2);
    expect(
      summary.gaps.some(
        (g) =>
          g.description.includes("500") &&
          g.description.includes("never produced"),
      ),
    ).toBe(true);
    expect(
      summary.gaps.some(
        (g) =>
          g.description.includes("404") &&
          g.description.includes("not declared"),
      ),
    ).toBe(true);
  });
});

describe("assembleSummary: multi-condition branches", () => {
  it("assembles a branch with 3+ conditions correctly", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "!id",
              structured: {
                type: "truthinessCheck",
                subject: { type: "input", inputRef: "id", path: [] },
                negated: true,
              },
              polarity: "negative",
              source: "earlyReturn",
            },
            {
              sourceText: "!user",
              structured: {
                type: "truthinessCheck",
                subject: {
                  type: "dependency",
                  name: "db.findById",
                  accessChain: [],
                },
                negated: true,
              },
              polarity: "negative",
              source: "earlyThrow",
            },
            {
              sourceText: "user.role === 'admin'",
              structured: {
                type: "comparison",
                left: {
                  type: "derived",
                  from: {
                    type: "dependency",
                    name: "db.findById",
                    accessChain: [],
                  },
                  derivation: { type: "propertyAccess", property: "role" },
                },
                op: "eq",
                right: { type: "literal", value: "admin" },
              },
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({
            kind: "response",
            statusCode: { type: "literal", value: 200 },
          }),
          effects: [],
          location: { start: 10, end: 15 },
          isDefault: false,
        },
      ],
    };
    const summary = assembleSummary(raw);
    const t = summary.transitions[0];
    expect(t.conditions).toHaveLength(3);
    expect(t.conditions[0].type).toBe("negation");
    expect(t.conditions[1].type).toBe("negation");
    expect(t.conditions[2].type).toBe("comparison");
  });

  it("handles negative polarity with structured predicate (not just null)", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "user.active",
              structured: {
                type: "truthinessCheck",
                subject: {
                  type: "derived",
                  from: { type: "input", inputRef: "user", path: [] },
                  derivation: { type: "propertyAccess", property: "active" },
                },
                negated: false,
              },
              polarity: "negative",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({
            kind: "response",
            statusCode: { type: "literal", value: 403 },
          }),
          effects: [],
          location: { start: 5, end: 8 },
          isDefault: false,
        },
      ],
    };
    const summary = assembleSummary(raw);
    const t = summary.transitions[0];
    expect(t.conditions[0].type).toBe("negation");
    if (t.conditions[0].type === "negation") {
      expect(t.conditions[0].operand.type).toBe("truthinessCheck");
    }
  });

  it("preserves compound predicates through assembly", () => {
    const raw: RawCodeStructure = {
      ...twoPathRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "a && b",
              structured: {
                type: "compound",
                op: "and",
                operands: [
                  {
                    type: "truthinessCheck",
                    subject: { type: "input", inputRef: "a", path: [] },
                    negated: false,
                  },
                  {
                    type: "truthinessCheck",
                    subject: { type: "input", inputRef: "b", path: [] },
                    negated: false,
                  },
                ],
              },
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({
            kind: "response",
            statusCode: { type: "literal", value: 200 },
          }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: false,
        },
      ],
    };
    const summary = assembleSummary(raw);
    expect(summary.transitions[0].conditions[0].type).toBe("compound");
  });
});

describe("assessConfidence: boundary cases", () => {
  const baseRaw: RawCodeStructure = {
    ...twoPathRaw,
    branches: [],
  };

  it("returns 'low' at exactly 50% opaque (boundary)", () => {
    const raw: RawCodeStructure = {
      ...baseRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "a",
              structured: {
                type: "truthinessCheck",
                subject: { type: "input", inputRef: "a", path: [] },
                negated: false,
              },
              polarity: "positive",
              source: "explicit",
            },
            {
              sourceText: "complex()",
              structured: {
                type: "opaque",
                sourceText: "complex()",
                reason: "complexExpression",
              },
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({ kind: "void" }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: false,
        },
      ],
    };
    expect(assessConfidence(raw).level).toBe("low");
  });

  it("returns 'medium' at just under 50% opaque", () => {
    const raw: RawCodeStructure = {
      ...baseRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "a",
              structured: {
                type: "truthinessCheck",
                subject: { type: "input", inputRef: "a", path: [] },
                negated: false,
              },
              polarity: "positive",
              source: "explicit",
            },
            {
              sourceText: "b",
              structured: {
                type: "truthinessCheck",
                subject: { type: "input", inputRef: "b", path: [] },
                negated: false,
              },
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({ kind: "void" }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: false,
        },
        {
          conditions: [
            {
              sourceText: "opaque()",
              structured: null,
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({ kind: "void" }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: false,
        },
      ],
    };
    expect(assessConfidence(raw).level).toBe("medium");
  });

  it("returns 'high' when all conditions are structured (zero opaque)", () => {
    const raw: RawCodeStructure = {
      ...baseRaw,
      branches: [
        {
          conditions: [
            {
              sourceText: "x > 0",
              structured: {
                type: "comparison",
                left: { type: "input", inputRef: "x", path: [] },
                op: "gt",
                right: { type: "literal", value: 0 },
              },
              polarity: "positive",
              source: "explicit",
            },
          ],
          terminal: makeTerminal({ kind: "void" }),
          effects: [],
          location: { start: 0, end: 0 },
          isDefault: false,
        },
      ],
    };
    expect(assessConfidence(raw).level).toBe("high");
  });
});

describe("throwHandedOn", () => {
  const branch = {
    terminal: makeTerminal({
      kind: "throw",
      exceptionType: "Gone",
      exceptionAncestry: { ancestors: ["Error"], incomplete: false },
    }),
  };

  it("says a throw a catch for its class passes to next is handed on", () => {
    expect(
      throwHandedOn(branch, [
        [{ clauses: [{ catches: ["Error"], handsOn: true }] }],
      ]),
    ).toBe(true);
  });

  it("says a throw a catch for another class passes to next is not", () => {
    expect(
      throwHandedOn(branch, [
        [{ clauses: [{ catches: ["TypeError"], handsOn: true }] }],
      ]),
    ).toBe(false);
  });
});
