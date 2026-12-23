import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";

import { testCompilerOptions } from "@suss/test-project";

import { addedDeclarationsIn, EVERY_FILE } from "./addedDeclarations.js";

const ORDER = "export interface Order {\n  id: string;\n}\n";

function addedIn(files: Record<string, string>): Map<string, string> {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: testCompilerOptions,
  });
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(name, text);
  }
  return addedDeclarationsIn(project);
}

const adding = (from: string, member = "note: number"): string =>
  `export {};\ndeclare module "${from}" {\n  interface Order {\n    ${member};\n  }\n}\n`;

describe("addedDeclarationsIn", () => {
  it("lists the file whose interface another file adds to", () => {
    const added = addedIn({
      "/order.ts": ORDER,
      "/notes.ts": adding("./order"),
    });

    expect([...added.keys()]).toEqual(["/order.ts"]);
  });

  it("lists the interface's own file when it is added to through a barrel", () => {
    const added = addedIn({
      "/order.ts": ORDER,
      "/index.ts": 'export * from "./order";',
      "/notes.ts": adding("./index"),
    });

    expect([...added.keys()].sort()).toEqual(["/index.ts", "/order.ts"]);
  });

  it("is the same when only the added field's type changed, and different when another file adds too", () => {
    const files = { "/order.ts": ORDER, "/notes.ts": adding("./order") };
    const first = addedIn(files);

    expect(
      addedIn({ ...files, "/notes.ts": adding("./order", "note: string") }),
    ).toEqual(first);
    expect(
      addedIn({ ...files, "/tags.ts": adding("./order", "tag: string") }),
    ).not.toEqual(first);
  });

  it("counts for every file when it adds to a library or the global scope", () => {
    const everywhere = [
      {
        "/notes.ts": "export {};\ndeclare global {\n  interface Order {}\n}\n",
      },
      { "/globals.d.ts": "interface Order {}\n" },
      {
        "/legacy.d.ts": 'declare module "legacy" {\n  interface Order {}\n}\n',
      },
      {
        "/node_modules/legacy/index.d.ts": ORDER,
        "/notes.ts": adding("legacy"),
      },
    ].map((files) => [...addedIn(files as Record<string, string>).keys()]);

    expect(everywhere).toEqual([
      [EVERY_FILE],
      [EVERY_FILE],
      [EVERY_FILE],
      [EVERY_FILE],
    ]);
  });

  it("lists nothing for files that keep their declarations to themselves", () => {
    expect(addedIn({ "/order.ts": ORDER, "/types.d.ts": ORDER }).size).toBe(0);
  });
});
