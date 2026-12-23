/**
 * Printing a type, and naming a type's properties, the same way in every run.
 *
 * The checker numbers types in the order it creates them and keeps a union's
 * members sorted by that number. A run that reads the program in a different
 * order numbers them differently, so the checker's own printer writes
 * `"b" | "a"` where the first run wrote `"a" | "b"`. An object type the
 * checker builds, such as `Omit<A & B, "x">`, lists its members in that
 * order too, and a property keyed by a symbol ends in the symbol's number.
 * A type the file has no import for gets its module's absolute path.
 *
 * Anything written into a summary goes through here instead. The text is
 * what the checker would print, with each union's members and each object
 * type's members in a fixed order, and with no absolute path.
 */

import { ts } from "ts-morph";

import { recordFileDependency } from "../depTracking.js";
import { moduleNameOf } from "./moduleName.js";

import type { Node, Symbol as TsSymbol, Type } from "ts-morph";

const PRINTER = ts.createPrinter({
  removeComments: true,
  newLine: ts.NewLineKind.LineFeed,
});

/** Printed against when there is no enclosing node, as the checker does. */
const NO_FILE = ts.createSourceFile("", "", ts.ScriptTarget.Latest);

/** The flags ts-morph passes when `getText` is given none. */
function defaultFlags(enclosing: Node | undefined): ts.TypeFormatFlags {
  const flags =
    ts.TypeFormatFlags.UseTypeOfFunction |
    ts.TypeFormatFlags.NoTruncation |
    ts.TypeFormatFlags.UseFullyQualifiedType |
    ts.TypeFormatFlags.WriteTypeArgumentsOfSignature;
  if (enclosing?.getKind() === ts.SyntaxKind.TypeAliasDeclaration) {
    return flags | ts.TypeFormatFlags.InTypeAlias;
  }
  return flags;
}

/**
 * The text of `type`, as `type.getText(enclosing, flags)` prints it but
 * with every union's members in an order that does not depend on the run,
 * and with no absolute module paths. `reader` is any node of the same
 * program, for its checker.
 */
export function stableTypeText(
  type: Type,
  reader: Node,
  enclosing?: Node,
  flags?: ts.TypeFormatFlags,
): string {
  const format = flags ?? defaultFlags(enclosing);
  // The text depends only on the type, where it is printed and the flags,
  // and the checker keeps one object per type, so each is printed once.
  const place = enclosing?.compilerNode ?? NOWHERE;
  const atPlace =
    printedAt.get(place) ??
    new WeakMap<ts.Type, Map<ts.TypeFormatFlags, Printed>>();
  printedAt.set(place, atPlace);
  const byFormat =
    atPlace.get(type.compilerType) ?? new Map<ts.TypeFormatFlags, Printed>();
  atPlace.set(type.compilerType, byFormat);
  const kept =
    byFormat.get(format) ?? printedType(type, reader, enclosing, format);
  byFormat.set(format, kept);
  kept.manifests.forEach(recordFileDependency);
  return kept.text;
}

interface Printed {
  readonly text: string;
  /** The package.json files that the names of modules in the text come from. */
  readonly manifests: ReadonlySet<string>;
}

/** The key the table below uses when there is no enclosing node. */
const NOWHERE = {};

const printedAt = new WeakMap<
  object,
  WeakMap<ts.Type, Map<ts.TypeFormatFlags, Printed>>
>();

function printedType(
  type: Type,
  reader: Node,
  enclosing: Node | undefined,
  format: ts.TypeFormatFlags,
): Printed {
  const checker = reader.getProject().getTypeChecker().compilerObject;
  const enclosingNode = enclosing?.compilerNode;
  const typeNode = checker.typeToTypeNode(
    type.compilerType,
    enclosingNode,
    (format & ts.TypeFormatFlags.NodeBuilderFlagsMask) |
      ts.NodeBuilderFlags.IgnoreErrors,
  );
  const manifests = new Set<string>();
  if (typeNode === undefined) {
    const text = checker.typeToString(type.compilerType, enclosingNode, format);
    return { text, manifests };
  }

  const file = enclosing?.getSourceFile().compilerNode ?? NO_FILE;
  const stable = changesBetweenRuns(typeNode)
    ? rewritten(typeNode, file, manifests)
    : typeNode;
  return { text: printed(stable, file), manifests };
}

/**
 * The checker writes an empty string where a multi-line construct would
 * break the line, so the line feeds come back out.
 */
function printed(node: ts.Node, file: ts.SourceFile): string {
  return PRINTER.printNode(ts.EmitHint.Unspecified, node, file).replace(
    /\n/g,
    "",
  );
}

