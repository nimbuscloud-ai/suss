/**
 * What a unit on a Rust function goes by. A method is listed under the
 * type its impl block is for, since a crate can give several types a
 * method of the same name. A closure and an `async` block have no name,
 * so each takes the name of the function around it and its place in it,
 * written the way Rust's own symbols are: `sync::{closure#0}`.
 */

import { typeNameNode } from "../facts/names.js";
import { FUNCTION_TYPES } from "../paths/syntax.js";

import type { RustNode } from "../parser.js";

/** A function a file writes, with the name its unit takes. */
export interface NamedFunction {
  readonly fn: RustNode;
  readonly name: string;
  /** The type a method belongs to and the name, or the name alone. */
  readonly path: readonly string[];
}

/** The type whose impl block a function is in, or null for a function of its own. */
export function implTypeOf(fn: RustNode): string | null {
  const block = fn.parent?.parent;
  return block?.type === "impl_item"
    ? (typeNameNode(block.childForFieldName("type"))?.text ?? null)
    : null;
}

/** How many closures a function has met so far, for the number of the next one. */
interface Around {
  readonly name: string;
  readonly type: string | null;
  closures: number;
}

/** Every function under a file's root, outermost first. */
export function functionsIn(root: RustNode): NamedFunction[] {
  const found: NamedFunction[] = [];
  const visit = (node: RustNode, around: Around): void => {
    for (const child of node.namedChildren) {
      if (!FUNCTION_TYPES.has(child.type)) {
        visit(child, around);
        continue;
      }
      const own = namedIn(child, around);
      const path = own.type === null ? [own.name] : [own.type, own.name];
      found.push({ fn: child, name: own.name, path });
      visit(child, own);
    }
  };
  visit(root, { name: "", type: null, closures: 0 });
  return found;
}

function namedIn(fn: RustNode, around: Around): Around {
  const name = fn.childForFieldName("name")?.text;
  if (name !== undefined) {
    return { name, type: implTypeOf(fn), closures: 0 };
  }
  const place = `{closure#${around.closures++}}`;
  return {
    name: around.name === "" ? place : `${around.name}::${place}`,
    type: around.type,
    closures: 0,
  };
}
