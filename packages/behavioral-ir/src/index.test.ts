import { describe, expect, it } from "vitest";

import {
  type BehavioralSummary,
  BOUNDARY_ROLE,
  CATCH_ENTRY_TEXT,
  type CodeUnitKind,
  diffSummaries,
  type Finding,
  functionCallBinding,
  graphqlOperationBinding,
  graphqlResolverBinding,
  ioBinding,
  isCatchEntry,
  messageBusBinding,
  type Output,
  type Predicate,
  packageExportBinding,
  parseSummaries,
  parseSummary,
  renderTargetKey,
  restBinding,
  runtimeConfigBinding,
  safeParseSummaries,
  safeParseSummary,
  settlingSuffix,
  storageBinding,
  summaryIdentifier,
  summaryRef,
  type Transition,
  unsettledSummaryId,
} from "./index.js";

function makeSummary(transitions: Transition[]): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: "src/test.ts",
      range: { start: 1, end: 10 },
      exportName: "test",
    },
    identity: { name: "test", exportPath: ["test"], boundaryBinding: null },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function makeTransition(id: string, output: Output): Transition {
  return {
    id,
    conditions: [],
    output,
    effects: [],
    location: { start: 1, end: 5 },
    isDefault: false,
  };
}

describe("summaryRef", () => {
  it("names a summary by its file and its identity name", () => {
    expect(summaryRef(makeSummary([]))).toBe("src/test.ts::test");
  });

  it("takes the identity name rather than the export name", () => {
    const summary = makeSummary([]);
    summary.identity.name = "listUsers";
    expect(summaryRef(summary)).toBe("src/test.ts::listUsers");
  });

  it("ignores identity.id, so a rule written against file and name keeps matching", () => {
    const summary = makeSummary([]);
    summary.identity.id = "some-workspace::src/test.ts::test";
    expect(summaryRef(summary)).toBe("src/test.ts::test");
  });
});

describe("summaryIdentifier", () => {
  it("takes the id the producer settled when there is one", () => {
    const summary = makeSummary([]);
    summary.identity.id = "web::src/test.ts::test#GET /users";
    expect(summaryIdentifier(summary)).toBe(
      "web::src/test.ts::test#GET /users",
    );
  });

  it("falls back to the file and the export path a summary carries", () => {
    const summary = makeSummary([]);
    summary.identity.exportPath = ["routes", "listUsers"];
    expect(summaryIdentifier(summary)).toBe("src/test.ts::routes.listUsers");
  });

  it("falls back to the name when a summary reaches no export", () => {
    const summary = makeSummary([]);
    summary.identity.name = "listUsers";
    summary.identity.exportPath = null;
    expect(summaryIdentifier(summary)).toBe("src/test.ts::listUsers");
  });
});

describe("settlingSuffix", () => {
  it("is what settling appended after the id built from the summary's own fields", () => {
    const summary = makeSummary([]);
    summary.location.workspace = "web";
    summary.identity.id = "web::src/test.ts::test#fn:@suss/datalog::evaluate";
    expect(unsettledSummaryId(summary)).toBe("web::src/test.ts::test");
    expect(settlingSuffix(summary)).toBe("#fn:@suss/datalog::evaluate");
  });

  it("is empty when nothing was appended", () => {
    const summary = makeSummary([]);
    summary.identity.id = "src/test.ts::test";
    expect(settlingSuffix(summary)).toBe("");
  });

  it("still finds the suffix when the producer left the workspace off the id", () => {
    const summary = makeSummary([]);
    summary.location.workspace = "web";
    summary.identity.id = "src/test.ts::test@12";
    expect(settlingSuffix(summary)).toBe("@12");
  });

  it("is empty when the id was not built from the summary's fields at all", () => {
    const summary = makeSummary([]);
    summary.identity.id = "something-else";
    expect(settlingSuffix(summary)).toBe("");
  });
});

