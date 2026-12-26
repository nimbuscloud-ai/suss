// `suss extract` and `suss check` over a Rust workspace: what comes out,
// which files it reads, and where one crate's requests and the routes
// that another crate serves disagree.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkAll } from "@suss/checker";

import { partsBeside } from "./__fixtures__/unreadNote.js";
import { readRustDependencies } from "./dependencyManifests.js";
import { extract, languageOfRun } from "./extract.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ExtractOptions } from "./extract.js";

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures/rust-orders",
);

let root: string;
let output: string;

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-extract-rust-")),
  );
  output = path.join(root, "summaries.json");
  fs.cpSync(FIXTURE, root, { recursive: true });
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function read(
  options: Partial<ExtractOptions> = {},
): Promise<BehavioralSummary[]> {
  return extract({
    dir: root,
    frameworks: ["axum", "reqwest"],
    output,
    ...options,
  });
}

/** Each route that one kind of unit serves or calls, with the statuses it can send. */
function routesOf(
  summaries: readonly BehavioralSummary[],
  kind = "handler",
): string[] {
  return summaries
    .filter((summary) => summary.kind === kind)
    .flatMap(({ identity, transitions }) => {
      const semantics = identity.boundaryBinding?.semantics;
      const statuses = transitions.flatMap(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? [output.statusCode.value]
          : [],
      );
      return semantics?.name === "rest"
        ? [`${semantics.method} ${semantics.path} ${statuses.sort().join(" ")}`]
        : [];
    })
    .sort();
}

const ROUTES = [
  "GET /orders 200",
  "GET /orders/{id} 200 400 404",
  "POST /orders 201 409 422",
];

describe("extract over a Rust workspace", () => {
  it("reads the routes with their statuses", async () => {
    expect(routesOf(await read())).toEqual(ROUTES);
  });

  it("reads the requests another crate sends", async () => {
    const called = routesOf(await read(), "client").map((route) =>
      route.trim(),
    );
    expect(called).toEqual(["GET /orders/{id}", "POST /orders"]);
  });

  it("finds the statuses of a route that its client doesn't expect, and nothing about the other one", async () => {
    const { findings } = checkAll(await read());

    expect(
      findings.map(
        ({ kind, description, provider, consumer, confidence }) =>
          `${kind} ${provider.summary} ${consumer.summary} ${description} ${confidence?.level ?? "high"}`,
      ),
    ).toEqual(
      [
        ["400", "low"],
        ["404", "high"],
      ].map(
        ([status, level]) =>
          `unhandledProviderCase api/src/orders.rs::show worker/src/main.rs::total_of Provider produces status ${status} but no consumer branch handles it ${level}`,
      ),
    );
    expect(findings[0]?.confidence?.reasons).toEqual([
      expect.stringContaining(
        "when a value in the path doesn't fit the type the route declares",
      ),
    ]);
  });

  it("writes paths relative to the project", async () => {
    const files = (await read()).map(({ location }) => location.file);
    expect([...new Set(files)].sort()).toEqual([
      "api/src/orders.rs",
      "worker/src/main.rs",
    ]);
  });

  it("leaves the tests out, and writes down how many files that was", async () => {
    await read();
    expect(
      partsBeside(output, "testFilesNotRead").map(({ count }) => count),
    ).toEqual([1]);
  });

  it("keeps the summaries of the files it was given, and reads the rest for their paths", async () => {
    const given = (name: string) =>
      read({ files: [path.join(root, "api", "src", name)] });

    expect(routesOf(await given("orders.rs"))).toEqual(ROUTES);
    expect(await given("main.rs")).toEqual([]);
  });

  it("says so when a file isn't in the project", async () => {
    const script = path.join(root, "api", "build.rs");
    fs.writeFileSync(script, "fn main() {}\n");
    await expect(read({ files: [script] })).rejects.toThrow(
      /as part of the Rust project/,
    );
  });

  it("is what a folder with a Cargo.toml gets when none of the packs say", () => {
    expect(languageOfRun({ dir: root, frameworks: [] })).toBe("rust");
  });
});

describe("the crates a Rust project depends on", () => {
  it("are the ones its own code uses, with the manifest each is in", () => {
    const { named, unread } = readRustDependencies(root);

    const usedBy = (crate: string, names: readonly string[]) =>
      names.map((name) => ({ name, where: path.join(crate, "Cargo.toml") }));

    expect(named).toEqual([
      ...usedBy("api", ["axum", "serde", "tokio"]),
      ...usedBy("worker", ["reqwest", "serde", "serde_json", "tokio"]),
    ]);
    expect(unread).toEqual([]);
  });

  it("are none in a folder without a Cargo.toml", () => {
    expect(readRustDependencies(path.join(root, "api", "src")).named).toEqual(
      [],
    );
  });
});
