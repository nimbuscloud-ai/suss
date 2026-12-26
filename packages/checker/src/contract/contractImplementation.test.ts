import { describe, expect, it } from "vitest";

import {
  readHttpMetadata,
  restBinding,
  withHttpMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import {
  recordBody,
  response,
  transition,
  unreadOutcomeGap,
} from "../__fixtures__/pairs.js";
import { HIGH_CONFIDENCE } from "../confidence.js";
import { checkAll } from "../index.js";
import { checkContractImplementation } from "./contractImplementation.js";

import type {
  BehavioralSummary,
  Finding,
  Predicate,
  Transition,
  TypeShape,
  UnreadRecord,
  ValueRef,
} from "@suss/behavioral-ir";
import type { ComparedPair } from "../pairing/comparedPair.js";

function document(
  method: string,
  path: string,
  responses: Array<{ statusCode: number; body?: TypeShape }>,
): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: "openapi:openapi.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: `${method} ${path}`,
      exportPath: null,
      boundaryBinding: restBinding({
        transport: "http",
        method,
        path,
        recognition: "openapi",
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "derived", level: "high" },
    metadata: {
      http: {
        declaredContract: {
          framework: "openapi",
          provenance: "derived",
          responses: responses.map((r) => ({
            statusCode: r.statusCode,
            body: r.body ?? null,
          })),
        },
      },
    },
  };
}

function handler(
  method: string,
  path: string,
  transitions: Transition[],
): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: "src/app.ts",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: `${method} ${path}`,
      exportPath: null,
      boundaryBinding: restBinding({
        transport: "http",
        method,
        path,
        recognition: "hono",
      }),
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function withOwnContract(
  summary: BehavioralSummary,
  statuses: number[],
): BehavioralSummary {
  return {
    ...summary,
    metadata: withHttpMetadata(summary.metadata, {
      ...readHttpMetadata(summary),
      declaredContract: {
        framework: "hono-openapi",
        provenance: "independent",
        responses: statuses.map((statusCode) => ({ statusCode })),
      },
    }),
  };
}