describe("diffSummaries", () => {
  it("returns empty arrays for identical summaries", () => {
    const t = makeTransition("t1", {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    });
    const summary = makeSummary([t]);
    const diff = diffSummaries(summary, summary);
    expect(diff.addedTransitions).toHaveLength(0);
    expect(diff.removedTransitions).toHaveLength(0);
    expect(diff.changedTransitions).toHaveLength(0);
  });

  it("ignores a transition that only moved in the file", () => {
    // Adding a comment above a handler shifts every offset in it. A
    // diff that reports that says a route changed when it did not, and
    // whoever gates a review on the diff learns to ignore it.
    const output: Output = {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    };
    const before = makeSummary([makeTransition("t1", output)]);
    const after = makeSummary([
      { ...makeTransition("t1", output), location: { start: 41, end: 45 } },
    ]);
    const diff = diffSummaries(before, after);
    expect(diff.changedTransitions).toHaveLength(0);
    expect(diff.addedTransitions).toHaveLength(0);
    expect(diff.removedTransitions).toHaveLength(0);
  });

  it("ignores a change in how many types a receiver may be, and reports one in what the call may run", () => {
    const savesThrough = (receiverTypes: number, may: string[]) =>
      makeSummary([
        {
          ...makeTransition("t1", { type: "void" }),
          effects: [
            {
              type: "invocation",
              callee: "s.store.Save",
              args: [],
              async: false,
              possibleSummaries: may,
              receiverTypes,
            },
          ],
        },
      ]);
    const before = savesThrough(2, ["Mem.Save", "Pg.Save"]);

    expect(
      diffSummaries(before, savesThrough(3, ["Mem.Save", "Pg.Save"]))
        .changedTransitions,
    ).toEqual([]);
    expect(
      diffSummaries(
        before,
        savesThrough(3, ["Fake.Save", "Mem.Save", "Pg.Save"]),
      ).changedTransitions,
    ).toHaveLength(1);
  });

  it("reports a transition that moved and also changed", () => {
    const before = makeSummary([
      makeTransition("t1", {
        type: "response",
        statusCode: { type: "literal", value: 200 },
        body: null,
        headers: {},
      }),
    ]);
    const after = makeSummary([
      {
        ...makeTransition("t1", {
          type: "response",
          statusCode: { type: "literal", value: 204 },
          body: null,
          headers: {},
        }),
        location: { start: 41, end: 45 },
      },
    ]);
    expect(diffSummaries(before, after).changedTransitions).toHaveLength(1);
  });

  it("detects an added transition", () => {
    const t1 = makeTransition("t1", {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    });
    const t2 = makeTransition("t2", {
      type: "response",
      statusCode: { type: "literal", value: 404 },
      body: null,
      headers: {},
    });
    const before = makeSummary([t1]);
    const after = makeSummary([t1, t2]);
    const diff = diffSummaries(before, after);
    expect(diff.addedTransitions).toHaveLength(1);
    expect(diff.addedTransitions[0].id).toBe("t2");
    expect(diff.removedTransitions).toHaveLength(0);
    expect(diff.changedTransitions).toHaveLength(0);
  });

  it("detects a removed transition", () => {
    const t1 = makeTransition("t1", {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    });
    const t2 = makeTransition("t2", {
      type: "response",
      statusCode: { type: "literal", value: 404 },
      body: null,
      headers: {},
    });
    const before = makeSummary([t1, t2]);
    const after = makeSummary([t1]);
    const diff = diffSummaries(before, after);
    expect(diff.removedTransitions).toHaveLength(1);
    expect(diff.removedTransitions[0].id).toBe("t2");
    expect(diff.addedTransitions).toHaveLength(0);
    expect(diff.changedTransitions).toHaveLength(0);
  });

  it("detects a changed transition (same id, different output)", () => {
    const t1 = makeTransition("t1", {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    });
    const t1changed = makeTransition("t1", {
      type: "response",
      statusCode: { type: "literal", value: 201 },
      body: null,
      headers: {},
    });
    const before = makeSummary([t1]);
    const after = makeSummary([t1changed]);
    const diff = diffSummaries(before, after);
    expect(diff.changedTransitions).toHaveLength(1);
    expect(diff.changedTransitions[0].before.id).toBe("t1");
    expect(diff.changedTransitions[0].after.id).toBe("t1");
    expect(diff.addedTransitions).toHaveLength(0);
    expect(diff.removedTransitions).toHaveLength(0);
  });

  it("reports a transition whose guard changed as changed, not as removed and added", () => {
    const created: Output = {
      type: "response",
      statusCode: { type: "literal", value: 201 },
      body: null,
      headers: {},
    };
    const nameCheck: Predicate = {
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "name" },
      negated: true,
    };
    const t1 = { ...makeTransition("post:201:aaa", created), isDefault: true };
    const t1guarded = {
      ...makeTransition("post:201:bbb", created),
      conditions: [nameCheck],
      isDefault: true,
    };
    const diff = diffSummaries(makeSummary([t1]), makeSummary([t1guarded]));
    expect(diff.addedTransitions).toHaveLength(0);
    expect(diff.removedTransitions).toHaveLength(0);
    expect(diff.changedTransitions).toHaveLength(1);
    expect(diff.changedTransitions[0].before.id).toBe("post:201:aaa");
    expect(diff.changedTransitions[0].after.id).toBe("post:201:bbb");
  });

  it("keeps a new id as added when nothing removed produces the same thing", () => {
    const ok = makeTransition("get:200:aaa", {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    });
    const gone = makeTransition("get:410:aaa", {
      type: "response",
      statusCode: { type: "literal", value: 410 },
      body: null,
      headers: {},
    });
    const okGuarded = { ...ok, id: "get:200:bbb" };
    const diff = diffSummaries(
      makeSummary([ok, gone]),
      makeSummary([okGuarded]),
    );
    expect(diff.changedTransitions).toHaveLength(1);
    expect(diff.changedTransitions[0].after.id).toBe("get:200:bbb");
    expect(diff.removedTransitions.map((t) => t.id)).toEqual(["get:410:aaa"]);
    expect(diff.addedTransitions).toHaveLength(0);
  });

  it("Predicate discriminated union narrows correctly", () => {
    const pred: Predicate = {
      type: "nullCheck",
      subject: { type: "unresolved", sourceText: "x" },
      negated: false,
    };
    if (pred.type === "nullCheck") {
      expect(pred.negated).toBe(false);
    } else {
      throw new Error("unexpected predicate type");
    }
  });

  it("Output discriminated union narrows correctly", () => {
    const output: Output = {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    };
    if (output.type === "response") {
      expect(output.statusCode).toBeDefined();
      expect(output.headers).toBeDefined();
    } else {
      throw new Error("unexpected output type");
    }
  });

  it("Output.response statusCode can be a dynamic ValueRef", () => {
    const output: Output = {
      type: "response",
      statusCode: { type: "unresolved", sourceText: "statusVar" },
      body: null,
      headers: {},
    };
    expect(output.type).toBe("response");
    if (output.type === "response") {
      expect(output.statusCode?.type).toBe("unresolved");
    }
  });

  it("Finding discriminated union narrows on kind and severity", () => {
    const finding: Finding = {
      kind: "unhandledProviderCase",
      boundary: {
        transport: "http",
        semantics: { name: "function-call" },
        recognition: "ts-rest",
      },
      provider: {
        summary: "src/handlers/users.ts::getUser",
        transitionId: "t-200",
        location: {
          file: "src/handlers/users.ts",
          range: { start: 1, end: 20 },
          exportName: "getUser",
        },
      },
      consumer: {
        summary: "src/ui/user-page.ts::UserPage",
        location: {
          file: "src/ui/user-page.ts",
          range: { start: 10, end: 40 },
          exportName: "UserPage",
        },
      },
      description: "Provider returns 200 but no consumer branch reads it",
      severity: "error",
    };
    expect(finding.kind).toBe("unhandledProviderCase");
    expect(finding.consumer.transitionId).toBeUndefined();
    expect(finding.provider.transitionId).toBe("t-200");
  });
});

