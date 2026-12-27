import { Project, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { rememberedByChecker, symbolOf } from "./checkerMemo.js";
import { moduleFileOf } from "./walk/moduleSpecifier.js";

const projectWith = (files: Record<string, string>): Project => {
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
  });
  for (const [path, text] of Object.entries(files)) {
    project.createSourceFile(path, text);
  }
  return project;
};

const CALLER = `
  import { load } from "./store";
  load().find("id");
`;

const findIn = (project: Project) =>
  project
    .getSourceFileOrThrow("/caller.ts")
    .getFirstDescendantByKindOrThrow(SyntaxKind.PropertyAccessExpression);

const importIn = (project: Project) =>
  project
    .getSourceFileOrThrow("/caller.ts")
    .getImportDeclarationOrThrow("./store");

describe("what the checker said about a node", () => {
  it("is asked for once", () => {
    const project = projectWith({ "/caller.ts": CALLER });
    let asked = 0;
    const kindOf = rememberedByChecker((node) => {
      asked += 1;
      return node.getKindName();
    });

    const call = findIn(project);
    expect([kindOf(call), kindOf(call)]).toEqual([
      "PropertyAccessExpression",
      "PropertyAccessExpression",
    ]);
    expect(asked).toBe(1);
  });

  it("is asked for once when there is nothing to say", () => {
    const project = projectWith({ "/caller.ts": CALLER });
    let asked = 0;
    const nothing = rememberedByChecker(() => {
      asked += 1;
      return undefined;
    });

    nothing(findIn(project));
    nothing(findIn(project));
    expect(asked).toBe(1);
  });

  it("is asked for again once a file is added that declares the name", () => {
    const project = projectWith({ "/caller.ts": CALLER });
    const call = findIn(project);
    expect(symbolOf(call)).toBeUndefined();
    expect(moduleFileOf(importIn(project))).toBeUndefined();

    const store = project.createSourceFile(
      "/store.ts",
      "export const load = () => ({ find: (id: string) => id });",
    );
    expect(symbolOf(call)?.getName()).toBe("find");
    expect(moduleFileOf(importIn(project))).toBe(store);
  });

  it("is asked for again once another file is edited", () => {
    const project = projectWith({
      "/caller.ts": CALLER,
      "/store.ts": "export const load = () => ({ find: (id: string) => id });",
      "/other.ts": "export class Orders { find(id: string) { return id; } }",
    });
    const call = findIn(project);
    const fileOf = () =>
      symbolOf(call)?.getDeclarations()[0]?.getSourceFile().getBaseName();
    expect(fileOf()).toBe("store.ts");

    project
      .getSourceFileOrThrow("/store.ts")
      .replaceWithText(
        'import { Orders } from "./other"; export const load = () => new Orders();',
      );
    expect(fileOf()).toBe("other.ts");
  });
});
