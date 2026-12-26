/**
 * Whether a statement writes an element of a list, under the name it is
 * read by or under another. `same := paths` and `fix(paths)` both share
 * the list's elements, so `same[0] = "/a"` changes what `paths` has.
 */

import { nodeKey } from "./facts/names.js";
import { fileOfKey } from "./handlerReads.js";
import { functionRun } from "./routerTypes.js";
import { localDeclarationFor } from "./values/bindings.js";

import type { Database } from "@suss/datalog";
import type { NameUses, Written } from "./nameUses.js";
import type { GoNode } from "./parser.js";

/** A name, and the path of the file it is written in. */
interface NameIn {
  readonly name: GoNode;
  readonly file: string;
}

/** Whether some statement writes an element of the list a name is for, as `paths[0] = "/a"` does. */
export function hasElementSet(
  list: GoNode,
  path: string,
  uses: NameUses,
  db: Database,
): boolean {
  const seen = new Set<string>();
  const pending: NameIn[] = [{ name: list, file: path }];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    const declared = localDeclarationFor(at.name)?.name ?? at.name;
    const key = nodeKey(at.file, declared);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    const others = usesOf(at, uses);
    if (others.some(({ node }) => isElementWritten(node))) {
      return true;
    }
    pending.push(...others.flatMap((use) => sharedWith(use, db)));
  }
  return false;
}

/** Everywhere the variable a name is for is written, which for a package's variable is any file beside it. */
function usesOf({ name, file }: NameIn, uses: NameUses): Written[] {
  const declared = localDeclarationFor(name)?.name ?? null;
  return (uses.names.get(name.text) ?? []).filter((use) => {
    const other = localDeclarationFor(use.node)?.name ?? null;
    return declared === null
      ? other === null && folderOf(use.file.path) === folderOf(file)
      : use.file.path === file && other?.id === declared.id;
  });
}

/** The name a use gives the same list to: the one it is assigned to, or the parameter it is passed as. */
function sharedWith({ node, file }: Written, db: Database): NameIn[] {
  const list = node.parent;
  const around = list?.parent ?? null;
  const at = list?.namedChildren.findIndex((one) => one?.id === node.id) ?? -1;
  if (list?.type === "argument_list" && around?.type === "call_expression") {
    const run = functionRun(nodeKey(file.path, around), db);
    const name = run === null ? undefined : parameterNames(run.node)[at];
    return run === null || name === undefined
      ? []
      : [{ name, file: fileOfKey(run.site) }];
  }
  if (around?.childForFieldName("right")?.id !== list?.id) {
    return [];
  }
  const name = around?.childForFieldName("left")?.namedChildren[at];
  return name?.type === "identifier" ? [{ name, file: file.path }] : [];
}

function parameterNames(fn: GoNode): GoNode[] {
  const declarations = fn.childForFieldName("parameters")?.namedChildren ?? [];
  return declarations.flatMap((one) => one.childrenForFieldName("name"));
}

function isElementWritten(list: GoNode): boolean {
  const element = list.parent;
  const left = element?.parent;
  return (
    element?.type === "index_expression" &&
    element.childForFieldName("operand")?.id === list.id &&
    left?.parent?.type === "assignment_statement" &&
    left.parent.childForFieldName("left")?.id === left.id
  );
}

function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}
