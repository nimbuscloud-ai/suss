/**
 * What a unit on a Go function goes by. A method has its type in front,
 * `Server.health`, since a package can declare the same method on
 * several types, and `ServeHTTP` is on every handler type it has. A
 * function literal takes the name of the function around it and its place
 * among that function's own literals, as Go's own stack traces write it.
 */

import { baseOfType, FUNCTION_TYPES } from "./facts/names.js";

import type { GoNode } from "./parser.js";

/** A function a file writes, with the name its unit takes. */
export interface NamedFunction {
  readonly fn: GoNode;
  readonly name: string;
  /** For a declared function, its name, and for a method, its type's and its own. A literal has its one name. */
  readonly path: readonly string[];
}

/** A declared function's name, or a method's type and its own, or null for a literal. */
export function declaredPathOf(declaration: GoNode): string[] | null {
  const name = declaration.childForFieldName("name")?.text;
  if (name === undefined) {
    return null;
  }
  const receiver = declaration
    .childForFieldName("receiver")
    ?.namedChildren[0]?.childForFieldName("type");
  if (receiver === null || receiver === undefined) {
    return [name];
  }
  // A generic receiver writes its type parameters after the name.
  const type = baseOfType(receiver).text.split("[")[0] ?? "";
  return [type, name];
}

/** Every function under a file's root, outermost first, with its name. A literal outside every function counts among the file's. */
export function functionsIn(root: GoNode): NamedFunction[] {
  const found: NamedFunction[] = [];
  const visit = (
    node: GoNode,
    around: NamedFunction | null,
    count: number[],
  ): void => {
    for (const child of node.namedChildren) {
      if (!FUNCTION_TYPES.has(child.type)) {
        visit(child, around, count);
        continue;
      }

      const path = declaredPathOf(child) ?? [literalName(around, count)];
      const named = { fn: child, name: path.join("."), path };
      found.push(named);
      visit(child, named, [0]);
    }
  };
  visit(root, null, [0]);
  return found;
}

/** `Sync.func1` for the first literal in `Sync`, and `Sync.func1.1` for the first literal inside that one. */
function literalName(around: NamedFunction | null, count: number[]): string {
  count[0] = (count[0] ?? 0) + 1;
  if (around === null) {
    return `func${count[0]}`;
  }
  const joint = around.fn.type === "func_literal" ? "." : ".func";
  return `${around.name}${joint}${count[0]}`;
}
