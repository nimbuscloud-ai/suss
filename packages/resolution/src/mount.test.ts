import { describe, expect, it } from "vitest";

import { joinMountedPath, type MountEdge, mountedPathsOf } from "./mount.js";

function edgesOf(
  pairs: Record<string, MountEdge[]>,
): ReadonlyMap<string, readonly MountEdge[]> {
  return new Map(Object.entries(pairs));
}

const GUESS = { why: "a guess", missingPrefix: false };

describe("a path joined onto its mount's prefix", () => {
  it.each([
    ["/v1", "/orders", "/v1/orders"],
    ["/v1/", "/orders", "/v1/orders"],
    // Fastify serves `one.get("orders")` in a plugin at "/v1/" here.
    ["/v1/", "orders", "/v1/orders"],
    ["/", "orders", "/orders"],
    ["/", "/orders", "/orders"],
    ["/v1", "orders", "/v1orders"],
    ["/v1/", "", "/v1"],
  ])("puts %j in front of %j as %j", (prefix, path, joined) => {
    expect(joinMountedPath(prefix, path)).toBe(joined);
  });

  it.each([
    ["/v1", "*", "wildcard", "/v1/*"],
    ["/v1/", "*", "wildcard", "/v1/*"],
    ["/v1", "/*", "wildcard", "/v1/*"],
    ["/v1", "*.js", "wildcard", "/v1/*.js"],
    ["/v1", "{*rest}", "wildcard", "/v1/{*rest}"],
    ["/v1", "orders", "wildcard", "/v1orders"],
    ["/v1", "", "wildcard", "/v1"],
    ["/v1", "orders", "everyPath", "/v1/orders"],
    ["/v1", "*", "everyPath", "/v1/*"],
    ["", "v1", "everyPath", "/v1"],
    ["/v1/", "", "everyPath", "/v1"],
  ] as const)(
    "puts %j in front of %j as %s asks: %j",
    (prefix, path, slashBefore, joined) => {
      expect(joinMountedPath(prefix, path, slashBefore)).toBe(joined);
    },
  );
});

