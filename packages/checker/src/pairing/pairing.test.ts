import { describe, expect, it } from "vitest";

import {
  functionCallBinding,
  graphqlResolverBinding,
  messageBusBinding,
  restBinding,
  withHttpMetadata,
} from "@suss/behavioral-ir";

import {
  consumer,
  consumerWithPath,
  provider,
  providerWithPath,
  response,
  transition,
} from "../__fixtures__/pairs.js";
import { boundaryKey, normalizePath, pairSummaries } from "./pairing.js";

import type { BehavioralSummary, BoundaryBinding } from "@suss/behavioral-ir";

// ---------------------------------------------------------------------------
// normalizePath
// ---------------------------------------------------------------------------

describe("normalizePath", () => {
  it("converts Express :param to brace style", () => {
    expect(normalizePath("/users/:id")).toBe("/users/{id}");
  });

  it("converts multiple params", () => {
    expect(normalizePath("/orgs/:orgId/members/:userId")).toBe(
      "/orgs/{orgId}/members/{userId}",
    );
  });

  it("preserves already-braced params", () => {
    expect(normalizePath("/users/{id}")).toBe("/users/{id}");
  });

  it("strips trailing slash", () => {
    expect(normalizePath("/users/")).toBe("/users");
  });

  it("keeps bare /", () => {
    expect(normalizePath("/")).toBe("/");
  });

  it("lowercases static segments", () => {
    expect(normalizePath("/Users/:ID")).toBe("/users/{ID}");
  });

  it("handles path with no params", () => {
    expect(normalizePath("/health")).toBe("/health");
  });

  it("normalizes mixed styles to the same result", () => {
    expect(normalizePath("/users/:id/posts")).toBe(
      normalizePath("/users/{id}/posts"),
    );
  });
});

// ---------------------------------------------------------------------------
// boundaryKey
// ---------------------------------------------------------------------------

describe("boundaryKey", () => {
  it("returns method + normalized path", () => {
    const binding: BoundaryBinding = restBinding({
      transport: "http",
      method: "GET",
      path: "/users/:id",
      recognition: "ts-rest",
    });
    expect(boundaryKey(binding)).toBe("GET /users/{id}");
  });

  it("returns null when the source never named a path (unresolved wrapper)", () => {
    const binding: BoundaryBinding = restBinding({
      transport: "http",
      method: "GET",
      path: null,
      recognition: "fetch",
    });
    expect(boundaryKey(binding)).toBeNull();
  });

  it("returns null for function-call semantics", () => {
    const binding: BoundaryBinding = functionCallBinding({
      transport: "in-process",
      recognition: "react",
    });
    expect(boundaryKey(binding)).toBeNull();
  });

  it("keys graphql-resolver by gql:<Type>.<field>", () => {
    const binding = graphqlResolverBinding({
      transport: "http",
      recognition: "apollo",
      typeName: "Query",
      fieldName: "users",
    });
    expect(boundaryKey(binding)).toBe("gql:Query.users");
  });

  it("uppercases method", () => {
    const binding: BoundaryBinding = restBinding({
      transport: "http",
      method: "get",
      path: "/users",
      recognition: "fetch",
    });
    expect(boundaryKey(binding)).toBe("GET /users");
  });
});

// ---------------------------------------------------------------------------
// pairSummaries
// ---------------------------------------------------------------------------

/** A code handler bound to a channel: the side that answers. */
function handlerOnChannel(
  name: string,
  channel: string,
  messageBus: "aws_sqs" | "eventbridge" = "aws_sqs",
): BehavioralSummary {
  const base = provider(name, [
    transition("t-200", { output: response(200), isDefault: true }),
  ]);
  return {
    ...base,
    identity: {
      ...base.identity,
      boundaryBinding: messageBusBinding({
        recognition: "aws-lambda",
        messageBus,
        channel,
      }),
    },
  };
}

/** A template's declared subscriber to a channel. */
function subscriberOnChannel(
  name: string,
  channel: string,
  messageBus: "aws_sqs" | "eventbridge" = "aws_sqs",
): BehavioralSummary {
  const base = consumer(name, [
    transition("ct-200", { output: { type: "return", value: null } }),
  ]);
  return {
    ...base,
    kind: "consumer",
    identity: {
      ...base.identity,
      boundaryBinding: messageBusBinding({
        recognition: "cloudformation",
        messageBus,
        channel,
      }),
    },
  };
}

