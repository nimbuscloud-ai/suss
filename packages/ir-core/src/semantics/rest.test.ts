/**
 * The REST protocol's request matching: whether a declared route
 * handles a concrete method and path. The flow walk asks this through
 * the registry, so what a route admits is pinned down here, in the
 * protocol's own module, and nowhere else.
 */

import { describe, expect, it } from "vitest";

import {
  agreementLabel,
  operationKey,
  semanticsAgree,
  servesRequest,
  unreadAgreementBinding,
  withinScope,
  withoutOpenName,
} from "../boundaryKey.js";
import { referenceName } from "../boundaryName.js";
import { namesBoundaryExactly } from "../boundarySpelling.js";
import {
  opensWithBase,
  pathAfterBase,
  pathsEndingIn,
  pathsUnder,
  restSemantics,
  routeOf,
  routePathAdmits,
  routePathsMeet,
} from "./rest.js";

import type { Deployment } from "../deployment.js";
import type { BoundaryBinding } from "../index.js";

describe("routeOf", () => {
  it("gives the one method and path of a route", () => {
    const get = { name: "rest", method: "get", path: "/orders" } as const;
    expect(routeOf(get)).toEqual({ method: "GET", path: "/orders" });
    expect(routeOf({ ...get, method: "*" })?.method).toBeNull();
    expect(routeOf({ ...get, method: null, path: null })).toEqual({
      method: null,
      path: null,
    });
  });

  it("gives nothing for another protocol", () => {
    expect(
      routeOf({
        name: "message-bus",
        messageBus: "aws_sqs",
        channel: "orders",
      }),
    ).toBeNull();
    expect(routeOf(undefined)).toBeNull();
  });
});

describe("routePathAdmits", () => {
  it("admits an exact path and refuses a different one", () => {
    expect(routePathAdmits("/api/orders/_health", "/api/orders/_health")).toBe(
      true,
    );
    expect(routePathAdmits("/api/orders/_health", "/api/orders/123")).toBe(
      false,
    );
  });

  it("reads a param as exactly one segment, in either spelling", () => {
    expect(routePathAdmits("/orders/{id}", "/orders/123")).toBe(true);
    expect(routePathAdmits("/orders/:id", "/orders/123")).toBe(true);
    expect(routePathAdmits("/orders/{id}", "/orders/123/lines")).toBe(false);
    expect(routePathAdmits("/orders/{id}", "/orders/")).toBe(false);
  });

  it("reads a star across segments and as empty, Express 4's rule", () => {
    expect(routePathAdmits("/api/orders/*", "/api/orders/123")).toBe(true);
    expect(routePathAdmits("/api/orders/*", "/api/orders/a/b")).toBe(true);
    expect(routePathAdmits("/api/orders/*", "/api/orders")).toBe(true);
    expect(routePathAdmits("/api/orders/*", "/api/other/123")).toBe(false);
  });

  it("reads a range modifier on a param the way Express does", () => {
    expect(routePathAdmits("/api/:v/:tenant?/orders", "/api/v1/orders")).toBe(
      true,
    );
    expect(
      routePathAdmits("/api/:v/:tenant?/orders", "/api/v1/acme/orders"),
    ).toBe(true);
    expect(
      routePathAdmits("/api/:v/:tenant?/orders", "/api/v1/acme/eu/orders"),
    ).toBe(false);
    expect(routePathAdmits("/files/:rest+", "/files")).toBe(false);
    expect(routePathAdmits("/files/:rest+", "/files/a/b")).toBe(true);
    expect(routePathAdmits("/files/:rest*", "/files")).toBe(true);
  });

  it("reads a set piece as any one of its options", () => {
    expect(routePathAdmits("/api(/v2|)/orders", "/api/orders")).toBe(true);
    expect(routePathAdmits("/api(/v2|)/orders", "/api/v2/orders")).toBe(true);
    expect(routePathAdmits("/api(/v2|)/orders", "/api/v1/orders")).toBe(false);
  });

  it("compares on the normalized forms: trailing slash stripped, static segments case-folded", () => {
    expect(routePathAdmits("/Orders/{id}/", "/orders/123")).toBe(true);
    expect(routePathAdmits("/orders", "/ORDERS/")).toBe(true);
  });
});

