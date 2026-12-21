/**
 * The Go copy of the CLI's cross-language test of a route table whose
 * entries are made on a value, with one router mounted twice, two that a
 * loop mounts, and one never mounted. Go writes no decorators, so the
 * handler is the argument after the path, and the class whose methods
 * the other languages serve under one path has no Go spelling.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeRoutes } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

import type {
  RouteOutcome,
  RouteTableDeclaration,
  ServesRole,
} from "@suss/recognize";

const GET: ServesRole = {
  role: "serves",
  methods: ["GET"],
  path: [{ at: 0 }],
  handler: { value: [{ at: 1 }] },
};

const TABLE: RouteTableDeclaration = {
  roots: {
    kinds: { App: 0 },
    children: { in: "receiver" },
    in: "file",
    unlessDropped: { owned: [] },
  },
  from: ["example.com/lib"],
  joins: "asWritten",
  loops: ["for"],
  roles: {
    get: GET,
    use: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
    Router: {
      role: "scopes",
      path: [{ at: 0 }],
      children: { in: "receiver" },
      noValue: "unreadable",
    },
  },
};

const GO = `package main

import "example.com/lib"

func main() {
	app := lib.App()
	items := lib.Router("/items")
	orphan := lib.Router("/orphan")
	a := lib.Router("/a")
	b := lib.Router("/b")

	app.get("/health", health)
	items.get("/{id}", item)
	orphan.get("/x", lost)
	a.get("/x", inA)
	b.get("/y", inB)

	app.use("/api", items)
	app.use("/v2", items)
	for _, r := range []lib.Mux{a, b} {
		app.use("", r)
	}
}
`;

const LIB = `package lib

type Mux struct{}

func App() *Mux { return nil }

func Router(prefix string) *Mux { return nil }
`;

afterAll(removePackProjects);

async function outcomesOf(): Promise<readonly RouteOutcome[]> {
  const at = await packProject({ "main.go": GO, "lib/lib.go": LIB });
  const module = at.module("main.go");
  return composeRoutes(TABLE, {
    files: [{ module, displayPath: module.path() }],
    ownerOf: () => ({ table: "app" }),
    include: () => null,
    naming: { singular: (word) => word, plural: (word) => word },
  }).outcomes;
}

/** Each outcome by its method and path, or its reason, and its handler's name. */
function said(outcomes: readonly RouteOutcome[]): string[] {
  return outcomes.map((outcome) => {
    const name = "handler" in outcome ? outcome.handler.source?.() : "";
    return outcome.kind === "route"
      ? `${outcome.method} ${outcome.path} ${name}`
      : `${outcome.reason} ${name}`;
  });
}

describe("a route table whose entries are made on a value, read from Go", () => {
  it("serves a router mounted twice and two a loop mounts, and leaves out the one nothing mounts", async () => {
    expect(said(await outcomesOf())).toEqual([
      "GET /health health",
      "GET /api/items/{id} item",
      "GET /v2/items/{id} item",
      "GET /a/x inA",
      "GET /b/y inB",
    ]);
  });
});
