import { describe, expect, it } from "vitest";

import {
  bindingIs,
  boundaryKey,
  boundaryLabel,
  bucketsMeet,
  canPair,
  compareRanks,
  consumedAs,
  displayLabel,
  exchangesHttpResponses,
  findingsAreReadsByName,
  functionCallBinding,
  graphqlOperationBinding,
  graphqlResolverBinding,
  groundBinding,
  groundedPairingKey,
  hostAllowsLiteralToMeetParameter,
  hostCanBeOwn,
  isCatchAllBinding,
  isUnsettledJob,
  labelWithDetail,
  leavesTheProcess,
  messageBusBinding,
  methodsAgree,
  metricBinding,
  NOTHING_DEPLOYED,
  namedBinding,
  nameReference,
  normalizePath,
  operationKey,
  pairingKey,
  pairRank,
  reportsUnpairedItself,
  restBinding,
  routePathsMeet,
  runtimeConfigBinding,
  semanticsAgree,
  spansBuckets,
  statedHost,
  storageBinding,
  unitInvocationBinding,
  unsettledHostReason,
  withoutOwnHost,
  withRewrittenPaths,
} from "./index.js";

import type { BoundaryBinding, Deployment } from "./index.js";

function getAt(path: string, host?: string): BoundaryBinding {
  return restBinding({
    transport: "http",
    method: "GET",
    path,
    recognition: "x",
    host,
  });
}

describe("normalizePath", () => {
  it("converts :param to {param} and lowercases static segments", () => {
    expect(normalizePath("/Users/:id")).toBe("/users/{id}");
  });
  it("strips a trailing slash but keeps bare /", () => {
    expect(normalizePath("/users/")).toBe("/users");
    expect(normalizePath("/")).toBe("/");
  });
  it("preserves param-name case inside braces", () => {
    expect(normalizePath("/orgs/:orgId/Members")).toBe("/orgs/{orgId}/members");
  });
  it("keeps a range modifier inside the braces", () => {
    expect(normalizePath("/api/:version/:tenant?/orders")).toBe(
      "/api/{version}/{tenant?}/orders",
    );
    expect(normalizePath("/files/:rest+")).toBe("/files/{rest+}");
    expect(normalizePath("/files/:rest*")).toBe("/files/{rest*}");
  });
  it("reads a parameter with a pattern as the parameter", () => {
    expect(
      normalizePath("/Extensions/:pk([0-9a-f]{8}-[0-9a-f]{4}(?:x|y)\\))"),
    ).toBe("/extensions/{pk}");
    expect(normalizePath("/files/:id(\\d+)?/raw")).toBe("/files/{id?}/raw");
    expect(normalizePath("/files/(Raw)/:id")).toBe("/files/(raw)/{id}");
    expect(normalizePath("/files/:id(\\d+")).toBe("/files/{id}(\\d+");
  });
  it("keeps static-segment case when lowercase is false", () => {
    expect(
      normalizePath("/museum.v1.MuseumService/GetOrder", { lowercase: false }),
    ).toBe("/museum.v1.MuseumService/GetOrder");
    expect(normalizePath("/Users/:id/", { lowercase: false })).toBe(
      "/Users/{id}",
    );
  });
});