describe("restSemantics servesRequest", () => {
  const serves = restSemantics.behavior.servesRequest;
  if (serves === undefined) {
    throw new Error("rest must define servesRequest");
  }

  it("answers with its own match when both halves are named", () => {
    const route = { name: "rest" as const, method: "GET", path: "/orders" };
    expect(serves(route, "GET", "/orders")).toBe("match");
    expect(serves(route, "POST", "/orders")).toBe("nomatch");
    expect(serves(route, "GET", "/other")).toBe("nomatch");
  });

  it("lets an every-method route answer any method", () => {
    const route = { name: "rest" as const, method: "*", path: "/orders/*" };
    expect(serves(route, "DELETE", "/orders/9")).toBe("match");
  });

  it("abstains when either half is unnamed, never refusing", () => {
    expect(
      serves({ name: "rest", method: null, path: "/orders" }, "GET", "/orders"),
    ).toBe("unknown");
    expect(
      serves({ name: "rest", method: "GET", path: null }, "GET", "/orders"),
    ).toBe("unknown");
  });

  it("abstains for a route below a base when some base makes it take the request, and refuses when none does", () => {
    const route = {
      name: "rest" as const,
      method: "GET",
      path: "{BASE}/orders/{id}",
    };
    expect(serves(route, "GET", "/orders/7")).toBe("unknown");
    expect(serves(route, "GET", "/shop/orders/7")).toBe("unknown");
    expect(serves(route, "GET", "/orders")).toBe("nomatch");
    expect(serves(route, "GET", "/shop/carts/7")).toBe("nomatch");
    expect(serves(route, "POST", "/shop/orders/7")).toBe("nomatch");
  });

  it("abstains for any request to a route served at its base", () => {
    const route = { name: "rest" as const, method: "GET", path: "{BASE}" };
    expect(serves(route, "GET", "/shop")).toBe("unknown");
    expect(serves(route, "GET", "/")).toBe("unknown");
  });
});

describe("a route below a base the deployment sets", () => {
  const rest = (method: string, path: string): BoundaryBinding => ({
    transport: "http",
    semantics: { name: "rest", method, path },
    recognition: "test",
  });

  it("opens with a hole, where a parameter further along does not", () => {
    expect(opensWithBase("{RootPath}/api/repos")).toBe(true);
    expect(opensWithBase("{RootPath}")).toBe(true);
    expect(opensWithBase("/api/repos/{id}")).toBe(false);
  });

  it("has a path after its base, normalized", () => {
    expect(pathAfterBase("{RootPath}/API/repos/:id/")).toBe("/api/repos/{id}");
    expect(pathAfterBase("/API/repos/:id")).toBe("/api/repos/{id}");
  });

  it("meets its spec's operation on the path after the base", () => {
    expect(operationKey(rest("GET", "{RootPath}/api/repos/:repo_id"))).toBe(
      operationKey(rest("GET", "/api/repos/{repoId}")),
    );
  });

  it("is picked out by its route written with or without the base", () => {
    const based = rest("GET", "{RootPath}/api/repos");
    expect(namesBoundaryExactly("GET /api/repos", based)).toBe(true);
    expect(namesBoundaryExactly("GET {RootPath}/api/repos", based)).toBe(true);
    expect(namesBoundaryExactly("GET /api/repos/{id}", based)).toBe(false);
    expect(namesBoundaryExactly("POST /api/repos", based)).toBe(false);
  });
});

describe("a route whose path is missing its prefix", () => {
  const route = (path: string | null): BoundaryBinding => ({
    transport: "http",
    semantics: { name: "rest", method: "GET", path },
    recognition: "test",
  });

  it.each(["/cats", "/:id/history", "/{id}.json", "/cats/:id", "/v1/*", null])(
    "keeps the path %s",
    (path) => {
      expect(withoutOpenName(route(path))).toBeNull();
    },
  );

  it.each([
    "/",
    "/:id",
    "/{id}/{version}",
    "/:pk([0-9a-f]{8})",
    "/:rest*",
    "*",
  ])("has no path without the prefix of %s", (path) => {
    expect(withoutOpenName(route(path))).toEqual({
      rest: path,
      binding: route(null),
    });
  });

  it("applies to no protocol whose names take no prefix", () => {
    expect(
      withoutOpenName({
        transport: "queue",
        semantics: {
          name: "message-bus",
          messageBus: "aws_sqs",
          channel: null,
        },
        recognition: "test",
      }),
    ).toBeNull();
  });
});

describe("a path with a part missing", () => {
  it.each([
    [pathsUnder("/admin"), "/admin/reports/1", true],
    [pathsUnder("/admin/"), "/admin", true],
    [pathsUnder("admin"), "/admin/reports", true],
    [pathsUnder("/admin"), "/orders", false],
    [pathsUnder("/admin"), "/administrators", false],
    [pathsUnder("/orgs/:org"), "/orgs/7/reports", true],
    [pathsUnder("/"), "/anything/at/all", true],
    [pathsUnder(""), "/", true],
    [pathsEndingIn("/orders"), "/api/v1/orders", true],
    [pathsEndingIn("/orders"), "/orders", true],
    [pathsEndingIn("/orders"), "/api/orders/1", false],
    [pathsEndingIn("/:id"), "/api/1", true],
    [pathsEndingIn("/"), "/api/v1", true],
    [pathsEndingIn(pathsUnder("/admin")), "/v1/admin/reports", true],
    [pathsEndingIn(pathsUnder("/admin")), "/v1/reports", false],
  ])("%s fits %s: %s", (known, path, fits) => {
    expect(routePathsMeet(known, path)).toBe(fits);
  });
});

