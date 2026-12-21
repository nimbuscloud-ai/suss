/**
 * Where a file mentions each of its locals, from one walk of the names in
 * the file. A name is matched to its local through the checker, and a
 * shorthand property `{ ref }` counts as a mention of the local `ref`.
 */

import { Node, SyntaxKind } from "ts-morph";

import { createPerFileCache } from "../perFileCache.js";
import { referencedSymbol } from "./extract.js";

import type { Identifier, SourceFile } from "ts-morph";
import type { LocalDeclaration } from "./assignments.js";

/** The identifiers in the local's file that refer to it. The one that declares it isn't among them. */
export function referencesTo(local: LocalDeclaration): Identifier[] {
  const name = local.getNameNode();
  if (!Node.isIdentifier(name)) {
    return [];
  }

  const sameText = identifiersIn(local.getSourceFile()).get(name.getText());
  return (sameText ?? []).filter(
    (one) =>
      one !== name &&
      (referencedSymbol(one)?.getDeclarations() ?? []).includes(local),
  );
}

/** The local a name refers to, or null for anything else it may refer to. */
export function localOf(name: Node): LocalDeclaration | null {
  if (!Node.isIdentifier(name)) {
    return null;
  }

  const [declaration] = referencedSymbol(name)?.getDeclarations() ?? [];
  return Node.isVariableDeclaration(declaration) ||
    Node.isBindingElement(declaration) ||
    Node.isParameterDeclaration(declaration)
    ? declaration
    : null;
}

const identifiersByFile = createPerFileCache<Map<string, Identifier[]>>();

function identifiersIn(sourceFile: SourceFile): Map<string, Identifier[]> {
  const known = identifiersByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }

  const byText = new Map<string, Identifier[]>();
  if (!sourceFile.isDeclarationFile()) {
    for (const one of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
      const same = byText.get(one.getText()) ?? [];
      same.push(one);
      byText.set(one.getText(), same);
    }
  }
  identifiersByFile.set(sourceFile, byText);
  return byText;
}
