/**
 * What a local name written more than once may be where it is read. The
 * facts settle a name to the last value its function leaves in it, so
 * for `h = auth(h)` they read the inner `h` as the call it is passed to.
 * Here the inner `h` is what was written before that statement.
 *
 * A write that always runs before the read replaces the writes before
 * it, and one in a branch adds to them. Null means the order isn't
 * known: a write in a nested function, in a loop around the read or after
 * the nested function that reads it, or a name whose address is taken.
 */

import { enclosingFunction } from "./facts/names.js";
import { bindingNameOf, localDeclarationFor } from "./values/bindings.js";
import { declaredValueOf, writesIn } from "./values/writes.js";

import type { GoNode } from "./parser.js";

/** What was written to a name by the time it is read. */
export interface WrittenBefore {
  readonly values: readonly GoNode[];
  /** Whether it may still be what the function's caller passed. */
  readonly fromCaller: boolean;
}

/** The values a name may have at a read of it, or null when the facts settle it as well, the order isn't known, or it may be what a caller passed. */
export function valuesBefore(read: GoNode): readonly GoNode[] | null {
  const before = writtenBefore(read);
  return before === null || before.fromCaller || before.values.length === 0
    ? null
    : before.values;
}

/** The one value a name written more than once has at a read, or null when it may have another. */
export function lastWrittenTo(read: GoNode): GoNode | null {
  const [only = null, ...others] = valuesBefore(read) ?? [];
  return others.length === 0 ? only : null;
}

/** Whether a nested function reads a name of the function around it. */
export function isNestedRead(read: GoNode): boolean {
  const declared = localDeclarationFor(read)?.name;
  return (
    declared !== undefined &&
    enclosingFunction(declared)?.id !== enclosingFunction(read)?.id
  );
}

/** Whether a name is written more than once with no telling which write comes before this read. */
export function isUnordered(read: GoNode): boolean {
  return mayBeSetAgain(read) && writtenBefore(read) === null;
}

/**
 * Whether the facts may have the wrong value for a name at this read.
 * They take a parameter for what the caller passed even once it is set
 * again, and don't say when a nested function runs. They have every
 * value of any other name.
 */
export function isMisreadByFacts(read: GoNode): boolean {
  const declared =
    read.type === "identifier" ? localDeclarationFor(read)?.name : undefined;
  if (declared === undefined) {
    return false;
  }
  return isParameter(declared)
    ? mayBeSetAgain(read)
    : isNestedRead(read) && isUnordered(read);
}

export function isParameter(declared: GoNode): boolean {
  return PARAMETERS.has(declared.parent?.type ?? "");
}

/** Whether a read of a name may find something other than what it was declared with, or than what the caller passed. */
export function mayBeSetAgain(read: GoNode): boolean {
  const declared =
    read.type === "identifier"
      ? (localDeclarationFor(read)?.name ?? null)
      : null;
  const fn = declared === null ? null : enclosingFunction(declared);
  if (declared === null || fn === null) {
    return false;
  }
  const found = writesIn(fn).get(bindingNameOf(declared));
  if (found === undefined || (found.writes.length < 2 && !found.addressed)) {
    return false;
  }
  const before = writtenBefore(read);
  return before === null || !before.fromCaller || before.values.length > 0;
}

/** What a name written more than once may be at a read of it, or null when the order isn't known or it is written once. */
export function writtenBefore(read: GoNode): WrittenBefore | null {
  const declared =
    read.type === "identifier"
      ? (localDeclarationFor(read)?.name ?? null)
      : null;
  return declared === null ? null : writtenBy(declared, read);
}

/** The same for a declared name at any node, such as a bare `return` that gives back a named result. */
export function writtenBy(
  declared: GoNode,
  read: GoNode,
): WrittenBefore | null {
  const fn = enclosingFunction(declared);
  const at = fn === null ? null : placeIn(fn, read);
  if (fn === null || at === null) {
    return null;
  }
  const found = writesIn(fn).get(bindingNameOf(declared));
  if (
    found === undefined ||
    found.writes.length < 2 ||
    found.addressed ||
    found.writes.some((write) => enclosingFunction(write)?.id !== fn.id)
  ) {
    return null;
  }
  // A nested function may run after any write that comes after it.
  const isLate =
    at !== read &&
    found.writes.some((write) => write.startIndex > at.startIndex);
  // A name declared inside a loop is a new one each time round.
  const loops = loopsAround(at).filter((loop) => !contains(loop, declared));
  const repeats = found.writes.some((write) =>
    loops.some((loop) => contains(loop, write)),
  );
  return isLate || repeats ? null : valuesLeft(at, found.writes);
}

/** Every value a statement writes to a local name, wherever the statement is. */
export function everyValueOf(read: GoNode): readonly GoNode[] {
  const declared = localDeclarationFor(read)?.name;
  const fn = declared === undefined ? null : enclosingFunction(declared);
  if (declared === undefined || fn === null) {
    return [];
  }
  const { writes = [] } = writesIn(fn).get(bindingNameOf(declared)) ?? {};
  return writes.flatMap((write) => declaredValueOf(write) ?? []);
}

