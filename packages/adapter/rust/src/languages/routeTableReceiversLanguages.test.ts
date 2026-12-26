/**
 * The Rust copy of the CLI's cross-language test of a route table whose
 * entries are made on a value, with one router mounted twice, two that a
 * loop mounts, and one never mounted. The handler is the argument after
 * the path, and the class whose methods the other languages serve under
 * one path has no Rust spelling.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeRoutes } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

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
  from: ["lib"],
  joins: "asWritten",
  loops: ["for"],
  roles: {
    get: GET,
    mount: {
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

const RUST = lines(
  "use lib::{App, Router};",
  "",
  "fn main() {",
  "    let app = App::new();",
  '    let items = Router::new("/items");',
  '    let orphan = Router::new("/orphan");',
  '    let a = Router::new("/a");',
  '    let b = Router::new("/b");',
  "",
  '    app.get("/health", health);',
  '    items.get("/{id}", item);',
  '    orphan.get("/x", lost);',
  '    a.get("/x", in_a);',
  '    b.get("/y", in_b);',
  "",
  '    app.mount("/api", &items);',
  '    app.mount("/v2", &items);',
  "    for r in [a, b] {",
  '        app.mount("", r);',
  "    }",
  "}",
);

afterAll(removePackProjects);

async function outcomesOf(): Promise<readonly RouteOutcome[]> {
  const at = await packProject({ "src/main.rs": RUST });
  const module = at.module("src/main.rs");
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

describe("a route table whose entries are made on a value, read from Rust", () => {
  it("serves a router mounted twice and two a loop mounts, and leaves out the one nothing mounts", async () => {
    expect(said(await outcomesOf())).toEqual([
      "GET /health health",
      "GET /api/items/{id} item",
      "GET /v2/items/{id} item",
      "GET /a/x in_a",
      "GET /b/y in_b",
    ]);
  });
});
