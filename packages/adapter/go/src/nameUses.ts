/**
 * Where production code writes each name, so a router can be followed
 * from the place that keeps it to every place that reads it. The files
 * are indexed once for a run, the first time something asks.
 */

import {
  localDeclarationOf,
  nodeKey,
  opensScope,
  scopeTableOf,
} from "./facts/names.js";
import { functionAtKey } from "./routerTypes.js";

import type { Database } from "@suss/datalog";
import type { GoParsedFile } from "./facts/modules.js";
import type { GoNode } from "./parser.js";

/** An expression, and the file it is written in. */
export interface Written {
  readonly node: GoNode;
  readonly file: GoParsedFile;
}

type ByName = ReadonlyMap<string, readonly Written[]>;

export interface NameUses {
  /** Each name written on its own. */
  readonly names: ByName;
  /** Each member read off a value, by the member's name. */
  readonly members: ByName;
  /** Each call, by the last name in its callee. */
  readonly calls: ByName;
  /** Each struct, list or map written in place. */
  readonly literals: readonly Written[];
  /** The function each call runs, by its site. */
  readonly run: ReadonlySet<string>;
}

/** The import paths a name written before a dot is bound to in its file. */
export function importsOf(
  operand: GoNode | null,
  file: string,
  db: Database,
): string[] {
  return operand?.type !== "identifier" || localDeclarationOf(operand) !== null
    ? []
    : db
        .lookup("imports", 0, `${file}#${operand.text}`)
        .map((row) => String(row[1]));
}

/** What indexes the files the first time it is called, and gives the same index after that. */
export function nameUses(
  files: readonly GoParsedFile[],
  db: Database,
): () => NameUses {
  let uses: NameUses | null = null;
  return () => {
    uses ??= usesIn(
      files.filter((file) => file.testCode === null),
      db,
    );
    return uses;
  };
}

function usesIn(files: readonly GoParsedFile[], db: Database): NameUses {
  const names = new Map<string, Written[]>();
  const members = new Map<string, Written[]>();
  const calls = new Map<string, Written[]>();
  const literals = new Map<string, Written[]>();
  const kinds: Readonly<
    Record<
      string,
      { to: Map<string, Written[]>; named: (at: GoNode) => string }
    >
  > = {
    identifier: { to: names, named: (at) => at.text },
    selector_expression: {
      to: members,
      named: (at) => at.childForFieldName("field")?.text ?? "",
    },
    call_expression: {
      to: calls,
      named: (at) => {
        const callee = at.childForFieldName("function");
        return (callee?.childForFieldName("field") ?? callee)?.text ?? "";
      },
    },
    composite_literal: { to: literals, named: () => "" },
  };
  for (const file of files) {
    for (const node of file.root.descendantsOfType(Object.keys(kinds))) {
      const kind = node === null ? undefined : kinds[node.type];
      if (node === null || kind === undefined) {
        continue;
      }

      const name = kind.named(node);
      const seen = kind.to.get(name);
      if (seen === undefined) {
        kind.to.set(name, [{ node, file }]);
      } else {
        seen.push({ node, file });
      }
    }
  }
  let run: ReadonlySet<string> | null = null;
  return {
    names,
    members,
    calls,
    literals: literals.get("") ?? [],
    // Following every call takes minutes in a large program, and most questions don't need it.
    get run() {
      run ??= functionsRun([...calls.values()].flat(), db);
      return run;
    },
  };
}

/** The function each call runs. Many calls come to one key, so each key is followed once. */
function functionsRun(
  calls: readonly Written[],
  db: Database,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const { node, file } of calls) {
    const callee = db.lookup("call", 0, nodeKey(file.path, node))[0]?.[1];
    if (callee !== undefined) {
      keys.add(String(callee));
    }
  }
  return new Set(
    [...keys].flatMap((key) => functionAtKey(key, db)?.site ?? []),
  );
}

/** The name a function is called by: its own, or `build` for the literal in `build := func() ...`. */
export function nameCalled(fn: GoNode): string | null {
  const own = fn.childForFieldName("name");
  const list = fn.parent;
  const statement = list?.parent;
  const at = list?.namedChildren.findIndex((one) => one.id === fn.id) ?? -1;
  const names =
    statement?.childForFieldName("left")?.namedChildren ??
    statement?.childrenForFieldName("name");
  return (own ?? names?.[at])?.text ?? null;
}

/** Whether a name is before the colon in a literal, as `Register` is in `config{Register: true}`. */
export function isKey(node: GoNode): boolean {
  const element = node.parent;
  return (
    element?.parent?.type === "keyed_element" &&
    element.parent.namedChildren[0]?.id === element.id
  );
}

/** The declaration a name written on the left of a statement makes, or the one it assigns. */
export function declarationOf(
  node: GoNode,
): { scope: GoNode; name: GoNode } | null {
  for (let at = node.parent; at !== null; at = at.parent) {
    const declaration = opensScope(at)
      ? scopeTableOf(at).get(node.text)
      : undefined;
    if (declaration?.name.id === node.id) {
      return { scope: at, name: node };
    }
  }
  const found = localDeclarationOf(node);
  return found === null
    ? null
    : { scope: found.scope, name: found.declaration.name };
}

/** Whether a name is written in a file's own package, outside every scope that declares it, and isn't a field's in a literal. */
export function isPackageName(
  { node, file }: Written,
  { packageDir }: GoParsedFile,
): boolean {
  return (
    file.packageDir === packageDir &&
    !isKey(node) &&
    declarationOf(node) === null
  );
}

/** Whether `pkg.Name` is read off the package a file is in. */
export function isMemberOf(
  { node, file }: Written,
  { packageDir }: GoParsedFile,
  db: Database,
): boolean {
  const operand = node.childForFieldName("operand");
  return importsOf(operand, file.path, db).includes(packageDir);
}