describe("pairSummaries over a message bus", () => {
  it("pairs a subscriber with the handler that answers it", () => {
    const handler = handlerOnChannel("OrderPlacedFunction.handler", "jobs");
    const subscriber = subscriberOnChannel(
      "OrderPlacedFunction.QueueEvent",
      "jobs",
    );

    const result = pairSummaries([handler, subscriber]);

    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].provider).toBe(handler);
    expect(result.pairs[0].consumer).toBe(subscriber);
    expect(result.pairs[0].key).toBe("bus:aws_sqs jobs");
    expect(result.unmatched.providers).toHaveLength(0);
    expect(result.unmatched.consumers).toHaveLength(0);
  });

  it("pairs when only one side names its bus", () => {
    const handler = handlerOnChannel(
      "OrderPlacedFunction.handler",
      "order.placed",
    );
    const subscriber = subscriberOnChannel(
      "OrderPlacedFunction.QueueEvent",
      "default#order.placed",
    );

    const result = pairSummaries([handler, subscriber]);

    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].key).toBe("bus:aws_sqs order.placed");
  });

  it("pairs when both sides name the same bus", () => {
    const handler = handlerOnChannel(
      "OrderPlacedFunction.handler",
      "default#order.placed",
    );
    const subscriber = subscriberOnChannel(
      "OrderPlacedFunction.QueueEvent",
      "default#order.placed",
    );

    expect(pairSummaries([handler, subscriber]).pairs).toHaveLength(1);
  });

  it("does not pair a subject carried on two different buses", () => {
    const handler = handlerOnChannel(
      "OrderPlacedFunction.handler",
      "staging#order.placed",
    );
    const subscriber = subscriberOnChannel(
      "OrderPlacedFunction.QueueEvent",
      "default#order.placed",
    );

    const result = pairSummaries([handler, subscriber]);

    // Same key bucket, since the key uses the subject alone, so the
    // bus comparison is what has to keep them apart.
    expect(result.pairs).toHaveLength(0);
    expect(result.unmatched.providers).toEqual([handler]);
    expect(result.unmatched.consumers).toEqual([subscriber]);
  });

  it("does not pair a subject carried on two different bus technologies", () => {
    const handler = handlerOnChannel(
      "OrderPlacedFunction.handler",
      "order.placed",
      "eventbridge",
    );
    const subscriber = subscriberOnChannel(
      "OrderPlacedFunction.QueueEvent",
      "order.placed",
      "aws_sqs",
    );

    expect(pairSummaries([handler, subscriber]).pairs).toHaveLength(0);
  });

  it("leaves a summary unmatched when it shares a bucket but pairs with nothing in it", () => {
    const paired = handlerOnChannel(
      "OrderPlacedFunction.handler",
      "default#order.placed",
    );
    const wrongBus = handlerOnChannel(
      "StagingOrderPlacedFunction.handler",
      "staging#order.placed",
    );
    const subscriber = subscriberOnChannel(
      "OrderPlacedFunction.QueueEvent",
      "default#order.placed",
    );

    const result = pairSummaries([paired, wrongBus, subscriber]);

    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].provider).toBe(paired);
    expect(result.unmatched.providers).toEqual([wrongBus]);
  });

  it("leaves a channel with no subject out of pairing entirely", () => {
    const handler = handlerOnChannel("OrderPlacedFunction.handler", "default#");

    const result = pairSummaries([handler]);

    expect(result.unmatched.unpairable).toEqual([
      { summary: handler, reason: "unnamedBoundary" },
    ]);
  });
});

