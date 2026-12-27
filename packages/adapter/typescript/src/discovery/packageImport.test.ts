import path from "node:path";

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { discoverUnits } from "./index.js";
import { attributedCalls } from "./packageImport.js";

/** The exports of the package `notes` that each function of the file calls. */
function callsIntoNotes(source: string): string[] {
  const project = createTestProject();
  project.createSourceFile(
    "/node_modules/notes/package.json",
    JSON.stringify({ name: "notes", types: "index.d.ts" }),
  );
  project.createSourceFile(
    "/node_modules/notes/index.d.ts",
    "export declare class Notes { walk(): number }\nexport declare class Drafts { walk(): number }\nexport declare function open(): number;",
  );
  const file = project.createSourceFile(
    "/consumer.ts",
    `import { Drafts, Notes } from "notes";\n${source}`,
  );
  const units = discoverUnits(
    file,
    [{ kind: "caller", match: { type: "packageImport", packages: ["notes"] } }],
    new ResolutionStore(),
  );
  return units.map(
    ({ name, packageExportInfo }) =>
      `${name}: ${packageExportInfo?.exportPath.join(".")}`,
  );
}

describe("a call on a field that contains one of a package's classes", () => {
  const inClass = (written: string, method: string, read: string) => `
    class Group {
      private readonly notes;
      constructor(on: boolean) { this.notes = ${written}; }
      ${method}
      run() { return ${read}.walk(); }
    }`;

  it.each([
    ["is made once", "new Notes()", "", "this.notes"],
    [
      "is null unless a flag is on",
      "on ? new Notes() : null",
      "",
      "this.notes!",
    ],
    [
      "is undefined when a flag is on",
      "on ? undefined : new Notes()",
      "",
      "this.notes!",
    ],
    [
      "a method returns",
      "new Notes()",
      "kept() { return this.notes; }",
      "this.kept()",
    ],
    [
      "a method returns once it has checked for null",
      "on ? new Notes() : null",
      "kept() { if (this.notes === null) { throw new Error(); } return this.notes; }",
      "this.kept()",
    ],
  ])("is found when the field %s", (_how, written, method, read) => {
    expect(callsIntoNotes(inClass(written, method, read))).toContain(
      "run: Notes.walk",
    );
  });

  it.each([
    ["two of its classes", "on ? new Notes() : new Drafts()"],
    ["a value suss can't read", "on ? new Notes() : globalThis.notes"],
  ])("isn't counted for a field that may be %s", (_how, written) => {
    expect(callsIntoNotes(inClass(written, "", "this.notes"))).toEqual([]);
  });
});

describe("a call on a package that a function loads while the program runs", () => {
  it.each([
    ["in place", "", '(await import("notes")).open()'],
    [
      "by a function",
      'const load = () => import("notes");',
      "(await load()).open()",
    ],
    [
      "by a function of a table",
      'const LOADERS = { notes: () => import("notes") };',
      "(await LOADERS.notes()).open()",
    ],
  ])(
    "is a call of the package's export when it's loaded %s",
    (_how, loads, read) => {
      expect(
        callsIntoNotes(`${loads}\nasync function run() { return ${read}; }`),
      ).toEqual(["run: open"]);
    },
  );

  it("is found through a name for what the function loaded", () => {
    expect(
      callsIntoNotes(`
        const load = () => import("notes");
        async function run() { const notes = await load(); return notes.open(); }`),
    ).toEqual(["run: open"]);
  });
});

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
