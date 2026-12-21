/**
 * The Go copy of the CLI's cross-language test of one route table
 * written with blocks in Ruby, callbacks in TypeScript and lists in
 * Python. Go writes the callbacks as func literals, and the call that
 * starts the table as a package-level variable's value, since Go writes
 * no statement outside a function. Go writes no spread inside a list
 * literal, so the table of objects leaves out the entry the others spread.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeRoutes } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

import type {
  ChildrenIn,
  RouteSet,
  RouteTableDeclaration,
} from "@suss/recognize";

const GO = `package main

var _ = routes(func() {
	get("/health", "status#show")
	concern("commentable", func() {
		post("comments", "comments#create")
	})
	scope("/api", func() {
		get("/x", "a#b")
		resources("orders", func() {
			concerns("commentable")
		})
	})
})
`;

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

const OBJECTS_GO = `package main

var nested = []route{{path: "b", handler: h2}, {index: true, handler: h3}}

var _ = routes([]route{
	{path: "/a", handler: h1, children: nested},
	{path: base, handler: h4, children: []route{{path: "c", handler: h5}}},
	make(),
})
`;

/** The same table with each object written as a map literal, whose keys are strings. */
const MAPS_GO = `package main

var nested = []map[string]any{{"path": "b", "handler": h2}, {"index": true, "handler": h3}}

var _ = routes([]map[string]any{
	{"path": "/a", "handler": h1, "children": nested},
	{"path": base, "handler": h4, "children": []map[string]any{{"path": "c", "handler": h5}}},
	make(),
})
`;

const OBJECT_ROUTES = [
  "GET /a h1",
  "GET /a/b h2",
  "GET /a h3",
  "pathUnread h4",
  "prefixUnread h5",
  "notAnEntry make()",
];

/** Why a struct literal's fields do not read yet. */
const STRUCT_FIELDS_UNSTATED =
  "waits for writtenEntryAt rows on a struct literal's fields in src/facts/values.ts, which ValueOps.property reads";

/** Why a callback's own statements do not read yet. */
const BODY_CALLS_UNSTATED =
  "waits for bodyCallAt rows in src/facts, which ValueOps.bodyCalls reads";

afterAll(removePackProjects);

async function compose(
  source: string,
  declaration: RouteTableDeclaration,
): Promise<RouteSet> {
  const at = await packProject({ "routes.go": source });
  return composeRoutes(declaration, {
    files: [{ module: at.module("routes.go"), displayPath: "routes" }],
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
    return "handler" in outcome
      ? `${outcome.reason} ${outcome.handler.source?.()}`
      : `${outcome.reason} ${outcome.value.source?.()}`;
  });
}

describe("one route table written in Go", () => {
  it.todo(
    `gives the routes the other languages give from blocks, callbacks and lists (${BODY_CALLS_UNSTATED})`,
    async () => {
      expect(served(await compose(GO, TABLE))).toEqual({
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

describe("one table of objects written in Go", () => {
  it.todo(
    `gives the routes the other languages give from struct literals, and says the same entries did not read (${STRUCT_FIELDS_UNSTATED})`,
    async () => {
      expect(outcomes(await compose(OBJECTS_GO, OBJECTS))).toEqual(
        OBJECT_ROUTES,
      );
    },
  );

  it("gives the same routes from map literals", async () => {
    expect(outcomes(await compose(MAPS_GO, OBJECTS))).toEqual(OBJECT_ROUTES);
  });
});