describe("boundaryKey", () => {
  it("keys a REST binding by method + normalized path", () => {
    expect(
      boundaryKey(
        restBinding({
          transport: "http",
          method: "get",
          path: "/Users/:id",
          recognition: "express",
        }),
      ),
    ).toBe("GET /users/{id}");
  });

  it("returns null for a REST binding whose method or path the source never named", () => {
    expect(
      boundaryKey(
        restBinding({
          transport: "http",
          method: null,
          path: null,
          recognition: "x",
        }),
      ),
    ).toBeNull();
  });

  it("refuses an empty string where a name or null belongs", () => {
    expect(() =>
      restBinding({
        transport: "http",
        method: "",
        path: "/x",
        recognition: "x",
      }),
    ).toThrow(/empty string/);

    expect(() =>
      graphqlResolverBinding({
        transport: "http",
        recognition: "x",
        typeName: "",
        fieldName: "user",
      }),
    ).toThrow(/empty string/);

    expect(() =>
      messageBusBinding({
        recognition: "x",
        messageBus: "aws_sqs",
        channel: "",
      }),
    ).toThrow(/empty string/);
  });

  it("keys a wildcard route as written, and buckets REST routes by path", () => {
    const wildcard = restBinding({
      transport: "http",
      method: "*",
      path: "/api/users",
      recognition: "x",
    });
    const named = restBinding({
      transport: "http",
      method: "get",
      path: "/api/users",
      recognition: "x",
    });
    expect(boundaryKey(wildcard)).toBe("* /api/users");
    expect(pairingKey(wildcard)).toBe("rest /api/users");
    expect(pairingKey(named)).toBe("rest /api/users");

    const unnamed = messageBusBinding({
      recognition: "x",
      messageBus: "aws_sqs",
      channel: null,
    });
    expect(pairingKey(unnamed)).toBeNull();
  });

  it("keys an operation on its method and its parameters' positions", () => {
    const route = (method: string, path: string): BoundaryBinding =>
      restBinding({ transport: "http", method, path, recognition: "x" });
    expect(operationKey(route("delete", "/teams/{team_id}"))).toBe(
      operationKey(route("DELETE", "/teams/:id")),
    );
    expect(operationKey(route("get", "/teams/:id"))).toBe("GET /teams/{}");
    expect(operationKey(route("*", "/teams/:id"))).toBe("* /teams/{}");
    expect(operationKey(route("get", "/teams/{tenant?}"))).toBe(
      "GET /teams/{?}",
    );
    const bus = messageBusBinding({
      recognition: "x",
      messageBus: "aws_sqs",
      channel: "orders",
    });
    expect(operationKey(bus)).toBe(boundaryKey(bus));
    expect(
      operationKey(
        restBinding({
          transport: "http",
          method: null,
          path: "/teams/:id",
          recognition: "x",
        }),
      ),
    ).toBeNull();
  });

  it("buckets a route on its parameters' positions and ranges, and says when it spans other buckets", () => {
    const route = (path: string): BoundaryBinding =>
      restBinding({ transport: "http", method: "get", path, recognition: "x" });
    expect(pairingKey(route("/api/:version/orders/:id"))).toBe(
      "rest /api/{}/orders/{}",
    );
    expect(pairingKey(route("/api/{version}/{tenant?}/orders/{id}"))).toBe(
      "rest /api/{}/{?}/orders/{}",
    );
    expect(spansBuckets(route("/api/orders"))).toBe(false);
    expect(spansBuckets(route("{API_BASE}/api/orders"))).toBe(false);
    expect(spansBuckets(route("/api/{version}/orders/{id}"))).toBe(true);
    expect(spansBuckets(route("/api/{version}/{tenant?}/orders/{id}"))).toBe(
      true,
    );
    expect(spansBuckets(route("/api/orders/*"))).toBe(true);
    expect(isCatchAllBinding(route("/api/orders/*"))).toBe(false);
    expect(isCatchAllBinding(route("/*"))).toBe(true);
    expect(
      isCatchAllBinding(
        messageBusBinding({
          recognition: "x",
          messageBus: "aws_sqs",
          channel: "orders",
        }),
      ),
    ).toBe(false);
    expect(
      bucketsMeet(
        route("/api/{version}/{tenant?}/orders/{id}"),
        route("/api/v1/orders/:id"),
      ),
    ).toBe(true);
    expect(
      bucketsMeet(
        route("/api/{version}/{tenant?}/orders/{id}"),
        route("/api/v1/acme/eu/orders/:id"),
      ),
    ).toBe(false);
    const call = route("/api/v1/orders/{orderId}");
    expect(
      compareRanks(
        pairRank(route("/api/v1/orders/:id"), call) ?? [],
        pairRank(route("/api/{version}/{tenant?}/orders/{id}"), call) ?? [],
      ),
    ).toBeGreaterThan(0);
  });

  it("ranks a route by the segments the call spells out", () => {
    const call = getAt("/follows/{id}");
    expect(pairRank(getAt("/follows/:id"), call)).not.toBeNull();
    // The call has an id where `bulk_show` is spelled out, so only an id
    // equal to that word would reach it.
    expect(pairRank(getAt("/follows/bulk_show"), call)).toBeNull();
    expect(
      compareRanks(
        pairRank(getAt("/(|locale/{locale}/)follows/{id}"), call) ?? [],
        pairRank(getAt("/(|locale/{locale}/){username}/{view}"), call) ?? [],
      ),
    ).toBeGreaterThan(0);
    expect(
      pairRank(getAt("/links/count"), getAt("{baseUrl}/links/count{query*}")),
    ).not.toBeNull();
  });

  it("keeps a call whose host it could not read off a catch-all or parameter-only route", () => {
    const catchAll = getAt("/{url+}");
    const paramOnly = getAt("/{bucketId}");
    expect(pairRank(catchAll, getAt("/posts/{id}"))).not.toBeNull();
    expect(pairRank(catchAll, getAt("{base}/health"))).toBeNull();
    expect(pairRank(catchAll, getAt("/health", "{target}:{port}"))).toBeNull();
    expect(pairRank(paramOnly, getAt("/buckets/public"))).toBeNull();
    expect(pairRank(paramOnly, getAt("/public"))).not.toBeNull();
    expect(pairRank(paramOnly, getAt("{metadataUri}/task"))).toBeNull();
    expect(pairRank(getAt("/"), getAt("{base}/"))).not.toBeNull();
    expect(pairRank(getAt("/health"), getAt("{base}/health"))).not.toBeNull();
  });

  it("keys a call to another host apart from the app's routes", () => {
    const foreign = getAt("/customsearch/v1", "www.googleapis.com");
    expect(pairingKey(foreign)).toBe(
      "rest //www.googleapis.com/customsearch/v1",
    );
    expect(bucketsMeet(getAt("/{url+}"), foreign)).toBe(false);
    expect(
      semanticsAgree(getAt("/customsearch/v1").semantics, foreign.semantics),
    ).toBe(false);
    expect(pairingKey(groundBinding(foreign, NOTHING_DEPLOYED))).toBe(
      "rest //www.googleapis.com/customsearch/v1",
    );
    const local = getAt("/orders", "localhost:3000");
    expect(pairingKey(groundBinding(local, NOTHING_DEPLOYED))).toBe(
      "rest /orders",
    );
  });

  it("leaves out a host the project says it serves", () => {
    const own = new Set(["api.example.com"]);
    const semanticsOf = (binding: BoundaryBinding) => binding.semantics;
    expect(
      semanticsOf(withoutOwnHost(getAt("/orders", "API.example.com:443"), own)),
    ).toEqual(getAt("/orders").semantics);
    const other = getAt("/orders", "maps.example.org");
    expect(withoutOwnHost(other, own)).toBe(other);
    const relative = getAt("/orders");
    expect(withoutOwnHost(relative, own)).toBe(relative);
  });

  it("treats loopback, private and unqualified hosts as ones the project can run on", () => {
    for (const host of [
      "localhost:3000",
      "127.0.0.1",
      "10.1.2.3:8080",
      "[::1]:4000",
      "orders-service",
      "api.internal",
      "web.test",
    ]) {
      expect(hostCanBeOwn(host), host).toBe(true);
    }
    for (const host of ["www.googleapis.com", "8.8.8.8", "meta.example.co"]) {
      expect(hostCanBeOwn(host), host).toBe(false);
    }
  });

  it("explains when a written-out or deployed host leaves the target service unsettled", () => {
    const example = getAt("/items/{id}", "api.example.com");
    const groundedExample = groundBinding(example, NOTHING_DEPLOYED);
    expect(
      unsettledHostReason(example, groundedExample, NOTHING_DEPLOYED),
    ).toBe(
      "the call names the host api.example.com, which may be a service in this run, and it isn't known which one",
    );

    const loopback = getAt("/items/{id}", "localhost:3000");
    const groundedLoopback = groundBinding(loopback, NOTHING_DEPLOYED);
    expect(
      unsettledHostReason(loopback, groundedLoopback, NOTHING_DEPLOYED),
    ).toBe(
      "the call names the host localhost:3000, which may be a service in this run, and it isn't known which one",
    );
    expect(
      unsettledHostReason(loopback, groundedLoopback, NOTHING_DEPLOYED, {
        allowLocal: true,
      }),
    ).toBeNull();

    const container = getAt("/items/{id}", "orders:8080");
    expect(
      [{}, { allowLocal: true }].map((options) =>
        unsettledHostReason(
          container,
          groundBinding(container, NOTHING_DEPLOYED),
          NOTHING_DEPLOYED,
          options,
        ),
      ),
    ).toEqual([
      "the call names the host orders:8080, which may be a service in this run, and it isn't known which one",
      null,
    ]);

    const foreign = getAt("/v1/charges", "api.stripe.com");
    expect(
      unsettledHostReason(
        foreign,
        groundBinding(foreign, NOTHING_DEPLOYED),
        NOTHING_DEPLOYED,
      ),
    ).toBeNull();

    const relative = getAt("/items/{id}");
    expect(
      unsettledHostReason(relative, relative, NOTHING_DEPLOYED),
    ).toBeNull();

    const based = getAt("{API_BASE}/items/{id}");
    const publicDeploy: Deployment = {
      ...NOTHING_DEPLOYED,
      setTo: () => "https://api.payments.com/v1",
    };
    const groundedBased = groundBinding(based, publicDeploy);
    expect(unsettledHostReason(based, groundedBased, publicDeploy)).toBe(
      "the deployment sets the base URL to the public host api.payments.com, which may be another company's API, and there is no sign that a service in this run serves it",
    );
    expect(
      unsettledHostReason(based, groundedBased, publicDeploy, {
        ownHosts: new Set(["api.payments.com"]),
      }),
    ).toBeNull();
    expect(unsettledHostReason(based, based, NOTHING_DEPLOYED)).toBeNull();

    const fn = functionCallBinding({
      transport: "in-process",
      recognition: "package-exports",
      exportPath: ["save"],
    });
    expect(unsettledHostReason(fn, fn, NOTHING_DEPLOYED)).toBeNull();
    expect(unsettledHostReason(fn, relative, NOTHING_DEPLOYED)).toBeNull();

    expect(statedHost(example, NOTHING_DEPLOYED)).toBe("api.example.com");
    expect(statedHost(based, publicDeploy)).toBe("api.payments.com");
    expect(statedHost(based, NOTHING_DEPLOYED)).toBeNull();
    expect(statedHost(relative, NOTHING_DEPLOYED)).toBeNull();
    expect(
      statedHost(getAt("/items", "{dynHost}"), NOTHING_DEPLOYED),
    ).toBeNull();
    expect(statedHost(fn, NOTHING_DEPLOYED)).toBeNull();
  });

  it("allows a literal segment to meet a route parameter only when the host is absent or known to be that service", () => {
    const relative = getAt("/items/7");
    expect(
      hostAllowsLiteralToMeetParameter(relative, relative, NOTHING_DEPLOYED),
    ).toBe(true);

    const loopback = getAt("/items/7", "localhost:3000");
    expect(
      hostAllowsLiteralToMeetParameter(
        loopback,
        groundBinding(loopback, NOTHING_DEPLOYED),
        NOTHING_DEPLOYED,
      ),
    ).toBe(true);

    const example = getAt("/items/7", "api.example.com");
    expect(
      hostAllowsLiteralToMeetParameter(
        example,
        groundBinding(example, NOTHING_DEPLOYED),
        NOTHING_DEPLOYED,
      ),
    ).toBe(false);

    const dynamic = getAt("/items/7", "{remoteHost}");
    expect(
      hostAllowsLiteralToMeetParameter(
        dynamic,
        groundBinding(dynamic, NOTHING_DEPLOYED),
        NOTHING_DEPLOYED,
      ),
    ).toBe(false);

    const fn = functionCallBinding({
      transport: "in-process",
      recognition: "package-exports",
      exportPath: ["save"],
    });
    expect(hostAllowsLiteralToMeetParameter(fn, fn, NOTHING_DEPLOYED)).toBe(
      true,
    );
    expect(
      hostAllowsLiteralToMeetParameter(fn, relative, NOTHING_DEPLOYED),
    ).toBe(true);

    expect(
      bucketsMeet(getAt("/items/:id"), relative, {
        literalMeetsParameter: true,
      }),
    ).toBe(true);
    expect(
      bucketsMeet(getAt("/items/:id"), relative, {
        literalMeetsParameter: false,
      }),
    ).toBe(false);
    expect(
      bucketsMeet(getAt("/{splat*}"), getAt("/"), {
        literalMeetsParameter: false,
      }),
    ).toBe(false);
    expect(
      bucketsMeet(getAt("/files/{name}.json"), getAt("/files/report.json"), {
        literalMeetsParameter: false,
      }),
    ).toBe(false);
    expect(bucketsMeet(fn, relative)).toBe(false);
  });

  it("says two declared route paths meet when they share a request", () => {
    expect(routePathsMeet("/(|locale/:locale/)articles", "/articles")).toBe(
      true,
    );
    expect(routePathsMeet("/articles/:id", "/users/1")).toBe(false);
  });

  it("reads an open base URL in the key as the origin", () => {
    expect(pairingKey(getAt("{API_BASE}/orders/{id}"))).toBe("rest /orders/{}");
    expect(pairingKey(getAt("{API_BASE}"))).toBe("rest {}");
  });

  it("meets a route Rails also serves with a format after it", () => {
    const search = restBinding({
      transport: "http",
      recognition: "rails",
      method: "GET",
      path: "/search",
      optionalFormat: true,
    });
    expect(spansBuckets(search)).toBe(true);
    expect(bucketsMeet(search, getAt("/search.json"))).toBe(true);
    expect(pairRank(search, getAt("/search.json"))).not.toBeNull();
    expect(bucketsMeet(getAt("/search"), getAt("/search.json"))).toBe(false);
  });

  it("agrees methods the way buses agree: equal, or a wildcard on either side", () => {
    expect(methodsAgree("GET", "GET")).toBe(true);
    expect(methodsAgree("GET", "POST")).toBe(false);
    expect(methodsAgree("*", "PROPFIND")).toBe(true);
    expect(methodsAgree("GET", "*")).toBe(true);
    expect(methodsAgree(null, "GET")).toBe(false);
    expect(methodsAgree("*", null)).toBe(false);
  });

  it("keys a graphql-resolver binding", () => {
    expect(
      boundaryKey(
        graphqlResolverBinding({
          transport: "http",
          recognition: "apollo",
          typeName: "Query",
          fieldName: "user",
        }),
      ),
    ).toBe("gql:Query.user");
  });

  it("has no key for a resolver whose type the source never named", () => {
    expect(
      boundaryKey(
        graphqlResolverBinding({
          transport: "http",
          recognition: "nestjs-graphql",
          typeName: null,
          fieldName: "user",
        }),
      ),
    ).toBeNull();
  });

  it("has no key for a boundary shape it does not know", () => {
    expect(
      boundaryKey({
        transport: "in-process",
        recognition: "process-env",
        semantics: {
          name: "runtime-config",
          deploymentTarget: "lambda",
          instanceName: "worker",
        },
      }),
    ).toBeNull();
  });

  it("keys a function-call binding only when package + exportPath are set", () => {
    expect(
      boundaryKey(
        functionCallBinding({
          transport: "in-process",
          recognition: "ts",
          package: "@acme/api",
          exportPath: ["getUser"],
        }),
      ),
    ).toBe("fn:@acme/api::getUser");
    expect(
      boundaryKey(
        functionCallBinding({ transport: "in-process", recognition: "react" }),
      ),
    ).toBeNull();
  });

  it("keys a message-bus binding on its bus technology and subject", () => {
    expect(
      boundaryKey(
        messageBusBinding({
          recognition: "sqs",
          messageBus: "aws_sqs",
          channel: "jobs",
        }),
      ),
    ).toBe("bus:aws_sqs jobs");
  });

  it("has no key for a channel that names a bus and no subject", () => {
    expect(
      boundaryKey(
        messageBusBinding({
          recognition: "cloudformation",
          messageBus: "eventbridge",
          channel: "default#",
        }),
      ),
    ).toBeNull();
  });

  it("drops the bus so both written forms of a channel land in one bucket", () => {
    const qualified = boundaryKey(
      messageBusBinding({
        recognition: "cloudformation",
        messageBus: "aws_sqs",
        channel: "default#order.placed",
      }),
    );
    const bare = boundaryKey(
      messageBusBinding({
        recognition: "aws-lambda",
        messageBus: "aws_sqs",
        channel: "order.placed",
      }),
    );
    expect(qualified).toBe("bus:aws_sqs order.placed");
    expect(bare).toBe(qualified);
  });

  it("keeps two buses carrying one subject in the same bucket, leaving the pairing call to channelsPair", () => {
    expect(
      boundaryKey(
        messageBusBinding({
          recognition: "cloudformation",
          messageBus: "aws_sqs",
          channel: "staging#order.placed",
        }),
      ),
    ).toBe("bus:aws_sqs order.placed");
  });

  it("keeps the bus technology apart", () => {
    expect(
      boundaryKey(
        messageBusBinding({
          recognition: "cloudformation",
          messageBus: "eventbridge",
          channel: "default#order.placed",
        }),
      ),
    ).toBe("bus:eventbridge order.placed");
  });

  it("splits a channel on its first # only", () => {
    expect(
      boundaryKey(
        messageBusBinding({
          recognition: "cloudformation",
          messageBus: "eventbridge",
          channel: "default#order#placed",
        }),
      ),
    ).toBe("bus:eventbridge order#placed");
  });

  it("keeps subject case, which AWS compares byte for byte", () => {
    expect(
      boundaryKey(
        messageBusBinding({
          recognition: "cloudformation",
          messageBus: "aws_sqs",
          channel: "OrderPlacedQueue",
        }),
      ),
    ).toBe("bus:aws_sqs OrderPlacedQueue");
  });

  it("returns null for a channel with no subject", () => {
    expect(
      boundaryKey(
        messageBusBinding({
          recognition: "cloudformation",
          messageBus: "eventbridge",
          channel: "default#",
        }),
      ),
    ).toBeNull();
  });
});

