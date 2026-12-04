/**
 * The name the engine binds each Go variable under. The engine keeps one
 * flat table of names per function, and Go lets a block declare a name
 * its function already has, as `if err := f(); err != nil` does inside a
 * function with an `err` of its own. So a name declared once in its
 * function is bound under its own spelling, and every later declaration
 * of the same spelling gets its offset added. A read finds its
 * declaration through the scopes the name facts use, and uses that
 * declaration's name.
 *
 * A name declared outside every function is never in the engine's
 * table, so a read of one falls through to the facts. It keeps its
 * spelling unless a function around the read declares that spelling
 * too, in which case `@package` keeps the two apart.
 */

import {
  enclosingFunction,
  FUNCTION_TYPES,
  localDeclarationOf,
  opensScope,
  scopeTableOf,
} from "../facts/names.js";

import type { LocalDeclaration } from "../facts/names.js";
import type { GoNode } from "../parser.js";

/** Declarations of types, which name no value the engine reads. */
const TYPE_KINDS = new Set(["type", "typeParameter"]);

const localsByRoot = new WeakMap<GoNode, ReadonlyMap<string, GoNode[]>>();

/** Every value a function's own scopes declare, by spelling, first declared first. */
export function localsOf(root: GoNode): ReadonlyMap<string, GoNode[]> {
  const known = localsByRoot.get(root);
  if (known !== undefined) {
    return known;
  }
  const seen = new Set<GoNode>();
  const bySpelling = new Map<string, GoNode[]>();
  const visit = (node: GoNode): void => {
    if (opensScope(node)) {
      for (const declaration of scopeTableOf(node).values()) {
        if (!TYPE_KINDS.has(declaration.kind) && !seen.has(declaration.name)) {
          seen.add(declaration.name);
          const list = bySpelling.get(declaration.name.text) ?? [];
          list.push(declaration.name);
          bySpelling.set(declaration.name.text, list);
        }
      }
    }
    for (const child of node.children) {
      if (!FUNCTION_TYPES.has(child.type)) {
        visit(child);
      }
    }
  };
  visit(root);
  for (const list of bySpelling.values()) {
    list.sort((a, b) => a.startIndex - b.startIndex);
  }
  localsByRoot.set(root, bySpelling);
  return bySpelling;
}

/** The declaration this identifier makes itself, when it declares a name in a function. */
function ownDeclaration(identifier: GoNode): LocalDeclaration | null {
  if (identifier.parent?.fieldName === "alias") {
    return {
      kind: "caseVariable",
      name: identifier,
      from: identifier.endIndex,
    };
  }
  for (let at = identifier.parent; at !== null; at = at.parent) {
    if (!opensScope(at)) {
      continue;
    }
    const declaration = scopeTableOf(at).get(identifier.text);
    if (declaration?.name === identifier) {
      return declaration;
    }
    if (FUNCTION_TYPES.has(at.type)) {
      return null;
    }
  }
  return null;
}

/**
 * The declaration a local identifier refers to, whether it declares the
 * name, writes it or reads it. Null for a name declared outside every
 * function.
 */
export function localDeclarationFor(
  identifier: GoNode,
): LocalDeclaration | null {
  return (
    ownDeclaration(identifier) ??
    localDeclarationOf(identifier)?.declaration ??
    null
  );
}

/** Whether a declaration declares a type rather than a value. */
export function declaresType(declaration: LocalDeclaration): boolean {
  return TYPE_KINDS.has(declaration.kind);
}

/** The name the engine binds a local declaration under. */
export function bindingNameOf(declaration: GoNode): string {
  const root = enclosingFunction(declaration);
  const spelling = declaration.text;
  const all = root === null ? [] : (localsOf(root).get(spelling) ?? []);
  const [first] = all;
  return first === undefined || first === declaration
    ? spelling
    : `${spelling}@${declaration.startIndex}`;
}

/**
 * The name a read of something declared outside every function is
 * looked up under, chosen so that no binding in a function around the
 * read can answer it.
 */
export function outsideNameOf(identifier: GoNode): string {
  const spelling = identifier.text;
  for (
    let root = enclosingFunction(identifier);
    root !== null;
    root = enclosingFunction(root)
  ) {
    if (localsOf(root).has(spelling)) {
      return `${spelling}@package`;
    }
  }
  return spelling;
}

/** The spelling a bound name was made from, for a hole that should read as the source writes it. */
export function spellingOf(bound: string): string {
  const at = bound.lastIndexOf("@");
  return at <= 0 ? bound : bound.slice(0, at);
}
