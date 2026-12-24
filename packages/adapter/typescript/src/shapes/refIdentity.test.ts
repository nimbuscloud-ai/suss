// A ref gives the name of a type suss chose not to expand. Two questions follow
// from that: does the name identify the type, and does the same type
// always get the same ref?
//
// The fixtures are recursive on purpose. A ref is what a walk leaves
// behind when it reaches a type it is already inside, so a type that
// refers to itself is the shortest way to reach that branch.

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { shapeFromNodeType } from "./typeShapes.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { Node, Project } from "ts-morph";

/** The initializer of `const <name> = ...`, as the walk would reach it. */
function valueNamed(project: Project, name: string): Node {
  for (const file of project.getSourceFiles()) {
    const declaration = file.getVariableDeclaration(name);
    if (declaration !== undefined) {
      const initializer = declaration.getInitializer();
      if (initializer !== undefined) {
        return initializer;
      }
    }
  }
  throw new Error(`no value named ${name}`);
}

/** The ref sitting at `<value>.child`. */
function childRefOf(
  project: Project,
  name: string,
): { name: string; from?: string } {
  const shape = shapeFromNodeType(valueNamed(project, name));
  if (shape === null || shape.type !== "record") {
    throw new Error(`expected a record, got ${JSON.stringify(shape)}`);
  }
  const child: TypeShape | undefined = shape.properties.child;
  if (child === undefined || child.type !== "ref") {
    throw new Error(`expected a ref at .child, got ${JSON.stringify(child)}`);
  }
  return child.from === undefined
    ? { name: child.name }
    : { name: child.name, from: child.from };
}

const treeHolding = (field: string): string => `
export interface Tree {
  ${field}: string;
  child: Tree;
}
`;

describe("a ref to a project type", () => {
  it("says which file declared it", () => {
    const project = createTestProject();
    project.createSourceFile("src/models.ts", treeHolding("label"));
    project.createSourceFile(
      "src/use.ts",
      "import type { Tree } from './models.js';\ndeclare const t: Tree;\nexport const root = t;\n",
    );

    const ref = childRefOf(project, "root");

    expect(ref.name).toBe("Tree");
    expect(ref.from).toContain("src/models.ts");
  });

  it("tells two types with the same name apart", () => {
    const project = createTestProject();
    project.createSourceFile("src/billing.ts", treeHolding("plan"));
    project.createSourceFile("src/auth.ts", treeHolding("token"));
    project.createSourceFile(
      "src/use.ts",
      [
        "import type { Tree as Billing } from './billing.js';",
        "import type { Tree as Auth } from './auth.js';",
        "declare const b: Billing;",
        "declare const a: Auth;",
        "export const payer = b;",
        "export const caller = a;",
      ].join("\n"),
    );

    const payer = childRefOf(project, "payer");
    const caller = childRefOf(project, "caller");

    expect(payer.name).toBe(caller.name);
    expect(payer.from).not.toBe(caller.from);
  });
});

describe("a ref to a type that several files add to", () => {
  const USE =
    "import type {} from './added.js';\ndeclare const t: Tree;\nexport const root = t;\n";

  it("gives the same file whichever was read first", () => {
    const files: [string, string][] = [
      ["src/size.d.ts", "interface Tree { size: number; child: Tree }\n"],
      ["src/label.d.ts", "interface Tree { label: string }\n"],
      ["src/use.ts", USE],
    ];
    const from = [files, [...files].reverse()].map((order) => {
      const project = createTestProject();
      for (const [file, source] of order) {
        project.createSourceFile(file, source);
      }
      return childRefOf(project, "root").from;
    });

    expect(from[0]).toContain("src/label.d.ts");
    expect(from[1]).toBe(from[0]);
  });

  it("gives the file with the type, not one that adds to it", () => {
    const project = createTestProject();
    project.createSourceFile(
      "src/added.ts",
      "export {};\ndeclare module './models.js' {\n  interface Tree { note: string }\n}\n",
    );
    project.createSourceFile("src/models.ts", treeHolding("label"));
    project.createSourceFile(
      "src/use.ts",
      `import type { Tree } from './models.js';\n${USE}`,
    );

    expect(childRefOf(project, "root").from).toContain("src/models.ts");
  });
});

describe("a ref whose name the compiler printed", () => {
  // The enclosing file has no import for User, so the compiler prints it
  // qualified by the absolute path of its module.
  it("does not keep the checkout path in an import qualifier", () => {
    const project = createTestProject();
    project.createSourceFile(
      "src/models.ts",
      "export interface User { id: string }\nexport const makeUser = (): User => ({ id: '' });\n",
    );
    project.createSourceFile(
      "src/use.ts",
      "import { makeUser } from './models.js';\nexport const users = { child: new Map([['a', makeUser()]]) };\n",
    );

    const ref = childRefOf(project, "users");

    expect(ref.name).toBe("Map<string, User>");
  });

  // The default printer expands an alias the enclosing file does not
  // import into its fields, so the name grew with the alias.
  it("prints an alias the enclosing file never imports by its name", () => {
    const project = createTestProject();
    project.createSourceFile(
      "src/models.ts",
      [
        "export type Wide = { id: string; name: string; email: string; role: string };",
        "export const wide = (): Wide[] => [];",
      ].join("\n"),
    );
    project.createSourceFile(
      "src/use.ts",
      "import { wide } from './models.js';\nexport const rows = { child: new Map([['a', wide()]]) };\n",
    );

    const ref = childRefOf(project, "rows");

    expect(ref.name).toBe("Map<string, Wide[]>");
  });
});

describe("the same type reached from two places", () => {
  it("comes out the same however the walk got there", () => {
    const project = createTestProject();
    project.createSourceFile("src/models.ts", treeHolding("label"));
    project.createSourceFile(
      "src/near.ts",
      "import type { Tree } from './models.js';\ndeclare const t: Tree;\nexport const nearby = t;\n",
    );
    project.createSourceFile(
      "src/far/deep/away.ts",
      "import type { Tree } from '../../models.js';\ndeclare const t: Tree;\nexport const distant = t;\n",
    );

    expect(childRefOf(project, "distant")).toEqual(
      childRefOf(project, "nearby"),
    );
  });
});