describe("displayLabel", () => {
  it("shows the identity key when the protocol declares no label", () => {
    expect(
      displayLabel(
        restBinding({
          transport: "http",
          recognition: "express",
          method: "get",
          path: "/Users/:id",
        }),
      ),
    ).toBe("GET /users/{id}");
  });

  it("keeps a readable half when REST names only one, and says the method went unread", () => {
    expect(
      displayLabel(
        restBinding({
          transport: "http",
          recognition: "express",
          method: null,
          path: "/users",
        }),
      ),
    ).toBe("(method unread) /users");
  });

  it("shows the whole message-bus channel, bus included", () => {
    expect(
      displayLabel(
        messageBusBinding({
          recognition: "cloudformation",
          messageBus: "eventbridge",
          channel: "default#order.placed",
        }),
      ),
    ).toBe("bus:eventbridge default#order.placed");
  });

  it("says a null channel is named at runtime", () => {
    expect(
      displayLabel(
        messageBusBinding({
          recognition: "runtime-node",
          messageBus: "aws_sqs",
          channel: null,
        }),
      ),
    ).toBe("bus:aws_sqs (channel named at runtime)");
  });

  it("falls back to the variant and recognizer when nothing is named", () => {
    const binding = restBinding({
      transport: "http",
      recognition: "express",
      method: null,
      path: null,
    });
    expect(boundaryLabel(binding)).toBeNull();
    expect(displayLabel(binding)).toBe("rest:express");
  });

  it("names the deployable a runtime's environment belongs to", () => {
    const declared: BoundaryBinding = {
      transport: "os",
      recognition: "cloudformation",
      semantics: {
        name: "runtime-config",
        deploymentTarget: "lambda",
        instanceName: "GetAccountFunction",
      },
    };
    expect(displayLabel(declared)).toBe("runtime-config:GetAccountFunction");
  });

  it("keeps the fallback for a read in code, which states no deployable", () => {
    const read: BoundaryBinding = {
      transport: "os",
      recognition: "@suss/runtime-node",
      semantics: { name: "runtime-config" },
    };
    expect(boundaryLabel(read)).toBeNull();
    expect(displayLabel(read)).toBe("runtime-config:@suss/runtime-node");
  });
});