// ---------------------------------------------------------------------------
// Schema validation (zod-based)
// ---------------------------------------------------------------------------

describe("BehavioralSummaryArraySchema", () => {
  it("validates a minimal summary array", () => {
    const summaries: BehavioralSummary[] = [
      makeSummary([
        makeTransition("t1", {
          type: "response",
          statusCode: { type: "literal", value: 200 },
          body: null,
          headers: {},
        }),
      ]),
    ];
    const result = safeParseSummaries(summaries);
    if (!result.success) {
      console.error(JSON.stringify(result.error.issues, null, 2));
    }
    expect(result.success).toBe(true);
  });

  it("validates a summary with all predicate types", () => {
    const t: Transition = {
      id: "complex",
      conditions: [
        {
          type: "nullCheck",
          subject: { type: "input", inputRef: "user", path: [] },
          negated: false,
        },
        {
          type: "truthinessCheck",
          subject: {
            type: "derived",
            from: { type: "dependency", name: "db.find", accessChain: [] },
            derivation: { type: "propertyAccess", property: "deletedAt" },
          },
          negated: true,
        },
        {
          type: "comparison",
          left: { type: "input", inputRef: "status", path: [] },
          op: "eq",
          right: { type: "literal", value: 200 },
        },
        {
          type: "typeCheck",
          subject: { type: "unresolved", sourceText: "err" },
          expectedType: "HttpError",
        },
        {
          type: "propertyExists",
          subject: { type: "input", inputRef: "body", path: [] },
          property: "email",
          negated: false,
        },
        {
          type: "compound",
          op: "or",
          operands: [
            {
              type: "comparison",
              left: { type: "input", inputRef: "x", path: [] },
              op: "eq",
              right: { type: "literal", value: 1 },
            },
            {
              type: "comparison",
              left: { type: "input", inputRef: "x", path: [] },
              op: "eq",
              right: { type: "literal", value: 2 },
            },
          ],
        },
        {
          type: "negation",
          operand: {
            type: "call",
            callee: "isValid",
            args: [{ type: "input", inputRef: "data", path: [] }],
          },
        },
        {
          type: "opaque",
          sourceText: "complexExpr()",
          reason: "complexExpression",
        },
      ],
      output: {
        type: "response",
        statusCode: { type: "literal", value: 404 },
        body: {
          type: "record",
          properties: {
            error: { type: "literal", value: "not found" },
            code: { type: "integer" },
          },
        },
        headers: {},
      },
      effects: [
        { type: "mutation", target: "users", operation: "delete" },
        { type: "invocation", callee: "logger.warn", args: [], async: false },
      ],
      location: { start: 10, end: 30 },
      isDefault: false,
    };

    const summaries: BehavioralSummary[] = [makeSummary([t])];
    const result = safeParseSummaries(summaries);
    if (!result.success) {
      console.error(JSON.stringify(result.error.issues, null, 2));
    }
    expect(result.success).toBe(true);
  });

  it("validates a summary with metadata and expectedInput", () => {
    const t: Transition = {
      id: "client-branch",
      conditions: [],
      output: { type: "return", value: null },
      effects: [],
      location: { start: 1, end: 5 },
      isDefault: true,
      expectedInput: {
        type: "record",
        properties: { name: { type: "unknown" } },
      },
    };

    const summaries: BehavioralSummary[] = [
      {
        kind: "client",
        location: {
          file: "consumer.ts",
          range: { start: 1, end: 10 },
          exportName: "loadUser",
        },
        identity: {
          name: "loadUser",
          exportPath: ["loadUser"],
          boundaryBinding: {
            transport: "http",
            semantics: { name: "rest", method: "GET", path: "/users/:id" },
            recognition: "fetch",
          },
        },
        inputs: [],
        transitions: [t],
        gaps: [],
        confidence: { source: "inferred_static", level: "high" },
        metadata: {
          http: {
            declaredContract: {
              framework: "ts-rest",
              responses: [{ statusCode: 200 }, { statusCode: 404 }],
            },
          },
        },
      },
    ];

    const result = safeParseSummaries(summaries);
    if (!result.success) {
      console.error(JSON.stringify(result.error.issues, null, 2));
    }
    expect(result.success).toBe(true);
  });

  it("validates a transition with per-transition metadata", () => {
    const t: Transition = {
      id: "platform-401",
      conditions: [
        {
          type: "opaque",
          sourceText: "platform:apiGateway:authorization.denied",
          reason: "externalFunction",
        },
      ],
      output: {
        type: "response",
        statusCode: { type: "literal", value: 401 },
        body: null,
        headers: {},
      },
      effects: [],
      location: { start: 0, end: 0 },
      isDefault: false,
      confidence: { source: "derived", level: "high" },
      metadata: {
        source: "aws::apigateway::method.authorization",
        configRef: "template.yaml#/Resources/Auth",
        causes: ["iam-authorizer", "api-key"],
      },
    };

    const summaries: BehavioralSummary[] = [makeSummary([t])];
    const result = safeParseSummaries(summaries);
    if (!result.success) {
      console.error(JSON.stringify(result.error.issues, null, 2));
    }
    expect(result.success).toBe(true);
  });

  it("rejects invalid data", () => {
    expect(safeParseSummaries([{ kind: "invalid" }]).success).toBe(false);
    expect(safeParseSummaries("not an array").success).toBe(false);
    expect(safeParseSummaries([{ kind: "handler" }]).success).toBe(false);
  });

  it("parseSummary throws on invalid; safeParseSummary surfaces issues", () => {
    expect(() => parseSummary({ kind: "bogus" })).toThrow();
    const result = safeParseSummary({ kind: "bogus" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.length).toBeGreaterThan(0);
    }
  });

  it("parseSummaries returns the typed array on success", () => {
    const minimal = makeSummary([
      makeTransition("t1", {
        type: "response",
        statusCode: { type: "literal", value: 200 },
        body: null,
        headers: {},
      }),
    ]);
    const parsed = parseSummaries([minimal]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].kind).toBe("handler");
  });

  it("parseSummaries takes an exit, and refuses a stream write that does not say where it was written", () => {
    const write = {
      type: "interaction",
      binding: ioBinding({ recognition: "test", target: "stdout" }),
      interaction: { class: "stream-write", payload: null, serialized: "text" },
    } as const;
    const summary = (groupId?: string) => {
      const exits = makeTransition("t1", {
        type: "exit",
        code: { type: "literal", value: 1 },
      });
      exits.effects = [
        { ...write, ...(groupId === undefined ? {} : { groupId }) },
      ];
      return makeSummary([exits]);
    };
    expect(() => parseSummaries([summary("4:3")])).not.toThrow();
    expect(() => parseSummaries([summary()])).toThrow(/groupId/);
  });
});

