/**
 * Where a file mentions each of its locals, from one walk of the names in
 * the file. A name is matched to its local through the checker, and a
 * shorthand property `{ ref }` counts as a mention of the local `ref`.
 */

import { Node, SyntaxKind } from "ts-morph";

import { checkerReads } from "../bootstrap/sourceFileLookup.js";
import { createPerFileCache } from "../perFileCache.js";
import { startsItsOwnScope } from "../walk/descent.js";
import { isVarDeclaration } from "../walk/nameWrites.js";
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

/**
 * What a table of locals has for the one a name refers to. Two functions
 * can each have a local called `router`, so the table is by declaration.
 * A `var` declared twice may be either one, so it has no entry.
 */
export function entryNamed<Entry>(
  name: Node,
  table: ReadonlyMap<LocalDeclaration, Entry>,
): Entry | undefined {
  const [local, ...others] = localsNamed(name, table.keys());
  return local === undefined || others.length > 0
    ? undefined
    : table.get(local);
}

/** Which of these locals a name refers to. The checker is asked only about a name one of them has. */
export function localsNamed(
  name: Node,
  locals: Iterable<LocalDeclaration>,
): LocalDeclaration[] {
  if (!Node.isIdentifier(name)) {
    return [];
  }

  const text = name.getText();
  const sameText = [...locals].filter((local) => local.getName() === text);
  if (sameText.length === 0) {
    return [];
  }

  if (!checkerReads(name.getProject(), name.getSourceFile().getFilePath())) {
    return closestAround(name, sameText);
  }

  const declarations = referencedSymbol(name)?.getDeclarations() ?? [];
  return sameText.filter((local) => declarations.includes(local));
}

/** The locals of the closest scope around a name, for a file the checker doesn't read. */
function closestAround(
  name: Node,
  locals: readonly LocalDeclaration[],
): LocalDeclaration[] {
  for (const scope of name.getAncestors()) {
    const declaredHere = locals.filter((local) => scopeOf(local) === scope);
    if (declaredHere.length > 0) {
      return declaredHere;
    }
  }

  return [];
}

/** Where a local can be read: the whole function for a parameter or a `var`, else the block or loop it's written in. */
function scopeOf(local: LocalDeclaration): Node | undefined {
  const inWholeFunction =
    Node.isParameterDeclaration(local) || isVarDeclaration(local.compilerNode);
  return local.getFirstAncestor(
    (one) =>
      startsItsOwnScope(one) ||
      Node.isSourceFile(one) ||
      (!inWholeFunction &&
        (Node.isBlock(one) || Node.isIterationStatement(one))),
  );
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