describe("pairSummaries", () => {
  it("pairs provider and consumer on same method+path", () => {
    const p = providerWithPath("getUser", "GET", "/users/:id");
    const c = consumerWithPath("UserPage", "GET", "/users/:id");

    const result = pairSummaries([p, c]);

    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].provider).toBe(p);
    expect(result.pairs[0].consumer).toBe(c);
    expect(result.pairs[0].key).toBe("GET /users/{id}");
    expect(result.unmatched.providers).toHaveLength(0);
    expect(result.unmatched.consumers).toHaveLength(0);
    expect(result.unmatched.unpairable).toHaveLength(0);
  });

  it("leaves a client in a test file out of pairing and says why", () => {
    const p = providerWithPath("getPage", "GET", "/page");
    const c = consumerWithPath("fetchPage", "GET", "/page");
    const inTest = {
      ...c,
      location: { ...c.location, file: "src/__tests__/fetchPage.test.ts" },
    };

    const result = pairSummaries([p, inTest]);

    expect(result.pairs).toHaveLength(0);
    expect(result.unmatched.unpairable).toEqual([
      { summary: inTest, reason: "testCode" },
    ]);
    expect(result.unmatched.providers).toEqual([p]);
  });

  it("leaves a server a test starts out of pairing", () => {
    const p = providerWithPath("getPage", "GET", "/page");
    const inTest = {
      ...p,
      location: { ...p.location, file: "test/server.ts" },
    };
    const c = consumerWithPath("fetchPage", "GET", "/page");

    const result = pairSummaries([inTest, c]);

    expect(result.pairs).toHaveLength(0);
    expect(result.unmatched.consumers).toEqual([c]);
  });

  const inService = (
    summary: BehavioralSummary,
    workspace: string,
  ): BehavioralSummary => ({
    ...summary,
    location: { ...summary.location, workspace },
  });

  /** The operation an OpenAPI file declares, which states no workspace. */
  const asSpec = (
    summary: BehavioralSummary,
    file = "openapi:openapi.yaml",
  ): BehavioralSummary => ({
    ...summary,
    location: { ...summary.location, file },
    metadata: withHttpMetadata(undefined, {
      declaredContract: {
        framework: "openapi",
        provenance: "derived",
        responses: [{ statusCode: 200 }],
      },
    }),
  });

  /** A route read from a file in a language whose summaries state no workspace. */
  const inFile = (
    summary: BehavioralSummary,
    file: string,
  ): BehavioralSummary => ({
    ...summary,
    location: { ...summary.location, file },
  });

  it("refuses to choose when two services serve the path a caller uses", () => {
    const billing = inService(
      providerWithPath("getUser", "GET", "/users/{id}"),
      "billing",
    );
    const identity = inService(
      providerWithPath("getUser", "GET", "/users/{id}"),
      "identity",
    );
    const client = inService(
      consumerWithPath("UserPage", "GET", "/users/{id}"),
      "web",
    );

    const result = pairSummaries([billing, identity, client]);

    expect(result.pairs).toHaveLength(0);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]?.services).toEqual(["billing", "identity"]);
  });

  it("keeps a declared contract beside the handler it describes", () => {
    // A contract summary states no workspace, so preferring the
    // caller's own service used to discard it and the contract checks
    // never ran. The two are one service described twice.
    const handler = inService(
      providerWithPath("getUser", "GET", "/users/{id}"),
      "shop",
    );
    const declared = asSpec(providerWithPath("getUser", "GET", "/users/{id}"));
    const client = inService(
      consumerWithPath("UserPage", "GET", "/users/{id}"),
      "shop",
    );

    const result = pairSummaries([handler, declared, client]);

    expect(result.pairs).toHaveLength(2);
    expect(result.ambiguous).toHaveLength(0);
    expect(result.pairs.map((pair) => pair.provider)).toContain(declared);
  });

  it("keeps a contract beside a route that also serves a format, and pairs a call with the format", () => {
    const base = providerWithPath("search", "GET", "/search");
    const route = {
      ...base,
      identity: {
        ...base.identity,
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/search",
          recognition: "rails",
          optionalFormat: true,
        }),
      },
    };
    const declared = asSpec(providerWithPath("search", "GET", "/search"));
    const plain = consumerWithPath("search", "GET", "/search");
    const json = consumerWithPath("searchJson", "GET", "/search.json");

    const result = pairSummaries([route, declared, plain, json]);
    expect(result.pairs.map((pair) => [pair.consumer, pair.provider])).toEqual([
      [plain, route],
      [plain, declared],
      [json, route],
    ]);
  });

  it("pairs a call with a spec and a handler that rank equal from different buckets", () => {
    const handler = providerWithPath(
      "index",
      "GET",
      "/(|locale/:locale/)api/teams",
    );
    const declared = asSpec(
      providerWithPath("index", "GET", "/api/teams"),
      "openapi:api.json",
    );
    const client = consumerWithPath("loadTeams", "GET", "/api/teams");

    const result = pairSummaries([handler, declared, client]);
    expect(result.pairs.map((pair) => pair.provider)).toEqual([
      handler,
      declared,
    ]);
    expect(result.ambiguous).toEqual([]);
  });

  it("takes the provider in the caller's own service over a stranger's", () => {
    const mine = inService(
      providerWithPath("getUser", "GET", "/users/{id}"),
      "billing",
    );
    const theirs = inService(
      providerWithPath("getUser", "GET", "/users/{id}"),
      "identity",
    );
    const client = inService(
      consumerWithPath("UserPage", "GET", "/users/{id}"),
      "billing",
    );

    const result = pairSummaries([mine, theirs, client]);

    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0]?.provider).toBe(mine);
    expect(result.ambiguous).toHaveLength(0);
  });

  it("still pairs a caller with the one other service that serves it", () => {
    const provider = inService(
      providerWithPath("getUser", "GET", "/users/{id}"),
      "identity",
    );
    const client = inService(
      consumerWithPath("UserPage", "GET", "/users/{id}"),
      "web",
    );

    const result = pairSummaries([provider, client]);

    expect(result.pairs).toHaveLength(1);
    expect(result.ambiguous).toHaveLength(0);
  });

  it("refuses to choose between a route with no workspace and another service's route", () => {
    const based = inFile(
      providerWithPath("getUser", "GET", "{RootPath}/api/user"),
      "server/router.go",
    );
    const bff = inService(
      providerWithPath("currentUser", "GET", "/api/user"),
      "bff",
    );
    const client = inService(
      consumerWithPath("loadUser", "GET", "/api/user"),
      "web",
    );

    const result = pairSummaries([based, bff, client]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]?.services).toEqual(["", "bff"]);
  });

  it("still pairs a client in a workspace with a route alone that states none", () => {
    const route = inFile(
      providerWithPath("list_orders", "GET", "/orders"),
      "app/orders.py",
    );
    const client = inService(
      consumerWithPath("loadOrders", "GET", "/orders"),
      "web",
    );

    const result = pairSummaries([route, client]);

    expect(result.pairs.map((pair) => pair.provider)).toEqual([route]);
    expect(result.ambiguous).toEqual([]);
  });

  it("takes the caller's own route over a route with no workspace", () => {
    const mine = inService(
      providerWithPath("currentUser", "GET", "/api/user"),
      "web",
    );
    const based = inFile(
      providerWithPath("getUser", "GET", "{RootPath}/api/user"),
      "server/router.go",
    );
    const client = inService(
      consumerWithPath("loadUser", "GET", "/api/user"),
      "web",
    );

    const result = pairSummaries([mine, based, client]);

    expect(result.pairs.map((pair) => pair.provider)).toEqual([mine]);
    expect(result.ambiguous).toEqual([]);
  });

  it("pairs a client in another workspace with a spec and the handler it describes", () => {
    const handler = inService(
      providerWithPath("getUser", "GET", "/users/{id}"),
      "identity",
    );
    const declared = asSpec(providerWithPath("getUser", "GET", "/users/{id}"));
    const client = inService(
      consumerWithPath("UserPage", "GET", "/users/{id}"),
      "web",
    );

    const result = pairSummaries([handler, declared, client]);

    expect(result.pairs.map((pair) => pair.provider)).toEqual([
      handler,
      declared,
    ]);
    expect(result.ambiguous).toEqual([]);
  });

  it("pairs a spec beside a route with no workspace that it describes", () => {
    const route = inFile(
      providerWithPath("list_orders", "GET", "/orders"),
      "app/orders.py",
    );
    const declared = asSpec(providerWithPath("listOrders", "GET", "/orders"));
    const client = inService(
      consumerWithPath("loadOrders", "GET", "/orders"),
      "web",
    );

    const result = pairSummaries([route, declared, client]);

    expect(result.pairs.map((pair) => pair.provider)).toEqual([
      route,
      declared,
    ]);
    expect(result.ambiguous).toEqual([]);
  });

  it("does not let a spec stand in for the caller's service beside two services that serve the path", () => {
    const declared = asSpec(providerWithPath("getUser", "GET", "/api/user"));
    const based = inFile(
      providerWithPath("getUser", "GET", "{RootPath}/api/user"),
      "server/router.go",
    );
    const bff = inService(
      providerWithPath("currentUser", "GET", "/api/user"),
      "bff",
    );
    const client = inService(
      consumerWithPath("loadUser", "GET", "/api/user"),
      "web",
    );

    const result = pairSummaries([declared, based, bff, client]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous[0]?.providers).toEqual([based, bff]);
    expect(result.ambiguous[0]?.services).toEqual(["", "bff"]);
  });

  it("leaves a spec out of ambiguous providers when two routes in one service tie", () => {
    const declared = asSpec(providerWithPath("pingServer", "GET", "/ping"));
    const first = inFile(
      providerWithPath("pingA", "GET", "/ping"),
      "src/server.controller.ts",
    );
    const second = inFile(
      providerWithPath("pingB", "GET", "/ping"),
      "src/maintenance.controller.ts",
    );
    const client = consumerWithPath("checkPing", "GET", "/ping");

    const result = pairSummaries([declared, first, second, client]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toEqual([
      { consumer: client, providers: [first, second], services: [] },
    ]);
  });

  it("keeps a spanning route beside a more specific spec operation", () => {
    const route = providerWithPath("index", "GET", "/(|v1/|v2/)teams");
    const declared = asSpec(
      providerWithPath("listTeams", "GET", "/teams"),
      "openapi:api.json",
    );
    const client = consumerWithPath("loadTeams", "GET", "/teams");

    const result = pairSummaries([route, declared, client]);

    expect(result.pairs.map((pair) => pair.provider)).toEqual([
      route,
      declared,
    ]);
  });

  it("ignores a catch-all route when a contract document has the exact path", () => {
    const startPage = providerWithPath("spaFallback", "GET", "/*");
    const declared = asSpec(
      providerWithPath("getItem", "GET", "/api/x"),
      "openapi:api.json",
    );
    const client = consumerWithPath("loadItem", "GET", "/api/x");

    const result = pairSummaries([startPage, declared, client]);

    expect(result.pairs.map((pair) => pair.provider)).toEqual([declared]);
  });

  it("uses document methods when an unread-method call has only specs at its path", () => {
    const getSpec = asSpec(providerWithPath("getOrder", "GET", "/orders"));
    const postSpec = asSpec(providerWithPath("createOrder", "POST", "/orders"));
    const baseCall = consumerWithPath("sendOrder", "GET", "/orders");
    const unreadCall: BehavioralSummary = {
      ...baseCall,
      identity: {
        ...baseCall.identity,
        boundaryBinding: restBinding({
          transport: "http",
          method: null,
          path: "/orders",
          recognition: "fetch",
        }),
      },
    };

    const result = pairSummaries([getSpec, postSpec, unreadCall]);
    expect(result.pairs).toEqual([]);
    expect(result.severalMethods).toEqual([
      { consumer: unreadCall, methods: ["GET", "POST"] },
    ]);
  });

  it("pairs a call with a spec when no handler is in the run", () => {
    const declared = asSpec(providerWithPath("getOrder", "GET", "/orders"));
    const client = consumerWithPath("loadOrders", "GET", "/orders");

    const result = pairSummaries([declared, client]);
    expect(result.pairs.map((pair) => pair.provider)).toEqual([declared]);
  });

  it("refuses to choose between two routes with no workspace from two languages", () => {
    const go = inFile(
      providerWithPath("getUser", "GET", "/api/user"),
      "server/router.go",
    );
    const python = inFile(
      providerWithPath("get_user", "GET", "/api/user"),
      "app/users.py",
    );
    const client = inService(
      consumerWithPath("loadUser", "GET", "/api/user"),
      "web",
    );

    const result = pairSummaries([go, python, client]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
  });

  describe("a route a deployment template declares for a Lambda handler", () => {
    const lambda = (): BehavioralSummary => {
      const code = inService(
        providerWithPath("handler", "GET", "/users"),
        "api",
      );
      return {
        ...code,
        identity: {
          ...code.identity,
          deployableUnit: {
            deploymentTarget: "lambda",
            instanceName: "GetUserFunction",
          },
        },
      };
    };

    const template = (): BehavioralSummary => ({
      ...inFile(
        providerWithPath("GetUserFunction:Get", "GET", "/users"),
        "template.yaml",
      ),
      metadata: withHttpMetadata(undefined, {
        implementingHandler: {
          handler: "src/getUser.handler",
          modulePath: "src/getUser",
          exportName: "handler",
          functionLogicalId: "GetUserFunction",
        },
      }),
    });

    it.each<[string, string | undefined]>([
      ["in the handler's workspace", "api"],
      ["in another workspace", "web"],
      ["in no workspace", undefined],
    ])("pairs a client %s with the route and its handler", (_, workspace) => {
      const handler = lambda();
      const route = template();
      const call = consumerWithPath("loadUsers", "GET", "/users");
      const client =
        workspace === undefined ? call : inService(call, workspace);

      const result = pairSummaries([handler, route, client]);

      expect(result.pairs.map((pair) => pair.provider)).toEqual([
        handler,
        route,
      ]);
      expect(result.ambiguous).toEqual([]);
    });
  });

  it("does not count a client-side route as the caller's own service", () => {
    const rails = inFile(
      providerWithPath("index", "GET", "/users"),
      "app/controllers/users_controller.rb",
    );
    const base = inService(
      providerWithPath("UserList", "GET", "/users"),
      "web",
    );
    const page: BehavioralSummary = {
      ...base,
      kind: "component",
      identity: {
        ...base.identity,
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/users",
          recognition: "react-router",
        }),
      },
    };
    const client = inService(
      consumerWithPath("loadUsers", "GET", "/users"),
      "web",
    );

    const result = pairSummaries([rails, page, client]);

    expect(result.pairs.map((pair) => pair.provider)).toEqual([rails, page]);
    expect(result.ambiguous).toEqual([]);
  });

  it("pairs two sides that spell the same parameter differently", () => {
    // A hand-written spec says {userId} where the route serving it says
    // :id, and both serve the same requests.
    const p = providerWithPath("getUser", "GET", "/users/{userId}");
    const c = consumerWithPath("UserPage", "GET", "/users/:id");

    const result = pairSummaries([p, c]);

    expect(result.pairs).toHaveLength(1);
    // The pair reports the consumer's identity, for the reason
    // pairKeyFor gives, so the name it shows is the caller's.
    expect(result.pairs[0].key).toBe("GET /users/{id}");
    expect(result.unmatched.providers).toHaveLength(0);
    expect(result.unmatched.consumers).toHaveLength(0);
  });

  it("keeps two endpoints apart when a static segment differs", () => {
    const p = providerWithPath("getUser", "GET", "/users/{id}");
    const c = consumerWithPath("OrgPage", "GET", "/orgs/{id}");

    const result = pairSummaries([p, c]);

    expect(result.pairs).toHaveLength(0);
  });

  it("keeps a parameter apart from a static segment in the same place", () => {
    const p = providerWithPath("getMe", "GET", "/users/me");
    const c = consumerWithPath("UserPage", "GET", "/users/{id}");

    const result = pairSummaries([p, c]);

    expect(result.pairs).toHaveLength(0);
  });

  it("pairs across param syntax styles (:id vs {id})", () => {
    const p = providerWithPath("getUser", "GET", "/users/:id");
    const c = consumerWithPath("UserPage", "GET", "/users/{id}");

    const result = pairSummaries([p, c]);
    expect(result.pairs).toHaveLength(1);
  });

  it("pairs every consumer of a path with every summary of the one function serving it", () => {
    const p1 = providerWithPath("getUser", "GET", "/users/:id");
    // The same function registered under a second spelling of the path.
    const p2 = {
      ...providerWithPath("getUser", "GET", "/users/:userId"),
      location: p1.location,
    };
    const c1 = consumerWithPath("UserPage", "GET", "/users/:id");
    const c2 = consumerWithPath("UserCard", "GET", "/users/:id");

    const result = pairSummaries([p1, p2, c1, c2]);
    expect(result.pairs).toHaveLength(4);
    expect(result.ambiguous).toEqual([]);
  });

  it("pairs nothing when two functions serve one path for one method", () => {
    const p1 = providerWithPath("getUser", "GET", "/users/:id");
    const p2 = providerWithPath("getUserV2", "GET", "/users/:id");
    const c1 = consumerWithPath("UserPage", "GET", "/users/:id");

    const result = pairSummaries([p1, p2, c1]);
    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]?.providers).toEqual([p1, p2]);
  });

  it("pairs a URL with every component a client-side router renders there", () => {
    const asComponent = (summary: BehavioralSummary): BehavioralSummary => ({
      ...summary,
      kind: "component",
    });
    const layout = asComponent(providerWithPath("Shell", "GET", "/billing"));
    const index = asComponent(providerWithPath("Billing", "GET", "/billing"));
    const caller = consumerWithPath("loadBilling", "GET", "/billing");

    const result = pairSummaries([layout, index, caller]);
    expect(result.pairs.map((pair) => pair.provider)).toEqual([layout, index]);
    expect(result.ambiguous).toEqual([]);
  });

  it("calls a request two catch-all routes match equally ambiguous", () => {
    // Under an optional locale scope, so each route spans more than one shape.
    const profile = providerWithPath(
      "profile",
      "GET",
      "/(|locale/:locale/):username/:view",
    );
    const feed = providerWithPath(
      "feed",
      "GET",
      "/(|locale/:locale/):feed_type/:timeframe",
    );
    const stats = consumerWithPath("fetchStats", "GET", "/admin/stats");

    const result = pairSummaries([profile, feed, stats]);
    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
  });

  it("lets an optional prefix the call leaves out neither help nor hurt a route", () => {
    const profile = providerWithPath(
      "profile",
      "GET",
      "/(|locale/:locale/):username/:view",
    );
    const plain = providerWithPath("story", "GET", "/:org_slug/:slug");
    const story = {
      ...plain,
      identity: {
        ...plain.identity,
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: "/:org_slug/:slug",
          recognition: "rails",
          optionalFormat: true,
        }),
      },
    };
    const stats = consumerWithPath("fetchStats", "GET", "/admin/stats");

    const result = pairSummaries([profile, story, stats]);
    expect(result.pairs).toEqual([]);
    expect(result.ambiguous[0]?.providers).toEqual([profile, story]);
  });

  it("pairs a request with the route that matches it more closely than a catch-all", () => {
    const anything = providerWithPath("proxy", "GET", "/api/{path*}");
    const one = providerWithPath("getOrder", "GET", "/api/orders/:id");
    const client = consumerWithPath("loadOrder", "GET", "/api/orders/{id}");
    const other = consumerWithPath("loadUser", "GET", "/api/users/{id}");

    const result = pairSummaries([anything, one, client, other]);
    expect(
      result.pairs.map((pair) => [
        pair.consumer.identity.name,
        pair.provider.identity.name,
      ]),
    ).toEqual([
      ["loadOrder", "getOrder"],
      ["loadUser", "proxy"],
    ]);
  });

  it("pairs a literal client path with a parameterized route, and prefers an exact route over a parameter over a catch-all", () => {
    const catchAll = providerWithPath("spaFallback", "GET", "/{path*}");
    const byToken = providerWithPath(
      "pushByToken",
      "*",
      "/api/push/:pushToken",
    );
    const exactStatus = providerWithPath(
      "pushStatus",
      "GET",
      "/api/push/status",
    );
    const callKey = consumerWithPath("sendPush", "GET", "/api/push/key");
    const callStatus = consumerWithPath(
      "readPushStatus",
      "GET",
      "/api/push/status",
    );

    const result = pairSummaries([
      catchAll,
      byToken,
      exactStatus,
      callKey,
      callStatus,
    ]);
    expect(
      result.pairs.map((pair) => [
        pair.consumer.identity.name,
        pair.provider.identity.name,
      ]),
    ).toEqual([
      ["sendPush", "pushByToken"],
      ["readPushStatus", "pushStatus"],
    ]);
    expect(result.ambiguous).toEqual([]);
  });

  it("honors routeOrder on the same router while letting specificity win across separate routers", () => {
    const ordered = (
      summary: BehavioralSummary,
      router: string,
      at: number,
    ): BehavioralSummary => ({
      ...summary,
      metadata: withHttpMetadata(summary.metadata, {
        routeOrder: { router, at },
      }),
    });

    // On router "app", /:id is registered before /special, so /:id shadows /special.
    const paramFirst = ordered(
      providerWithPath("byId", "GET", "/items/:id"),
      "app",
      0,
    );
    const exactSecond = ordered(
      providerWithPath("special", "GET", "/items/special"),
      "app",
      1,
    );
    const callSpecial = consumerWithPath(
      "loadSpecial",
      "GET",
      "/items/special",
    );

    const shadowed = pairSummaries([paramFirst, exactSecond, callSpecial]);
    expect(shadowed.pairs.map((p) => p.provider.identity.name)).toEqual([
      "byId",
    ]);

    // Multi-app case: mainApp registers /api/push/:token before /*, while setupApp registers /*.
    const mainPush = ordered(
      providerWithPath("push", "*", "/api/push/:token"),
      "mainApp",
      0,
    );
    const mainCatchAll = ordered(
      providerWithPath("mainIndex", "GET", "/{splat*}"),
      "mainApp",
      1,
    );
    const setupCatchAll = ordered(
      providerWithPath("setupIndex", "GET", "/{splat*}"),
      "setupApp",
      0,
    );
    const callPush = consumerWithPath("ping", "GET", "/api/push/abc");

    const multiApp = pairSummaries([
      mainPush,
      mainCatchAll,
      setupCatchAll,
      callPush,
    ]);
    expect(multiApp.pairs.map((p) => p.provider.identity.name)).toEqual([
      "push",
    ]);
    expect(multiApp.ambiguous).toEqual([]);
  });

  it("does not pair different methods", () => {
    const p = providerWithPath("createUser", "POST", "/users");
    const c = consumerWithPath("UserList", "GET", "/users");

    const result = pairSummaries([p, c]);
    expect(result.pairs).toHaveLength(0);
    expect(result.unmatched.providers).toHaveLength(1);
    expect(result.unmatched.consumers).toHaveLength(1);
  });

  it("does not pair different paths", () => {
    const p = providerWithPath("getUser", "GET", "/users/:id");
    const c = consumerWithPath("OrgPage", "GET", "/orgs/:id");

    const result = pairSummaries([p, c]);
    expect(result.pairs).toHaveLength(0);
  });

  it("marks a summary with no binding unpairable for that reason", () => {
    const noBinding: BehavioralSummary = {
      kind: "handler",
      location: { file: "x.ts", range: { start: 1, end: 10 }, exportName: "x" },
      identity: { name: "x", exportPath: null, boundaryBinding: null },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "inferred_static", level: "high" },
    };

    const result = pairSummaries([noBinding]);
    expect(result.pairs).toHaveLength(0);
    expect(result.unmatched.unpairable).toEqual([
      { summary: noBinding, reason: "noBoundary" },
    ]);
  });

  it("marks a function-call summary with no pairable identity unpairable", () => {
    const noPath: BehavioralSummary = {
      kind: "handler",
      location: { file: "x.ts", range: { start: 1, end: 10 }, exportName: "x" },
      identity: {
        name: "x",
        exportPath: null,
        boundaryBinding: functionCallBinding({
          transport: "http",
          recognition: "express",
        }),
      },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "inferred_static", level: "high" },
    };

    const result = pairSummaries([noPath]);
    expect(result.unmatched.unpairable).toEqual([
      { summary: noPath, reason: "unnamedBoundary" },
    ]);
  });

  describe("a call into a package", () => {
    /** A summary at an export of the package `groups`. */
    const at = (
      side: BehavioralSummary,
      ...exportPath: string[]
    ): BehavioralSummary => ({
      ...side,
      identity: {
        ...side.identity,
        boundaryBinding: functionCallBinding({
          transport: "in-process",
          recognition: "package-exports",
          package: "groups",
          exportPath,
        }),
      },
    });
    const openGroup = at(provider("openGroup", []), "openGroup");
    const walk = at(consumer("walkAll", []), "openGroup", "walk");

    it("says suss doesn't know a value's methods when the run has none of them", () => {
      const deeper = at(consumer("rows", []), "openGroup", "kept", "rows");
      const { pairs, unmatched } = pairSummaries([openGroup, walk, deeper]);

      expect(pairs).toEqual([]);
      expect(unmatched.consumers).toEqual([]);
      expect(unmatched.unpairable).toEqual([
        {
          summary: walk,
          reason: "unknownMethods",
          detail:
            "it calls walk on openGroup or on what openGroup returns, and suss doesn't know that value's methods",
        },
        {
          summary: deeper,
          reason: "unknownMethods",
          detail:
            "it calls kept.rows on openGroup or on what openGroup returns, and suss doesn't know that value's methods",
        },
      ]);
    });

    it("leaves a call unmatched when suss knows the value's methods and this isn't one", () => {
      const close = at(provider("close", []), "openGroup", "close");
      const { unmatched } = pairSummaries([openGroup, close, walk]);

      expect(unmatched.consumers).toEqual([walk]);
      expect(unmatched.unpairable).toEqual([]);
    });

    it("leaves a call unmatched when the export it's on isn't in the run", () => {
      const other = at(provider("closeAll", []), "closeAll");
      const { unmatched } = pairSummaries([other, walk]);

      expect(unmatched.consumers).toEqual([walk]);
      expect(unmatched.unpairable).toEqual([]);
    });

    it("pairs the call when the method has a summary", () => {
      const method = at(provider("walk", []), "openGroup", "walk");
      const { pairs, unmatched } = pairSummaries([openGroup, method, walk]);

      expect(pairs.map((pair) => pair.key)).toEqual([
        "fn:groups::openGroup.walk",
      ]);
      expect(unmatched.unpairable).toEqual([]);
    });
  });

  it("correctly separates unmatched providers and consumers", () => {
    const p = providerWithPath("getUser", "GET", "/users/:id");
    const c = consumerWithPath("HealthCheck", "GET", "/health");

    const result = pairSummaries([p, c]);
    expect(result.pairs).toHaveLength(0);
    expect(result.unmatched.providers).toHaveLength(1);
    expect(result.unmatched.providers[0].identity.name).toBe("getUser");
    expect(result.unmatched.consumers).toHaveLength(1);
    expect(result.unmatched.consumers[0].identity.name).toBe("HealthCheck");
  });

  it("handles multiple endpoints in one batch", () => {
    const p1 = providerWithPath("getUser", "GET", "/users/:id");
    const p2 = providerWithPath("listUsers", "GET", "/users");
    const c1 = consumerWithPath("UserPage", "GET", "/users/:id");
    const c2 = consumerWithPath("UserList", "GET", "/users");
    const c3 = consumerWithPath("OrgPage", "GET", "/orgs/:id");

    const result = pairSummaries([p1, p2, c1, c2, c3]);
    expect(result.pairs).toHaveLength(2);
    expect(result.unmatched.consumers).toHaveLength(1);
    expect(result.unmatched.consumers[0].identity.name).toBe("OrgPage");
  });

  it("pairs a wildcard route with every method consumers actually use", () => {
    const p = providerWithPath("pagesApi", "*", "/api/users");
    const c1 = consumerWithPath("UserPage", "GET", "/api/users");
    const c2 = consumerWithPath("UserSync", "PROPFIND", "/api/users");

    const result = pairSummaries([p, c1, c2]);
    expect(result.pairs).toHaveLength(2);
    // The pair reports the consumer's concrete method, so a reader
    // sees what is actually called rather than the wildcard.
    expect(result.pairs.map((pair) => pair.key).sort()).toEqual([
      "GET /api/users",
      "PROPFIND /api/users",
    ]);
    expect(result.unmatched.providers).toHaveLength(0);
  });

  it("does not pair a wildcard route across paths", () => {
    const p = providerWithPath("pagesApi", "*", "/api/users");
    const c = consumerWithPath("OrgPage", "GET", "/api/orgs");

    const result = pairSummaries([p, c]);
    expect(result.pairs).toHaveLength(0);
    expect(result.unmatched.providers).toEqual([p]);
  });

  it("keeps a route whose method the source never named out of pairing", () => {
    const p = providerWithPath("unreadRoute", null, "/api/users");
    const c = consumerWithPath("UserPage", "GET", "/api/users");

    const result = pairSummaries([p, c]);
    expect(result.pairs).toHaveLength(0);
    expect(result.unmatched.unpairable).toEqual([
      { summary: p, reason: "unnamedBoundary" },
    ]);
  });

  it("case-insensitive path matching", () => {
    const p = providerWithPath("getUser", "GET", "/Users/:id");
    const c = consumerWithPath("UserPage", "GET", "/users/:id");

    const result = pairSummaries([p, c]);
    expect(result.pairs).toHaveLength(1);
  });

  it("classifies non-handler provider kinds (worker, component, hook) as providers", () => {
    const workerProvider: BehavioralSummary = {
      ...providerWithPath("processOrder", "POST", "/orders"),
      kind: "worker",
    };
    const c = consumerWithPath("OrdersClient", "POST", "/orders");

    const result = pairSummaries([workerProvider, c]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0].provider.kind).toBe("worker");
    expect(result.unmatched.unpairable).toHaveLength(0);
  });

  it("marks a summary with an unrecognized kind unpairable", () => {
    const malformed = {
      ...providerWithPath("mystery", "GET", "/x"),
      kind: "made-up" as BehavioralSummary["kind"],
    };

    const result = pairSummaries([malformed]);
    expect(result.unmatched.unpairable).toEqual([
      { summary: malformed, reason: "unknownKind" },
    ]);
    expect(result.pairs).toHaveLength(0);
  });
});