describe("labelWithDetail", () => {
  it("prints a read with no label of its own as the protocol and the name", () => {
    const read: BoundaryBinding = {
      transport: "os",
      recognition: "@suss/runtime-node",
      semantics: { name: "runtime-config" },
    };
    expect(labelWithDetail(read, "ACCOUNTS_REGION")).toBe(
      "runtime-config ACCOUNTS_REGION",
    );
  });

  it("keeps a boundary's own label in front of the name", () => {
    const declared: BoundaryBinding = {
      transport: "os",
      recognition: "cloudformation",
      semantics: {
        name: "runtime-config",
        deploymentTarget: "lambda",
        instanceName: "GetAccountFunction",
      },
    };
    expect(labelWithDetail(declared, "ACCOUNTS_REGION")).toBe(
      "runtime-config:GetAccountFunction ACCOUNTS_REGION",
    );
  });
});

describe("what a protocol says about its own checking", () => {
  const route = restBinding({
    transport: "http",
    method: "GET",
    path: "/users",
    recognition: "express",
  });
  const channel = messageBusBinding({
    messageBus: "aws_sqs",
    channel: "OrdersQueue",
    recognition: "aws-sqs",
  });

  it("says a route exchanges an HTTP response and a channel does not", () => {
    expect(exchangesHttpResponses(route)).toBe(true);
    expect(exchangesHttpResponses(channel)).toBe(false);
  });

  it("says a client of a route reads and writes, and a consumer of a channel only reads", () => {
    expect(consumedAs(route)).toEqual(["reads", "writes"]);
    expect(consumedAs(channel)).toEqual(["reads"]);
  });

  it("says a send is an unsettled job only on a job queue with no channel", () => {
    const job = (messageBus: "activejob" | "aws_sqs", name: string | null) =>
      messageBusBinding({ messageBus, channel: name, recognition: "test" });
    expect(isUnsettledJob(job("activejob", null))).toBe(true);
    expect(isUnsettledJob(job("activejob", "ReportJob"))).toBe(false);
    expect(isUnsettledJob(job("aws_sqs", null))).toBe(false);
    expect(isUnsettledJob(route)).toBe(false);
  });

  it("says a request leaves the process and a function call does not", () => {
    expect(leavesTheProcess(route)).toBe(true);
    expect(leavesTheProcess(channel)).toBe(true);
    expect(
      leavesTheProcess(
        functionCallBinding({
          transport: "in-process",
          recognition: "react",
          module: "./Button",
        }),
      ),
    ).toBe(false);
  });

  it("says the message-bus pass reports its own unpaired channels", () => {
    expect(reportsUnpairedItself(channel)).toBe(true);
    expect(reportsUnpairedItself(route)).toBe(false);
  });

  it("says a finding at the runtime config is a read of a name, and one at a store is not", () => {
    expect(
      findingsAreReadsByName(
        runtimeConfigBinding({ recognition: "@suss/runtime-node" }),
      ),
    ).toBe(true);
    expect(
      findingsAreReadsByName(
        storageBinding({
          recognition: "prisma",
          storageSystem: "postgresql",
          scope: "default",
          container: "users",
        }),
      ),
    ).toBe(false);
    expect(findingsAreReadsByName(route)).toBe(false);
  });
});