describe("binding constructors", () => {
  it("restBinding uppercases method and omits declaredResponses when absent", () => {
    const b = restBinding({
      transport: "http",
      method: "get",
      path: "/x",
      recognition: "axios",
    });
    expect(b).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/x" },
      recognition: "axios",
    });
  });

  it("restBinding preserves declaredResponses when given", () => {
    const b = restBinding({
      transport: "http",
      method: "GET",
      path: "/x",
      recognition: "openapi",
      declaredResponses: [200, 404],
    });
    if (b.semantics.name !== "rest") {
      throw new Error("expected rest semantics");
    }
    expect(b.semantics.declaredResponses).toEqual([200, 404]);
  });

  it("functionCallBinding emits function-call semantics with optional fields", () => {
    const base = functionCallBinding({
      transport: "in-process",
      recognition: "react",
    });
    expect(base.semantics).toEqual({ name: "function-call" });

    const withModule = functionCallBinding({
      transport: "in-process",
      recognition: "react",
      module: "./Button",
      exportName: "Button",
    });
    expect(withModule.semantics).toEqual({
      name: "function-call",
      module: "./Button",
      exportName: "Button",
    });

    const withPackage = functionCallBinding({
      transport: "in-process",
      recognition: "package-exports:@suss/behavioral-ir",
      package: "@suss/behavioral-ir",
      exportPath: ["parseSummary"],
    });
    expect(withPackage.semantics).toEqual({
      name: "function-call",
      package: "@suss/behavioral-ir",
      exportPath: ["parseSummary"],
    });
  });

  it("packageExportBinding wraps function-call with package identity", () => {
    const b = packageExportBinding({
      recognition: "package-exports:@suss/behavioral-ir",
      packageName: "@suss/behavioral-ir",
      exportPath: ["schemas", "BehavioralSummarySchema"],
    });
    expect(b).toEqual({
      transport: "in-process",
      semantics: {
        name: "function-call",
        package: "@suss/behavioral-ir",
        exportPath: ["schemas", "BehavioralSummarySchema"],
      },
      recognition: "package-exports:@suss/behavioral-ir",
    });
  });

  it("graphqlResolverBinding emits typeName + fieldName", () => {
    const b = graphqlResolverBinding({
      transport: "http",
      recognition: "apollo",
      typeName: "Query",
      fieldName: "users",
    });
    expect(b).toEqual({
      transport: "http",
      semantics: {
        name: "graphql-resolver",
        typeName: "Query",
        fieldName: "users",
      },
      recognition: "apollo",
    });
  });

  it("graphqlOperationBinding records operation type; operationName optional", () => {
    const anon = graphqlOperationBinding({
      transport: "http",
      recognition: "apollo-client",
      operationType: "mutation",
    });
    expect(anon.semantics).toEqual({
      name: "graphql-operation",
      operationType: "mutation",
    });

    const named = graphqlOperationBinding({
      transport: "http",
      recognition: "apollo-client",
      operationType: "query",
      operationName: "GetUser",
    });
    expect(named.semantics).toEqual({
      name: "graphql-operation",
      operationType: "query",
      operationName: "GetUser",
    });
  });

  it("runtimeConfigBinding records deploymentTarget + instanceName under transport=os", () => {
    const b = runtimeConfigBinding({
      recognition: "cloudformation",
      deploymentTarget: "lambda",
      instanceName: "MyFunction",
    });
    expect(b).toEqual({
      transport: "os",
      semantics: {
        name: "runtime-config",
        deploymentTarget: "lambda",
        instanceName: "MyFunction",
      },
      recognition: "cloudformation",
    });
  });

  it("storageBinding uses storageSystem as transport", () => {
    const b = storageBinding({
      recognition: "prisma",
      storageSystem: "postgresql",
      scope: "default",
      container: "User",
    });
    expect(b).toEqual({
      transport: "postgresql",
      semantics: {
        name: "storage",
        storageSystem: "postgresql",
        scope: "default",
        container: "User",
        accessPath: null,
      },
      recognition: "prisma",
    });
  });

  it("messageBusBinding uses messageBus as transport and channel as identity", () => {
    const b = messageBusBinding({
      recognition: "sqs-recognizer",
      messageBus: "aws_sqs",
      channel: "OrdersQueue",
    });
    expect(b).toEqual({
      transport: "aws_sqs",
      semantics: {
        name: "message-bus",
        messageBus: "aws_sqs",
        channel: "OrdersQueue",
      },
      recognition: "sqs-recognizer",
    });
  });
});