describe("what REST pairing takes for granted", () => {
  it("treats a method and a path as one endpoint across the whole run", () => {
    const billing = {
      ...providerWithPath("getUser", "GET", "/users/:id"),
      location: {
        file: "services/billing/src/getUser.ts",
        range: { start: 1, end: 50 },
        exportName: "getUser",
        workspace: "billing",
      },
    };
    const identity = {
      ...consumerWithPath("UserPage", "GET", "/users/:id"),
      location: {
        file: "services/identity/src/UserPage.ts",
        range: { start: 1, end: 30 },
        exportName: "UserPage",
        workspace: "identity",
      },
    };

    const result = pairSummaries([billing, identity]);
    expect(result.pairs).toHaveLength(1);
  });

  it("pairs a literal client URL with a parameterized route", () => {
    const p = providerWithPath("getUser", "GET", "/users/:id");
    const c = consumerWithPath("UserPage", "GET", "/users/123");

    expect(pairSummaries([p, c]).pairs).toHaveLength(1);
  });

  it("lets a wildcard route serve whichever method the caller sends", () => {
    const p = providerWithPath("anyMethod", "*", "/api/users");
    const del = consumerWithPath("DeleteButton", "DELETE", "/api/users");

    expect(pairSummaries([p, del]).pairs).toHaveLength(1);
  });
});

