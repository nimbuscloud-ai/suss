import { describe, expect, it } from "vitest";

import {
  packageExportBinding,
  restBinding,
  storageBinding,
} from "@suss/behavioral-ir";

import {
  consumer,
  provider,
  response,
  statusEq,
  transition,
  unhandledCaseGap,
  withContract,
} from "./__fixtures__/pairs.js";
import { checkAll, checkPair, settleFindings } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

function emptySummary(name: string): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: `src/${name}.ts`,
      range: { start: 1, end: 10 },
      exportName: name,
    },
    identity: { name, exportPath: [name], boundaryBinding: null },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("checkPair", () => {
  it("returns an empty finding list for two empty summaries", () => {
    const p = emptySummary("provider");
    const c = emptySummary("consumer");
    expect(checkPair(p, c)).toEqual([]);
  });

  it("returns an empty finding list for a clean pair", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkPair(p, c)).toEqual([]);
  });

  it("surfaces both an unhandled provider case and a dead consumer branch in one pass", () => {
    const p = provider("getUser", [
      transition("t-410", { output: response(410) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkPair(p, c);
    const kinds = findings.map((f) => f.kind).sort();
    expect(kinds).toEqual(["deadConsumerBranch", "unhandledProviderCase"]);
  });

  it("composes all three check kinds when a declared contract is present", () => {
    const p = withContract(
      provider("getUser", [
        transition("t-418", { output: response(418) }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 404, 500],
      [
        unhandledCaseGap(
          "Declared response 500 is never produced by the handler",
        ),
      ],
    );
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkPair(p, c);
    const kindSummary = findings
      .map((f) => f.kind)
      .reduce<Record<string, number>>((acc, k) => {
        acc[k] = (acc[k] ?? 0) + 1;
        return acc;
      }, {});

    expect(kindSummary.unhandledProviderCase).toBe(1);
    expect(kindSummary.deadConsumerBranch).toBe(1);
    expect(kindSummary.providerContractViolation).toBe(1);
    expect(kindSummary.consumerContractViolation).toBe(1);
  });

  it("checks a contract document only as a contract, without handler execution findings", () => {
    const spec: BehavioralSummary = {
      ...provider("getStats", [
        transition("getStats:response:200:stub", { output: response(200) }),
        transition("getStats:response:404:stub", { output: response(404) }),
      ]),
      location: {
        file: "openapi:openapi.yaml",
        range: { start: 10, end: 10 },
        exportName: null,
      },
      metadata: {
        http: {
          declaredContract: {
            framework: "openapi",
            provenance: "derived",
            responses: [{ statusCode: 200 }, { statusCode: 404 }],
          },
        },
      },
    };
    const c = consumer("pollStats", [
      transition("ct-403", {
        conditions: [statusEq(403)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);

    const findings = checkPair(spec, c);
    expect(findings.map((f) => f.kind)).toEqual([
      "consumerContractViolation",
      "consumerContractViolation",
    ]);
  });
});

describe("checkAll, which pairs get the response-shaped checks", () => {
  function packageExportPair(): BehavioralSummary[] {
    const binding = packageExportBinding({
      recognition: "packageExports",
      packageName: "orders",
      exportPath: ["placeOrder"],
    });
    const p = provider("placeOrder", [
      transition("t-500", { output: response(500) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("CheckoutPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    return [
      { ...p, identity: { ...p.identity, boundaryBinding: binding } },
      { ...c, identity: { ...c.identity, boundaryBinding: binding } },
    ];
  }

  function restPair(): BehavioralSummary[] {
    const p = provider("getUser", [
      transition("t-500", { output: response(500) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const binding = (recognition: string) =>
      restBinding({
        transport: "http",
        method: "GET",
        path: "/users/{id}",
        recognition,
      });
    return [
      {
        ...p,
        identity: { ...p.identity, boundaryBinding: binding("ts-rest") },
      },
      { ...c, identity: { ...c.identity, boundaryBinding: binding("fetch") } },
    ];
  }

  it("runs them on a REST pair", () => {
    const result = checkAll(restPair());

    expect(result.findings.map((f) => f.kind)).toContain(
      "unhandledProviderCase",
    );
  });

  it("leaves a protocol that answers with no HTTP response out of them", () => {
    const result = checkAll(packageExportPair());

    expect(result.findings).toEqual([]);
  });

  it("still reports the pair it left out", () => {
    const result = checkAll(packageExportPair());

    expect(result.pairs).toEqual([
      {
        key: "fn:orders::placeOrder",
        provider: "src/handlers/placeOrder.ts::placeOrder",
        consumer: "src/ui/CheckoutPage.ts::CheckoutPage",
      },
    ]);
  });
});

describe("checkAll, when routes in one service tie", () => {
  it("reports a call two catch-all routes match equally well, naming the routes", () => {
    const route = (name: string, path: string): BehavioralSummary => {
      const p = provider(name, [
        transition("t-200", { output: response(200), isDefault: true }),
      ]);
      return {
        ...p,
        identity: {
          ...p.identity,
          boundaryBinding: restBinding({
            transport: "http",
            method: "GET",
            path,
            recognition: "rails",
          }),
        },
      };
    };
    const c = consumer("fetchStats", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const stats = {
      ...c,
      identity: {
        ...c.identity,
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/admin/stats",
          recognition: "fetch",
        }),
      },
    };

    const result = checkAll([
      route("profile", "/(|locale/:locale/):username/:view"),
      route("feed", "/(|locale/:locale/):feed_type/:timeframe"),
      stats,
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.findings.map((f) => [f.kind, f.description])).toEqual([
      [
        "ambiguousProvider",
        "src/ui/fetchStats.ts::fetchStats calls GET /admin/stats, and 2 handlers serve it at routes that match it equally well (GET /(|locale/{locale}/){username}/{view}, GET /(|locale/{locale}/){feed_type}/{timeframe}). The framework picks one by the order the routes are declared, which suss doesn't read. suss didn't check any pair.",
      ],
    ]);
  });

  it("does not count an OpenAPI contract document as a third handler when two routes tie", () => {
    const route = (name: string, file: string): BehavioralSummary => ({
      ...provider(name, [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      location: { file, range: { start: 1, end: 10 }, exportName: name },
      identity: {
        name,
        exportPath: [name],
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/server/ping",
          recognition: "nestjs",
        }),
      },
    });
    const spec: BehavioralSummary = {
      ...route("pingServer", "openapi:api-specs.json"),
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
    const call: BehavioralSummary = {
      ...consumer("checkPing", [
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]),
      identity: {
        name: "checkPing",
        exportPath: ["checkPing"],
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/server/ping",
          recognition: "fetch",
        }),
      },
    };

    const result = checkAll([
      spec,
      route("pingA", "src/server.controller.ts"),
      route("pingB", "src/maintenance.controller.ts"),
      call,
    ]);

    const ambiguous = result.findings.filter(
      (f) => f.kind === "ambiguousProvider",
    );
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0]?.provider.location.file).toBe(
      "src/server.controller.ts",
    );
    expect(ambiguous[0]?.description).toContain("2 handlers serve it");
  });

  it("does not report start-page catch-all handler findings when a contract document has the exact path", () => {
    const startPage: BehavioralSummary = {
      ...provider("spaFallback", [
        transition("t-200", {
          output: response(200, { type: "text" }),
          isDefault: true,
        }),
      ]),
      location: {
        file: "src/spa.ts",
        range: { start: 1, end: 5 },
        exportName: "spaFallback",
      },
      identity: {
        name: "spaFallback",
        exportPath: ["spaFallback"],
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/*",
          recognition: "express",
        }),
      },
    };
    const spec: BehavioralSummary = {
      ...provider("getItem", [
        transition("s-200", { output: response(200), isDefault: true }),
        transition("s-404", { output: response(404), isDefault: false }),
      ]),
      location: {
        file: "openapi:api.yaml",
        range: { start: 1, end: 20 },
        exportName: "getItem",
      },
      identity: {
        name: "getItem",
        exportPath: ["getItem"],
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/api/x",
          recognition: "openapi",
        }),
      },
      metadata: {
        http: {
          declaredContract: {
            framework: "openapi",
            provenance: "derived",
            responses: [{ statusCode: 200 }, { statusCode: 404 }],
          },
        },
      },
    };
    const call: BehavioralSummary = {
      ...consumer("loadItem", [
        transition("ct-404", {
          conditions: [statusEq(404)],
          output: { type: "return", value: null },
          isDefault: false,
        }),
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]),
      identity: {
        name: "loadItem",
        exportPath: ["loadItem"],
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/api/x",
          recognition: "fetch",
        }),
      },
    };

    const result = checkAll([startPage, spec, call]);
    const onApiX = result.findings.filter(
      (f) =>
        f.boundary.semantics.name === "rest" &&
        f.boundary.semantics.path === "/api/x" &&
        f.kind !== "contractOperationUnimplemented",
    );
    expect(onApiX).toEqual([]);
  });

  it("pairs a call that picks one of two URLs with the route for each", () => {
    const route = (name: string, path: string): BehavioralSummary => {
      const p = provider(name, [
        transition("t-200", { output: response(200), isDefault: true }),
      ]);
      return {
        ...p,
        identity: {
          ...p.identity,
          boundaryBinding: restBinding({
            transport: "http",
            method: "PATCH",
            path,
            recognition: "nextjs",
          }),
        },
      };
    };
    const c = consumer("updateRole", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    // `fetch(isInvite ? "/api/invites" : "/api/users", { method: "PATCH" })`
    const updateRole = {
      ...c,
      identity: {
        ...c.identity,
        boundaryBinding: restBinding({
          transport: "http",
          method: "PATCH",
          path: "(/api/invites|/api/users)",
          recognition: "fetch",
        }),
      },
    };

    const result = checkAll([
      route("invites", "/api/invites"),
      route("users", "/api/users"),
      updateRole,
    ]);

    expect(result.findings.map((f) => f.kind)).not.toContain(
      "ambiguousProvider",
    );
    expect(result.pairs.map((pair) => pair.provider).sort()).toEqual([
      "src/handlers/invites.ts::invites",
      "src/handlers/users.ts::users",
    ]);
  });
});

describe("checkAll, what it lists as unpaired", () => {
  const ordersTable = (): ReturnType<typeof storageBinding> =>
    storageBinding({
      recognition: "terraform",
      storageSystem: "aws.dynamodb",
      scope: "default",
      container: "orders",
      accessPath: null,
    });

  function table(): BehavioralSummary {
    return {
      ...emptySummary("orders"),
      kind: "library",
      identity: {
        name: "orders",
        exportPath: null,
        boundaryBinding: ordersTable(),
      },
      confidence: { source: "declared", level: "high" },
      metadata: {
        storageContract: { fieldSet: "exhaustive", fields: [{ name: "id" }] },
      },
    };
  }

  /** A route handler that reads the table, with its own route binding. */
  function listOrders(): BehavioralSummary {
    return {
      ...emptySummary("listOrders"),
      identity: {
        name: "listOrders",
        exportPath: ["listOrders"],
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/orders",
          recognition: "express",
        }),
      },
      transitions: [
        {
          ...transition("t-read", {
            output: { type: "return", value: null },
            isDefault: true,
          }),
          effects: [
            {
              type: "interaction",
              binding: ordersTable(),
              interaction: {
                class: "storage-access",
                kind: "read",
                fields: ["id"],
              },
            },
          ],
        },
      ],
    };
  }

  it("lists a handler's route as missing its client when the handler paired only at the table it reads", () => {
    const result = checkAll([table(), listOrders()]);

    expect(result.pairs.map((pair) => pair.key)).toEqual([
      "aws.dynamodb:orders",
    ]);
    expect(result.unmatched.providers.map((one) => one.key)).toEqual([
      "GET /orders",
    ]);
  });

  it("stops listing the table once the storage pass compared it", () => {
    const result = checkAll([table(), listOrders()]);

    expect(result.unmatched.unpairable).toEqual([]);
  });

  it("still compares a story with its component after leaving it out of pairing", () => {
    const card: BehavioralSummary = {
      ...emptySummary("Card"),
      kind: "component",
      inputs: [
        {
          type: "parameter",
          name: "title",
          position: 0,
          role: "title",
          shape: null,
        },
      ],
    };
    const story: BehavioralSummary = {
      ...emptySummary("Card.Primary"),
      kind: "component",
      location: { ...emptySummary("x").location, file: "src/Card.stories.tsx" },
      metadata: {
        component: {
          storybook: {
            story: "Primary",
            component: "Card",
            componentModule: { file: "src/Card.ts", name: "Card" },
            args: { subtitle: "x" },
          },
        },
      },
    };
    const result = checkAll([card, story]);

    expect(result.findings.map((f) => f.kind)).toEqual([
      "boundaryFieldUnknown",
    ]);
  });

  it("leaves a test that seeds the table out of every pass and lists it as test code", () => {
    const seed = {
      ...listOrders(),
      location: { ...listOrders().location, file: "test/seedOrders.ts" },
      identity: { ...listOrders().identity, name: "seedOrders" },
    };
    const result = checkAll([table(), seed]);

    expect(result.pairs).toEqual([]);
    expect(
      result.unmatched.unpairable.map((one) => [one.name, one.reason]),
    ).toEqual([
      ["orders", "unnamedBoundary"],
      ["seedOrders", "testCode"],
    ]);
  });

  it("uses each pass's missing field for unread lowering and strips missing from settled findings", () => {
    const binding = restBinding({
      transport: "http",
      method: "GET",
      path: "/orders/{id}",
      recognition: "express",
    });
    const handler: BehavioralSummary = {
      ...provider("getOrder", [
        transition("h-200", { output: response(200) }),
        transition("h-400", { output: response(400) }),
      ]),
      identity: {
        name: "getOrder",
        exportPath: ["getOrder"],
        boundaryBinding: binding,
      },
    };
    const spec: BehavioralSummary = {
      ...provider("getOrderSpec", [
        transition("s-200", { output: response(200) }),
        transition("s-404", { output: response(404) }),
      ]),
      location: {
        file: "openapi:openapi.yaml",
        range: { start: 1, end: 1 },
        exportName: "getOrderSpec",
      },
      identity: {
        name: "getOrderSpec",
        exportPath: ["getOrderSpec"],
        boundaryBinding: { ...binding, recognition: "openapi" },
      },
      metadata: {
        http: {
          declaredContract: {
            framework: "openapi",
            provenance: "derived",
            responses: [{ statusCode: 200 }, { statusCode: 404 }],
          },
        },
      },
    };

    const result = checkAll([handler, spec], {
      unread: [
        {
          kind: "packNeedsConfig",
          directory: ".",
          sides: [{ semantics: "storage", role: "consumer" }],
          pack: "database-sql",
          option: "storageSystem",
          example: '{"storageSystem":"sqlite"}',
        },
      ],
    });

    expect(
      result.findings.map((f) => [
        f.severity,
        f.confidence?.level,
        "missing" in f,
      ]),
    ).toEqual([
      ["error", "high", false],
      ["warning", "low", false],
    ]);

    const first = result.findings[0];
    expect(first).toBeDefined();
    if (!first) {
      return;
    }
    const pairSettled = settleFindings(
      [{ ...first, missing: "nothing" }],
      [handler, spec],
    );
    expect(pairSettled[0] && "missing" in pairSettled[0]).toBe(false);
  });
});
