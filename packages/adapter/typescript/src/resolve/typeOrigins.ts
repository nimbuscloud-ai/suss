/**
 * Which project files decide what an expression, or a declaration, is.
 *
 *     store.find(id);                    // orders.ts
 *     export const store = new Store();  // shop.ts
 *
 * The checker can say that `find` doesn't exist, and not where it looked.
 * It can say that a field is a `string`, and not that the field was
 * written as an `OrderId`. A cached result depends on those files all the
 * same. So this follows the names the way the checker does, from `store`
 * to `new Store()` to the class and what it extends, and reports the file
 * of every declaration on the way. It stops at packages.
 */

import { Node, SyntaxKind } from "ts-morph";

import { symbolOf } from "../checkerMemo.js";
import { isTrackingReads, recordReads } from "../depTracking.js";
import { isFunctionRoot } from "../discovery/shared.js";
import { createProgramMemo } from "../programMemo.js";
import { Reads } from "../reads.js";
import { isOutsideProject } from "../shapes/outsideProject.js";
import { moduleFileOf } from "../walk/moduleSpecifier.js";
import { returnedValues } from "../walk/returnedValues.js";
import { peelSyntax } from "../walk/unwrap.js";
import { symbolBehind } from "./functionBehind.js";
import { valuesGiven } from "./severalWrites.js";
import { declarationsBehind } from "./unfollowedCall.js";
import {
  annotationOf,
  declarationsOfType,
  eachPart,
  isAllOutside,
  type Lead,
  type LeadKind,
  madeOf,
  parametersOf,
  readOff,
  type Step,
  type StepsByKind,
  WRITTEN_TYPE_STEPS,
} from "./writtenTypes.js";

import type {
  AsExpression,
  BindingElement,
  CallExpression,
  ClassDeclaration,
  ClassExpression,
  ElementAccessExpression,
  ExportSpecifier,
  GetAccessorDeclaration,
  ImportClause,
  ImportSpecifier,
  MethodDeclaration,
  NamespaceImport,
  NewExpression,
  ObjectLiteralExpression,
  ParameterDeclaration,
  PropertyAccessExpression,
  Signature,
  SourceFile,
  Type,
  TypeAssertion,
  TypeParameteredNode,
  ts,
  VariableDeclaration,
} from "ts-morph";
import type { FunctionRoot } from "../conditions.js";

/**
 * Every declaration behind a written name. An edit to another file can give
 * the name another declaration: a file that was passed over can declare it,
 * and for `store.get`, `store` can become something else. Those files are
 * reported to the cache.
 */
export function declarationsOf(name: Node): Node[] {
  const declarations = declarationsBehind(symbolOf(name));
  if (isTrackingReads()) {
    recordFilesPassedOver(name, declarations);
  }
  return declarations;
}

/** Reports the files `declarationsOf` would, for a name that other code looks up by itself. */
export function recordFilesThatCouldDeclare(name: Node): void {
  if (!isTrackingReads()) {
    return;
  }
  recordFilesPassedOver(name, declarationsBehind(symbolOf(name)));
}

function recordFilesPassedOver(name: Node, found: readonly Node[]): void {
  if (found.length === 0 || passesTypesOver(name, found)) {
    recordReads(readsBehind(name, "source"));
  }

  // `cache.get` is a method of `Map` until `cache` is something else.
  if (isMemberAccess(name)) {
    recordReads(readsBehind(name.getExpression(), "source"));
  }
}

/** Reports the project files that decide the type of an expression or a declaration. */
export function recordTypeOrigins(start: Node): void {
  if (!isTrackingReads()) {
    return;
  }
  recordReads(readsBehind(start, "all"));
}

/**
 * The type the checker gives a node, with the files that decide it reported
 * to the cache.
 */
export function typeOf(node: Node, wanted: Wanted): Type {
  if (isTrackingReads()) {
    recordReads(readsBehind(node, wanted));
  }
  return node.getType();
}

/**
 * Which of a node's files are wanted. `source` is enough to ask what kind of
 * thing it is, `all` is for reading what is in it, such as the strings it
 * allows, and `printed` is for writing its type out.
 */
type Wanted = "source" | "all" | "printed";

/** What is wanted of the next node, by how it matters and what is wanted of this one. */
const PASSED_ON: Record<LeadKind, Record<Wanted, Wanted | null>> = {
  same: { source: "source", all: "all", printed: "printed" },
  content: { source: null, all: "all", printed: "printed" },
  printed: { source: null, all: null, printed: "printed" },
  source: { source: "source", all: "source", printed: "source" },
  whole: { source: "printed", all: "printed", printed: "printed" },
};