describe("canPair", () => {
  it("says a keyed boundary can pair", () => {
    const route = restBinding({
      transport: "http",
      method: "*",
      path: "/users",
      recognition: "express",
    });
    expect(canPair(route)).toBe(true);
  });

  it("says a route missing its path pairs with nothing", () => {
    const route = restBinding({
      transport: "http",
      method: "GET",
      path: null,
      recognition: "express",
    });
    expect(canPair(route)).toBe(false);
  });

  it("says a resolver with no type pairs with nothing", () => {
    const resolver = graphqlResolverBinding({
      transport: "http",
      recognition: "apollo",
      typeName: null,
      fieldName: "pet",
    });
    expect(canPair(resolver)).toBe(false);
  });

  it("says a keyless GraphQL operation still pairs, through its own pass", () => {
    const operation = graphqlOperationBinding({
      transport: "http",
      recognition: "apollo-client",
      operationType: "query",
    });
    expect(canPair(operation)).toBe(true);
  });

  it("says a runtime-named channel still pairs, through env-chain collapsing", () => {
    const channel = messageBusBinding({
      messageBus: "aws_sqs",
      channel: null,
      recognition: "aws-sqs",
    });
    expect(canPair(channel)).toBe(true);
  });

  it("says an in-repo function-call unit pairs through call edges, not a key", () => {
    const component = functionCallBinding({
      transport: "in-process",
      recognition: "react",
    });
    expect(canPair(component)).toBe(true);
  });
});