describe("withinScope through the registry", () => {
  const scoped = (path: string | null): BoundaryBinding => ({
    transport: "http",
    semantics: { name: "rest", method: "GET", path },
    recognition: "test",
  });

  it("puts a route the pattern admits inside it, and leaves the rest out", () => {
    expect(withinScope(scoped("/v1/tenants/{id}"), "/v1/*")).toBe(true);
    expect(withinScope(scoped("/health"), "/v1/*")).toBe(false);
    expect(withinScope(scoped(null), "/v1/*")).toBe(false);
  });

  it("leaves a protocol no pattern addresses out of every scope", () => {
    const binding: BoundaryBinding = {
      transport: "queue",
      semantics: { name: "message-bus", messageBus: "aws_sqs", channel: null },
      recognition: "test",
    };
    expect(withinScope(binding, "/v1/*")).toBe(false);
  });
});

describe("servesRequest through the registry", () => {
  it("dispatches a rest binding to the rest matcher", () => {
    const binding: BoundaryBinding = {
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/orders/{id}" },
      recognition: "test",
    };
    expect(servesRequest(binding, "GET", "/orders/7")).toBe("match");
  });

  it("answers null for a protocol without request matching, apart from an abstaining one", () => {
    const binding: BoundaryBinding = {
      transport: "queue",
      semantics: { name: "message-bus", messageBus: "aws_sqs", channel: null },
      recognition: "test",
    };
    expect(servesRequest(binding, "GET", "/orders/7")).toBeNull();
  });
});

describe("a call whose method suss couldn't read", () => {
  const call = (
    method: string | null,
    path: string | null,
  ): BoundaryBinding => ({
    transport: "http",
    semantics: { name: "rest", method, path },
    recognition: "test",
  });

  it("agrees with a route under any method once it has a path", () => {
    const open = unreadAgreementBinding(call(null, "/orders"));
    expect(open?.semantics).toEqual({
      name: "rest",
      method: "*",
      path: "/orders",
    });
    expect(
      semanticsAgree(
        (open as BoundaryBinding).semantics,
        call("DELETE", "/orders").semantics,
      ),
    ).toBe(true);
  });

  it("is left alone when the method was read or there is no path", () => {
    expect(unreadAgreementBinding(call("GET", "/orders"))).toBeNull();
    expect(unreadAgreementBinding(call(null, null))).toBeNull();
  });

  it("names each route by its method", () => {
    expect(agreementLabel(call("delete", "/orders"))).toBe("DELETE");
    expect(agreementLabel(call(null, "/orders"))).toBeNull();
  });
});

describe("restSemantics groundName", () => {
  const ground = restSemantics.behavior.groundName;
  if (ground === undefined) {
    throw new Error("rest must define groundName");
  }

  const route = (path: string | null) => ({
    name: "rest" as const,
    method: "GET",
    path,
  });
  // Which variable a dotted reference asks about is the deployment
  // reader's rule, so these stand in for it by taking the whole path.
  const sets = (values: Record<string, string>): Deployment => ({
    variableFor: (reference) => referenceName(reference),
    setTo: (reference) =>
      values[[reference.root, ...reference.fields].join(".")] ?? null,
    pointsAt: () => null,
  });

  it("takes the origin off when the base URL is one", () => {
    expect(
      ground(route("{API_BASE}/orders"), sets({ API_BASE: "http://backend" })),
    ).toEqual({ name: "rest", method: "GET", path: "/orders" });
  });

  it("keeps the prefix when the base URL is a path", () => {
    // The source cannot tell these two apart, which is why the adapter
    // leaves the hole in. Only the deployment says which one it is.
    expect(
      ground(route("{API_BASE}/orders"), sets({ API_BASE: "/api/v2" })),
    ).toEqual({ name: "rest", method: "GET", path: "/api/v2/orders" });
  });

  it("hands the whole reference over, dots and all", () => {
    expect(
      ground(
        route("{env.API_BASE}/orders"),
        sets({ "env.API_BASE": "http://backend" }),
      ),
    ).toEqual({ name: "rest", method: "GET", path: "/orders" });
  });

  it("gives back the root for a base URL with nothing after it", () => {
    expect(
      ground(route("{API_BASE}"), sets({ API_BASE: "http://backend" })),
    ).toEqual({ name: "rest", method: "GET", path: "/" });
  });

  it("leaves the path alone when nothing sets the variable", () => {
    expect(ground(route("{API_BASE}/orders"), sets({}))).toBeNull();
  });

  it("leaves a hole that is not at the front alone", () => {
    // `/orders/{id}` is a route parameter, and putting a deployed value
    // into one would be wrong.
    expect(ground(route("/orders/{id}"), sets({ id: "9" }))).toBeNull();
  });

  it("leaves a path the source never gave alone", () => {
    expect(
      ground(route(null), sets({ API_BASE: "http://backend" })),
    ).toBeNull();
  });
});
