/**
 * A call that spreads a slice into its arguments, as `r.GET("/x", hs...)`
 * does, read as passing each entry when the slice is written in full: a
 * literal in place, or a local name set to one and never written again.
 *
 * Any other slice stays a spread, since a handler read off part of one
 * could be the wrong handler. That covers a slice `append` adds to, one a
 * function returns, a variadic parameter, and a package's variable, which
 * another file can write.
 */

import { factValueOps } from "@suss/recognize/ops";

import { factSourceOf } from "./factSource.js";
import { nodeKey } from "./facts/names.js";
import { argumentsOf } from "./values/expressions.js";
import { namedOf } from "./values/nodes.js";

import type { Database } from "@suss/datalog";
import type { CallOps, ValueOps } from "@suss/extractor";
import type { GoNode } from "./parser.js";

/** The call's ops, with the entries of a slice it spreads in full read as arguments it passes. */
export function withSpreadRead(
  ops: CallOps,
  call: GoNode,
  file: string,
  db: Database,
): CallOps {
  const written = argumentsOf(call);
  const last = written[written.length - 1];
  const [spread] = last?.type === "variadic_argument" ? namedOf(last) : [];
  if (spread === undefined) {
    return ops;
  }
  const from = written.length - 1;
  let read: readonly ValueOps[] | null | undefined;
  const entries = (): readonly ValueOps[] | null => {
    if (read === undefined) {
      read = entriesInFull(spread, file, db);
    }
    return read;
  };
  return Object.create(ops, {
    argumentCount: { value: () => from + (entries()?.length ?? 1) },
    valueAt: {
      value: (at: number) =>
        at < from ? ops.valueAt(at) : (entries()?.[at - from] ?? null),
    },
    splats: {
      value: () => ({
        positionalFrom: entries() === null ? from : null,
        keywords: false,
      }),
    },
  }) as CallOps;
}

/** The expression that writes an argument, or the entry that does for one a spread slice passes. */
export function argumentNodeAt(call: GoNode, at: number): GoNode | null {
  const written = argumentsOf(call);
  const from = written.length - 1;
  const last = written[from];
  if (last?.type !== "variadic_argument" || at < from) {
    return written[at] ?? null;
  }
  const [spread] = namedOf(last);
  const literal = spread === undefined ? null : literalSpread(spread);
  const entry = literal === null ? null : entriesOf(literal)[at - from];
  return entry?.type === "literal_element"
    ? (namedOf(entry)[0] ?? null)
    : (entry ?? null);
}

function literalSpread(spread: GoNode): GoNode | null {
  return spread.type === "composite_literal" ? spread : literalNamedBy(spread);
}

function entriesOf(literal: GoNode): readonly GoNode[] {
  return namedOf(literal.childForFieldName("body"));
}

/** Each entry of a slice written in full, or null when the source writes it any other way. */
function entriesInFull(
  spread: GoNode,
  file: string,
  db: Database,
): readonly ValueOps[] | null {
  const literal = literalSpread(spread);
  if (literal === null) {
    return null;
  }
  const written = entriesOf(literal);
  const entries = factValueOps(
    nodeKey(file, literal),
    factSourceOf(db),
  ).items();
  const inOrder = written.every((entry) => entry.type !== "keyed_element");
  return inOrder && entries.length === written.length ? entries : null;
}

/**
 * The literal a local name is set to. The function around the read has to
 * declare the name once, in a block around the read, and never assign to
 * it, set an entry of it, or take its address.
 */
function literalNamedBy(read: GoNode): GoNode | null {
  const fn = outermostFunction(read);
  if (read.type !== "identifier" || fn === null) {
    return null;
  }
  const uses = [...fn.descendantsOfType("identifier")].filter(
    (one): one is GoNode => one?.text === read.text,
  );
  const [declared, ...more] = uses.filter((one) => writeAround(one) !== null);
  const write = declared === undefined ? null : writeAround(declared);
  if (declared === undefined || write === null || more.length > 0) {
    return null;
  }
  const field = DECLARED_VALUE[write.type];
  const value =
    field === undefined ? null : onlyOne(write.childForFieldName(field));
  const block = blockAround(write);
  const inReach =
    block !== null &&
    block.startIndex <= read.startIndex &&
    block.endIndex >= read.endIndex;
  return inReach && value?.type === "composite_literal" ? value : null;
}

/** The field a declaration's values are in. */
const DECLARED_VALUE: Readonly<Record<string, string>> = {
  short_var_declaration: "right",
  var_spec: "value",
};

function blockAround(node: GoNode): GoNode | null {
  let at = node.parent;
  while (at !== null && at.type !== "block") {
    at = at.parent;
  }
  return at;
}

function onlyOne(list: GoNode | null): GoNode | null {
  const [one, ...more] = namedOf(list);
  return one === undefined || more.length > 0 ? null : one;
}

/** The fields whose names a node of each type writes to, or declares. */
const WRITES: Readonly<Record<string, readonly string[]>> = {
  short_var_declaration: ["left"],
  assignment_statement: ["left"],
  range_clause: ["left"],
  var_spec: ["name"],
  const_spec: ["name"],
  parameter_declaration: ["name"],
  variadic_parameter_declaration: ["name"],
};

/** The declaration, assignment or `&` that writes to an identifier or through it, or null for a read. */
function writeAround(identifier: GoNode): GoNode | null {
  let child = identifier;
  for (let at = identifier.parent; at !== null; at = at.parent) {
    const isAddress =
      at.type === "unary_expression" &&
      at.childForFieldName("operator")?.text === "&";
    const isWritten = (WRITES[at.type] ?? []).some((field) =>
      (at?.childrenForFieldName(field) ?? []).some(
        (one) =>
          one.startIndex <= child.startIndex && one.endIndex >= child.endIndex,
      ),
    );
    if (isAddress || isWritten) {
      return at;
    }

    if (at.type.endsWith("_statement") || at.type === "block") {
      return null;
    }
    child = at;
  }
  return null;
}

/** The function or method declaration a node is written in, past any literals. */
function outermostFunction(node: GoNode): GoNode | null {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (
      at.type === "function_declaration" ||
      at.type === "method_declaration"
    ) {
      return at;
    }
  }
  return null;
}
