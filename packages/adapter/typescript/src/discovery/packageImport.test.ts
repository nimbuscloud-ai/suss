import path from "node:path";

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { discoverUnits } from "./index.js";
import { attributedCalls } from "./packageImport.js";

describe("discoverPackageImports", () => {
  it("names a caller written in a quoted method or a quoted property by the key, without its quotes", () => {
    const project = createTestProject();
    project.createSourceFile(
      "/node_modules/hooks/package.json",
      JSON.stringify({ name: "hooks", types: "index.d.ts" }),
    );
    project.createSourceFile(
      "/node_modules/hooks/index.d.ts",
      "export declare function run(): void;",
    );
    const file = project.createSourceFile(
      "/consumer.ts",
      `
      import { run } from "hooks";
      export class Jobs {
        "nightly-run"() { run(); }
      }
      export const tasks = {
        "quick-run": () => run(),
      };
      `,
    );
    const units = discoverUnits(
      file,
      [
        {
          kind: "caller",
          match: { type: "packageImport", packages: ["hooks"] },
        },
      ],
      new ResolutionStore(),
    );

    expect(units.map((unit) => unit.name).sort()).toEqual([
      "nightly-run",
      "quick-run",
    ]);
  });

  it("finds the same calls when another package brings a second copy of the library along", () => {
    const shelves = [
      'import type { Label } from "labels";',
      "declare class Container { find(): string; }",
      "export declare class Shelf extends Container { put(label: Label): void; }",
      "export declare function count(shelf: Shelf): number;",
    ].join("\n");
    const callsWith = (places: readonly string[]): string[] => {
      const project = createTestProject();
      const write = (at: string, text: string): void => {
        const host = project.getFileSystem();
        host.mkdirSync(path.posix.dirname(at));
        host.writeFileSync(at, text);
      };
      const install = (at: string, types: string): void => {
        write(
          `${at}/package.json`,
          `{ "name": "${path.posix.basename(at)}", "version": "1.0.0", "types": "index.d.ts" }`,
        );
        write(`${at}/index.d.ts`, types);
      };
      install(
        "/node_modules/labels",
        [
          'import type { Shelf } from "shelves";',
          "export declare class Label { on: Shelf; }",
          "export declare function print(text: string): Label;",
        ].join("\n"),
      );
      for (const place of places) {
        install(`${place}/node_modules/shelves`, shelves);
      }
      const file = project.createSourceFile(
        "/stock.ts",
        [
          'import { print } from "labels";',
          "export async function fill() {",
          '  const { Shelf, count } = await import("shelves");',
          "  const shelf = new Shelf();",
          "  shelf.put(print(shelf.find()));",
          "  return count(shelf);",
          "}",
        ].join("\n"),
      );
      return attributedCalls(
        file,
        ["shelves", "labels"],
        new ResolutionStore(),
      ).map((one) => [one.packageName, ...one.exportPath].join("."));
    };

    const withOne = callsWith([""]);
    expect(withOne).toEqual([
      "shelves.Shelf.put",
      "labels.print",
      "shelves.Shelf.find",
      "shelves.count",
    ]);
    expect(callsWith(["", "/node_modules/labels"])).toEqual(withOne);
  });
});
