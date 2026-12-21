/**
 * The Go copy of the CLI's cross-language test of the declared discovery
 * members, run through the pack runner. The other languages read the
 * units off summaries, which wait for L7, so this reads the kind and name
 * of each unit the runner finds. Go exports a name by its capital, writes
 * every statement inside a function, and writes no class, directive or
 * JSX, so `subclassOf`, `marked` and an element handed over have no Go
 * spelling.
 */

import { afterAll, describe, expect, it } from "vitest";

import { imported } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { goDeclaredUnits } from "../pack.js";

import type {
  DeclaredDiscoveryPattern,
  ManifestEntry,
  UnitSpec,
} from "@suss/extractor";
import type { GoPack } from "../pack.js";

afterAll(removePackProjects);

/** Each unit the patterns find in the project, by its kind and name, sorted. */
async function unitsIn(
  files: Record<string, string>,
  patterns: DeclaredDiscoveryPattern[],
): Promise<string[]> {
  const at = await packProject(files);
  const pack: GoPack = {
    name: "declared-discovery",
    protocol: "in-process",
    declaredDiscovery: patterns,
  };
  return at
    .files()
    .flatMap((file) => goDeclaredUnits(file, [pack], at.db))
    .map(({ unit }) => `${unit.kind} ${unit.name}`)
    .sort();
}

/** A manifest that says the platform calls `Handler` and `Aliased` in a file called `handlers`. */
function manifestEntries(file: string): ManifestEntry[] {
  const deployed = (name: string): UnitSpec => ({
    kind: "handler",
    name,
    invocationInfo: { deploymentTarget: "lambda", instanceName: name },
  });
  return file.endsWith("/handlers.go")
    ? ["Handler", "Aliased", "Absent"].map((name) => ({
        path: [name],
        units: [deployed(`Orders.${name}`)],
      }))
    : [];
}

describe("manifest, in Go", () => {
  it("finds the function at the path the manifest spells, followed through a name bound to it", async () => {
    expect(
      await unitsIn(
        {
          "handlers/handlers.go": `package handlers

func Handler(event any) any { return event }

func real(event any) any { return event }

var Aliased = real
`,
        },
        [
          {
            kind: "handler",
            match: { type: "manifest", entries: manifestEntries },
          },
        ],
      ),
    ).toEqual(["handler Orders.Aliased", "handler Orders.Handler"]);
  });
});

describe("namedExport, in Go", () => {
  it("takes the exports whose name the pattern matches, outside the skipped files", async () => {
    const source = `package orders

func HandleOrder() int { return 1 }

func Helper() int { return 2 }
`;
    expect(
      await unitsIn(
        {
          "orders/orders.go": source,
          "orders/orders_test.go": source.replace("HandleOrder", "HandleTest"),
        },
        [
          {
            kind: "handler",
            match: {
              type: "namedExport",
              pattern: "^Handle",
              skipFiles: ["**/*_test.*"],
            },
          },
        ],
      ),
    ).toEqual(["handler HandleOrder"]);
  });
});

describe("registeredFunction, in Go", () => {
  it("takes a registration inside a function when the pattern reads the whole file, under the name the call states", async () => {
    expect(
      await unitsIn(
        {
          "boot/boot.go": `package boot

import "example.com/hooks"

func drain(batch any) any { return batch }

func init() {
	hooks.Register("queue", drain)
}

func Main() {
	hooks.Register("fetch", func(request any) any { return request })
	hooks.Register("tail", drain)
}
`,
        },
        [
          {
            kind: "handler",
            match: {
              type: "registeredFunction",
              in: "file",
              start: imported({ from: ["example.com/hooks"], named: ["*"] }),
              method: "Register",
              handler: { at: 1 },
              nameAt: {
                at: 0,
                named: {
                  fetch: { kind: "handler", name: "fetch" },
                  queue: { kind: "consumer", name: "queue" },
                },
              },
            },
          },
        ],
      ),
    ).toEqual(["consumer queue", "handler fetch"]);
  });
});