/** Where a function gets to a read: the read itself, or the outermost nested function it is in. */
function placeIn(fn: GoNode, read: GoNode): GoNode | null {
  let place = read;
  let around = enclosingFunction(read);
  while (around !== null && around.id !== fn.id) {
    place = around;
    around = enclosingFunction(around);
  }
  return around === null ? null : place;
}

const PARAMETERS = new Set([
  "parameter_declaration",
  "variadic_parameter_declaration",
]);

const FROM_CALLER = "caller";

/** The values written before the read, less those a later write always replaces. */
function valuesLeft(
  read: GoNode,
  writes: readonly GoNode[],
): WrittenBefore | null {
  let left: (GoNode | typeof FROM_CALLER | undefined)[] = [];
  const replacedBy = lastSetEitherWay(read, writes);
  for (const write of writes) {
    if (write.startIndex < replacedBy || isInOtherBranch(write, read)) {
      continue;
    }

    if (PARAMETERS.has(write.parent?.type ?? "")) {
      left = [FROM_CALLER];
      continue;
    }

    const statement = statementOf(write);
    // A statement's right side is read before its left side is written.
    if ((statement ?? write).endIndex > read.startIndex) {
      continue;
    }

    // A loop's own variable, whose values the facts have.
    if (statement === null) {
      left = [...left, undefined];
      continue;
    }
    // `p += "/x"` writes more than what is on its right.
    const isWhole =
      (statement.childForFieldName("operator")?.text ?? "=") === "=";
    const value = isWhole ? declaredValueOf(write) : undefined;
    const always =
      statement.parent !== null && contains(statement.parent, read);
    const isEmpty = value === undefined && statement.type === "var_declaration";
    left = [...(always ? [] : left), ...(isEmpty ? [] : [value])];
  }
  const values = left.filter(
    (one) => one !== undefined && one !== FROM_CALLER,
  ) as GoNode[];
  return left.includes(undefined)
    ? null
    : { values, fromCaller: left.includes(FROM_CALLER) };
}

/** Whether a write is in the branch an `if` takes when it doesn't take the one the read is in. */
function isInOtherBranch(write: GoNode, read: GoNode): boolean {
  for (let at = write.parent; at !== null; at = at.parent) {
    const around = at.parent;
    const isBranch =
      around?.type === "if_statement" &&
      around.childForFieldName("consequence")?.id === at.id;
    const otherwise = around?.childForFieldName("alternative") ?? null;
    if (isBranch && otherwise !== null && contains(otherwise, read)) {
      return true;
    }
  }
  return false;
}

/** Where the last `if` before the read starts that sets the name in every branch, an `else` included, or 0 for none. Nothing written before it is left. */
function lastSetEitherWay(read: GoNode, writes: readonly GoNode[]): number {
  const sets = writes.flatMap((write) => {
    const statement = statementOf(write);
    const isWhole =
      statement?.type === "assignment_statement" &&
      statement.childForFieldName("operator")?.text === "=";
    return isWhole ? (blockOf(statement)?.id ?? []) : [];
  });
  const ifs = writes.flatMap((write) => {
    const around = blockOf(statementOf(write))?.parent ?? null;
    return around?.type === "if_statement" ? [firstOfChain(around)] : [];
  });
  const starts = ifs.flatMap((one) => {
    const isBefore =
      one.endIndex <= read.startIndex &&
      one.parent !== null &&
      contains(one.parent, read);
    const isSet = branchesOf(one).every(
      (branch) => branch !== null && sets.includes(branch.id),
    );
    return isBefore && isSet ? [one.startIndex] : [];
  });
  return Math.max(0, ...starts);
}

/** The block a statement is written straight in. */
function blockOf(statement: GoNode | null): GoNode | null {
  const around = statement?.parent ?? null;
  return around?.type === "statement_list" ? around.parent : around;
}

/** The `if` that an `else if` belongs to, or the one given. */
function firstOfChain(statement: GoNode): GoNode {
  const outer = statement.parent;
  return outer?.type === "if_statement" &&
    outer.childForFieldName("alternative")?.id === statement.id
    ? firstOfChain(outer)
    : statement;
}

/** The block of each branch of an `if`, with null for an `else` it doesn't have. */
function branchesOf(statement: GoNode): (GoNode | null)[] {
  const otherwise = statement.childForFieldName("alternative");
  return [
    statement.childForFieldName("consequence"),
    ...(otherwise?.type === "if_statement"
      ? branchesOf(otherwise)
      : [otherwise]),
  ];
}

const STATEMENTS = new Set([
  "short_var_declaration",
  "assignment_statement",
  "var_declaration",
]);

/** The statement a write is part of, or null for a write of another kind, such as a loop's. */
function statementOf(write: GoNode): GoNode | null {
  for (let at = write.parent; at !== null; at = at.parent) {
    if (STATEMENTS.has(at.type)) {
      return at;
    }
  }
  return null;
}

function loopsAround(node: GoNode): GoNode[] {
  const loops: GoNode[] = [];
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.type === "for_statement") {
      loops.push(at);
    }
  }
  return loops;
}

export function contains(outer: GoNode, inner: GoNode): boolean {
  return (
    outer.startIndex <= inner.startIndex && outer.endIndex >= inner.endIndex
  );
}
