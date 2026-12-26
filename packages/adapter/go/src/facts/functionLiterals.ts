/**
 * Whether a function literal runs as part of the function it is written
 * in. It does when it is called there, `defer func() { ... }()`, and when
 * it is passed to a call there, `withTx(func() { ... })`, since the call
 * may run it before it returns.
 *
 * A literal that is stored or returned runs later, from wherever it is
 * called, so it is a function of its own. A conversion and `append` are
 * written as calls and only pass the literal on, so what matters for them
 * is where their result goes: `return http.HandlerFunc(func(...) { ... })`
 * returns the literal.
 */

import { isStandardLibraryType } from "../standardLibrary.js";
import { builtinArgument, importedPackageOf, readName } from "./names.js";

import type { GoNode } from "../parser.js";
import type { GoFileNames } from "./names.js";

export function runsWhereWritten(file: GoFileNames, literal: GoNode): boolean {
  const parent = literal.parent;
  return parent === null
    ? false
    : (USED_IN[parent.type]?.(file, parent, literal) ?? false);
}

type RunsThere = (file: GoFileNames, parent: GoNode, value: GoNode) => boolean;

/** Whether a function runs there, by the node it is written directly in. One stored in a name, a field or an entry isn't listed. */
const USED_IN: Record<string, RunsThere> = {
  parenthesized_expression: (file, parent) => runsWhereWritten(file, parent),
  call_expression: (_file, call, value) =>
    call.childForFieldName("function")?.id === value.id,
  argument_list: (file, list) => {
    const call = list.parent;
    if (call === null) {
      return false;
    }
    return isConversion(file, call)
      ? runsWhereWritten(file, call)
      : builtinArgument(file, call, "append") === null;
  },
  // `Handler[int](func() { ... })` parses this way for a generic type and
  // for a generic function.
  type_conversion_expression: (file, conversion) =>
    genericFunctionCalled(file, conversion) ||
    runsWhereWritten(file, conversion),
};

/** Whether `T(x)` converts x to a type rather than calling a function. */
function isConversion(file: GoFileNames, call: GoNode): boolean {
  const callee = call.childForFieldName("function");
  if (callee?.type === "identifier") {
    return isTypeName(file, callee);
  }
  return callee?.type === "selector_expression"
    ? isImportedType(file, callee)
    : false;
}

function isTypeName(file: GoFileNames, name: GoNode): boolean {
  const read = readName(file, name);
  if (read.kind === "local") {
    return read.declaration.kind === "type";
  }
  return read.kind === "package" && file.package.typeNames.has(name.text);
}

/**
 * Whether `pkg.Name` is a type. A package outside the run and outside
 * Go's library can't say, so a name the file also writes where Go expects
 * a type is one, such as the result of the function around it.
 */
function isImportedType(file: GoFileNames, callee: GoNode): boolean {
  const name = callee.childForFieldName("field")?.text ?? "";
  const imported = importedPackageOf(file, callee.childForFieldName("operand"));
  if (imported === null) {
    return false;
  }
  const { path, types } = imported.binding;
  return (
    types?.has(name) ??
    (isStandardLibraryType(path, name) ||
      writtenAsTypes(file, callee).has(callee.text))
  );
}

const typesWritten = new WeakMap<GoFileNames, ReadonlySet<string>>();

/** Every `pkg.Name` a file writes where Go expects a type, collected once a file. */
function writtenAsTypes(
  file: GoFileNames,
  inFile: GoNode,
): ReadonlySet<string> {
  const known = typesWritten.get(file);
  if (known !== undefined) {
    return known;
  }
  const written = new Set(
    inFile.tree.rootNode
      .descendantsOfType("qualified_type")
      .flatMap((type) => (type === null ? [] : [type.text])),
  );
  typesWritten.set(file, written);
  return written;
}

function genericFunctionCalled(file: GoFileNames, conversion: GoNode): boolean {
  const type = conversion.childForFieldName("type");
  const base =
    type?.type === "generic_type" ? type.childForFieldName("type") : null;
  return base?.type === "type_identifier" && !isTypeName(file, base);
}