/**
 * A union or an object type, whose members the checker orders by when it
 * made them, or an import type, which can have an absolute path in it.
 */
function changesBetweenRuns(node: ts.Node): boolean {
  if (
    ts.isUnionTypeNode(node) ||
    ts.isTypeLiteralNode(node) ||
    ts.isImportTypeNode(node)
  ) {
    return true;
  }
  return (
    ts.forEachChild(node, (child) => changesBetweenRuns(child) || undefined) ===
    true
  );
}

function rewritten(
  root: ts.TypeNode,
  file: ts.SourceFile,
  manifests: Set<string>,
): ts.TypeNode {
  const result = ts.transform(root, [
    (context) => {
      const visit = (node: ts.Node): ts.Node => {
        const visited = ts.visitEachChild(node, visit, context);
        if (ts.isUnionTypeNode(visited)) {
          return context.factory.updateUnionTypeNode(
            visited,
            context.factory.createNodeArray(inStableOrder(visited.types, file)),
          );
        }
        if (ts.isTypeLiteralNode(visited)) {
          return context.factory.updateTypeLiteralNode(
            visited,
            context.factory.createNodeArray(inNameOrder(visited.members, file)),
          );
        }
        if (ts.isImportTypeNode(visited)) {
          return withoutModulePath(visited, context.factory, manifests);
        }
        return visited;
      };
      return (node) => visit(node) as ts.TypeNode;
    },
  ]);
  const [stable] = result.transformed;
  result.dispose();
  return stable;
}

/**
 * An `Order` with its module's path in front as `Order`, which is how it
 * reads in a file that imports it. A type that is the module itself has no
 * other name, so there the module is spelled the same in every checkout.
 */
function withoutModulePath(
  node: ts.ImportTypeNode,
  factory: ts.NodeFactory,
  manifests: Set<string>,
): ts.TypeNode {
  const { qualifier, typeArguments, argument } = node;
  if (qualifier !== undefined) {
    return node.isTypeOf
      ? factory.createTypeQueryNode(qualifier, typeArguments)
      : factory.createTypeReferenceNode(qualifier, typeArguments);
  }

  if (
    !ts.isLiteralTypeNode(argument) ||
    !ts.isStringLiteral(argument.literal)
  ) {
    return node;
  }
  const { name, manifest } = moduleNameOf(argument.literal.text);
  if (manifest !== null) {
    manifests.add(manifest);
  }
  return factory.updateImportTypeNode(
    node,
    factory.createLiteralTypeNode(factory.createStringLiteral(name)),
    node.attributes,
    qualifier,
    typeArguments,
    node.isTypeOf,
  );
}

/**
 * An object type's members sorted by name. Index, call and construct
 * signatures have none and come first, and overloads of one method keep
 * the order they were written in.
 */
function inNameOrder(
  members: ts.NodeArray<ts.TypeElement>,
  file: ts.SourceFile,
): ts.TypeElement[] {
  return members
    .map((member) => ({
      member,
      name: member.name === undefined ? "" : printed(member.name, file),
    }))
    .sort((a, b) => compareText(a.name, b.name))
    .map(({ member }) => member);
}

function inStableOrder(
  members: ts.NodeArray<ts.TypeNode>,
  file: ts.SourceFile,
): ts.TypeNode[] {
  return members
    .map((member) => ({ member, text: printed(member, file) }))
    .sort((a, b) => compareMembers(a.text, b.text))
    .map(({ member }) => member);
}

/**
 * The order union members are written in. `null` and `undefined` go last,
 * so `User | null` and `string | undefined` read the way people write them.
 */
export function compareMembers(a: string, b: string): number {
  return nullishRank(a) - nullishRank(b) || compareText(a, b);
}

function nullishRank(text: string): number {
  if (text === "null") {
    return 1;
  }

  if (text === "undefined") {
    return 2;
  }

  return 0;
}

/** Code-unit order, which unlike `localeCompare` is the same on every machine. */
export function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }

  if (a > b) {
    return 1;
  }

  return 0;
}

/**
 * A property's name as the source writes it. The checker's own name for a
 * property keyed by a symbol, such as `__@toStringTag@61189`, ends in the
 * symbol's number, so that one is printed the way it is declared instead,
 * as `[Symbol.toStringTag]`.
 */
export function stablePropertyName(symbol: TsSymbol, reader: Node): string {
  const name = symbol.getName();
  if (!name.startsWith("__@")) {
    return name;
  }
  const checker = reader.getProject().getTypeChecker().compilerObject;
  return checker.symbolToString(symbol.compilerSymbol);
}
