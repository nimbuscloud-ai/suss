/**
 * What `require` brings into a file, and what `module.exports` hands out.
 *
 * In a JavaScript file the type checker follows both. In a TypeScript file
 * it gives `require("./fast")` the type `any` and knows nothing of
 * `module.exports`, so these are read off the syntax and stated as facts.
 */

import { Node, SyntaxKind, ts } from "ts-morph";

import { checkerReads } from "../bootstrap/sourceFileLookup.js";
import { createPerFileCache } from "../perFileCache.js";
import { propertyNameOf } from "../walk/propertyName.js";
import {
  forEachDescendantWhere,
  statementsOfKind,
} from "../walk/rawDescent.js";
import { peelParens, peelValue } from "../walk/unwrap.js";
import { isNotYetPlaceholder } from "./assignments.js";

import type {
  BinaryExpression,
  CallExpression,
  ElementAccessExpression,
  Expression,
  PropertyAccessExpression,
  SourceFile,
} from "ts-morph";

/** The export name of what `module.exports = value` or `export = value` makes the whole module. */
export const WHOLE_EXPORT_NAME = "export=";

/** An expression that loads a module as the program runs. */
export interface RuntimeLoad {
  readonly specifier: string;
  /**
   * What the expression gives: whatever `module.exports` is, or an object
   * with the module's exports on it, `default` among them.
   */
  readonly gives: "exports" | "namespace";
}

/** What `require("p")`, `import("p")` or `__importDefault(require("p"))` loads, or null for anything else, a computed specifier included. */
export function runtimeLoadOf(expression: Node): RuntimeLoad | null {
  const call = Node.isExpression(expression)
    ? peelValue(expression)
    : expression;
  if (!Node.isCallExpression(call)) {
    return null;
  }
  const [argument] = call.getArguments();
  const callee = call.getExpression();
  if (Node.isStringLiteral(argument)) {
    const specifier = argument.getLiteralText();
    if (callee.getKind() === SyntaxKind.ImportKeyword) {
      return { specifier, gives: "namespace" };
    }
    return isModuleRequire(callee) ? { specifier, gives: "exports" } : null;
  }
  const wrapped =
    argument !== undefined && isInteropHelper(callee)
      ? runtimeLoadOf(argument)
      : null;
  return wrapped === null ? null : { ...wrapped, gives: "namespace" };
}

/**
 * The functions TypeScript, tslib, Babel, swc and esbuild put around a
 * `require`, so that compiled code can read `default` off what it gives.
 */
const INTEROP_HELPER =
  /^(?:\w+\.)?(?:__importDefault|__importStar|__toESM|_interopRequireDefault|_interopRequireWildcard|_interop_require_default|_interop_require_wildcard)(?:\._)?$/;

/** Whether a call goes to one of those helpers. */
export function isInteropHelper(callee: Node): boolean {
  return INTEROP_HELPER.test(calledThroughComma(callee).getText());
}

/** The `lib.make` of `(0, lib.make)()`, which compilers write so that the call gets no `this`. */
export function calledThroughComma(callee: Node): Node {
  const inner = peelParens(callee);
  return Node.isBinaryExpression(inner) &&
    inner.getOperatorToken().getKind() === SyntaxKind.CommaToken &&
    Node.isNumericLiteral(inner.getLeft())
    ? inner.getRight()
    : callee;
}

/** The names a file gives what `createRequire(import.meta.url)` returns. */
const requireNamesByFile = createPerFileCache<ReadonlySet<string>>();

function requireNamesIn(sourceFile: SourceFile): ReadonlySet<string> {
  const known = requireNamesByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const names = new Set(["require"]);
  if (sourceFile.getFullText().includes("createRequire")) {
    forEachDescendantWhere(sourceFile, ts.isVariableDeclaration, (node) => {
      if (Node.isVariableDeclaration(node) && isMadeByCreateRequire(node)) {
        names.add(node.getName());
      }
      return false;
    });
  }
  requireNamesByFile.set(sourceFile, names);
  return names;
}

function isMadeByCreateRequire(declaration: Node): boolean {
  const made = Node.isVariableDeclaration(declaration)
    ? declaration.getInitializer()
    : undefined;
  return (
    Node.isCallExpression(made) &&
    /^(?:\w+\.)?createRequire$/.test(made.getExpression().getText())
  );
}

