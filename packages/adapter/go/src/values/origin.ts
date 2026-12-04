/**
 * Where a callee comes from: the import path and the name, so a callee
 * row for `path.Join` matches only a call into the standard library's
 * `path`, never a project function that is also called `Join`. A
 * builtin such as `len` or `string` comes from `builtin`.
 *
 * With the facts bound, a file's imports are the ones the facts resolved. A
 * file read without them falls back to its import declarations, with
 * the package name goimports would assume.
 */

import { assumedPackageName } from "../facts/modules.js";
import { isUniverseName, readName } from "../facts/names.js";
import { importsIn } from "../modules.js";
import { localDeclarationFor } from "./bindings.js";

import type { Origin } from "@suss/values";
import type { GoFileNames } from "../facts/names.js";
import type { GoImport } from "../modules.js";
import type { GoNode } from "../parser.js";

/** The module a builtin function or type comes from in a callee row. */
export const BUILTIN = "builtin";

/** What a file can see: the names the facts resolved for it, or null for a file read without facts. */
export interface FileView {
  readonly names: GoFileNames | null;
}

/** What a name outside every function refers to, as far as a callee row cares. */
type OutsideRead =
  | { readonly kind: "import"; readonly path: string }
  | { readonly kind: "dotImport"; readonly path: string }
  | { readonly kind: "universe" }
  | { readonly kind: "package" };

const PACKAGE: OutsideRead = { kind: "package" };
const UNIVERSE: OutsideRead = { kind: "universe" };

const importsByRoot = new WeakMap<GoNode, readonly GoImport[]>();

function importsOfTree(node: GoNode): readonly GoImport[] {
  const root = node.tree.rootNode;
  let imports = importsByRoot.get(root);
  if (imports === undefined) {
    imports = importsIn(root);
    importsByRoot.set(root, imports);
  }
  return imports;
}

/** The binding a file's import declarations give a name, read without the facts. */
function declaredImport(identifier: GoNode): OutsideRead | null {
  const spelling = identifier.text;
  const found = importsOfTree(identifier).find(
    (spec) => (spec.name ?? assumedPackageName(spec.path)) === spelling,
  );
  return found === undefined ? null : { kind: "import", path: found.path };
}

const READS: Record<
  ReturnType<typeof readName>["kind"],
  (read: ReturnType<typeof readName>) => OutsideRead
> = {
  local: () => PACKAGE,
  package: () => PACKAGE,
  undeclared: () => PACKAGE,
  universe: () => UNIVERSE,
  import: (read) =>
    read.kind === "import"
      ? { kind: "import", path: read.binding.path }
      : PACKAGE,
  dotImport: (read) =>
    read.kind === "dotImport"
      ? { kind: "dotImport", path: read.binding.path }
      : PACKAGE,
};

/** What an identifier with no local declaration refers to. */
export function outsideReadOf(identifier: GoNode, view: FileView): OutsideRead {
  if (view.names !== null) {
    const read = readName(view.names, identifier);
    return READS[read.kind](read);
  }
  if (localDeclarationFor(identifier) !== null) {
    return PACKAGE;
  }
  return (
    declaredImport(identifier) ??
    (isUniverseName(identifier.text) ? UNIVERSE : PACKAGE)
  );
}

/** The import path a package name refers to, or null when the identifier is not an import. */
export function importPathOf(
  identifier: GoNode,
  view: FileView,
): string | null {
  if (identifier.type !== "identifier") {
    return null;
  }
  const read = outsideReadOf(identifier, view);
  return read.kind === "import" ? read.path : null;
}

/** Whether an identifier refers to one of Go's predeclared names. */
export function isUniverse(identifier: GoNode, view: FileView): boolean {
  return (
    identifier.type === "identifier" &&
    localDeclarationFor(identifier) === null &&
    outsideReadOf(identifier, view).kind === "universe"
  );
}

/** Where a callee comes from, or null for one that is no import, dot import or builtin. */
export function originOf(callee: GoNode, view: FileView): Origin | null {
  if (callee.type === "selector_expression") {
    const operand = callee.childForFieldName("operand");
    const field = callee.childForFieldName("field");
    const path = operand === null ? null : importPathOf(operand, view);
    return path === null || field === null
      ? null
      : { module: path, name: field.text };
  }
  if (callee.type !== "identifier" || localDeclarationFor(callee) !== null) {
    return null;
  }
  const read = outsideReadOf(callee, view);
  if (read.kind === "universe") {
    return { module: BUILTIN, name: callee.text };
  }
  return read.kind === "dotImport"
    ? { module: read.path, name: callee.text }
    : null;
}