/**
 * A node on the way, and what is wanted of it. The same few declarations
 * are on the way from thousands of expressions, so where each of them
 * leads is worked out once.
 */
interface Stop {
  readonly node: Node;
  readonly wanted: Wanted;
  readonly file: string;
  next: readonly Stop[] | undefined;
  /** Everything behind it, once a walk has started here. */
  reads: Reads | undefined;
}

const stopsByNode = createProgramMemo<Node, Partial<Record<Wanted, Stop>>>();

function stopAt(node: Node, wanted: Wanted): Stop {
  const project = node.getProject();
  let stops = stopsByNode.get(project, node);
  if (stops === undefined) {
    stops = {};
    stopsByNode.set(project, node, stops);
  }

  stops[wanted] ??= {
    node,
    wanted,
    file: node.getSourceFile().getFilePath(),
    next: undefined,
    reads: undefined,
  };
  return stops[wanted];
}

function readsBehind(node: Node, wanted: Wanted): Reads {
  const start = stopAt(node, wanted);
  if (start.reads !== undefined) {
    return start.reads;
  }

  const reads = new Reads();
  const files = new Set<string>();
  const stops = new Set([start]);
  // The loop also reaches what is added to the set on the way.
  for (const stop of stops) {
    if (stop.reads !== undefined) {
      reads.again(stop.reads);
      continue;
    }

    files.add(stop.file);
    stop.next ??= stopsAfter(stop);
    for (const next of stop.next) {
      stops.add(next);
    }
  }
  for (const file of files) {
    reads.file(file);
  }
  start.reads = reads;
  return reads;
}

function stopsAfter({ node, wanted }: Stop): Stop[] {
  return leadsTo(node).flatMap(([kind, next]) => {
    const passedOn = PASSED_ON[kind][wanted];
    return passedOn === null ? [] : [stopAt(next, passedOn)];
  });
}

type LeadToNode = readonly [LeadKind, Node];

const leadsByNode = createProgramMemo<Node, readonly LeadToNode[]>();

function leadsTo(node: Node): readonly LeadToNode[] {
  const project = node.getProject();
  const known = leadsByNode.get(project, node);
  if (known !== undefined) {
    return known;
  }

  const step = STEPS[node.getKind()] as ((node: Node) => Step) | undefined;
  const leads = (step?.(node) ?? [])
    .flatMap(asLead)
    .filter(([, next]) => leadsOn(node, next));
  leadsByNode.set(project, node, leads);
  return leads;
}

/** Whether following it can find another file. A keyword in the same file can't. */
function leadsOn(node: Node, next: Node): boolean {
  const file = next.getSourceFile();
  return (
    (next.getKind() in STEPS || file !== node.getSourceFile()) &&
    !isOutsideProject(file)
  );
}

function asLead(one: Step[number]): LeadToNode[] {
  const [kind, next] = Array.isArray(one) ? (one as Lead) : ["same", one];
  return next === undefined ? [] : [[kind, next] as LeadToNode];
}

const inside = (node: { getExpression(): Node }): Step => [
  node.getExpression(),
];

const STEPS: StepsByKind = {
  ...WRITTEN_TYPE_STEPS,

  [SyntaxKind.Identifier]: (node) => declarationsBehind(symbolBehind(node)),
  [SyntaxKind.PropertyAccessExpression]: memberLeadsTo,
  [SyntaxKind.ElementAccessExpression]: memberLeadsTo,
  [SyntaxKind.CallExpression]: callLeadsTo,
  [SyntaxKind.NewExpression]: callLeadsTo,
  [SyntaxKind.TaggedTemplateExpression]: eachPart,
  [SyntaxKind.ParenthesizedExpression]: inside,
  [SyntaxKind.NonNullExpression]: inside,
  [SyntaxKind.SatisfiesExpression]: inside,
  [SyntaxKind.AwaitExpression]: inside,
  [SyntaxKind.AsExpression]: castLeadsTo,
  [SyntaxKind.TypeAssertionExpression]: castLeadsTo,
  [SyntaxKind.ConditionalExpression]: (node) => [
    node.getWhenTrue(),
    node.getWhenFalse(),
  ],
  [SyntaxKind.BinaryExpression]: (node) => [node.getLeft(), node.getRight()],
  [SyntaxKind.ObjectLiteralExpression]: fieldsOf,
  [SyntaxKind.ArrayLiteralExpression]: (node) => madeOf(node.getElements()),
  [SyntaxKind.SpreadElement]: inside,

  [SyntaxKind.FunctionDeclaration]: resultOf,
  [SyntaxKind.FunctionExpression]: resultOf,
  [SyntaxKind.ArrowFunction]: resultOf,
  [SyntaxKind.MethodDeclaration]: resultOf,
  [SyntaxKind.GetAccessor]: resultOf,
  [SyntaxKind.ClassDeclaration]: classLeadsTo,
  [SyntaxKind.ClassExpression]: classLeadsTo,

  [SyntaxKind.VariableDeclaration]: (node) =>
    annotationOf(node) ?? [...valuesOf(node)],
  [SyntaxKind.Parameter]: (node) =>
    annotationOf(node) ?? [node.getInitializer(), ...handedTo(node)],
  [SyntaxKind.PropertyDeclaration]: (node) =>
    annotationOf(node) ?? [node.getInitializer()],
  [SyntaxKind.PropertyAssignment]: (node) => [node.getInitializer()],
  [SyntaxKind.ShorthandPropertyAssignment]: (node) => [node.getNameNode()],
  [SyntaxKind.BindingElement]: bindingLeadsTo,
  [SyntaxKind.ExportAssignment]: inside,

  [SyntaxKind.SourceFile]: starExportsOf,
  [SyntaxKind.ImportSpecifier]: importLeadsTo,
  [SyntaxKind.ImportClause]: importLeadsTo,
  [SyntaxKind.NamespaceImport]: importLeadsTo,
  [SyntaxKind.ExportSpecifier]: exportLeadsTo,
};

