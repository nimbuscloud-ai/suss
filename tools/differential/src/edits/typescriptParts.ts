/**
 * typescriptParts.ts: the statements, names, literals and calls of a
 * TypeScript file, read with the compiler's parser.
 */

import path from "node:path";

import { ts } from "ts-morph";

import type { EditLanguage, Span, Statement } from "./editLanguage.js";

export const TYPESCRIPT_EDITS: EditLanguage = {
  isSource: (file) => /\.tsx?$/.test(file),
  partsOf: (file, text) => {
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    return {
      statements: statementsIn(source),
      names: nodesIn(source, ts.isIdentifier).map(spanOf),
      literals: nodesIn(source, ts.isLiteralExpression).map(spanOf),
      calls: nodesIn(source, ts.isCallExpression).map((call) => ({
        ...spanOf(call),
        open: call.arguments.pos,
        arguments: call.arguments.map(spanOf),
      })),
    };
  },
  wrapped: (statement, name) => `if (${name}) {\n${statement}\n}`,
  exportsOf: (text) =>
    [
      ...text.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm),
    ].map(([, name = ""]) => name),
  lateCall: ({ from, file, name, alias, argument }) =>
    `import { ${name} as ${alias} } from "${moduleSpecifier(from, file)}";\n(${alias} as any)(${argument});\n`,
  lateArguments: ['"late"', "() => 1", "{}"],
  constant: "export const addedHere = 1;\n",
  comment: "// A line above.\n",
};

function spanOf(node: ts.Node): Span {
  return { start: node.getStart(), end: node.end };
}

function statementsIn(source: ts.SourceFile): Statement[] {
  const all = nodesIn(
    source,
    (node): node is ts.Node =>
      (ts.isStatement(node) && !ts.isBlock(node)) || ts.isClassElement(node),
  );
  return all.map((one) => {
    const next = all.find(
      (other) => other.parent === one.parent && other.pos === one.end,
    );
    return {
      ...spanOf(one),
      next: next === undefined ? null : spanOf(next),
      canBeWrapped:
        ts.isStatement(one) &&
        !ts.isImportDeclaration(one) &&
        !ts.isExportDeclaration(one),
    };
  });
}

function nodesIn<T extends ts.Node>(
  source: ts.SourceFile,
  matches: (node: ts.Node) => node is T,
): T[] {
  const found: T[] = [];
  const visit = (node: ts.Node): void => {
    if (matches(node)) {
      found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

function moduleSpecifier(from: string, to: string): string {
  const relative = path.posix
    .relative(path.posix.dirname(from), to)
    .replace(/\.tsx?$/, "");
  return relative.startsWith(".") ? relative : `./${relative}`;
}
