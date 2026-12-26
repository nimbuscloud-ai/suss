/**
 * Which functions a program uses, and how. A generated file has helpers
 * that nothing calls, and what those pass on is never registered. A
 * function kept in a variable may be called with anything.
 */

import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import {
  importsOf,
  isMemberOf,
  isPackageName,
  nameCalled,
} from "./nameUses.js";
import { functionRun } from "./routerTypes.js";
import { usesOf } from "./structPassed.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { declaredValueOf } from "./values/writes.js";

import type { Database } from "@suss/datalog";
import type { NameUses, Written } from "./nameUses.js";
import type { GoNode } from "./parser.js";
import type { GoRouterTypes } from "./routerTypes.js";

/**
 * Whether anything in the program may call a function. Only a function
 * by itself is looked up; a method counts as one that runs.
 */
export function mayRun(
  uses: () => NameUses,
  db: Database,
): (fn: GoNode | null) => boolean {
  const known = new Map<string, boolean>();
  const runs = (fn: GoNode | null, asked: ReadonlySet<number>): boolean => {
    if (fn === null || fn.type === "method_declaration") {
      return true;
    }
    if (fn.type === "func_literal") {
      return runs(enclosingFunction(fn), asked);
    }
    const name = nameCalled(fn) ?? "";
    if (name === "main" || name === "init" || name === "") {
      return true;
    }
    if (asked.has(fn.id)) {
      return false;
    }
    const within = new Set([...asked, fn.id]);
    const found =
      known.get(keyOf(fn)) ??
      mentionsOf(fn, uses(), db).some(({ node }) =>
        runs(enclosingFunction(node), within),
      );
    // One asked about on the way to another may only look unused because of the loop between them.
    if (asked.size === 0) {
      known.set(keyOf(fn), found);
    }
    return found;
  };
  return (fn) => runs(fn, new Set());
}

/**
 * Whether a call passes an options struct from a function that nothing
 * calls, to a function that something else does. Followed, it would list
 * the routes a second time, at a time no program registers them.
 */
export function passesUnused(
  uses: () => NameUses,
  db: Database,
): (call: Written) => boolean {
  const runs = mayRun(uses, db);
  return ({ node, file }) => {
    if (
      !argumentsOf(node).some(isStructLiteral) ||
      runs(enclosingFunction(node))
    ) {
      return false;
    }
    const called = functionRun(nodeKey(file.path, node), db)?.node;
    return called?.type === "function_declaration" && runs(called);
  };
}

/** Whether an argument is a struct literal, a pointer to one, or a name declared with either. */
function isStructLiteral(argument: GoNode): boolean {
  const written = pointedAt(argument);
  const declared =
    written?.type === "identifier"
      ? localDeclarationOf(written)?.declaration.name
      : undefined;
  const value = declared === undefined ? undefined : declaredValueOf(declared);
  const literal = value === undefined ? written : pointedAt(value);
  const type = literal?.childForFieldName("type")?.type;
  return (
    literal?.type === "composite_literal" &&
    (type === "type_identifier" || type === "qualified_type")
  );
}

/** `Options{}` for `&Options{}`, and any other expression as it is. */
function pointedAt(written: GoNode): GoNode | null {
  const node = peelParens(written);
  return node.type === "unary_expression"
    ? node.childForFieldName("operand")
    : node;
}

/** Whether a function is used other than by a call the facts follow to it, as one kept in a variable or called through an interface is. */
export function calledUnseen(
  types: GoRouterTypes,
  uses: () => NameUses,
  db: Database,
): (fn: GoNode | null) => boolean {
  const known = new Map<string, boolean>();
  const isUnseen = ({ node, file }: Written): boolean => {
    const call = node.parent;
    const isCallee =
      call?.type === "call_expression" &&
      call.childForFieldName("function")?.id === node.id;
    if (isCallee) {
      return functionRun(nodeKey(file.path, call), db) === null;
    }

    const name = localGiven(node);
    return (
      name === null || usesOf(name).some((use) => isUnseen({ node: use, file }))
    );
  };
  /** Each `x.With` that isn't a library's `With`. */
  const methodUses = (name: string): Written[] =>
    (uses().members.get(name) ?? []).filter(({ node, file }) => {
      const operand = node.childForFieldName("operand");
      const type = operand === null ? null : types.typeOf(operand, file.path);
      const isLibrarys =
        importsOf(operand, file.path, db).length > 0 ||
        (type !== null && (types.isRouter(type) || types.isLibrarys(type)));
      return !isLibrarys;
    });
  const usesOfFunction: Readonly<
    Record<string, (fn: GoNode) => readonly Written[]>
  > = {
    function_declaration: (fn) => mentionsOf(fn, uses(), db),
    method_declaration: (fn) =>
      methodUses(fn.childForFieldName("name")?.text ?? ""),
  };
  return (fn) => {
    const read = fn === null ? undefined : usesOfFunction[fn.type];
    if (fn === null || read === undefined) {
      return false;
    }
    const found = known.get(keyOf(fn)) ?? read(fn).some(isUnseen);
    known.set(keyOf(fn), found);
    return found;
  };
}

/** `add` for the `With` in `add := With`, or null for a value that no new local name is given. */
function localGiven(value: GoNode): GoNode | null {
  const statement = value.parent?.parent;
  const names =
    statement?.type === "short_var_declaration"
      ? (statement.childForFieldName("left")?.namedChildren ?? [])
      : [];
  const name = names.find((one) => declaredValueOf(one)?.id === value.id);
  // `add, ok := With, true` may set an `add` from before.
  return name !== undefined && localDeclarationOf(name) === null ? name : null;
}

/** Where a function's name is written, in its package or after a package's name. */
function mentionsOf(
  fn: GoNode,
  { names, members }: NameUses,
  db: Database,
): Written[] {
  const own = fn.childForFieldName("name");
  const name = own?.text ?? "";
  const written = names.get(name) ?? [];
  const file = written.find(({ node }) => node.id === own?.id)?.file;
  // Test code isn't indexed, and what it passes isn't served.
  if (file === undefined) {
    return [];
  }
  return [
    ...written.filter(
      (one) => one.node.id !== own?.id && isPackageName(one, file),
    ),
    ...(members.get(name) ?? []).filter((one) => isMemberOf(one, file, db)),
  ];
}

function keyOf(fn: GoNode): string {
  return `${fn.tree.rootNode.id}:${fn.startIndex}`;
}