/** Whether a callee is Node's `require`, or one `createRequire` made, and not a function the project calls `require`. */
function isModuleRequire(callee: Node): boolean {
  if (
    !Node.isIdentifier(callee) ||
    !requireNamesIn(callee.getSourceFile()).has(callee.getText())
  ) {
    return false;
  }
  return declarationsAt(callee).every(
    (declaration) =>
      declaration.getSourceFile().isDeclarationFile() ||
      isMadeByCreateRequire(declaration),
  );
}

/**
 * What the checker says a name in a CommonJS file refers to. A tsconfig
 * that leaves JavaScript out gives nothing here, since the checker throws
 * on a file its program doesn't have.
 */
export function declarationsAt(name: Node): readonly Node[] {
  return checkerReads(name.getProject(), name.getSourceFile().getFilePath())
    ? (name.getSymbol()?.getDeclarations() ?? [])
    : [];
}

const exportsByFile = createPerFileCache<ReadonlyMap<string, Node>>();

/**
 * The value each CommonJS export is given. `module.exports = main` drops
 * what was exported before it, and a placeholder isn't counted. A name is
 * left out unless one write remains and it is a top-level statement, since
 * any other write may not be the one that counts.
 */
export function commonJsExportsOf(
  sourceFile: SourceFile,
): ReadonlyMap<string, Node> {
  const known = exportsByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const found = readCommonJsExports(sourceFile);
  exportsByFile.set(sourceFile, found);
  return found;
}

function readCommonJsExports(
  sourceFile: SourceFile,
): ReadonlyMap<string, Node> {
  // `export = load` takes the place of every other export a file has.
  const whole = statementsOfKind(sourceFile, SyntaxKind.ExportAssignment).find(
    (one) => one.isExportEquals(),
  );
  if (whole !== undefined) {
    return new Map([[WHOLE_EXPORT_NAME, whole.getExpression()]]);
  }

  if (!/\bexports\b/.test(sourceFile.getFullText())) {
    return new Map();
  }
  const writes = exportWritesIn(sourceFile);
  const replacements = writes.filter((one) => one.name === null);
  const byName = new Map<string, ExportWrite[]>();
  for (const write of writes) {
    if (write.name !== null && isKept(write, replacements)) {
      byName.set(write.name, [...(byName.get(write.name) ?? []), write]);
    }
  }
  const wholes = replacements.filter((one) => one.through === "module.exports");
  const [only, ...rest] = wholes;
  const members =
    only === undefined || rest.length > 0 ? null : membersOf(only);
  // A member written again after the object is left to its own writes, so
  // the object's other members are stated one by one.
  if (members?.some((one) => byName.has(one.name ?? ""))) {
    const others = members.filter((one) => !byName.has(one.name ?? ""));
    for (const one of others) {
      byName.set(one.name ?? "", [one]);
    }
  } else {
    byName.set(WHOLE_EXPORT_NAME, wholes);
  }
  return new Map(
    [...byName].flatMap(([name, [write, ...others]]) =>
      write !== undefined && others.length === 0 && write.runsInOrder
        ? [[name, write.value] as const]
        : [],
    ),
  );
}

/**
 * Whether these declarations of one name are writes to a CommonJS export,
 * and none is the value the file ends up exporting. The type checker in a
 * JavaScript file follows `exports.load = load` whatever is written after.
 */
export function isLostExport(declarations: readonly Node[]): boolean {
  const writes = declarations.flatMap((one) => {
    const assignment = one.getParent();
    const name = exportTargetOf(one)?.name ?? null;
    return name !== null &&
      Node.isBinaryExpression(assignment) &&
      assignment.getLeft() === one
      ? [{ name, assignment }]
      : [];
  });
  return (
    writes.length > 0 &&
    !writes.some(
      ({ name, assignment }) =>
        commonJsExportsOf(assignment.getSourceFile()).get(name) ===
        lastValueOf(assignment),
    )
  );
}

/** One assignment to an export, or to the object the exports are on. */
interface ExportWrite {
  readonly through: "exports" | "module.exports";
  /** The export written, or null when the assignment replaces the object. */
  readonly name: string | null;
  readonly value: Node;
  readonly at: number;
  /** Whether it is a top-level statement, so its place in the file says when it runs. */
  readonly runsInOrder: boolean;
  /** Whether `exports` and `module.exports` are one object once it has run, as after `exports = module.exports = main`. */
  readonly joinsBoth: boolean;
}

const mergesByFile = createPerFileCache<readonly Node[]>();

/**
 * The objects a file copies onto its exports, as
 * `Object.assign(module.exports, handlers)` does at the top of a file. No
 * fact states them, so a call through a `require` doesn't follow one.
 */