describe("BOUNDARY_ROLE", () => {
  it("classifies every CodeUnitKind", () => {
    const allKinds: CodeUnitKind[] = [
      "handler",
      "loader",
      "action",
      "component",
      "hook",
      "middleware",
      "resolver",
      "consumer",
      "client",
      "worker",
      "library",
      "caller",
    ];
    for (const kind of allKinds) {
      expect(BOUNDARY_ROLE[kind]).toMatch(/^(provider|consumer)$/);
    }
  });

  it("classifies non-HTTP provider kinds (worker, component, hook, library) as providers", () => {
    expect(BOUNDARY_ROLE.worker).toBe("provider");
    expect(BOUNDARY_ROLE.component).toBe("provider");
    expect(BOUNDARY_ROLE.hook).toBe("provider");
    expect(BOUNDARY_ROLE.library).toBe("provider");
  });

  it("classifies client, consumer, and caller as consumers", () => {
    expect(BOUNDARY_ROLE.client).toBe("consumer");
    expect(BOUNDARY_ROLE.consumer).toBe("consumer");
    expect(BOUNDARY_ROLE.caller).toBe("consumer");
  });
});

describe("isCatchEntry", () => {
  it("tells the condition of a catch from another one suss couldn't parse", () => {
    const opaque = (sourceText: string): Predicate => ({
      type: "opaque",
      sourceText,
      reason: "unsupportedSyntax",
    });

    expect(isCatchEntry(opaque(CATCH_ENTRY_TEXT))).toBe(true);
    expect(isCatchEntry(opaque("caught"))).toBe(false);
  });
});

