import { describe, expect, it } from "vitest";

import {
  restBinding,
  summaryIdentifier,
  withServedBesideMetadata,
} from "@suss/behavioral-ir";

import { checkContractCompleteness } from "./contractCompleteness.js";

import type {
  BehavioralSummary,
  ServedBesideEntry,
  UnreadPart,
} from "@suss/behavioral-ir";
import type { UncheckedContract } from "./contractCompleteness.js";

function stub(
  method: string,
  path: string,
  document = "openapi:spec.json",
): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: document,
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
          responses: [{ statusCode: 200 }],
        },
      },
    },
  };
}

function implemented(method: string, path: string): BehavioralSummary {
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
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("checkContractCompleteness", () => {
  it("flags a declared operation nothing implements once the spec overlaps the code", () => {
    const findings = checkContractCompleteness([
      stub("POST", "/v1/provision"),
      stub("POST", "/v1/revive"),
      implemented("POST", "/v1/provision"),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("contractOperationUnimplemented");
    expect(findings[0].description).toContain("POST /v1/revive");
  });

  it("says nothing when the spec shares no boundary with the code", () => {
    const findings = checkContractCompleteness([
      stub("POST", "/v1/provision"),
      implemented("GET", "/other/route"),
    ]);
    expect(findings).toEqual([]);
  });

  it("counts a route that names its parameters differently as implementing the operation", () => {
    const findings = checkContractCompleteness([
      stub("GET", "/orders"),
      stub("DELETE", "/accounts/{account_id}/teams/{team_id}"),
      implemented("GET", "/orders"),
      implemented("DELETE", "/accounts/:account_id/teams/:id"),
    ]);
    expect(findings).toEqual([]);
  });

  it("keeps the method apart when parameter names are dropped", () => {
    const findings = checkContractCompleteness([
      stub("GET", "/orders"),
      stub("PATCH", "/orders/{order_id}"),
      implemented("GET", "/orders"),
      implemented("GET", "/orders/:pk"),
    ]);
    expect(findings.map((finding) => finding.description)).toEqual([
      "The openapi contract declares PATCH /orders/{order_id} and there is no extracted provider that implements it.",
    ]);
  });

  it("counts a route whose optional segment covers the operation", () => {
    const findings = checkContractCompleteness([
      stub("GET", "/orders"),
      stub("GET", "/receipts/{id}"),
      stub("DELETE", "/receipts/{id}"),
      implemented("GET", "/orders"),
      implemented("GET", "/receipts/:pk/:filename?"),
    ]);
    expect(findings.map((finding) => finding.description)).toEqual([
      "The openapi contract declares DELETE /receipts/{id} and there is no extracted provider that implements it.",
    ]);
  });

  it("still flags a distinct literal operation when a parameterized route only implements its own shape", () => {
    const findings = checkContractCompleteness([
      stub("GET", "/users/{id}"),
      stub("GET", "/users/export"),
      implemented("GET", "/users/:id"),
    ]);
    expect(findings.map((finding) => finding.description)).toEqual([
      "The openapi contract declares GET /users/export and there is no extracted provider that implements it.",
    ]);
  });

  it("counts a parameterized route as implementing literal operations when the spec declares no parameterized sibling", () => {
    const findings = checkContractCompleteness([
      stub("POST", "/v1/provision"),
      stub("POST", "/v1/revive"),
      implemented("POST", "/v1/:action"),
    ]);
    expect(findings).toEqual([]);
  });

  it("leaves an operation unserved by a route of its shape that keys the resource deeper", () => {
    // The code reads and changes a relation at /relations/:collection/:field,
    // and /relations/:collection lists a collection's relations.
    const findings = checkContractCompleteness([
      stub("GET", "/relations"),
      stub("GET", "/relations/{id}"),
      stub("PATCH", "/relations/{id}"),
      implemented("GET", "/relations"),
      implemented("GET", "/relations/:collection"),
      implemented("GET", "/relations/:collection/:field"),
      implemented("PATCH", "/relations/:collection/:field"),
    ]);
    expect(findings.map((finding) => finding.description)).toEqual([
      "The openapi contract declares GET /relations/{id} and there is no extracted provider that implements it.",
      "The openapi contract declares PATCH /relations/{id} and there is no extracted provider that implements it.",
    ]);
  });

  it("counts a route of the operation's shape that serves its methods, whatever it calls the parameter", () => {
    const findings = checkContractCompleteness([
      stub("GET", "/collections/{id}"),
      stub("PATCH", "/collections/{id}"),
      implemented("GET", "/collections/:collection"),
      implemented("PATCH", "/collections/:collection"),
      implemented("PATCH", "/collections/:collection/fields/:field"),
    ]);
    expect(findings).toEqual([]);
  });

  it("counts a route that only lacks one of the document's methods as serving the others", () => {
    const findings = checkContractCompleteness([
      stub("GET", "/orders/{id}"),
      stub("DELETE", "/orders/{id}"),
      implemented("GET", "/orders/:pk"),
    ]);
    expect(findings.map((finding) => finding.description)).toEqual([
      "The openapi contract declares DELETE /orders/{id} and there is no extracted provider that implements it.",
    ]);
  });

  it("says nothing when every declared operation is implemented", () => {
    const findings = checkContractCompleteness([
      stub("POST", "/v1/provision"),
      implemented("POST", "/v1/provision"),
      implemented("GET", "/healthz"),
    ]);
    expect(findings).toEqual([]);
  });

  it("judges each document on its own, so one the code serves does not make another one its own", () => {
    const unchecked: UncheckedContract[] = [];
    const findings = checkContractCompleteness(
      [
        stub("GET", "/api/widgets", "openapi:openapi/internal.json"),
        stub(
          "POST",
          "/api/widgets/{id}/archive",
          "openapi:openapi/internal.json",
        ),
        stub("GET", "/accounts", "openapi:openapi/ledger.json"),
        stub("POST", "/accounts/{id}/entries", "openapi:openapi/ledger.json"),
        implemented("GET", "/api/widgets"),
      ],
      [],
      unchecked,
    );
    expect(findings.map((finding) => finding.description)).toEqual([
      "The openapi contract declares POST /api/widgets/{id}/archive and there is no extracted provider that implements it.",
    ]);
    expect(unchecked).toEqual([
      {
        document: "openapi:openapi/ledger.json",
        source: "openapi",
        operations: 2,
        reason: "notServedOrCalled",
      },
    ]);
  });

  it("lists a document nothing serves or calls as unchecked", () => {
    const unchecked: UncheckedContract[] = [];
    checkContractCompleteness(
      [stub("POST", "/v1/provision"), implemented("GET", "/other/route")],
      [],
      unchecked,
    );
    expect(unchecked.map((one) => one.document)).toEqual(["openapi:spec.json"]);
  });

  describe("when a server beside the handlers wasn't read", () => {
    const leftOut = (
      workspace: string | undefined,
      serves?: { pack: string; file: string },
    ): UnreadPart => ({
      kind: "javascriptLeftOut",
      directory: workspace ?? ".",
      sides: [],
      ...(workspace === undefined ? {} : { workspace }),
      tsconfig: "tsconfig.json",
      included: 3,
      count: 40,
      example: "legacy/server.js",
      ...(serves === undefined ? {} : { serves }),
    });
    const SERVER = { pack: "express", file: "legacy/server.js" };

    const failed = (workspace: string): UnreadPart => ({
      kind: "readFailed",
      directory: `services/${workspace}`,
      workspace,
      sides: [{ semantics: "rest", role: "provider" }],
      command: `suss extract --dir services/${workspace} -f express`,
      reason: "it stopped with an error",
    });

    const inProject = (
      workspace: string,
      handler: BehavioralSummary,
    ): BehavioralSummary => ({
      ...handler,
      location: { ...handler.location, workspace },
    });

    function run(part: UnreadPart, ...others: BehavioralSummary[]) {
      const unchecked: UncheckedContract[] = [];
      const findings = checkContractCompleteness(
        [
          stub("GET", "/orders"),
          stub("GET", "/customers"),
          stub("GET", "/refunds"),
          inProject("shop", implemented("GET", "/orders")),
          ...others,
        ],
        [],
        unchecked,
        [part],
      );
      return { reported: findings.length, unchecked };
    }

    it("lists the operations without a handler together", () => {
      expect(run(leftOut("shop", SERVER))).toEqual({
        reported: 0,
        unchecked: [
          {
            document: "openapi:spec.json",
            source: "openapi",
            operations: 2,
            reason: "serverNotRead",
            notRead: ["legacy/server.js, which the express pack would read"],
          },
        ],
      });
    });

    it.each<[string, UnreadPart]>([
      ["the files left out don't serve requests", leftOut("shop")],
      ["the server left out is another package's", leftOut("admin", SERVER)],
      ["the read that failed is another package's", failed("admin")],
    ])("reports them when %s", (_, part) => {
      expect(run(part)).toEqual({ reported: 2, unchecked: [] });
    });

    it("lists them when several packages serve the document and another couldn't be read", () => {
      const refunds = inProject("refunds", implemented("GET", "/refunds"));

      expect(run(failed("customers"), refunds)).toEqual({
        reported: 0,
        unchecked: [
          {
            document: "openapi:spec.json",
            source: "openapi",
            operations: 1,
            reason: "serverNotRead",
            notRead: [expect.stringContaining("services/customers")],
          },
        ],
      });
    });

    it("doesn't list a document whose operations are all served", () => {
      const unchecked: UncheckedContract[] = [];

      checkContractCompleteness(
        [stub("GET", "/orders"), implemented("GET", "/orders")],
        [],
        unchecked,
        [leftOut(undefined, SERVER)],
      );

      expect(unchecked).toEqual([]);
    });
  });

  describe("when a router beside the handlers wasn't followed", () => {
    const passedOn = (
      written: string,
      rest: Partial<ServedBesideEntry> = {},
    ): ServedBesideEntry => ({
      by: "unread",
      file: "src/server.ts",
      line: 14,
      written,
      routerUnread: true,
      ...rest,
    });

    function run(...entries: ServedBesideEntry[]) {
      const unchecked: UncheckedContract[] = [];
      const handler = implemented("GET", "/orders");
      const findings = checkContractCompleteness(
        [
          stub("GET", "/orders"),
          stub("GET", "/admin/users"),
          stub("GET", "/refunds"),
          {
            ...handler,
            metadata: withServedBesideMetadata(undefined, {
              pack: "hono",
              entries,
            }),
          },
        ],
        [],
        unchecked,
      );
      return {
        reported: findings.map((one) => one.provider.summary),
        unchecked,
      };
    }

    const listed = (operations: number, ...notRead: string[]) => [
      {
        document: "openapi:spec.json",
        source: "openapi",
        operations,
        reason: "routerNotFollowed",
        notRead,
      },
    ];

    it("lists every missing operation when any path may be added, and each function once", () => {
      expect(
        run(
          passedOn("plugins.mount", { line: 1 }),
          passedOn("mountPages"),
          passedOn("mountPages", { line: 15 }),
        ),
      ).toEqual({
        reported: [],
        unchecked: listed(
          2,
          "`mountPages` at src/server.ts:14, which may add routes",
          "`plugins.mount` at src/server.ts, which may add routes",
        ),
      });
    });

    it("lists only the operations under the path it's mounted at", () => {
      expect(
        run(
          passedOn("app.route", { by: "mount", path: "/admin/{path*}" }),
          passedOn("app.route", { by: "mount", path: "/reports/{path*}" }),
        ),
      ).toEqual({
        reported: ["openapi:spec.json::GET /refunds"],
        unchecked: listed(
          1,
          "`app.route` at src/server.ts:14, which may add routes under /admin",
        ),
      });
    });

    it("reports them when what serves other requests isn't a router", () => {
      const { routerUnread: _, ...middleware } = passedOn("app.use");
      expect(run(middleware)).toEqual({
        reported: [
          "openapi:spec.json::GET /admin/users",
          "openapi:spec.json::GET /refunds",
        ],
        unchecked: [],
      });
    });

    it.each(["package", "proxy"] as const)(
      "lists the operations under the path of a %s that serves routes",
      (by) => {
        const { routerUnread: _, ...entry } = passedOn("app.register", {
          by,
          path: "/admin/{path*}",
        });
        expect(run(entry)).toEqual({
          reported: ["openapi:spec.json::GET /refunds"],
          unchecked: listed(
            1,
            "`app.register` at src/server.ts:14, which may add routes under /admin",
          ),
        });
      },
    );
  });

  describe("when something beside the handlers may serve an operation", () => {
    const confidenceBeside = (entry: Partial<ServedBesideEntry>) =>
      checkContractCompleteness([
        stub("GET", "/orders"),
        stub("GET", "/refunds"),
        {
          ...implemented("GET", "/orders"),
          metadata: withServedBesideMetadata(undefined, {
            pack: "hono",
            entries: [
              { by: "package", file: "src/server.ts", line: 14, ...entry },
            ],
          }),
        },
      ]).map((one) => one.confidence);

    it("reports it at low confidence beside a package suss doesn't know", () => {
      expect(
        confidenceBeside({
          path: "/{path*}",
          written: "app.register",
          mayNotServe:
            "suss doesn't know whether the package pay serves routes",
        }),
      ).toEqual([
        {
          level: "low",
          reasons: [
            "the package `app.register` at src/server.ts:14 may serve this operation: suss doesn't know whether the package pay serves routes",
          ],
        },
      ]);
    });

    it("reports it at low confidence beside a file server", () => {
      expect(
        confidenceBeside({ by: "static", methods: ["GET"], path: "/{path*}" }),
      ).toEqual([
        {
          level: "low",
          reasons: [
            "the static at src/server.ts:14 may serve this operation: suss didn't look for a file with that path",
          ],
        },
      ]);
    });

    it.each<[string, Partial<ServedBesideEntry>]>([
      ["another path", { path: "/pay/{path*}", mayNotServe: "it may not" }],
      ["another method", { by: "static", methods: ["HEAD"], path: "/{path*}" }],
    ])("reports it at full confidence beside one for %s", (_what, entry) => {
      expect(confidenceBeside(entry)).toEqual([undefined]);
    });
  });

  it("leaves out a document nothing serves when a consumer calls one of its operations", () => {
    const called = stub("GET", "/accounts");
    const unchecked: UncheckedContract[] = [];
    const findings = checkContractCompleteness(
      [called, stub("POST", "/accounts/{id}/entries")],
      [
        {
          key: "GET /accounts",
          provider: summaryIdentifier(called),
          consumer: "src/ledger.ts::listAccounts",
        },
      ],
      unchecked,
    );
    expect(findings).toEqual([]);
    expect(unchecked).toEqual([]);
  });

  it("does not count a route with an unread value in its path as implementing a distinct literal operation", () => {
    const unreadRoute: BehavioralSummary = {
      ...implemented("GET", "/default/{key}"),
      metadata: {
        http: {
          unreadPath: {
            why: "suss couldn't read `key` in this route's path",
            fits: ["/default/{key*}"],
          },
        },
      },
    };
    const findings = checkContractCompleteness([
      stub("GET", "/health"),
      stub("GET", "/default/orders"),
      implemented("GET", "/health"),
      unreadRoute,
    ]);
    expect(findings.map((one) => one.kind)).toEqual([
      "contractOperationUnimplemented",
    ]);
  });
});