export function commonJsMergesOf(sourceFile: SourceFile): readonly Node[] {
  const known = mergesByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const found = /\bexports\b/.test(sourceFile.getFullText())
    ? statementsOfKind(sourceFile, SyntaxKind.ExpressionStatement).flatMap(
        (statement) => {
          const call = statement.getExpression();
          const [target, ...copied] = isObjectAssign(call)
            ? call.getArguments()
            : [];
          return target !== undefined && exportsObjectOf(target) !== null
            ? copied
            : [];
        },
      )
    : [];
  mergesByFile.set(sourceFile, found);
  return found;
}

/** Whether a node is a call to the language's own `Object.assign`. */
export function isObjectAssign(node: Node): node is CallExpression {
  if (!Node.isCallExpression(node)) {
    return false;
  }
  const callee = node.getExpression();
  return (
    Node.isPropertyAccessExpression(callee) &&
    callee.getName() === "assign" &&
    isFree(callee.getExpression(), "Object")
  );
}

/**
 * Every value a file gives `module.exports`, with a null name, or one of
 * its members, in source order, and then each object it copies onto it. A
 * later write may replace an earlier one, and may also read it, as
 * `module.exports = wrap(module.exports)` does.
 */
export function givenToExports(
  sourceFile: SourceFile,
): readonly Pick<ExportWrite, "name" | "value">[] {
  const whole = statementsOfKind(sourceFile, SyntaxKind.ExportAssignment).find(
    (one) => one.isExportEquals(),
  );
  return whole === undefined
    ? [
        ...exportWritesIn(sourceFile),
        ...commonJsMergesOf(sourceFile).map((value) => ({ name: null, value })),
      ]
    : [{ name: null, value: whole.getExpression() }];
}

/** Whether a value ends at `exports`, or at `module` with `exports` read off it. */
export function readsExports(node: Node, path: readonly string[]): boolean {
  const read = path.length === 0 ? node : node.getParent();
  return (
    path.length < 2 && read !== undefined && exportsObjectOf(read) !== null
  );
}

const writesByFile = createPerFileCache<readonly ExportWrite[]>();

function exportWritesIn(sourceFile: SourceFile): readonly ExportWrite[] {
  const known = writesByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const writes = readExportWrites(sourceFile);
  writesByFile.set(sourceFile, writes);
  return writes;
}

function readExportWrites(sourceFile: SourceFile): readonly ExportWrite[] {
  const writes: ExportWrite[] = [];
  forEachDescendantWhere(sourceFile, isAssignment, (node) => {
    const assignment = node as BinaryExpression;
    const target = exportTargetOf(assignment.getLeft());
    const value = lastValueOf(assignment);
    // Compiled output starts with `exports.load = void 0`.
    if (target !== null && !isNotYetPlaceholder(value)) {
      writes.push({
        ...target,
        value,
        at: assignment.getStart(),
        runsInOrder: isOwnStatement(assignment),
        joinsBoth: joinsBoth(assignment),
      });
    }
    return false;
  });
  return writes;
}

/**
 * Whether a member written here is still exported after each assignment
 * that replaces the object it was written on. A write inside a function or
 * a condition is kept, since its place doesn't say when it runs, and that
 * leaves its name with no one value.
 */
function isKept(
  write: ExportWrite,
  replacements: readonly ExportWrite[],
): boolean {
  return replacements.every((replaced) => {
    const comesAfter = write.at > replaced.at || !write.runsInOrder;
    if (replaced.joinsBoth) {
      return comesAfter;
    }
    if (replaced.through === "exports") {
      return write.through === "module.exports" || write.at < replaced.at;
    }
    return write.through === "module.exports" && comesAfter;
  });
}

/** Each member of an exported object literal as a write of its own, or null for any other value. */
function membersOf(whole: ExportWrite): readonly ExportWrite[] | null {
  const object = Node.isExpression(whole.value)
    ? peelValue(whole.value)
    : whole.value;
  if (!Node.isObjectLiteralExpression(object)) {
    return null;
  }
  const properties = object.getProperties();
  // A spread or a computed key may replace a member written before it.
  const lastUnnamed = properties.map(propertyNameOf).lastIndexOf(null);
  return properties.flatMap((property, i) => {
    const name = propertyNameOf(property);
    const value = memberValueOf(property);
    const runsInOrder = whole.runsInOrder && i > lastUnnamed;
    return name === null || value === undefined
      ? []
      : [{ ...whole, name, value, runsInOrder }];
  });
}