describe("semanticsAgree", () => {
  const sqs = (channel: string) =>
    messageBusBinding({ recognition: "t", messageBus: "aws_sqs", channel })
      .semantics;

  it("differing variant names never agree", () => {
    const rest = restBinding({
      transport: "http",
      method: "GET",
      path: "/a",
      recognition: "t",
    }).semantics;
    expect(semanticsAgree(rest, sqs("orders"))).toBe(false);
  });

  it("a variant without sidesAgree agrees on the name alone", () => {
    const a = graphqlResolverBinding({
      transport: "http",
      recognition: "t",
      typeName: "Query",
      fieldName: "posts",
    }).semantics;
    const b = graphqlResolverBinding({
      transport: "http",
      recognition: "t",
      typeName: "Mutation",
      fieldName: "createPost",
    }).semantics;
    expect(semanticsAgree(a, b)).toBe(true);
  });

  it("a variant with sidesAgree gets the deciding call", () => {
    expect(semanticsAgree(sqs("orders"), sqs("orders"))).toBe(true);
    expect(semanticsAgree(sqs("orders"), sqs("invoices"))).toBe(false);
  });
});

describe("boundaryLabel fallbacks", () => {
  it("falls back to the identity key when a variant defines no display label", () => {
    const resolver = graphqlResolverBinding({
      transport: "http",
      recognition: "t",
      typeName: "Query",
      fieldName: "posts",
    });
    expect(boundaryLabel(resolver)).toBe("gql:Query.posts");
  });

  it("uses the display label where a variant defines one", () => {
    const bus = messageBusBinding({
      recognition: "t",
      messageBus: "aws_sqs",
      channel: null,
    });
    expect(boundaryLabel(bus)).toContain("bus:aws_sqs");
  });
});