describe("pairSummaries across buckets", () => {
  it("pairs a route whose optional segment the caller leaves out or fills in", () => {
    const p = providerWithPath(
      "getOrder",
      "GET",
      "/api/{version}/{tenant?}/orders/:id",
    );
    const plain = consumerWithPath("OrderPage", "GET", "/api/v1/orders/{id}");
    const tenant = consumerWithPath(
      "TenantOrderPage",
      "GET",
      "/api/v1/acme/orders/{id}",
    );
    const deeper = consumerWithPath(
      "RegionOrderPage",
      "GET",
      "/api/v1/acme/eu/orders/{id}",
    );

    const result = pairSummaries([p, plain, tenant, deeper]);
    expect(result.pairs.map((pair) => pair.consumer)).toEqual([plain, tenant]);
    expect(result.pairs.map((pair) => pair.key)).toEqual([
      "GET /api/v1/orders/{id}",
      "GET /api/v1/acme/orders/{id}",
    ]);
    expect(result.unmatched.consumers).toEqual([deeper]);
  });

  it("pairs a star route with the callers under it", () => {
    const p = providerWithPath("proxy", "*", "/api/orders/*");
    const list = consumerWithPath("OrderList", "GET", "/api/orders");
    const lines = consumerWithPath(
      "OrderLines",
      "GET",
      "/api/orders/{id}/lines",
    );
    const users = consumerWithPath("UserPage", "GET", "/api/users/{id}");

    const result = pairSummaries([p, list, lines, users]);
    expect(result.pairs.map((pair) => pair.consumer)).toEqual([list, lines]);
    expect(result.unmatched.consumers).toEqual([users]);
  });

  it("takes the route stating the most over a wider one that also serves the call", () => {
    const wide = providerWithPath("proxy", "*", "/api/orders/*");
    const exact = providerWithPath("getOrder", "GET", "/api/orders/:id");
    const c = consumerWithPath("OrderPage", "GET", "/api/orders/{id}");

    const result = pairSummaries([wide, exact, c]);
    expect(result.pairs).toHaveLength(1);
    expect(result.pairs[0]?.provider).toBe(exact);
    expect(result.unmatched.providers).toEqual([wide]);
  });

  it("still applies the method inside a wider route", () => {
    const wide = providerWithPath("proxy", "POST", "/api/orders/*");
    const exact = providerWithPath("getOrder", "GET", "/api/orders/:id");
    const c = consumerWithPath("Submit", "POST", "/api/orders/{id}");

    const result = pairSummaries([wide, exact, c]);
    expect(result.pairs.map((pair) => pair.provider)).toEqual([wide]);
  });

  it("refuses to choose between two wider routes that state as much as each other", () => {
    const optional = providerWithPath(
      "byTenant",
      "GET",
      "/api/{t?}/orders/:id",
    );
    const star = providerWithPath("proxy", "GET", "/api/*/orders/:id");
    const c = consumerWithPath("OrderPage", "GET", "/api/orders/{id}");

    const result = pairSummaries([optional, star, c]);
    expect(result.pairs).toHaveLength(0);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]?.providers).toEqual([optional, star]);
  });

  it("compares a caller with a set in its path against every route", () => {
    const p = providerWithPath("getOrders", "GET", "/api/v2/orders");
    const c = consumerWithPath("OrderList", "GET", "/api(/v2|)/orders");

    const result = pairSummaries([p, c]);
    expect(result.pairs).toHaveLength(1);
  });

  it("takes the route with a parameter where the caller has a hole over one that spells a word there", () => {
    const show = providerWithPath(
      "show",
      "GET",
      "/(|locale/:locale/)follows/:id",
    );
    const bulk = providerWithPath(
      "bulkShow",
      "GET",
      "/(|locale/:locale/)follows/bulk_show",
    );
    const c = consumerWithPath("fetchStatus", "GET", "/follows/{id}");

    const result = pairSummaries([bulk, show, c]);
    expect(result.pairs.map((pair) => pair.provider)).toEqual([show]);
    expect(result.ambiguous).toEqual([]);
  });

  it("pairs nothing when every route that meets the call spells a word where it has a hole", () => {
    const settings = providerWithPath("settings", "PUT", "/users/settings");
    const notifications = providerWithPath(
      "notifications",
      "PUT",
      "/users/notification_settings",
    );
    const c = consumerWithPath("saveUser", "PUT", "/users/{userId}");

    const result = pairSummaries([settings, notifications, c]);
    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(result.unmatched.consumers).toEqual([c]);
  });

  it("keeps a route with an unread value in its path from pairing across buckets or shadowing a literal route", () => {
    const unreadDefault: BehavioralSummary = {
      ...providerWithPath("defaultCollection", "GET", "/default/{key}"),
      metadata: {
        http: {
          unreadPath: {
            why: "suss couldn't read `key` in this route's path",
            fits: ["/default/{key*}"],
          },
          routeOrder: { router: "fastapi:app", at: 0 },
        },
      },
    };
    const tickets: BehavioralSummary = {
      ...providerWithPath("explicitTickets", "GET", "/default/tickets"),
      metadata: {
        http: {
          routeOrder: { router: "fastapi:app", at: 1 },
        },
      },
    };
    const getOrders = consumerWithPath("getOrders", "GET", "/default/orders");
    const getTickets = consumerWithPath(
      "getTickets",
      "GET",
      "/default/tickets",
    );
    const getDynamic = consumerWithPath("getDynamic", "GET", "/default/{id}");

    const result = pairSummaries([
      unreadDefault,
      tickets,
      getOrders,
      getTickets,
      getDynamic,
    ]);
    expect(result.pairs.map((pair) => [pair.consumer, pair.provider])).toEqual([
      [getTickets, tickets],
      [getDynamic, unreadDefault],
    ]);
    expect(result.unmatched.consumers).toEqual([getOrders]);
  });

  it("does not let an earlier route on the same router shadow a disjoint sibling route when a consumer calls a set of paths", () => {
    const upvote: BehavioralSummary = {
      ...providerWithPath("upvote", "POST", "/comments/:id/upvote"),
      metadata: { http: { routeOrder: { router: "rails", at: 0 } } },
    };
    const flag: BehavioralSummary = {
      ...providerWithPath("flag", "POST", "/comments/:id/flag"),
      metadata: { http: { routeOrder: { router: "rails", at: 1 } } },
    };
    const vote = consumerWithPath(
      "voteComment",
      "POST",
      "/comments/{param}/(flag|upvote)",
    );

    const result = pairSummaries([upvote, flag, vote]);
    expect(result.pairs.map((pair) => pair.provider)).toEqual([upvote, flag]);
  });
});