/** `as const` keeps the type of what it is written on, and any other cast replaces it. */
function castLeadsTo(cast: AsExpression | TypeAssertion): Step {
  const written = cast.getTypeNode();
  return [written?.getText() === "const" ? cast.getExpression() : written];
}

/** `z.object({ status: Status })` comes from what it is given as well as from `z.object`. */
function callLeadsTo(call: CallExpression | NewExpression): Step {
  const callee = call.getExpression();
  const written = call.getTypeArguments();
  const given = call.getArguments();
  if (written.length === 0 && given.length === 0) {
    return [callee];
  }

  const type = callee.getType();
  if (type.isAny()) {
    // As it is when a package isn't installed. The result is an `any` too,
    // whatever the call is given.
    return [callee];
  }

  const signatures = Node.isNewExpression(call)
    ? type.getConstructSignatures()
    : type.getCallSignatures();
  return [callee, ...written, ...argumentsThatDecide(call, signatures)];
}

/**
 * The arguments that can change what a call results in: all of them when
 * they pick an overload, and otherwise those that a type parameter is worked
 * out from. `createLogger(config)` gives a logger whatever `config` is.
 */
function argumentsThatDecide(
  call: CallExpression | NewExpression,
  [signature, another]: readonly Signature[],
): Node[] {
  const given = call.getArguments();
  if (
    signature?.compilerSignature.declaration === undefined ||
    another !== undefined
  ) {
    return given;
  }

  if (call.getTypeArguments().length > 0) {
    return [];
  }

  const declared = signature.getDeclaration();
  if (!Node.isParametered(declared)) {
    return given;
  }

  const names = typeParametersOf(declared);
  const parameters = declared.getParameters();
  return given.filter((_argument, at) =>
    mentions(parameters[Math.min(at, parameters.length - 1)], names),
  );
}

function typeParametersOf(declared: Node): ReadonlySet<string> {
  const generic = Node.isConstructorDeclaration(declared)
    ? declared.getParent()
    : declared;
  return new Set(
    Node.isTypeParametered(generic)
      ? generic.getTypeParameters().map((one) => one.getName())
      : [],
  );
}

/** Whether a parameter's written type has one of these names in it. */
const mentions = (
  parameter: ParameterDeclaration | undefined,
  names: ReadonlySet<string>,
): boolean =>
  names.size > 0 &&
  (parameter
    ?.getTypeNode()
    ?.getDescendantsOfKind(SyntaxKind.Identifier)
    .some((one) => names.has(one.getText())) ??
    true);

/**
 * What each field of an object is set to, apart from a function, whose
 * result is only asked for by a call. A spread is also a place where a
 * member the object doesn't have could come from.
 */
function fieldsOf(object: ObjectLiteralExpression): Step {
  const fields = object
    .getProperties()
    .filter((field) => !isFunctionValued(field));
  return [
    ...fields
      .filter(Node.isSpreadAssignment)
      .map((spread) => spread.getExpression()),
    ...madeOf(fields.filter((field) => !Node.isSpreadAssignment(field))),
  ];
}

