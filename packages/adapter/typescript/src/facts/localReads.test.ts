import { Node, Project, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { testCompilerOptions } from "@suss/test-project";

import { entryNamed } from "./localReads.js";

import type { LocalDeclaration } from "./assignments.js";

/** What `entryNamed` gives for each `use(r)` in the file, from a table with what every local starts as, or its line. */
function entriesUsed(code: string, allowJs: boolean): (string | undefined)[] {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { ...testCompilerOptions, allowJs },
  });
  const file = project.createSourceFile("/app.js", code);
  const table = new Map<LocalDeclaration, string>();
  file.forEachDescendant((node) => {
    if (Node.isVariableDeclaration(node)) {
      const starts = node.getInitializer()?.getText();
      table.set(node, starts ?? `line ${node.getStartLineNumber()}`);
    }

    if (Node.isParameterDeclaration(node)) {
      table.set(node, "a parameter");
    }
  });
  return file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => call.getExpression().getText() === "use")
    .map((call) => entryNamed(call.getArguments()[0] as Node, table));
}

describe.each([
  ["a file the checker reads", true],
  ["a JavaScript file the tsconfig leaves out", false],
])("entryNamed in %s", (_file, allowJs) => {
  it("takes the variable the name refers to, among several with that name", () => {
    const code = `
      const r = "module";
      use(r);
      function one() {
        const r = "one";
        use(r);
        {
          const r = "block";
          use(r);
        }
        use(r);
      }
      function two(r) {
        use(r);
      }
      function three() {
        {
          var r = "var";
        }
        use(r);
      }
      use(r);
    `;

    expect(entriesUsed(code, allowJs)).toEqual([
      '"module"',
      '"one"',
      '"block"',
      '"one"',
      "a parameter",
      '"var"',
      '"module"',
    ]);
  });

  it("tells the variables of two loops in one function apart", () => {
    const code = `
      function all(first, second) {
        for (const r of first) {
          use(r);
        }
        for (const r of second) {
          use(r);
        }
      }
    `;

    expect(entriesUsed(code, allowJs)).toEqual(["line 3", "line 6"]);
  });

  it.each([
    ["a name that no local has", 'const r = "module"; use(other);'],
    ["an expression that isn't a name", 'const r = "module"; use(r.get());'],
    ["a var declared twice", 'var r = "first"; var r = "second"; use(r);'],
    ["a local out of reach", 'function one() { const r = "one"; } use(r);'],
  ])("gives nothing for %s", (_name, code) => {
    expect(entriesUsed(code, allowJs)).toEqual([undefined]);
  });
});