describe("how a store is spelled", () => {
  const store = (opts: {
    scope?: string;
    container?: string | null;
    accessPath?: string | null;
    storageSystem?: string | null;
  }) =>
    storageBinding({
      recognition: "prisma",
      storageSystem:
        opts.storageSystem === undefined ? "postgresql" : opts.storageSystem,
      scope: opts.scope ?? "default",
      container: opts.container === undefined ? "invoices" : opts.container,
      accessPath: opts.accessPath ?? null,
    });

  it("writes the system and the container a reader types back", () => {
    expect(boundaryLabel(store({}))).toBe("postgresql:invoices");
  });

  it("keeps a scope that is not the default, which tells two apart", () => {
    expect(boundaryLabel(store({ scope: "billing" }))).toBe(
      "postgresql:billing/invoices",
    );
  });

  it("writes a secondary way in after the container it belongs to", () => {
    expect(boundaryLabel(store({ accessPath: "by-customer" }))).toBe(
      "postgresql:invoices#by-customer",
    );
  });

  it("says so when the source states a container it could not settle", () => {
    expect(boundaryLabel(store({ container: null }))).toBe(
      "postgresql:<unnamed container>",
    );
  });

  it("says so when the source states an engine it could not settle", () => {
    expect(boundaryLabel(store({ storageSystem: null }))).toBe(
      "<unknown engine>:invoices",
    );
  });

  it("still has no key, because grounding is what pairs one", () => {
    expect(boundaryKey(store({}))).toBeNull();
  });
});

describe("a metric boundary", () => {
  const metric = (metricType: string | null) =>
    metricBinding({
      recognition: "terraform",
      metricSystem: "cloud-monitoring",
      metricType,
    });

  it("keys on the system and the type both sides spell", () => {
    expect(boundaryKey(metric("logging.googleapis.com/user/refusals"))).toBe(
      "metric:cloud-monitoring logging.googleapis.com/user/refusals",
    );
  });

  it("pairs with nothing when a source states a metric it could not spell", () => {
    expect(boundaryKey(metric(null))).toBeNull();
    expect(canPair(metric(null))).toBe(false);
  });

  it("gives back measurements rather than a status and a body", () => {
    expect(exchangesHttpResponses(metric("a/b"))).toBe(false);
    expect(reportsUnpairedItself(metric("a/b"))).toBe(false);
  });
});

/** A deployment that gives one answer to everything it is asked. */
const always = (
  answer: string | null,
  channel: "setTo" | "pointsAt" = "setTo",
): Deployment => ({
  variableFor: (reference) => reference.root,
  setTo: () => (channel === "setTo" ? answer : null),
  pointsAt: () => (channel === "pointsAt" ? answer : null),
});

describe("groundedPairingKey", () => {
  const forwarder = restBinding({
    transport: "http",
    recognition: "fetch",
    method: "GET",
    path: "{API_BASE}/orders",
  });

  it("keys on the path a deploy-time base URL reaches", () => {
    expect(
      groundedPairingKey(forwarder, always("http://backend.internal")),
    ).toBe(
      pairingKey(
        restBinding({
          transport: "http",
          recognition: "express",
          method: "GET",
          path: "/orders",
        }),
      ),
    );
  });

  it("keys as before when nothing fills the name in", () => {
    expect(groundedPairingKey(forwarder, always(null))).toBe(
      pairingKey(forwarder),
    );
  });

  it("keys as before for a protocol with nothing to fill in", () => {
    const bus = messageBusBinding({
      recognition: "sqs",
      messageBus: "aws_sqs",
      channel: "orders",
    });
    expect(groundedPairingKey(bus, always("anything"))).toBe(pairingKey(bus));
  });
});

describe("groundBinding", () => {
  const invoke = unitInvocationBinding({
    recognition: "aws-lambda",
    deploymentTarget: "lambda",
    instanceName: "{ARCHIVE_WORKER_FUNCTION}",
  });

  it("names the unit the template points the variable at", () => {
    expect(
      groundBinding(invoke, always("ArchiveWorker", "pointsAt")).semantics,
    ).toMatchObject({ instanceName: "ArchiveWorker" });
  });

  it("leaves an invoke alone when nothing points the variable anywhere", () => {
    expect(groundBinding(invoke, always(null)).semantics).toMatchObject({
      instanceName: "{ARCHIVE_WORKER_FUNCTION}",
    });
  });

  it("leaves a callee the source named outright alone", () => {
    const named = unitInvocationBinding({
      recognition: "aws-lambda",
      deploymentTarget: "lambda",
      instanceName: "legacy-pricing",
    });
    expect(
      groundBinding(named, always("ArchiveWorker", "pointsAt")).semantics,
    ).toMatchObject({ instanceName: "legacy-pricing" });
  });

  it("names the store the deployment sets the variable to", () => {
    const store = storageBinding({
      recognition: "dynamodb",
      storageSystem: "aws.dynamodb",
      scope: "default",
      container: "{SUBSCRIBERS_TABLE}",
    });
    expect(
      groundBinding(store, always("prod-subscribers-v1")).semantics,
    ).toMatchObject({ container: "prod-subscribers-v1" });
  });

  it("leaves a store the source named outright alone", () => {
    const store = storageBinding({
      recognition: "dynamodb",
      storageSystem: "aws.dynamodb",
      scope: "default",
      container: "orders",
    });
    expect(groundBinding(store, always("elsewhere")).semantics).toMatchObject({
      container: "orders",
    });
  });

  it("leaves a store with no container at all alone", () => {
    const store = storageBinding({
      recognition: "dynamodb",
      storageSystem: "aws.dynamodb",
      scope: "default",
      container: null,
    });
    expect(groundBinding(store, always("elsewhere")).semantics).toMatchObject({
      container: null,
    });
  });

  it("leaves an invoke whose callee is worked out at run time alone", () => {
    const unnamed = unitInvocationBinding({
      recognition: "aws-lambda",
      deploymentTarget: "lambda",
      instanceName: null,
    });
    expect(
      groundBinding(unnamed, always("ArchiveWorker", "pointsAt")).semantics,
    ).toMatchObject({ instanceName: null });
  });

  it("leaves everything alone for a run with no deployment in it", () => {
    expect(groundBinding(invoke, NOTHING_DEPLOYED)).toBe(invoke);
    expect(NOTHING_DEPLOYED.variableFor({ root: "X", fields: [] })).toBeNull();
    expect(NOTHING_DEPLOYED.setTo({ root: "X", fields: [] })).toBeNull();
    expect(NOTHING_DEPLOYED.pointsAt({ root: "X", fields: [] })).toBeNull();
  });
});

