/**
 * The Rust copy of the CLI's cross-language test of one route table
 * written with blocks in Ruby, callbacks in TypeScript and lists in
 * Python. Rust writes the callbacks as closures and the objects as struct
 * literals, and the call that starts the table as a static's value, since
 * Rust writes no statement outside a function. Rust writes no spread
 * inside a list, so the table of objects leaves out the entry the others
 * spread.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeRoutes } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

import type {
  ChildrenIn,
  RouteSet,
  RouteTableDeclaration,
} from "@suss/recognize";

const RUST = lines(
  "static TABLE: Table = routes(|| {",
  '    get("/health", "status#show");',
  '    concern("commentable", || {',
  '        post("comments", "comments#create");',
  "    });",
  '    scope("/api", || {',
  '        get("/x", "a#b");',
  '        resources("orders", || {',
  '            concerns("commentable");',
  "        });",
  "    });",
  "});",
);

const IN_CALLBACK = (after: number): ChildrenIn => ({
  in: "callback",
  at: after,
});

const serves = (method: string) =>
  ({
    role: "serves",
    methods: [method],
    path: [{ at: 0 }],
    handler: [{ at: 1 }],
  }) as const;

const TABLE: RouteTableDeclaration = {
  roots: { kinds: { routes: 0 }, children: IN_CALLBACK(0) },
  handler: { separator: "#", namespaceJoin: "/" },
  loops: [],
  roles: {
    get: serves("GET"),
    post: serves("POST"),
    scope: { role: "scopes", path: [{ at: 0 }], children: IN_CALLBACK(1) },
    resources: {
      role: "expands",
      name: { at: 0 },
      rows: {
        index: [{ method: "GET", suffix: "" }],
        show: [{ method: "GET", suffix: "{member}" }],
      },
      controllerNaming: "asWritten",
      nested: "singularId",
      member: "id",
      children: IN_CALLBACK(1),
    },
    concern: { role: "fragment", name: { at: 0 }, children: IN_CALLBACK(1) },
    concerns: { role: "replay", names: { from: 0 } },
  },
};

/** A table whose entries are objects in a list, each handing over a value as its handler. */
const OBJECTS: RouteTableDeclaration = {
  roots: { kinds: { routes: 0 }, children: { in: "list", pick: { at: 0 } } },
  roles: {
    entry: {
      role: "serves",
      methods: ["GET"],
      path: [{ key: "path" }],
      index: { key: "index" },
      handler: { value: [{ key: "handler" }] },
      children: [{ in: "list", pick: { key: "children" } }],
    },
  },
  objects: "entry",
  loops: [],
};

const OBJECTS_RUST = lines(
  "static NESTED: [Route; 2] = [",
  '    Route { path: "b", handler: h2 },',
  "    Route { index: true, handler: h3 },",
  "];",
  "",
  "static TABLE: Table = routes(vec![",
  '    Route { path: "/a", handler: h1, children: &NESTED },',
  '    Route { path: base, handler: h4, children: &[Route { path: "c", handler: h5 }] },',
  "    make(),",
  "]);",
);

const OBJECT_ROUTES = [
  "GET /a h1",
  "GET /a/b h2",
  "GET /a h3",
  "pathUnread h4",
  "prefixUnread h5",
  "notAnEntry make()",
];

/** Why a callback's own statements do not read yet. */
const BODY_CALLS_UNSTATED =
  "waits for bodyCallAt rows in src/facts, which ValueOps.bodyCalls reads";

afterAll(removePackProjects);

async function compose(
  source: string,
  declaration: RouteTableDeclaration,
): Promise<RouteSet> {
  const at = await packProject({ "src/main.rs": source });
  return composeRoutes(declaration, {
    files: [{ module: at.module("src/main.rs"), displayPath: "routes" }],
    ownerOf: (owner) => (owner === "" ? { table: "app" } : null),
    include: () => null,
    naming: {
      singular: (word) => word.replace(/s$/, ""),
      plural: (word) => `${word}s`,
    },
  });
}

/** Every route the set gives the actions the table above serves. */
function served(set: RouteSet) {
  return Object.fromEntries(
    [
      ["status", "show"],
      ["a", "b"],
      ["orders", "index"],
      ["orders", "show"],
      ["comments", "create"],
    ].map(([controller, action]) => [
      `${controller}#${action}`,
      set.routesFor(controller ?? "", action ?? ""),
    ]),
  );
}

/** Each outcome, with a value by its source text. */
function outcomes(set: RouteSet): string[] {
  return set.outcomes.map((outcome) => {
    if (outcome.kind === "route") {
      return `${outcome.method} ${outcome.path} ${outcome.handler.source?.()}`;
    }
    if ("link" in outcome) {
      return `${outcome.reason} ${outcome.link.method()}`;
    }
    if ("handler" in outcome) {
      return `${outcome.reason} ${outcome.handler.source?.()}`;
    }
    return "value" in outcome
      ? `${outcome.reason} ${outcome.value.source?.()}`
      : outcome.reason;
  });
}

describe("one route table written in Rust", () => {
  it.todo(
    `gives the routes the other languages give from blocks, callbacks and lists (${BODY_CALLS_UNSTATED})`,
    async () => {
      expect(served(await compose(RUST, TABLE))).toEqual({
        "status#show": [{ method: "GET", path: "/health" }],
        "a#b": [{ method: "GET", path: "/api/x" }],
        "orders#index": [{ method: "GET", path: "/api/orders" }],
        "orders#show": [{ method: "GET", path: "/api/orders/:id" }],
        "comments#create": [
          { method: "POST", path: "/api/orders/:order_id/comments" },
        ],
      });
    },
  );
});

describe("one table of objects written in Rust", () => {
  it("gives the routes the other languages give from struct literals, and says the same entries did not read", async () => {
    expect(outcomes(await compose(OBJECTS_RUST, OBJECTS))).toEqual(
      OBJECT_ROUTES,
    );
  });
});
