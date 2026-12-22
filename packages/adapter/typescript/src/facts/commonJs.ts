/**
 * What `require` brings into a file, and what `module.exports` hands out.
 *
 * In a JavaScript file the type checker follows both. In a TypeScript file
 * it gives `require("./fast")` the type `any` and knows nothing of
 * `module.exports`, so these are read off the syntax and stated as facts.
 */

import { Node, SyntaxKind, ts } from "ts-morph";

import { createPerFileCache } from "../perFileCache.js";
import {
  forEachDescendantWhere,
  statementsOfKind,
} from "../walk/rawDescent.js";
import { peelValue } from "../walk/unwrap.js";

import type { BinaryExpression, Expression, SourceFile } from "ts-morph";

/** The export name of what `module.exports = value` or `export = value` makes the whole module. */
export const WHOLE_EXPORT_NAME = "export=";

/** The module `require("./fast")` loads, or null when the expression is something else or the specifier is computed. */
export function requiredSpecifierOf(expression: Node): string | null {
  const call = Node.isExpression(expression)
    ? peelValue(expression)
    : expression;
  if (!Node.isCallExpression(call)) {
    return null;
  }
  const callee = call.getExpression();
  const [argument] = call.getArguments();
  return Node.isIdentifier(callee) &&
    callee.getText() === "require" &&
    Node.isStringLiteral(argument) &&
    !hasItsOwnRequire(callee)
    ? argument.getLiteralText()
    : null;
}

/** Whether the project declares the `require` called here, other than as `createRequire(import.meta.url)`. */
function hasItsOwnRequire(callee: Node): boolean {
  const declarations = callee.getSymbol()?.getDeclarations() ?? [];
  return declarations.some(
    (declaration) =>
      !declaration.getSourceFile().isDeclarationFile() &&
      !(
        Node.isVariableDeclaration(declaration) &&
        /\bcreateRequire\(/.test(declaration.getInitializer()?.getText() ?? "")
      ),
  );
}

const exportsByFile = createPerFileCache<ReadonlyMap<string, Expression>>();

/**
 * The value each CommonJS export is given. A name is left out unless the
 * file writes it once, in a statement of its own at the top level, since
 * any other write may not be the one that counts.
 */
export function commonJsExportsOf(
  sourceFile: SourceFile,
): ReadonlyMap<string, Expression> {
  const known = exportsByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const found = readCommonJsExports(sourceFile);
  exportsByFile.set(sourceFile, found);
  return found;
}

function readCommonJsExports(
  sourceFile: SourceFile,
): ReadonlyMap<string, Expression> {
  // `export = load` takes the place of every other export a file has.
  const whole = statementsOfKind(sourceFile, SyntaxKind.ExportAssignment).find(
    (one) => one.isExportEquals(),
  );
  if (whole !== undefined) {
    return new Map([[WHOLE_EXPORT_NAME, whole.getExpression()]]);
  }

  if (!/\bexports\b/.test(sourceFile.getFullText())) {
    return new Map();
  }
  const written = new Map<string, BinaryExpression[]>();
  forEachDescendantWhere(sourceFile, mayExport, (node) => {
    const write = node as BinaryExpression;
    const name = exportNameOf(write.getLeft());
    if (name !== null) {
      const writes = written.get(name) ?? [];
      writes.push(write);
      written.set(name, writes);
    }
    return false;
  });
  return new Map(
    [...written].flatMap(([name, [write, ...others]]) =>
      write !== undefined && others.length === 0 && isOwnStatement(write)
        ? [[name, lastValueOf(write)] as const]
        : [],
    ),
  );
}

function mayExport(raw: ts.Node): boolean {
  return (
    ts.isBinaryExpression(raw) &&
    raw.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(raw.left)
  );
}

/** The name an assignment to this exports: `load` for `exports.load` and `module.exports.load`. */
function exportNameOf(target: Node): string | null {
  if (!Node.isPropertyAccessExpression(target)) {
    return null;
  }

  if (isModuleExports(target)) {
    return WHOLE_EXPORT_NAME;
  }
  const object = target.getExpression();
  return isModuleExports(object) || isFree(object, "exports")
    ? target.getName()
    : null;
}

function isModuleExports(node: Node): boolean {
  return (
    Node.isPropertyAccessExpression(node) &&
    node.getName() === "exports" &&
    isFree(node.getExpression(), "module")
  );
}

/** Whether a node is this name, with nothing in the file declaring a variable or a parameter under it. */
function isFree(node: Node, name: string): boolean {
  return (
    Node.isIdentifier(node) &&
    node.getText() === name &&
    !(node.getSymbol()?.getDeclarations() ?? []).some(
      (one) =>
        Node.isParameterDeclaration(one) ||
        Node.isBindingElement(one) ||
        (Node.isVariableDeclaration(one) &&
          !one.getSourceFile().isDeclarationFile()),
    )
  );
}

/** Whether an assignment is a statement at the top of its file, or the right side of one, as in `exports = module.exports = load`. */
function isOwnStatement(write: BinaryExpression): boolean {
  const parent = write.getParent();
  if (
    Node.isBinaryExpression(parent) &&
    parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  ) {
    return isOwnStatement(parent);
  }
  return (
    Node.isExpressionStatement(parent) && Node.isSourceFile(parent.getParent())
  );
}

function lastValueOf(write: BinaryExpression): Expression {
  const value = write.getRight();
  return Node.isBinaryExpression(value) &&
    value.getOperatorToken().getKind() === SyntaxKind.EqualsToken
    ? lastValueOf(value)
    : value;
}