describe("checkContractImplementation", () => {
  it("reports a status the handler produces that the document leaves out as an error", () => {
    const findings = checkContractImplementation([
      document("POST", "/users", [{ statusCode: 201 }]),
      handler("POST", "/users", [
        transition("t-422", { output: response(422) }),
        transition("t-201", { output: response(201), isDefault: true }),
      ]),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("providerContractViolation");
    expect(findings[0].severity).toBe("error");
    expect(findings[0].description).toBe(
      "Handler produces status 422 which the openapi document does not declare",
    );
    expect(findings[0].provider.location.file).toBe("src/app.ts");
    expect(findings[0].consumer.location.file).toBe("openapi:openapi.yaml");
  });

  it("reports a declared status no path produces as a warning", () => {
    const findings = checkContractImplementation([
      document("GET", "/users/{id}", [
        { statusCode: 200 },
        { statusCode: 410 },
      ]),
      handler("GET", "/users/{id}", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].description).toBe(
      "The openapi document declares response 410, and the handler has no path that produces it",
    );
  });

  it("gives a declared status no path produces low confidence when suss threw on a function", () => {
    const summaries = [
      document("GET", "/users/{id}", [
        { statusCode: 200 },
        { statusCode: 410 },
      ]),
      handler("GET", "/users/{id}", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ];
    const confidences = (unread: UnreadRecord) =>
      checkAll(summaries, { unread }).findings.map(
        ({ description, severity, confidence }) => ({
          description,
          severity,
          confidence,
        }),
      );
    const neverSent = {
      description:
        "The openapi document declares response 410, and the handler has no path that produces it",
      severity: "warning",
    };
    expect(confidences([])).toEqual([
      { ...neverSent, confidence: HIGH_CONFIDENCE },
    ]);

    expect(
      confidences([
        {
          kind: "functionThrew",
          directory: ".",
          files: ["src/users.ts"],
          sides: [],
          name: "findUser",
          line: 12,
          missing: "body",
          message: "Debug Failure.",
        },
      ]),
    ).toEqual([
      {
        ...neverSent,
        confidence: {
          level: "low",
          reasons: [
            "suss didn't read what findUser does at src/users.ts:12, because suss threw an error on it: Debug Failure, and what this finding says is missing could be in it",
          ],
        },
      },
    ]);
  });

  it("leaves a declared status alone when the handler's own code declares it too", () => {
    const base = handler("GET", "/users/{id}", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const findings = checkContractImplementation([
      document("GET", "/users/{id}", [
        { statusCode: 200 },
        { statusCode: 400 },
        { statusCode: 410 },
      ]),
      {
        ...base,
        metadata: withHttpMetadata(base.metadata, { declaredStatuses: [400] }),
      },
    ]);
    expect(findings.map((finding) => finding.description)).toEqual([
      "The openapi document declares response 410, and the handler has no path that produces it",
    ]);
  });

  it("compares a handler with the document when the two name the parameter differently", () => {
    const compared: ComparedPair[] = [];
    const findings = checkContractImplementation(
      [
        document("DELETE", "/teams/{team_id}", [{ statusCode: 204 }]),
        handler("DELETE", "/teams/:id", [
          transition("t-200", { output: response(200), isDefault: true }),
        ]),
      ],
      compared,
    );
    expect(findings.map((finding) => finding.description)).toEqual([
      "Handler produces status 200 which the openapi document does not declare",
      "The openapi document declares response 204, and the handler has no path that produces it",
    ]);
    expect(compared.map((pair) => pair.key)).toEqual(["DELETE /teams/{id}"]);
  });

  it("holds back a finding only one of two functions serving an operation shows", () => {
    const v1 = handler("GET", "/invoices/:id", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const v2 = handler("GET", "/invoices/:id", [
      transition("t-201", { output: response(201), isDefault: true }),
    ]);
    const findings = checkContractImplementation([
      document("GET", "/invoices/{invoice_id}", [{ statusCode: 200 }]),
      v1,
      {
        ...v2,
        location: { ...v2.location, file: "src/invoicesV2.ts" },
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("judges only the function an operation is named after when two serve its route", () => {
    const named = (summary: BehavioralSummary, name: string, file: string) => ({
      ...summary,
      identity: { ...summary.identity, name },
      location: { ...summary.location, file },
    });
    const v1 = named(
      handler("GET", "/invoices/:id", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      "InvoicesController_v1.getInvoice",
      "src/v1.ts",
    );
    const v2 = named(
      handler("GET", "/invoices/:id", [
        transition("t-201", { output: response(201), isDefault: true }),
      ]),
      "InvoicesController_v2.getInvoice",
      "src/v2.ts",
    );
    const spec = {
      ...document("GET", "/invoices/{invoice_id}", [{ statusCode: 200 }]),
    };
    const findings = checkContractImplementation([
      {
        ...spec,
        identity: {
          ...spec.identity,
          name: "InvoicesController_v2_getInvoice",
        },
      },
      v1,
      v2,
    ]);
    expect(
      findings.map((f) => [f.provider.location.file, f.description]),
    ).toEqual([
      [
        "src/v2.ts",
        "Handler produces status 201 which the openapi document does not declare",
      ],
      [
        "src/v2.ts",
        "The openapi document declares response 200, and the handler has no path that produces it",
      ],
    ]);
  });

  it("reports a finding every function serving an operation shows, once for each", () => {
    // Whichever version the document describes, neither ever sends its 410.
    const v1 = handler("GET", "/invoices/:id", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const v2 = {
      ...handler("GET", "/invoices/:id", [
        transition("t-404", { output: response(404) }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      location: { ...v1.location, file: "src/invoicesV2.ts" },
    };
    const compared: ComparedPair[] = [];
    const findings = checkContractImplementation(
      [
        document("GET", "/invoices/{invoice_id}", [
          { statusCode: 200 },
          { statusCode: 404 },
          { statusCode: 410 },
        ]),
        v1,
        v2,
      ],
      compared,
    );
    expect(
      findings.map((f) => [f.provider.location.file, f.description]),
    ).toEqual([
      [
        "src/app.ts",
        "The openapi document declares response 410, and the handler has no path that produces it",
      ],
      [
        "src/invoicesV2.ts",
        "The openapi document declares response 410, and the handler has no path that produces it",
      ],
    ]);
    expect(compared).toHaveLength(2);
  });

  it("compares one function registered under two paths that key alike", () => {
    const listed = handler("GET", "/invoices", [
      transition("t-201", { output: response(201), isDefault: true }),
    ]);
    const findings = checkContractImplementation([
      document("GET", "/invoices", [{ statusCode: 200 }]),
      listed,
      {
        ...listed,
        identity: { ...listed.identity, name: "GET /invoices/" },
      },
    ]);
    expect(findings.map((finding) => finding.description)).toContain(
      "Handler produces status 201 which the openapi document does not declare",
    );
  });

  it("leaves a declared 5XX alone when the handler never produces it", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 500 }]),
      handler("GET", "/users", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(findings).toEqual([]);
  });

  it("compares the body the handler returns with the declared schema", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [
        { statusCode: 200, body: recordBody("id", "name") },
      ]),
      handler("GET", "/users", [
        transition("t-200", {
          output: response(200, recordBody("id")),
          isDefault: true,
        }),
      ]),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("providerContractViolation");
    expect(findings[0].description).toBe(
      "Handler returns a body on status 200 that does not match the declared schema: name: the code leaves it out, and the declared schema requires a value whose type suss could not read",
    );
  });

  it("names the field where the code may return null, and gives each handler returning that model one cause", () => {
    const courier: TypeShape = {
      type: "record",
      properties: { id: { type: "integer" } },
    };
    const parcel = (courierShape: TypeShape): TypeShape => ({
      type: "record",
      properties: { id: { type: "integer" }, courier: courierShape },
    });
    const returnsParcel = (path: string) =>
      handler("GET", path, [
        transition("t-200", {
          output: response(
            200,
            parcel({ type: "union", variants: [courier, { type: "null" }] }),
          ),
          isDefault: true,
        }),
      ]);
    const findings = checkContractImplementation([
      document("GET", "/parcels/{id}", [
        { statusCode: 200, body: parcel(courier) },
      ]),
      document("GET", "/parcels/latest", [
        { statusCode: 200, body: parcel(courier) },
      ]),
      returnsParcel("/parcels/{id}"),
      returnsParcel("/parcels/latest"),
    ]);

    expect(findings.map((f) => f.description)).toEqual([
      "Handler returns a body on status 200 that does not match the declared schema: courier: the code may return null, and the declared schema says an object",
      "Handler returns a body on status 200 that does not match the declared schema: courier: the code may return null, and the declared schema says an object",
    ]);
    const [first, second] = findings.map((f) => f.causes);
    expect(first).toHaveLength(1);
    expect(first).toEqual(second);
  });

  it("keeps an enum compared with a value suss could not evaluate an error, marked low", () => {
    const status: TypeShape = {
      type: "union",
      variants: [
        { type: "literal", value: "queued" },
        { type: "literal", value: "sent" },
      ],
    };
    const findings = checkContractImplementation([
      document("GET", "/labels", [
        {
          statusCode: 200,
          body: { type: "record", properties: { status } },
        },
      ]),
      handler("GET", "/labels", [
        transition("t-200", {
          output: response(200, {
            type: "record",
            properties: { status: { type: "text" } },
          }),
          isDefault: true,
        }),
      ]),
    ]);

    expect(findings.map((f) => [f.severity, f.confidence])).toEqual([
      [
        "error",
        {
          level: "low",
          reasons: [
            "suss could not evaluate the value the code returns at status, so it may be one the declared schema allows",
          ],
        },
      ],
    ]);
  });

  it("says nothing when the handler matches the document", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 404 }]),
      handler("GET", "/users", [
        transition("t-404", { output: response(404) }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(findings).toEqual([]);
  });

  it("skips a handler that has a contract of its own", () => {
    const findings = checkContractImplementation([
      document("POST", "/users", [{ statusCode: 201 }]),
      withOwnContract(
        handler("POST", "/users", [
          transition("t-422", { output: response(422) }),
          transition("t-201", { output: response(201), isDefault: true }),
        ]),
        [201, 422],
      ),
    ]);
    expect(findings).toEqual([]);
  });

  it("says nothing when the document and the handler share no route", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }]),
      handler("GET", "/other", [
        transition("t-500", { output: response(500), isDefault: true }),
      ]),
    ]);
    expect(findings).toEqual([]);
  });

  it("reports a status several pieces of code send once, saying which", () => {
    const fromFilter = (id: string, name: string): Transition => ({
      ...transition(id, { output: response(403) }),
      metadata: withWrapperMetadata(undefined, {
        from: { file: "src/filters.rb", name },
      }),
    });
    const findings = checkContractImplementation([
      document("GET", "/accounts/{id}", [{ statusCode: 200 }]),
      handler("GET", "/accounts/{id}", [
        fromFilter("check_token:response:403", "check_token"),
        fromFilter("check_mfa:response:403", "check_mfa"),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toBe(
      "Handler produces status 403 which the openapi document does not declare. It comes from check_token and check_mfa",
    );
    expect(findings[0].provider.transitionId).toBe("check_token:response:403");
    expect(findings[0].provider.transitionIds).toEqual([
      "check_token:response:403",
      "check_mfa:response:403",
    ]);
  });

  it("records the handler and the document as a compared pair", () => {
    const compared: ComparedPair[] = [];
    checkContractImplementation(
      [
        document("GET", "/users", [{ statusCode: 200 }]),
        handler("GET", "/users", [
          transition("t-200", { output: response(200), isDefault: true }),
        ]),
      ],
      compared,
    );
    expect(compared).toHaveLength(1);
    expect(compared[0].key).toBe("GET /users");
    expect(compared[0].provider).toContain("src/app.ts");
    expect(compared[0].consumer).toContain("openapi:openapi.yaml");
  });
});

describe("checkContractImplementation, on a handler suss read in part", () => {
  /** Each finding's description beside its confidence. */
  const said = (findings: readonly Finding[]): string[][] =>
    findings.map((f) => [f.description, f.confidence?.level ?? "high"]);

  /** `req.<path>` or `res.<path>`, as a chain of property reads. */
  const readOf = (input: "req" | "res", ...path: string[]): ValueRef =>
    path.reduce<ValueRef>(
      (from, property) => ({
        type: "derived",
        from,
        derivation: { type: "propertyAccess", property },
      }),
      { type: "input", inputRef: input, path: [] },
    );

  const truthy = (subject: ValueRef): Predicate => ({
    type: "truthinessCheck",
    subject,
    negated: false,
  });

  /** An Express-style handler: the request's sections and its two parameters. */
  function expressHandler(transitions: Transition[]): BehavioralSummary {
    const base = handler("DELETE", "/items", transitions);
    return {
      ...base,
      inputs: [
        {
          type: "parameter",
          name: "req",
          position: 0,
          role: "request",
          shape: null,
        },
        {
          type: "parameter",
          name: "res",
          position: 1,
          role: "response",
          shape: null,
        },
      ],
      metadata: {
        requestSpelling: {
          query: { path: ["request", "query"], saysWhichField: true },
          body: { path: ["request", "body"], saysWhichField: true },
        },
      },
    };
  }

  it("reports a status reached only through state other code set at low confidence", () => {
    const findings = checkContractImplementation([
      document("DELETE", "/items", [{ statusCode: 200 }]),
      expressHandler([
        // `if (!res.locals.payload) return res.status(204).end()`
        transition("t-204", {
          conditions: [truthy(readOf("res", "locals", "payload"))],
          output: response(204),
        }),
        // `if (req.sanitizedQuery.export)`, a field middleware set.
        transition("t-201", {
          conditions: [truthy(readOf("req", "sanitizedQuery", "export"))],
          output: response(201),
        }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(said(findings)).toEqual([
      [
        "Handler produces status 204 which the openapi document does not declare",
        "low",
      ],
      [
        "Handler produces status 201 which the openapi document does not declare",
        "low",
      ],
    ]);
    expect(findings[0]?.confidence?.reasons).toEqual([
      "the path depends on something other code sets before the handler runs, such as a field a middleware puts on the request, and suss did not read that code",
    ]);
  });

  it("still reports a status a request field decides", () => {
    const findings = checkContractImplementation([
      document("DELETE", "/items", [{ statusCode: 200 }]),
      expressHandler([
        transition("t-204", {
          conditions: [truthy(readOf("req", "query", "soft"))],
          output: response(204),
        }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      "Handler produces status 204 which the openapi document does not declare",
    ]);
  });

  it("still reports a status reached through an opaque condition", () => {
    // A filter's `return head(403) unless account.api_enabled?`, composed into the route.
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }]),
      handler("GET", "/users", [
        transition("t-403", {
          conditions: [
            {
              type: "opaque",
              sourceText: "account.api_enabled?",
              reason: "complexExpression",
            },
          ],
          output: response(403),
        }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      "Handler produces status 403 which the openapi document does not declare",
    ]);
  });

  it("still reports a status behind a local suss left unresolved", () => {
    // `if not cost_type.editable: raise HTTPException(301)` after a lookup.
    const findings = checkContractImplementation([
      document("PUT", "/cost-types/{id}", [{ statusCode: 200 }]),
      handler("PUT", "/cost-types/{id}", [
        transition("t-301", {
          conditions: [truthy({ type: "unresolved", sourceText: "cost_type" })],
          output: response(301),
        }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      "Handler produces status 301 which the openapi document does not declare",
    ]);
  });

  /** A route with `requireUser` in front of it, composed into its transitions. */
  const routedThrough = {
    ...handler("GET", "/users", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]),
    metadata: {
      wrappers: { applied: [{ file: "src/auth.ts", name: "requireUser" }] },
    },
  };

  /** `requireUser`'s own summary, which hands every request on. */
  const requireUser = (gaps: BehavioralSummary["gaps"] = []) => ({
    ...handler("GET", "/users", [
      transition("t-next", {
        output: { type: "delegate", to: "next" },
        isDefault: true,
      }),
    ]),
    kind: "middleware" as const,
    location: {
      file: "src/auth.ts",
      range: { start: 1, end: 9 },
      exportName: null,
    },
    identity: { name: "requireUser", exportPath: null, boundaryBinding: null },
    gaps,
  });

  const NEVER_SENT_401 =
    "The openapi document declares response 401, and the handler has no path that produces it";

  it("claims a declared failure is never sent past middleware the run has no summary for, at low confidence", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 401 }]),
      routedThrough,
    ]);
    expect(said(findings)).toEqual([[NEVER_SENT_401, "low"]]);
    expect(findings[0]?.confidence?.reasons).toEqual([
      "suss did not read all of requireUser (src/auth.ts), which runs on the route and may send this status",
    ]);
  });

  it("claims a declared failure is never sent past middleware suss read in part, at low confidence", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 401 }]),
      routedThrough,
      requireUser([
        {
          type: "unreadOutcome",
          conditions: [],
          consequence: "unknown",
          description: "No terminal matched a return in requireUser",
        },
      ]),
    ]);
    expect(said(findings)).toEqual([[NEVER_SENT_401, "low"]]);
  });

  it("claims a declared failure is never sent past middleware with a call suss could not follow, at low confidence", () => {
    // A filter that responds through `render_unauthorized`, which the walk did not reach.
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 401 }]),
      routedThrough,
      requireUser([
        {
          type: "unfollowedCall",
          conditions: [],
          consequence: "unknown",
          description: "The call to render_unauthorized could not be followed",
          callee: "render_unauthorized",
        },
      ]),
    ]);
    expect(said(findings)).toEqual([[NEVER_SENT_401, "low"]]);
  });

  it("claims a declared failure is never sent past middleware whose only unfollowed call hands the request on", () => {
    // A factory's closure calls the handler it was given, which the run cannot settle to one function.
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 401 }]),
      routedThrough,
      requireUser([
        {
          type: "unfollowedCall",
          conditions: [],
          consequence: "unknown",
          description:
            "The call to next goes through a value suss couldn't work out",
          callee: "next",
        },
      ]),
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      "The openapi document declares response 401, and the handler has no path that produces it",
    ]);
  });

  it("claims a declared failure is never sent past middleware suss read and composed", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 401 }]),
      routedThrough,
      requireUser(),
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      "The openapi document declares response 401, and the handler has no path that produces it",
    ]);
  });

  it("takes a declared status that a library on the route may send as one it sends", () => {
    const parsesBodies = {
      file: "express",
      name: "middleware express.json",
      library: {
        refuses: [],
        mayAlso: {
          because: "a body it can't parse gets a 400",
          statuses: [400, 413],
        },
      },
    };
    const findings = checkContractImplementation([
      document("GET", "/users", [
        { statusCode: 200 },
        { statusCode: 400 },
        { statusCode: 401 },
      ]),
      { ...routedThrough, metadata: { wrappers: { applied: [parsesBodies] } } },
    ]);
    expect(said(findings)).toEqual([[NEVER_SENT_401, "high"]]);
  });

  it("still claims a declared failure is never sent past a dependency call it could not follow", () => {
    const callsTheDatabase = {
      ...handler("GET", "/users/{id}", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      gaps: [
        {
          type: "unfollowedCall" as const,
          conditions: [],
          consequence: "unknown" as const,
          description:
            "The call to db.findById lands on a declaration without a body",
          callee: "db.findById",
        },
      ],
    };
    const findings = checkContractImplementation([
      document("GET", "/users/{id}", [
        { statusCode: 200 },
        { statusCode: 429 },
      ]),
      callsTheDatabase,
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      "The openapi document declares response 429, and the handler has no path that produces it",
    ]);
  });

  it("claims a declared success is never sent past middleware suss read in part at high confidence", () => {
    // A filter that stops a request sends a failure or a redirect, so only those are in doubt.
    const findings = checkContractImplementation([
      document("GET", "/users", [
        { statusCode: 200 },
        { statusCode: 204 },
        { statusCode: 302 },
        { statusCode: 401 },
      ]),
      routedThrough,
      requireUser([unreadOutcomeGap("No terminal matched a return")]),
    ]);
    expect(said(findings)).toEqual([
      [
        "The openapi document declares response 204, and the handler has no path that produces it",
        "high",
      ],
      [
        "The openapi document declares response 302, and the handler has no path that produces it",
        "low",
      ],
      [NEVER_SENT_401, "low"],
    ]);
  });

  describe("an error handler suss read in part", () => {
    const onLimit = {
      file: "src/errors.rb",
      name: "render_limit",
      onThrow: true,
      catches: ["LimitExceeded"],
    };
    const limitHandler = {
      ...requireUser([unreadOutcomeGap("The status does not settle")]),
      identity: {
        name: "render_limit",
        exportPath: null,
        boundaryBinding: null,
      },
      location: {
        file: "src/errors.rb",
        range: { start: 1, end: 4 },
        exportName: null,
      },
      transitions: [
        transition("limit", {
          output: {
            type: "response",
            statusCode: null,
            body: null,
            headers: {},
          },
          isDefault: true,
        }),
      ],
    };
    const route = (transitions: Transition[]) => ({
      ...handler("GET", "/users", transitions),
      metadata: withWrapperMetadata(undefined, { applied: [onLimit] }),
    });

    it("leaves a route alone where no path throws what the handler catches", () => {
      const findings = checkContractImplementation([
        document("GET", "/users", [{ statusCode: 200 }, { statusCode: 404 }]),
        route([
          transition("t-200", { output: response(200), isDefault: true }),
        ]),
        limitHandler,
      ]);
      expect(findings.map((f) => f.description)).toEqual([
        "The openapi document declares response 404, and the handler has no path that produces it",
      ]);
    });

    it("marks the claim low where composition added the handler's outcome", () => {
      const findings = checkContractImplementation([
        document("GET", "/users", [{ statusCode: 200 }, { statusCode: 404 }]),
        route([
          transition("t-200", { output: response(200), isDefault: true }),
          {
            ...transition("limit", {
              output: {
                type: "response",
                statusCode: null,
                body: null,
                headers: {},
              },
            }),
            metadata: withWrapperMetadata(undefined, { from: onLimit }),
          },
        ]),
        limitHandler,
      ]);
      expect(said(findings)).toEqual([
        [
          "The openapi document declares response 404, and the handler has no path that produces it",
          "low",
        ],
      ]);
    });
  });

  it("claims a declared failure is never sent past middleware whose unfollowed call returns a value", () => {
    // `user = current_user` hands a value back to the filter, so the filter does not respond there.
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 401 }]),
      routedThrough,
      requireUser([
        {
          type: "unfollowedCall",
          conditions: [],
          consequence: "unknown",
          description: "The call to current_user could not be followed",
          callee: "current_user",
          usedAsValue: true,
        },
      ]),
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      "The openapi document declares response 401, and the handler has no path that produces it",
    ]);
  });

  it("claims every declared status is never sent by a handler suss could not read, at low confidence", () => {
    const unread = {
      ...handler("GET", "/users", []),
      gaps: [unreadOutcomeGap("Reading this unit threw: boom")],
    };
    const findings = checkContractImplementation([
      document("GET", "/users", [
        { statusCode: 200 },
        { statusCode: 302 },
        { statusCode: 404 },
      ]),
      unread,
    ]);
    expect(findings.map((f) => [f.kind, f.severity])).toEqual([
      ["providerContractViolation", "warning"],
      ["providerContractViolation", "warning"],
      ["providerContractViolation", "warning"],
    ]);
    expect(findings.map((f) => f.confidence?.reasons)).toEqual([
      ["suss didn't read anything of the handler, so it may send this status"],
      ["suss didn't read anything of the handler, so it may send this status"],
      ["suss didn't read anything of the handler, so it may send this status"],
    ]);
  });

  it("claims a declared success or redirect is never sent by a handler suss read in part, at low confidence", () => {
    const partly = {
      ...handler("GET", "/users", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      gaps: [unreadOutcomeGap("No terminal matched a return in the handler")],
    };
    const findings = checkContractImplementation([
      document("GET", "/users", [
        { statusCode: 200 },
        { statusCode: 201 },
        { statusCode: 302 },
      ]),
      partly,
    ]);
    expect(said(findings)).toEqual([
      [
        "The openapi document declares response 201, and the handler has no path that produces it",
        "low",
      ],
      [
        "The openapi document declares response 302, and the handler has no path that produces it",
        "low",
      ],
    ]);
  });

  it("claims a declared failure is never sent when an error handler surely catches the handler's throw", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [
        { statusCode: 200 },
        { statusCode: 403 },
        { statusCode: 404 },
      ]),
      handler("GET", "/users", [
        {
          ...transition("t-throw", {
            output: {
              type: "throw",
              exceptionType: "AccessDenied",
              message: null,
            },
          }),
          metadata: withWrapperMetadata(undefined, { caught: true }),
        },
        transition("t-200", { output: response(200), isDefault: true }),
        {
          ...transition("t-403", { output: response(403) }),
          metadata: withWrapperMetadata(undefined, {
            from: { file: "src/app.rb", name: "refuse", onThrow: true },
          }),
        },
      ]),
    ]);
    expect(findings.map((f) => f.description)).toEqual([
      "The openapi document declares response 404, and the handler has no path that produces it",
    ]);
  });

  it("claims a declared failure is never sent by a handler that throws, at low confidence", () => {
    const findings = checkContractImplementation([
      document("GET", "/users", [{ statusCode: 200 }, { statusCode: 404 }]),
      handler("GET", "/users", [
        transition("t-throw", {
          output: {
            type: "throw",
            exceptionType: "NotFoundError",
            message: null,
          },
        }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
    ]);
    expect(said(findings)).toEqual([
      [
        "The openapi document declares response 404, and the handler has no path that produces it",
        "low",
      ],
    ]);
    expect(findings[0]?.confidence?.reasons).toEqual([
      "the handler throws something the route's error handlers don't surely catch, and the framework turns that into a status suss does not know",
    ]);
  });

  it("compares a body on a path reached through an unread condition at low confidence", () => {
    const findings = checkContractImplementation([
      document("DELETE", "/items", [
        { statusCode: 200, body: recordBody("id") },
      ]),
      expressHandler([
        transition("t-export", {
          conditions: [truthy(readOf("req", "sanitizedQuery", "export"))],
          output: response(200, { type: "text" }),
        }),
        transition("t-200", {
          output: response(200, recordBody("id")),
          isDefault: true,
        }),
      ]),
    ]);
    expect(
      said(findings.filter((f) => f.kind === "providerContractViolation")),
    ).toEqual([
      [
        "Handler returns a body on status 200 that does not match the declared schema: the body: the code returns a string, and the declared schema says an object",
        "low",
      ],
    ]);
  });
});