function memberValueOf(property: Node): Node | undefined {
  if (Node.isPropertyAssignment(property)) {
    return property.getInitializer();
  }
  return Node.isShorthandPropertyAssignment(property)
    ? property.getNameNode()
    : property;
}

function isAssignment(raw: ts.Node): boolean {
  return (
    ts.isBinaryExpression(raw) &&
    raw.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

function exportTargetOf(
  target: Node,
): Pick<ExportWrite, "through" | "name"> | null {
  const whole = exportsObjectOf(target);
  if (whole !== null) {
    return { through: whole, name: null };
  }
  if (
    !Node.isPropertyAccessExpression(target) &&
    !Node.isElementAccessExpression(target)
  ) {
    return null;
  }
  const object = exportsObjectOf(target.getExpression());
  const name = memberReadBy(target);
  return object === null || name === null ? null : { through: object, name };
}

/** The name in `exports.load` or `exports["load"]`, or null for a computed one. */
function memberReadBy(
  target: PropertyAccessExpression | ElementAccessExpression,
): string | null {
  if (Node.isPropertyAccessExpression(target)) {
    return target.getName();
  }
  const key = target.getArgumentExpression();
  return Node.isStringLiteral(key) || Node.isNoSubstitutionTemplateLiteral(key)
    ? key.getLiteralText()
    : null;
}

/** Whether a node is `exports` or `module.exports`, the object a CommonJS file hands out. */
export function isOwnExportsObject(node: Node): boolean {
  return exportsObjectOf(node) !== null;
}

/**
 * What a file reads back with `exports.list` when no other file can get it,
 * since the file ends with `module.exports = router`. Null when another file
 * can, or when the file doesn't say which value it is.
 */
export function droppedExportReadBy(read: Node): Node | null {
  const target = exportTargetOf(read);
  if (target === null || target.name === null) {
    return null;
  }
  const { through, name } = target;
  const sourceFile = read.getSourceFile();
  const [only, ...others] = exportWritesIn(sourceFile).filter(
    (one) => one.name === name && one.through === through,
  );
  return only === undefined ||
    others.length > 0 ||
    !only.runsInOrder ||
    commonJsExportsOf(sourceFile).has(name)
    ? null
    : only.value;
}

function exportsObjectOf(node: Node): ExportWrite["through"] | null {
  if (isFree(node, "exports")) {
    return "exports";
  }
  return isModuleExports(node) ? "module.exports" : null;
}

/** Whether the chain an assignment is part of gives `exports` and `module.exports` one value. */
function joinsBoth(assignment: BinaryExpression): boolean {
  const parent = assignment.getParent();
  if (Node.isBinaryExpression(parent) && isAssignment(parent.compilerNode)) {
    return joinsBoth(parent);
  }
  const parts: Node[] = [];
  let at: Node = assignment;
  while (Node.isBinaryExpression(at) && isAssignment(at.compilerNode)) {
    parts.push(at.getLeft());
    at = at.getRight();
  }
  const objects = [...parts, at].map(exportsObjectOf);
  return objects.includes("exports") && objects.includes("module.exports");
}

function isModuleExports(node: Node): boolean {
  return (
    Node.isPropertyAccessExpression(node) &&
    node.getName() === "exports" &&
    isFree(node.getExpression(), "module")
  );
}

/** Whether a node is this name, with nothing in the file declaring a variable or a parameter under it. */
function isFree(node: Node, name: string): boolean {
  return (
    Node.isIdentifier(node) &&
    node.getText() === name &&
    !declarationsAt(node).some(
      (one) =>
        Node.isParameterDeclaration(one) ||
        Node.isBindingElement(one) ||
        (Node.isVariableDeclaration(one) &&
          !one.getSourceFile().isDeclarationFile()),
    )
  );
}

/** Whether an assignment is a statement at the top of its file, or the right side of one, as in `exports = module.exports = load`. */
function isOwnStatement(write: BinaryExpression): boolean {
  const parent = write.getParent();
  if (
    Node.isBinaryExpression(parent) &&
    parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  ) {
    return isOwnStatement(parent);
  }
  return (
    Node.isExpressionStatement(parent) && Node.isSourceFile(parent.getParent())
  );
}

function lastValueOf(write: BinaryExpression): Expression {
  const value = write.getRight();
  return Node.isBinaryExpression(value) &&
    value.getOperatorToken().getKind() === SyntaxKind.EqualsToken
    ? lastValueOf(value)
    : value;
}