describe("pairSummaries and the host a call names", () => {
  const atHost = (path: string, host: string): BehavioralSummary => {
    const c = consumerWithPath("search", "GET", path);
    return {
      ...c,
      identity: {
        ...c.identity,
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path,
          recognition: "net-http",
          host,
        }),
      },
    };
  };

  it("never pairs a call to a public host with the app's routes", () => {
    const permalink = providerWithPath("permalink", "GET", "/:url+");
    const search = providerWithPath("search", "GET", "/customsearch/v1");
    const c = atHost("/customsearch/v1", "www.googleapis.com");

    const result = pairSummaries([permalink, search, c]);
    expect(result.pairs).toEqual([]);
    expect(result.unmatched.consumers).toEqual([c]);
  });

  it("pairs a call to a host the app can run on", () => {
    const orders = providerWithPath("orders", "GET", "/orders");
    const c = atHost("/orders", "localhost:3000");

    const result = pairSummaries([orders, c]);
    expect(result.pairs.map((pair) => pair.provider)).toEqual([orders]);
  });

  it("keeps a call whose host it could not read off a catch-all and on the route it names", () => {
    const permalink = providerWithPath("permalink", "GET", "/:url+");
    const health = providerWithPath("health", "GET", "/health");
    const named = atHost("/health", "{target}:{port}");
    const other = atHost("/status", "{target}:{port}");

    const result = pairSummaries([permalink, health, named, other]);
    expect(result.pairs.map((pair) => [pair.consumer, pair.provider])).toEqual([
      [named, health],
    ]);
    expect(result.unmatched.consumers).toEqual([other]);
  });
});