describe("nameReference", () => {
  it("says where a callee stated as a variable points", () => {
    expect(
      nameReference(
        unitInvocationBinding({
          recognition: "aws-lambda",
          deploymentTarget: "lambda",
          instanceName: "{ARCHIVE_WORKER_FUNCTION}",
        }),
      ),
    ).toEqual({ root: "ARCHIVE_WORKER_FUNCTION", fields: [] });
  });

  it("says nothing for a callee the source named outright", () => {
    expect(
      nameReference(
        unitInvocationBinding({
          recognition: "aws-lambda",
          deploymentTarget: "lambda",
          instanceName: "legacy-pricing",
        }),
      ),
    ).toBeNull();
  });

  it("says where a base URL the source left open points", () => {
    expect(
      nameReference(
        restBinding({
          transport: "http",
          recognition: "fetch",
          method: "GET",
          path: "{env.API_BASE}/orders",
        }),
      ),
    ).toEqual({ root: "env", fields: ["API_BASE"] });
  });

  it("says nothing for a protocol whose names the source settles", () => {
    expect(
      nameReference(
        messageBusBinding({
          recognition: "sqs",
          messageBus: "aws_sqs",
          channel: "orders",
        }),
      ),
    ).toBeNull();
  });
});

describe("a function-call binding that states its module", () => {
  it("keys an in-repo action by module and export name", () => {
    expect(
      boundaryKey({
        transport: "http",
        semantics: {
          name: "function-call",
          module: "app/actions.ts",
          exportName: "createOrder",
        },
        recognition: "nextjs",
      }),
    ).toBe("fn:app/actions.ts::createOrder");
  });

  it("rewrites the module path and leaves a pathless protocol alone", () => {
    const rewritten = withRewrittenPaths(
      {
        transport: "http",
        semantics: {
          name: "function-call",
          module: "/repo/app/actions.ts",
          exportName: "createOrder",
        },
        recognition: "nextjs",
      },
      (one) => one.replace("/repo/", ""),
    );
    expect(
      rewritten.semantics.name === "function-call"
        ? rewritten.semantics.module
        : undefined,
    ).toBe("app/actions.ts");

    const untouched = withRewrittenPaths(
      {
        transport: "http",
        semantics: { name: "rest", method: "GET", path: "/x" },
        recognition: "express",
      },
      () => "changed",
    );
    expect(untouched.semantics).toMatchObject({ path: "/x" });
  });

  it("leaves a module name alone, since it is not a path", () => {
    const rewritten = withRewrittenPaths(
      functionCallBinding({
        transport: "in-process",
        recognition: "modules",
        module: "billing",
        exportName: "chargeInvoice",
      }),
      (one) => `../${one}`,
    );
    expect(rewritten.semantics).toMatchObject({ module: "billing" });
    expect(boundaryKey(rewritten)).toBe("fn:billing::chargeInvoice");
  });
});

describe("bindingIs", () => {
  const bus = messageBusBinding({
    recognition: "test",
    messageBus: "aws_sqs",
    channel: "orders",
  });

  it("says yes for the protocol the binding is, and narrows to it", () => {
    expect(bindingIs(bus, "message-bus")).toBe(true);
    if (bindingIs(bus, "message-bus")) {
      expect(bus.semantics.channel).toBe("orders");
    }
  });

  it("says no for another protocol", () => {
    expect(bindingIs(bus, "storage")).toBe(false);
  });

  it("says no rather than throwing when there is no binding", () => {
    expect(bindingIs(null, "message-bus")).toBe(false);
    expect(bindingIs(undefined, "message-bus")).toBe(false);
  });
});

describe("namedBinding", () => {
  it("fills in the table of a read the adapter left unnamed", () => {
    const read = storageBinding({
      recognition: "sqlalchemy",
      storageSystem: "postgresql",
      scope: "default",
      container: null,
    });

    expect(displayLabel(namedBinding(read, "Tool"))).toBe("postgresql:Tool");
  });

  it("keeps a binding whose names never depend on the object", () => {
    const route = getAt("/tools");

    expect(namedBinding(route, "Tool")).toBe(route);
  });
});