/** Whether a member is a method, or a field that a function is written on. */
export function isFunctionValued(member: Node): boolean {
  if (isFunctionRoot(member) || Node.isMethodSignature(member)) {
    return true;
  }
  if (Node.isTyped(member) && Node.isFunctionTypeNode(member.getTypeNode())) {
    return true;
  }
  const value = Node.isInitializerExpressionGetable(member)
    ? member.getInitializer()
    : undefined;
  return value !== undefined && isFunctionRoot(peelSyntax(value));
}

function resultOf(fn: FunctionRoot | GetAccessorDeclaration): Step {
  const written = (fn as MethodDeclaration).getReturnTypeNode();
  return written === undefined ? returnedValues(fn) : [written];
}

function classLeadsTo(node: ClassDeclaration | ClassExpression): Step {
  return [node.getExtends(), ...node.getTypeParameters()];
}

/** What a variable is set to, wherever that is written, or what a loop takes it from. */
function valuesOf(variable: VariableDeclaration): Step {
  const loop = variable.getParent().getParent();
  if (Node.isForOfStatement(loop)) {
    return [loop.getExpression()];
  }
  return valuesGiven([variable]).map((value) => value ?? undefined);
}

/**
 * For `row` in `rows.map((row) => ...)`, what the call is made on and the
 * other arguments, and what the function called says it hands over.
 */
function handedTo(parameter: ParameterDeclaration): Step {
  const fn = parameter.getParent();
  const call = fn.getParent();
  if (!Node.isCallExpression(call) && !Node.isNewExpression(call)) {
    return declarationsOfType(parameter.getType());
  }
  const callee = call.getExpression();
  return [
    callee,
    ...parametersOf(callee.getType()),
    ...call.getArguments().filter((argument) => argument !== fn),
  ];
}

type MemberAccess = PropertyAccessExpression | ElementAccessExpression;

const isMemberAccess = (node: Node): node is MemberAccess =>
  Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node);

/** Whether the name is a member that its object's own type doesn't declare, but one it extends, joins or spreads. */
function passesTypesOver(name: Node, found: readonly Node[]): boolean {
  return (
    isMemberAccess(name) && !declaredBy(name.getExpression().getType(), found)
  );
}

/** Whether a type declares one of these members itself. */
function declaredBy(type: Type, members: readonly Node[]): boolean {
  const own =
    type.getNonNullableType().compilerType.getSymbol()?.declarations ?? [];
  return members.some((member) =>
    own.includes(member.compilerNode.parent as ts.Declaration),
  );
}

function memberLeadsTo(access: MemberAccess): Step {
  const found = declarationsBehind(symbolOf(access));
  const object = access.getExpression();
  return membersOf(object.getType(), object, found);
}

/** For `find` in `const { find } = store`, the same as for `store.find`. */
function bindingLeadsTo(element: BindingElement): Step {
  const pattern = element.getParent();
  const type = pattern.getType();
  const key = element.getPropertyNameNode() ?? element.getNameNode();
  const member = Node.isIdentifier(key)
    ? type.getProperty(key.getText())
    : undefined;
  return [
    element.getInitializer(),
    ...membersOf(type, pattern.getParent(), member?.getDeclarations() ?? []),
  ];
}

/**
 * A member a package declares says what it is by itself, unless it is written
 * inside something generic: `rows.at(0)` is a `Row` because `rows` is a `Row[]`.
 */
function membersOf(type: Type, object: Node, found: readonly Node[]): Step {
  const declared = declaredBy(type, found);
  if (declared && isAllOutside(found) && !found.some(isInsideGeneric)) {
    return [];
  }
  const lookedThrough = declared ? [] : declarationsOfType(type);
  return [...found, ...readOff([object, ...lookedThrough], found)];
}

/** Asked of the declaration, since the checker drops the type arguments of a mapped type it has worked out. */
function isInsideGeneric(member: Node): boolean {
  return member
    .getAncestors()
    .some((outer) => Node.isTypeParametered(outer) && isGeneric(outer));
}

const isGeneric = (node: TypeParameteredNode): boolean =>
  node.getTypeParameters().length > 0;

/** The modules behind each `export * from`, any of which can add a name to this one. */
function starExportsOf(file: SourceFile): Step {
  return file
    .getExportDeclarations()
    .filter((declaration) => declaration.isNamespaceExport())
    .map(moduleFileOf);
}

/** An import is its own declaration only when the module doesn't export the name. */
function importLeadsTo(
  node: ImportSpecifier | ImportClause | NamespaceImport,
): Step {
  const statement = node.getFirstAncestor(Node.isImportDeclaration);
  return [statement === undefined ? undefined : moduleFileOf(statement)];
}

function exportLeadsTo(node: ExportSpecifier): Step {
  return [moduleFileOf(node.getExportDeclaration())];
}
