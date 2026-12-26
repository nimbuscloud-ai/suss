/**
 * The Rust copy of the CLI's cross-language test of the declared
 * discovery members, run through the pack runner. The other languages
 * read the units off summaries, which wait for L7, so this reads the kind
 * and name of each unit the runner finds. Rust writes no class, directive
 * or JSX, so `subclassOf`, `marked` and an element handed over have no
 * Rust spelling, and a second name for a function is a `const`.
 */

import { afterAll, describe, expect, it } from "vitest";

import { imported } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";
import { rustDeclaredUnits } from "../pack.js";

import type {
  DeclaredDiscoveryPattern,
  ManifestEntry,
  UnitSpec,
} from "@suss/extractor";
import type { RustPack } from "../pack.js";

afterAll(removePackProjects);

/** Each unit the patterns find in the project, by its kind and name, sorted. */
async function unitsIn(
  files: Record<string, string>,
  patterns: DeclaredDiscoveryPattern[],
): Promise<string[]> {
  const at = await packProject(files);
  const pack: RustPack = {
    name: "declared-discovery",
    protocol: "in-process",
    declaredDiscovery: patterns,
  };
  return at
    .files()
    .flatMap((file) => rustDeclaredUnits(file, [pack], at.db))
    .map(({ unit }) => `${unit.kind} ${unit.name}`)
    .sort();
}

/** A manifest that says the platform calls `handler` and `ALIASED` in a file called `handlers`. */
function manifestEntries(file: string): ManifestEntry[] {
  const deployed = (name: string): UnitSpec => ({
    kind: "handler",
    name,
    invocationInfo: { deploymentTarget: "lambda", instanceName: name },
  });
  return file.endsWith("/handlers.rs")
    ? ["handler", "ALIASED", "absent"].map((name) => ({
        path: [name],
        units: [deployed(`orders.${name}`)],
      }))
    : [];
}

describe("manifest, in Rust", () => {
  it("finds the function at the path the manifest spells, followed through a name bound to it", async () => {
    expect(
      await unitsIn(
        {
          "src/main.rs": "mod handlers;\n\nfn main() {}\n",
          "src/handlers.rs": lines(
            "pub fn handler(event: Event) -> Event { event }",
            "",
            "fn aliased_to(event: Event) -> Event { event }",
            "",
            "pub const ALIASED: fn(Event) -> Event = aliased_to;",
          ),
        },
        [
          {
            kind: "handler",
            match: { type: "manifest", entries: manifestEntries },
          },
        ],
      ),
    ).toEqual(["handler orders.ALIASED", "handler orders.handler"]);
  });
});

describe("namedExport, in Rust", () => {
  it("takes the exports whose name the pattern matches, outside the skipped files", async () => {
    const source = lines(
      "pub fn handle_order() -> u8 { 1 }",
      "",
      "pub fn helper() -> u8 { 2 }",
    );
    expect(
      await unitsIn(
        {
          "src/lib.rs": "mod orders;\nmod orders_test;\n",
          "src/orders.rs": source,
          "src/orders_test.rs": source.replace("handle_order", "handle_test"),
        },
        [
          {
            kind: "handler",
            match: {
              type: "namedExport",
              pattern: "^handle",
              skipFiles: ["**/*_test.*"],
            },
          },
        ],
      ),
    ).toEqual(["handler handle_order"]);
  });
});

describe("registeredFunction, in Rust", () => {
  it("takes a registration inside a function when the pattern reads the whole file, under the name the call states", async () => {
    expect(
      await unitsIn(
        {
          "src/main.rs": lines(
            "use lib::hooks;",
            "",
            "fn drain(batch: Batch) -> Batch { batch }",
            "",
            "fn boot() {",
            '    hooks::register("queue", drain);',
            "}",
            "",
            "fn main() {",
            '    hooks::register("fetch", |request| request);',
            '    hooks::register("tail", drain);',
            "}",
          ),
        },
        [
          {
            kind: "handler",
            match: {
              type: "registeredFunction",
              in: "file",
              start: imported({ from: ["lib::hooks"], named: ["*"] }),
              method: "register",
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