describe("what mount composition says per edge shape", () => {
  it("an unmounted child composes to the empty prefix", () => {
    expect(mountedPathsOf(edgesOf({}), "router")).toEqual({
      paths: [""],
      unread: false,
    });
  });

  it("one mount composes one prefix", () => {
    const edges = edgesOf({
      router: [{ parentId: "app", prefix: "/api" }],
    });
    expect(mountedPathsOf(edges, "router")).toEqual({
      paths: ["/api"],
      unread: false,
    });
  });

  it("each mount in a chain is joined by its own rule, and the child's is kept for its paths", () => {
    const edges = edgesOf({
      outer: [{ parentId: "app", prefix: "api", slashBefore: "everyPath" }],
      inner: [{ parentId: "outer", prefix: "v1", slashBefore: "everyPath" }],
      plugin: [{ parentId: "outer", prefix: "v1" }],
    });
    expect(mountedPathsOf(edges, "inner")).toEqual({
      paths: ["/api/v1"],
      unread: false,
      slashBefore: "everyPath",
    });
    expect(mountedPathsOf(edges, "plugin")).toEqual({
      paths: ["/apiv1"],
      unread: false,
    });
  });

  it("a chain longer than any old hop bound composes through", () => {
    const pairs: Record<string, MountEdge[]> = {};
    for (let i = 1; i <= 7; i++) {
      pairs[`r${i}`] = [{ parentId: `r${i - 1}`, prefix: `/v${i}` }];
    }
    expect(mountedPathsOf(edgesOf(pairs), "r7").paths).toEqual([
      "/v1/v2/v3/v4/v5/v6/v7",
    ]);
  });

  it("a router mounted twice states both paths", () => {
    const edges = edgesOf({
      router: [
        { parentId: "appA", prefix: "/api" },
        { parentId: "appB", prefix: "/internal" },
      ],
    });
    expect(mountedPathsOf(edges, "router")).toEqual({
      paths: ["/api", "/internal"],
      unread: false,
    });
  });

  it("two mounts landing at the one path state it once", () => {
    const edges = edgesOf({
      router: [
        { parentId: "appA", prefix: "/api" },
        { parentId: "appB", prefix: "/api" },
      ],
    });
    expect(mountedPathsOf(edges, "router").paths).toEqual(["/api"]);
  });

  it("identical local prefixes with different ancestors state a path each", () => {
    const edges = edgesOf({
      router: [
        { parentId: "app1", prefix: "/api" },
        { parentId: "app2", prefix: "/api" },
      ],
      app1: [{ parentId: "root", prefix: "/v1" }],
    });
    expect(mountedPathsOf(edges, "router").paths).toEqual(["/v1/api", "/api"]);
  });

  it("a prefix that doesn't read is unread beside the one that does", () => {
    const edges = edgesOf({
      router: [
        { parentId: "app", prefix: "/api" },
        { parentId: "app", prefix: null },
      ],
    });
    expect(mountedPathsOf(edges, "router")).toEqual({
      paths: ["/api"],
      unread: true,
    });
  });

  it("an ancestor's unread prefix leaves its child unread", () => {
    const edges = edgesOf({
      router: [{ parentId: "api", prefix: "/users" }],
      api: [{ parentId: "app", prefix: null }],
    });
    expect(mountedPathsOf(edges, "router")).toEqual({
      paths: [],
      unread: true,
    });
  });

  it("a cycle states no path", () => {
    const edges = edgesOf({
      a: [{ parentId: "b", prefix: "/x" }],
      b: [{ parentId: "a", prefix: "/y" }],
    });
    expect(mountedPathsOf(edges, "a")).toEqual({ paths: [], unread: true });
  });

  it("more prefixes than the cap leaves the rest unread", () => {
    const pairs: Record<string, MountEdge[]> = {};
    for (let i = 1; i <= 7; i++) {
      pairs[`r${i}`] = ["/a", "/b"].map((prefix) => ({
        parentId: `r${i - 1}`,
        prefix,
      }));
    }
    const mounted = mountedPathsOf(edgesOf(pairs), "r7");
    expect(mounted.paths).toHaveLength(64);
    expect(mounted.unread).toBe(true);
  });

  it("a doubt about a mount reaches every router under it", () => {
    const edges = edgesOf({
      router: [{ parentId: "app", prefix: "", doubt: GUESS }],
      leaf: [{ parentId: "router", prefix: "/a" }],
    });
    expect(mountedPathsOf(edges, "leaf")).toEqual({
      paths: ["/a"],
      unread: false,
      doubts: new Map([["/a", GUESS]]),
    });
  });

  it("a path is missing a prefix only when every mount that gives it is", () => {
    const guessed = { parentId: "app", prefix: "", doubt: GUESS };
    const missing = {
      parentId: "app",
      prefix: "",
      doubt: { why: "a prefix that wasn't read", missingPrefix: true },
    };
    for (const mounts of [
      [guessed, missing],
      [missing, guessed],
    ]) {
      expect(
        mountedPathsOf(edgesOf({ router: mounts }), "router").doubts,
      ).toEqual(new Map([["", GUESS]]));
    }
  });

  it("a path another mount gives for sure isn't in doubt, whichever comes first", () => {
    const guessed = { parentId: "app", prefix: "", doubt: GUESS };
    const sure = { parentId: "app", prefix: "" };
    for (const mounts of [
      [guessed, sure],
      [sure, guessed],
    ]) {
      expect(mountedPathsOf(edgesOf({ router: mounts }), "router")).toEqual({
        paths: [""],
        unread: false,
      });
    }
  });

  it("a root prefix leaves the child where its parent is", () => {
    const edges = edgesOf({
      router: [{ parentId: "app", prefix: "/api" }],
      leaf: [{ parentId: "router", prefix: "/" }],
    });
    expect(mountedPathsOf(edges, "leaf").paths).toEqual(["/api/"]);
  });
});