describe("render-tree summaries", () => {
  // Parses a component summary whose render output has a full `root`
  // tree, exercising RenderNodeSchema across all four node variants
  // (element with attrs + children, text, expression, and a conditional
  // with a null else-branch).
  const renderSummary = {
    kind: "component",
    location: {
      file: "Card.tsx",
      range: { start: 1, end: 12 },
      exportName: "Card",
    },
    identity: {
      name: "Card",
      exportPath: null,
      boundaryBinding: functionCallBinding({
        transport: "in-process",
        recognition: "react",
        exportName: "Card",
      }),
    },
    inputs: [],
    transitions: [
      {
        id: "t0",
        conditions: [],
        output: {
          type: "render",
          component: "Card",
          props: { title: "x" },
          root: {
            type: "element",
            tag: "div",
            attrs: { className: '"card"' },
            children: [
              { type: "text", value: "Hello" },
              { type: "expression", sourceText: "count" },
              {
                type: "conditional",
                condition: "open",
                whenTrue: { type: "element", tag: "span", children: [] },
                whenFalse: null,
              },
            ],
          },
        },
        effects: [],
        location: { start: 1, end: 12 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };

  it("parses a render output with a nested render tree", () => {
    const parsed = parseSummary(renderSummary);
    const out = parsed.transitions[0].output;
    expect(out.type).toBe("render");
    if (out.type !== "render") {
      return;
    }
    expect(out.root?.type).toBe("element");
  });

  it("rejects a render tree with an unknown node type", () => {
    const bad = structuredClone(renderSummary);
    // @ts-expect-error deliberately invalid node variant
    bad.transitions[0].output.root.children[0] = { type: "marquee" };
    expect(() => parseSummary(bad)).toThrow();
  });
});

describe("renderTargetKey", () => {
  it("keys a workspace, a file and a spelling with a separator no path contains", () => {
    expect(renderTargetKey("web", "src/a b.tsx", "Card")).toBe(
      "web\u0000src/a b.tsx\u0000Card",
    );
    expect(renderTargetKey("web", "src/a.tsx", "Widgets.Card")).not.toBe(
      renderTargetKey("web", "src/a.tsx Widgets", "Card"),
    );
  });

  it("tells apart two packages with the same file", () => {
    expect(renderTargetKey("admin", "src/Box.tsx", "Box")).not.toBe(
      renderTargetKey("signup", "src/Box.tsx", "Box"),
    );
  });
});
