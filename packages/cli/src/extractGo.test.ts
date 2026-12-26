// `suss extract` over a Go project: what comes out, which files it reads,
// and what it says about the ones it leaves out.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { partsBeside } from "./__fixtures__/unreadNote.js";
import { extract, languageOfRun } from "./extract.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type { ExtractOptions } from "./extract.js";

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures/go-orders",
);

const EVERY_PACK = [
  "go-net-http",
  "go-http",
  'database-sql={"storageSystem":"postgresql"}',
];

let root: string;
let output: string;
let stderr: string;

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-extract-go-")),
  );
  output = path.join(root, "summaries.json");
  stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
}

function read(
  options: Partial<ExtractOptions> = {},
): Promise<BehavioralSummary[]> {
  return extract({ dir: root, frameworks: EVERY_PACK, output, ...options });
}

const effectsOf = ({ transitions }: BehavioralSummary): Effect[] =>
  transitions.flatMap(({ effects }) => effects);

function named(
  summaries: readonly BehavioralSummary[],
  id: string,
): BehavioralSummary {
  const found = summaries.find(({ identity }) => identity.id === id);
  if (found === undefined) {
    const ids = summaries.map(({ identity }) => identity.id);
    throw new Error(`no ${id} among ${ids.join(", ")}`);
  }
  return found;
}

describe("extract over a Go project", () => {
  beforeEach(() => {
    fs.cpSync(FIXTURE, root, { recursive: true });
  });

  it("reads the routes, the outgoing request and the table", async () => {
    const summaries = await read();

    const bindings = summaries.flatMap(({ kind, identity }) => {
      const semantics = identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? [`${kind} ${semantics.method} ${semantics.path}`]
        : [];
    });
    expect(bindings.sort()).toEqual([
      "client POST /charges",
      "handler GET /orders/{id}",
      "handler POST /orders/{id}/charge",
    ]);

    const stores = effectsOf(
      named(summaries, "store/store.go::Postgres.Find"),
    ).flatMap((effect) =>
      effect.type === "interaction" &&
      effect.binding.semantics.name === "storage"
        ? [effect.binding.semantics]
        : [],
    );
    expect(stores.length).toBeGreaterThan(0);
    expect(stores[0]).toMatchObject({
      storageSystem: "postgresql",
      container: "orders",
    });
  });

  it("writes paths relative to the project", async () => {
    const summaries = await read();
    expect(
      [...new Set(summaries.map(({ location }) => location.file))].sort(),
    ).toEqual(["billing/client.go", "main.go", "server.go", "store/store.go"]);
  });

  it("leaves the tests out, and writes down how many files that was", async () => {
    await read();
    expect(
      partsBeside(output, "testFilesNotRead").map(({ count }) => count),
    ).toEqual([1]);
  });

  it("writes what the project says now when only its go.mod or a build tag changed since the last run", async () => {
    const written = async (): Promise<string> => {
      await extract({ dir: root, frameworks: EVERY_PACK, output });
      return fs.readFileSync(output, "utf8");
    };
    const first = await written();
    expect(await written()).toBe(first);

    const manifest = fs.readFileSync(path.join(root, "go.mod"), "utf8");
    write({
      "go.mod": manifest.replace("example.com/orders", "example.com/renamed"),
    });
    expect(await written()).not.toBe(first);
    write({ "go.mod": manifest });
    expect(await written()).toBe(first);

    const store = fs.readFileSync(path.join(root, "store/store.go"), "utf8");
    write({ "store/store.go": `//go:build ignore\n\n${store}` });
    expect(await written()).not.toBe(first);
  });

  it("reads only the files it was given", async () => {
    const summaries = await read({
      files: [path.join(root, "billing", "client.go")],
    });
    expect(summaries.map(({ identity }) => identity.id)).toEqual([
      "billing/client.go::Client.Charge",
    ]);
  });

  it("refuses a file that isn't part of the project", async () => {
    const vendored = path.join(root, "vendor", "acme", "acme.go");
    write({ "vendor/acme/acme.go": "package acme\n" });

    await expect(read({ files: [vendored] })).rejects.toThrow(
      `suss can't read ${vendored} as part of the Go project in ${root}.`,
    );
  });

  it("says that it doesn't use the modules in suss.json", async () => {
    write({
      "suss.json": JSON.stringify({
        version: 1,
        read: [],
        modules: [{ name: "billing", root: "billing", public: "client.go" }],
      }),
    });
    await read();
    expect(stderr).toContain(
      "suss.json lists modules, and suss doesn't use them for Go yet.",
    );
  });
});

describe("a Go project suss can't read all of", () => {
  const MAIN = 'package main\n\nimport "os"\n\nfunc main() { os.Exit(1) }\n';

  it("says which go.mod it couldn't read, and why", async () => {
    write({
      "go.mod": "module example.com/shop\n",
      "main.go": MAIN,
      "tools/go.mod": "go 1.26\n",
      "tools/gen.go": "package tools\n",
    });
    await read({ frameworks: ["go-net-http"], allowEmpty: true });

    expect(stderr).toContain(
      `Could not read all of ${path.join("tools", "go.mod")}, because it has no module line.`,
    );
    expect(
      partsBeside(output, "manifestReadInPart").map(({ manifest, reason }) => ({
        manifest,
        reason,
      })),
    ).toEqual([
      {
        manifest: path.join("tools", "go.mod"),
        reason: "it has no module line",
      },
    ]);
  });
});

describe("the language of a folder with a go.mod", () => {
  it("is Go, when none of the packs say", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "main.go": "package main\n",
    });
    expect(languageOfRun({ dir: root, frameworks: [] })).toBe("go");
  });
});
