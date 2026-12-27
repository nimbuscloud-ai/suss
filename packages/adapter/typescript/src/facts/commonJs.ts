/**
 * What `require` brings into a file, and what `module.exports` hands out.
 *
 * In a JavaScript file the type checker follows both. In a TypeScript file
 * it gives `require("./fast")` the type `any` and knows nothing of
 * `module.exports`, so these are read off the syntax and stated as facts.
 */

import { Node, SyntaxKind, ts } from "ts-morph";

import { DEFAULT_IMPORT_NAME, WHOLE_EXPORT_NAME } from "@suss/resolution";

import { checkerReads } from "../bootstrap/sourceFileLookup.js";
import { symbolOf } from "../checkerMemo.js";
import { createPerFileCache } from "../perFileCache.js";
import { propertyNameOf } from "../walk/propertyName.js";
import {
  forEachDescendantWhere,
  statementsOfKind,
} from "../walk/rawDescent.js";
import { peelParens, peelValue } from "../walk/unwrap.js";
import {
  bodyOwning,
  isNotYetPlaceholder,
  valuesOfEachWrite,
} from "./assignments.js";

import type {
  BinaryExpression,
  CallExpression,
  ElementAccessExpression,
  Expression,
  PropertyAccessExpression,
  SourceFile,
} from "ts-morph";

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
export function isModuleRequire(callee: Node): boolean {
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
    ? (symbolOf(name)?.getDeclarations() ?? [])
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
  const { replacements, members } = exportWritesIn(sourceFile);
  const exported = exportedObjectsOf(sourceFile);
  const byName = new Map<string, WrittenValue[]>();
  for (const write of members) {
    if (mayBeSame(write.objects, exported)) {
      const runsInOrder =
        write.runsInOrder && write.objects.size === 1 && exported.size === 1;
      byName.set(write.name, [
        ...(byName.get(write.name) ?? []),
        { value: write.value, runsInOrder },
      ]);
    }
  }
  // `module.exports = exports` leaves the object the file started with.
  const wholes = replacements.filter(
    ({ through, objects }) =>
      through === "module.exports" && !isOnly(objects, STARTING_OBJECT),
  );
  const [only, ...rest] = wholes;
  const first =
    only === undefined || rest.length > 0 ? NO_MEMBERS : membersIn(only);
  // A member written again after the object is left to its own writes, so
  // the object's other members are stated one by one.
  if ([...first.keys()].some((name) => byName.has(name))) {
    for (const [name, one] of first) {
      byName.set(name, byName.get(name) ?? [one]);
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
 * What `import lib from` gives for a CommonJS file, which is what `require`
 * gives. Null for an ES module, and for a file that sets `exports.default`,
 * since compiled output does that and is read back through a helper that
 * gives the member. For a file that only sets members it is an `exports`
 * one of them is written on.
 */
export function commonJsDefaultOf(sourceFile: SourceFile): Node | null {
  const exports = commonJsExportsOf(sourceFile);
  if (exports.size === 0 || exports.has(DEFAULT_IMPORT_NAME)) {
    return null;
  }
  const whole = exports.get(WHOLE_EXPORT_NAME);
  if (whole !== undefined) {
    return whole;
  }
  const holders = exportWritesIn(sourceFile).members.map(({ target }) =>
    isMemberAccess(target) ? target.getExpression() : target,
  );
  return holders.find(isExportedObject) ?? null;
}

/** The names a CommonJS file's exports have from an object it exports or copies onto them. */
export interface NamesOnExports {
  readonly members: ReadonlyMap<string, Node>;
  readonly passedOn: readonly PassedOn[];
}

/** A `require` whose names a file exports as its own. */
export interface PassedOn {
  readonly loads: Node;
  /** The names written after it, which replace the ones it gives. */
  readonly replaced: ReadonlySet<string>;
}

/**
 * The names an import can take from a file that exports an object, as
 * `import { load } from` does with `module.exports = { load }`. A name the
 * file writes on its exports, `exports.load = load`, isn't among them,
 * since `commonJsExportsOf` has it.
 */
export function namesOnExportsOf(sourceFile: SourceFile): NamesOnExports {
  const written = commonJsExportsOf(sourceFile);
  const found: NamesFound = { members: new Map(), passedOn: [] };
  const whole = written.get(WHOLE_EXPORT_NAME);
  if (whole !== undefined) {
    takeNames(whole, found, new Set());
  }
  for (const copied of commonJsMergesOf(sourceFile)) {
    takeNames(copied, found, new Set());
  }

  for (const name of written.keys()) {
    found.members.delete(name);
    found.passedOn.forEach(({ replaced }) => replaced.add(name));
  }
  return found;
}

interface NamesFound {
  readonly members: Map<string, Node>;
  readonly passedOn: { loads: Node; replaced: Set<string> }[];
}

/** Adds the names an object has, in order, so a name written twice ends with the last. An object suss can't read adds none. */
function takeNames(
  value: Node,
  found: NamesFound,
  within: ReadonlySet<Node>,
): void {
  const [object, ...others] = objectsBehind(value);
  if (
    object === undefined ||
    object === STARTING_OBJECT ||
    others.length > 0 ||
    within.has(object)
  ) {
    return;
  }

  const inside = new Set(within).add(object);
  if (isObjectAssign(object)) {
    object.getArguments().forEach((one) => takeNames(one, found, inside));
    return;
  }
  if (runtimeLoadOf(object)?.gives === "exports") {
    found.passedOn.push({ loads: object, replaced: new Set() });
    return;
  }

  const properties = Node.isObjectLiteralExpression(object)
    ? object.getProperties()
    : [];
  for (const property of properties) {
    if (Node.isSpreadAssignment(property)) {
      takeNames(property.getExpression(), found, inside);
      continue;
    }
    const name = propertyNameOf(property);
    const member = memberValueOf(property);
    if (name !== null && member !== undefined) {
      found.members.set(name, member);
      found.passedOn.forEach(({ replaced }) => replaced.add(name));
    }
  }
}

/**
 * Whether these declarations of one name are writes to a CommonJS export,
 * and none is the value the file ends up exporting. The type checker in a
 * JavaScript file follows `exports.load = load` whatever is written after.
 */
export function isLostExport(declarations: readonly Node[]): boolean {
  const writes = declarations.flatMap((one) =>
    mayWriteAnExport(one)
      ? exportWritesIn(one.getSourceFile()).members.filter(
          ({ target }) => target === one,
        )
      : [],
  );
  return (
    writes.length > 0 &&
    !writes.some(
      ({ target, name, value }) =>
        commonJsExportsOf(target.getSourceFile()).get(name) === value,
    )
  );
}

/** Whether a declaration is a member that `x.load = value` writes. */
function mayWriteAnExport(declaration: Node): boolean {
  return (
    isMemberAccess(declaration) &&
    declaration.getParentIfKind(SyntaxKind.BinaryExpression)?.getLeft() ===
      declaration
  );
}

/**
 * An object a file may export: the one Node starts it with, which `exports`
 * and `module.exports` both refer to at first, or the node that makes one.
 * `const h = module.exports = {}` gives three names to the `{}`.
 */
type ExportableObject = Node | typeof STARTING_OBJECT;

const STARTING_OBJECT = "the object a file starts with";

interface WrittenValue {
  readonly value: Node;
  /** Whether it is a top-level statement, so its place in the file says when it runs. */
  readonly runsInOrder: boolean;
}

const NO_MEMBERS: ReadonlyMap<string, WrittenValue> = new Map();

/** An assignment to `exports` or `module.exports` itself. */
interface Replacement extends WrittenValue {
  readonly through: ExportsName;
  /** What the value may be. Several, when it's a name with several values. */
  readonly objects: ReadonlySet<ExportableObject>;
}

type ExportsName = "exports" | "module.exports";

/** An assignment to a member of an object the file may export. */
interface MemberWrite extends WrittenValue {
  readonly target: Node;
  readonly name: string;
  readonly objects: ReadonlySet<ExportableObject>;
}

interface ExportWrites {
  readonly replacements: readonly Replacement[];
  readonly members: readonly MemberWrite[];
}

const mergesByFile = createPerFileCache<readonly Node[]>();

/**
 * The objects a file copies onto its exports, as
 * `Object.assign(module.exports, handlers)` does at the top of a file.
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
          return target !== undefined && isExportedObject(target) ? copied : [];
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
): readonly GivenToExports[] {
  const whole = statementsOfKind(sourceFile, SyntaxKind.ExportAssignment).find(
    (one) => one.isExportEquals(),
  );
  if (whole !== undefined) {
    return [{ name: null, value: whole.getExpression() }];
  }

  const { replacements, members } = exportWritesIn(sourceFile);
  const written = [
    ...replacements.map(({ value }) => ({ name: null, value })),
    ...members.map(({ name, value }) => ({ name, value })),
  ].sort((one, other) => one.value.getStart() - other.value.getStart());
  return [
    ...written,
    ...commonJsMergesOf(sourceFile).map((value) => ({ name: null, value })),
  ];
}

export interface GivenToExports {
  /** The member it's written to, or null for the exports themselves. */
  readonly name: string | null;
  readonly value: Node;
}

/** Whether a value ends at `exports`, or at `module` with `exports` read off it. */
export function readsExports(node: Node, path: readonly string[]): boolean {
  const read = path.length === 0 ? node : node.getParent();
  return path.length < 2 && read !== undefined && isOwnExportsObject(read);
}

const writesByFile = createPerFileCache<ExportWrites>();

function exportWritesIn(sourceFile: SourceFile): ExportWrites {
  const known = writesByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const writes = readExportWrites(sourceFile);
  writesByFile.set(sourceFile, writes);
  return writes;
}

function readExportWrites(sourceFile: SourceFile): ExportWrites {
  const { replacements, others } = assignmentsIn(sourceFile);
  const members = others.flatMap((written): MemberWrite[] => {
    const { target } = written;
    const name = isMemberAccess(target) ? memberReadBy(target) : null;
    if (name === null || !isMemberAccess(target)) {
      return [];
    }
    const objects = objectsNamedBy(target.getExpression());
    return objects.size === 0 ? [] : [{ ...written, name, objects }];
  });
  return {
    replacements: replacements.map((one) => ({
      ...one,
      objects: objectsBehind(one.value),
    })),
    members,
  };
}

interface Assignments {
  readonly replacements: readonly Omit<Replacement, "objects">[];
  /** Every other assignment, with what it writes to. */
  readonly others: readonly (WrittenValue & { readonly target: Node })[];
}

const assignmentsByFile = createPerFileCache<Assignments>();

/** The file's assignments in order, without the `exports.load = void 0` that compiled output starts with. */
function assignmentsIn(sourceFile: SourceFile): Assignments {
  const known = assignmentsByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const replacements: Omit<Replacement, "objects">[] = [];
  const others: (WrittenValue & { target: Node })[] = [];
  forEachDescendantWhere(sourceFile, isAssignment, (node) => {
    const assignment = node as BinaryExpression;
    const target = assignment.getLeft();
    const value = lastValueOf(assignment);
    if (isNotYetPlaceholder(value)) {
      return false;
    }
    const written = { value, runsInOrder: isOwnStatement(assignment) };
    const through = exportsNameOf(target);
    if (through === null) {
      others.push({ ...written, target });
    } else {
      replacements.push({ ...written, through });
    }
    return false;
  });
  const found = { replacements, others };
  assignmentsByFile.set(sourceFile, found);
  return found;
}

const namesByFile = createPerFileCache<ReadonlySet<string>>();

/**
 * Every name that may be for an object the file exports, going by the text
 * alone: `h` in `const h = module.exports`, and in `module.exports = h`.
 * Another variable of that name counts too, so a reader that needs to know
 * which object it is asks the checker about the ones found here.
 */
export function namesForExportsIn(sourceFile: SourceFile): ReadonlySet<string> {
  const known = namesByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const chains: (readonly string[])[] = [];
  if (/\bexports\b/.test(sourceFile.getFullText())) {
    forEachDescendantWhere(sourceFile, givesTwoNamesOneValue, (node) => {
      chains.push(namesGivenOneValue(node.compilerNode));
      return false;
    });
  }
  const names = new Set(["exports", "module.exports"]);
  let before = 0;
  while (names.size > before) {
    before = names.size;
    for (const chain of chains) {
      if (chain.some((one) => names.has(one))) {
        chain.forEach((one) => names.add(one));
      }
    }
  }
  names.delete("exports");
  names.delete("module.exports");
  namesByFile.set(sourceFile, names);
  return names;
}

function givesTwoNamesOneValue(raw: ts.Node): boolean {
  return (
    (isAssignment(raw) || ts.isVariableDeclaration(raw)) &&
    namesGivenOneValue(raw).length > 1
  );
}

/** `h`, `exports` and `module.exports` in `const h = exports = module.exports`. A part that is no name is left out. */
function namesGivenOneValue(raw: ts.Node | undefined): readonly string[] {
  const at = raw === undefined ? raw : withoutWrappers(raw);
  if (at === undefined) {
    return [];
  }
  if (ts.isVariableDeclaration(at)) {
    return [at.name, at.initializer].flatMap(namesGivenOneValue);
  }
  if (ts.isBinaryExpression(at) && isAssignment(at)) {
    return [at.left, at.right].flatMap(namesGivenOneValue);
  }
  if (ts.isIdentifier(at)) {
    return [at.text];
  }
  return ts.isPropertyAccessExpression(at) &&
    ts.isIdentifier(at.expression) &&
    at.expression.text === "module" &&
    at.name.text === "exports"
    ? ["module.exports"]
    : [];
}

function withoutWrappers(raw: ts.Node): ts.Node {
  return ts.isParenthesizedExpression(raw) ||
    ts.isAsExpression(raw) ||
    ts.isNonNullExpression(raw)
    ? withoutWrappers(raw.expression)
    : raw;
}

const NO_OBJECT: ReadonlySet<ExportableObject> = new Set();

/** The objects `exports`, `module.exports` or a name for one of them may refer to where it's written, and none for any other expression. */
function objectsNamedBy(node: Node): ReadonlySet<ExportableObject> {
  const bare = Node.isExpression(node) ? peelValue(node) : node;
  const mayBeOne =
    exportsNameOf(bare) !== null ||
    (Node.isIdentifier(bare) &&
      namesForExportsIn(bare.getSourceFile()).has(bare.getText()));
  return mayBeOne ? objectsBehind(bare) : NO_OBJECT;
}

/** The objects a value may be, following a name to each value it's given. */
function objectsBehind(
  value: Node,
  followed: ReadonlySet<Node> = new Set(),
): ReadonlySet<ExportableObject> {
  const node = Node.isExpression(value) ? peelValue(value) : value;
  if (Node.isBinaryExpression(node) && isAssignment(node.compilerNode)) {
    return objectsBehind(lastValueOf(node), followed);
  }
  const through = exportsNameOf(node);
  if (through !== null) {
    return objectsReadThrough(through, node, followed);
  }
  const [declared = node] = Node.isIdentifier(node) ? declarationsAt(node) : [];
  if (!Node.isVariableDeclaration(declared) || followed.has(declared)) {
    return new Set([declared]);
  }
  const values = valuesOfEachWrite(declared).filter(
    (one) => one === null || !isNotYetPlaceholder(one),
  );
  const within = new Set(followed).add(declared);
  return values.length === 0
    ? new Set([declared])
    : new Set(
        values.flatMap((one) =>
          one === null ? [declared] : [...objectsBehind(one, within)],
        ),
      );
}

/**
 * The object `exports` or `module.exports` refers to at a node, by the last
 * assignment above it. Inside a function that says nothing of when the node
 * runs, so it may be each object the name ever refers to.
 */
function objectsReadThrough(
  through: ExportsName,
  at: Node,
  followed: ReadonlySet<Node>,
): ReadonlySet<ExportableObject> {
  const replaced = assignmentsIn(at.getSourceFile())
    .replacements.filter(
      (one) => one.through === through && !followed.has(one.value),
    )
    .map(({ value }) => value);
  const behind = (value: Node) =>
    objectsBehind(value, new Set(followed).add(value));
  if (!Node.isSourceFile(bodyOwning(at))) {
    return new Set([
      STARTING_OBJECT,
      ...replaced.flatMap((value) => [...behind(value)]),
    ]);
  }
  const last = replaced.filter((one) => one.getEnd() <= at.getStart()).at(-1);
  return last === undefined ? new Set([STARTING_OBJECT]) : behind(last);
}

const exportedByFile = createPerFileCache<ReadonlySet<ExportableObject>>();

/** What `module.exports` refers to at the end of the file, which is what `require` gives. */
function exportedObjectsOf(
  sourceFile: SourceFile,
): ReadonlySet<ExportableObject> {
  const known = exportedByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const last = exportWritesIn(sourceFile)
    .replacements.filter(({ through }) => through === "module.exports")
    .at(-1);
  const found = last?.objects ?? new Set([STARTING_OBJECT]);
  exportedByFile.set(sourceFile, found);
  return found;
}

/** Whether a node may be the object the file exports, by whichever name it uses for it. */
export function isExportedObject(node: Node): boolean {
  const objects = objectsNamedBy(node);
  return (
    objects.size > 0 &&
    mayBeSame(objects, exportedObjectsOf(node.getSourceFile()))
  );
}

function mayBeSame(
  objects: ReadonlySet<ExportableObject>,
  others: ReadonlySet<ExportableObject>,
): boolean {
  return [...objects].some((one) => others.has(one));
}

/** Whether a node is an object the file exports or something below one, as `exports.jobs` is. */
export function isWithinExports(node: Node): boolean {
  return (
    isExportedObject(node) ||
    (isMemberAccess(node) && isWithinExports(node.getExpression()))
  );
}

function isOnly(
  objects: ReadonlySet<ExportableObject>,
  object: ExportableObject,
): boolean {
  return objects.size === 1 && objects.has(object);
}

/** Each member of the object literal an assignment exports, under its name, and none for any other value. */
function membersIn(whole: Replacement): ReadonlyMap<string, WrittenValue> {
  const [object, ...others] = whole.objects;
  if (
    object === undefined ||
    object === STARTING_OBJECT ||
    others.length > 0 ||
    !Node.isObjectLiteralExpression(object)
  ) {
    return NO_MEMBERS;
  }
  const properties = object.getProperties();
  // A spread or a computed key may replace a member written before it.
  const lastUnnamed = properties.map(propertyNameOf).lastIndexOf(null);
  return new Map(
    properties.flatMap((property, i) => {
      const name = propertyNameOf(property);
      const value = memberValueOf(property);
      const runsInOrder = whole.runsInOrder && i > lastUnnamed;
      return name === null || value === undefined
        ? []
        : [[name, { value, runsInOrder }] as const];
    }),
  );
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

function isMemberAccess(
  node: Node,
): node is PropertyAccessExpression | ElementAccessExpression {
  return (
    Node.isPropertyAccessExpression(node) ||
    Node.isElementAccessExpression(node)
  );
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

/** Whether a node is written `exports` or `module.exports`, whichever object that is where it's written. */
export function isOwnExportsObject(node: Node): boolean {
  return exportsNameOf(node) !== null;
}

/**
 * What a file reads back with `h.list` or `exports.list` when the module's
 * exports don't lead there: `h` is a name for the exported object, or the
 * file ends with `module.exports = router`. Null when a `require` of the
 * file would find it, or when the file doesn't say which value it is.
 */
export function exportReadBy(read: Node): Node | null {
  const name = isMemberAccess(read) ? memberReadBy(read) : null;
  if (name === null || !isMemberAccess(read)) {
    return null;
  }
  const holder = read.getExpression();
  const [object, ...others] = objectsNamedBy(holder);
  if (object === undefined || others.length > 0) {
    return null;
  }
  const sourceFile = read.getSourceFile();
  if (isOwnExportsObject(holder) && isExportedObject(holder)) {
    return null;
  }
  const [only, ...rest] = exportWritesIn(sourceFile).members.filter(
    (one) => one.name === name && one.objects.has(object),
  );
  return only === undefined ||
    rest.length > 0 ||
    !only.runsInOrder ||
    only.objects.size > 1
    ? null
    : only.value;
}

function exportsNameOf(node: Node): ExportsName | null {
  if (isFree(node, "exports")) {
    return "exports";
  }
  return isModuleExports(node) ? "module.exports" : null;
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

/** Whether an assignment is a statement at the top of its file, or the right side of one, as in `const h = module.exports = {}`. */
function isOwnStatement(write: BinaryExpression): boolean {
  const parent = write.getParent();
  if (
    Node.isBinaryExpression(parent) &&
    parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  ) {
    return isOwnStatement(parent);
  }
  if (Node.isVariableDeclaration(parent)) {
    return Node.isSourceFile(parent.getVariableStatement()?.getParent());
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
