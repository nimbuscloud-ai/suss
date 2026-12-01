// Reads summaries written by hand, from files and from a folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { restBinding } from "@suss/behavioral-ir";

import { inspectFiles, inspectFolderAt, inspectGroups } from "./inspectAt.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

let dir: string;
let written: string[];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-inspect-at-"));
  written = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A route that returns a 200 whose body is the type `Item`. */
function route(name: string): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: `src/${name}.ts`,
      range: { start: 1, end: 5 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "test",
        method: "GET",
        path: `/${name}`,
      }),
    },
    inputs: [],
    transitions: [
      {
        id: `${name}-200`,
        conditions: [],
        output: {
          type: "response",
          statusCode: { type: "literal", value: 200 },
          body: { type: "ref", name: "Item", def: "Item@1" },
          headers: {},
        },
        effects: [],
        location: { start: 2, end: 2 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    definitions: {
      "Item@1": {
        type: "record",
        properties: { sku: { type: "text" } },
      },
    },
  } as BehavioralSummary;
}

function file(name: string, summaries: BehavioralSummary[]): string {
  const at = path.join(dir, name);
  fs.writeFileSync(at, JSON.stringify(summaries));
  return at;
}

const output = () => written.join("");

describe("inspect --at on a folder", () => {
  beforeEach(() => {
    file("a.json", [route("items"), route("orders")]);
    file("b.json", [route("carts")]);
  });

  it("prints the target and nothing from the file without it", () => {
    expect(inspectFolderAt({ dir, at: "GET /items" })).toBe(0);
    expect(output()).toContain("src/items.ts");
    expect(output()).not.toContain("orders");
    expect(output()).not.toContain("carts");
    expect(output()).toMatch(/\n1 summary\.\n$/);
  });

  it("leaves a type by name unless --types asks for its fields", () => {
    inspectFolderAt({ dir, at: "GET /items" });
    expect(output()).toContain("Item");
    expect(output()).not.toContain("sku");

    written.length = 0;
    inspectFolderAt({ dir, at: "GET /items", types: true });
    expect(output()).toContain("sku");
  });

  it("says nothing is there and fails for a target no file has", () => {
    expect(inspectFolderAt({ dir, at: "GET /refunds" })).toBe(1);
    expect(output()).toContain(
      "There is nothing at GET /refunds in these summaries",
    );
  });
});

describe("inspect --at on files", () => {
  it("reads each file it is given", () => {
    const files = [
      file("a.json", [route("items")]),
      file("b.json", [route("carts")]),
    ];
    expect(inspectFiles({ files })).toBe(0);
    expect(output()).toContain("src/items.ts");
    expect(output()).toContain("src/carts.ts");
  });

  it("prints only the target of --at, spelled out with --types", () => {
    const files = [file("a.json", [route("items"), route("orders")])];
    expect(inspectFiles({ files, at: "GET /orders", types: true })).toBe(0);
    expect(output()).toContain("src/orders.ts");
    expect(output()).toContain("sku");
    expect(output()).not.toContain("src/items.ts");
  });

  it("says which file is missing", () => {
    expect(() =>
      inspectFiles({ files: [path.join(dir, "absent.json")] }),
    ).toThrow(`File not found: ${path.join(dir, "absent.json")}`);
  });
});

describe("the hint after a long render", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, n) => route(`thing${n}`));

  it("says how to ask for one when the render is long", () => {
    expect(inspectGroups({ groups: [many(150), many(1)] })).toBe(0);
    expect(output()).toContain(
      "That is 151 summaries. To see one, run suss inspect --at",
    );
  });

  it("says nothing after a short one", () => {
    inspectGroups({ groups: [many(2)] });
    expect(output()).not.toContain("--at");
  });
});
