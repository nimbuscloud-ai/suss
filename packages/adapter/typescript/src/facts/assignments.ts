// assignments.ts - the values a variable binding takes, and whether
// the order they take them in is certain.
//
// A `const` takes one value and the declaration says what it is. A
// `let` can be written again later, and then the declaration is one
// write among several. Reading the initializer and stopping there
// reports the first value at full confidence, which is worse than
// reporting nothing.
//
// Which write a read sees is reaching definitions, and answering it in
// general needs control-flow facts nothing in this adapter emits. What
// is answerable without them is the case where control flow cannot
// change the result: every write is directly in the module's own
// statement list, so each runs exactly once in the order it is
// written, and nothing at that level reads the binding before the last
// one. A write inside a branch, a loop, or a function body cannot be
// ordered this way. `valueLeftByWrites` takes the values and that
// answer, and says what the name comes down to.

import { Node, SyntaxKind, ts, VariableDeclarationKind } from "ts-morph";

import { valueLeftByWrites } from "@suss/resolution";

import { symbolOf } from "../checkerMemo.js";
import { createPerFileCache } from "../perFileCache.js";
import { takenApartBy } from "../walk/bindingPattern.js";
import {
  isAssignedTo,
  isAssignmentOperator,
  mayWriteAName,
  namesWrittenAt,
  writesItsWholeValue,
} from "../walk/nameWrites.js";
import { forEachDescendantWhere, wrapperOf } from "../walk/rawDescent.js";
import { writesUndefined } from "../walk/undefinedValue.js";
import { isTypeLevelWrapper, peelSyntax, peelValue } from "../walk/unwrap.js";

import type { NameWrite } from "@suss/resolution";
import type {
  BinaryExpression,
  BindingElement,
  ElementAccessExpression,
  Expression,
  Identifier,
  MethodDeclaration,
  ParameterDeclaration,
  PropertyAccessExpression,
  PropertyDeclaration,
  SourceFile,
  Statement,
  Symbol as TsSymbol,
  VariableDeclaration,
} from "ts-morph";

/**
 * A class field, however it is declared. `constructor(private dao: X)`
 * declares one and sets it to the argument, with no field declaration
 * and no assignment written anywhere.
 */
export type FieldDeclaration = PropertyDeclaration | ParameterDeclaration;

/** What declares a local: a variable, a parameter, or a name in a pattern. */
export type LocalDeclaration =
  | VariableDeclaration
  | BindingElement
  | ParameterDeclaration;

/** A name a write can land on: a local binding or a class field. */
type Written = LocalDeclaration | FieldDeclaration;

/** One write to a binding: the value it takes, and where it happens. */
export interface Write {
  /** The name or the field read that is written. */
  target: Node;
  /**
   * The value assigned, or null when the write's value cannot be read
   * from the assignment alone (`count += 1`, `index++`, `[a, b] = pair`).
   */
  value: Expression | null;
  node: Node;
}

export interface BindingWrites {
  /** The values the binding takes, in source order. */
  values: Expression[];
  /**
   * Whether each write runs once, in the order it is written, with
   * nothing reading the binding in between. False means the values are
   * candidates the adapter cannot order, and a reader that needs one
   * value has none.
   */
  inOrder: boolean;
}

export interface FieldWrites {
  /**
   * The values the field takes, in the order they run. A parameter
   * property's first value is the parameter itself, which is the only
   * place the value it starts out with is written.
   */
  values: Node[];
  /** As `BindingWrites.inOrder`. */
  inOrder: boolean;
}

/** The writes in one file, to each name and through each local. */
interface FileWrites {
  toNames: Map<Written, Write[]>;
  /** `ref.current = value` writes through `ref`. */
  throughLocals: Map<LocalDeclaration, Node[]>;
}

const byFile = createPerFileCache<FileWrites>();
const byDeclaration = new WeakMap<VariableDeclaration, BindingWrites>();
const byField = new WeakMap<FieldDeclaration, FieldWrites>();
const byStore = new WeakMap<FieldDeclaration, FieldStore[]>();

/**
 * Every value a binding takes, the declaration's initializer first.
 * A binding written once gives that one value and `inOrder`,
 * which is what every `const` and most `let`s are.
 */
export function writesToBinding(
  declaration: VariableDeclaration,
): BindingWrites {
  // Extraction meets the same declaration once per reference to it,
  // and working it out means reading the file around it, so the result
  // is cached.
  const remembered = byDeclaration.get(declaration);
  if (remembered !== undefined) {
    return remembered;
  }
  const answer = writesToBindingUncached(declaration);
  byDeclaration.set(declaration, answer);
  return answer;
}

/**
 * Whether a binding starts with a value no write states: a loop variable
 * starts as an element, and a `catch` variable as what was thrown. A
 * later write can't be called the only value such a name takes.
 */
export function startsUnstated(declaration: VariableDeclaration): boolean {
  const parent = declaration.getParent();
  if (Node.isCatchClause(parent)) {
    return true;
  }

  const loop = parent.getParent();
  return Node.isForOfStatement(loop) || Node.isForInStatement(loop);
}

/** Whether a local has a value before any later write, as every one does except a `let` with no initializer. */
export function startsWithAValue(local: LocalDeclaration): boolean {
  return (
    !Node.isVariableDeclaration(local) ||
    local.getInitializer() !== undefined ||
    startsUnstated(local)
  );
}

/**
 * The value each write gives a binding: the initializer, or null for a
 * start no write states, then each assignment, null for one whose value
 * is written nowhere. A `let` with no initializer is undefined until a
 * write runs, and that isn't counted as a write.
 */
export function valuesOfEachWrite(
  declaration: VariableDeclaration,
): (Expression | null)[] {
  return [...startingWrite(declaration), ...valuesAssignedTo(declaration)];
}

function startingWrite(
  declaration: VariableDeclaration,
): (Expression | null)[] {
  if (startsUnstated(declaration)) {
    return [null];
  }

  const initializer = declaration.getInitializer();
  return initializer === undefined ? [] : [initializer];
}

/** Every value the variable behind a symbol takes, or undefined when no variable declares the symbol. */
export function writesToVariable(symbol: TsSymbol): BindingWrites | undefined {
  const declaration = symbol.getDeclarations().find(Node.isVariableDeclaration);
  return declaration === undefined ? undefined : writesToBinding(declaration);
}

function writesToBindingUncached(
  declaration: VariableDeclaration,
): BindingWrites {
  const initializer = declaration.getInitializer();
  const assignments = assignmentsTo(declaration);

  if (assignments.length === 0) {
    return {
      values: initializer === undefined ? [] : [initializer],
      inOrder: true,
    };
  }

  if (startsUnstated(declaration)) {
    return { values: [], inOrder: false };
  }

  const first =
    initializer === undefined
      ? []
      : [
          {
            target: declaration.getNameNode(),
            value: initializer,
            node: declaration,
          },
        ];
  const writes = [...first, ...assignments].sort(
    (left, right) => left.node.getStart() - right.node.getStart(),
  );

  const values: Expression[] = [];
  for (const write of writes) {
    if (write.value === null) {
      // A compound assignment's value is written nowhere, so the
      // sequence has a hole and no write can be called the last one.
      return { values: [], inOrder: false };
    }
    values.push(write.value);
  }

  return { values, inOrder: writesRunInOrder(declaration, writes) };
}

/**
 * The values a name takes, as `valueLeftByWrites` reads them. Each one
 * is keyed by its place in the list, which is all the answer has to
 * name for the caller to find the node again.
 */
export function describeWrites(values: ReadonlyArray<Node>): NameWrite[] {
  return values.map((value, index) => ({
    value: String(index),
    placeholder: isNotYetPlaceholder(value),
    construction: isConstruction(value) ? sourceOf(value) : null,
    // Which name each value was written to does not reach here, and
    // that is what a narrowing write is compared against.
    narrowsName: false,
  }));
}

/** `null`, `undefined`, or the `void 0` a compiler writes for it, which a later write is expected to replace. */
export function isNotYetPlaceholder(value: Node): boolean {
  return (
    value.getKind() === SyntaxKind.NullKeyword ||
    writesUndefined(value) ||
    (Node.isVoidExpression(value) &&
      Node.isLiteralExpression(value.getExpression()))
  );
}

/** A call, a `new`, or an object or array literal: a value built where it is written. */
function isConstruction(value: Node): value is Expression {
  return (
    Node.isCallExpression(value) ||
    Node.isNewExpression(value) ||
    Node.isObjectLiteralExpression(value) ||
    Node.isArrayLiteralExpression(value)
  );
}

/** Source text with whitespace runs collapsed, so formatting alone never tells two constructions apart. */
function sourceOf(node: Node): string {
  return node.getText().replace(/\s+/g, " ").trim();
}

/**
 * What a class field comes down to. The constructor runs once before
 * any method can read a field, so a field the constructor sets and
 * nothing else touches has one value every reader sees. A write in a
 * method, a branch, or a callback runs when something reaches it, and
 * how many times is not a question this reads, so the field comes down
 * to nothing.
 *
 * A field written in two places could be either value, and this
 * reports neither rather than picking one.
 */
export function writesToField(declaration: FieldDeclaration): FieldWrites {
  const remembered = byField.get(declaration);
  if (remembered !== undefined) {
    return remembered;
  }
  const answer = writesToFieldUncached(declaration);
  byField.set(declaration, answer);
  return answer;
}

function writesToFieldUncached(declaration: FieldDeclaration): FieldWrites {
  const first = startingValueOf(declaration);
  const assignments = assignmentsTo(declaration);

  if (assignments.length === 0) {
    return { values: first === undefined ? [] : [first], inOrder: true };
  }

  const values: Node[] = [];
  for (const write of assignments) {
    if (write.value === null) {
      return { values: [], inOrder: false };
    }
    values.push(write.value);
  }

  return {
    values: first === undefined ? values : [first, ...values],
    inOrder: assignments.every((write) =>
      writeRunsInConstructor(declaration, write),
    ),
  };
}

/**
 * What one body of a class puts in a field. `method` is null for the
 * constructor, which the field's own initializer runs alongside.
 */
export interface FieldStore {
  method: MethodDeclaration | null;
  /** As `FieldWrites.values`. */
  values: Node[];
  /** As `BindingWrites.inOrder`. */
  inOrder: boolean;
}

/**
 * What each body of the class puts in a field, so the facts can say
 * which function stored what. A write outside the class is left out:
 * nothing here says which object of the class it landed on.
 */
export function storesToField(declaration: FieldDeclaration): FieldStore[] {
  const remembered = byStore.get(declaration);
  if (remembered !== undefined) {
    return remembered;
  }
  const answer = storesToFieldUncached(declaration);
  byStore.set(declaration, answer);
  return answer;
}

function storesToFieldUncached(declaration: FieldDeclaration): FieldStore[] {
  const holder = classHolding(declaration);
  const byBody = new Map<MethodDeclaration | null, Write[]>();
  for (const write of assignmentsTo(declaration)) {
    const body = bodyWriting(write.node, holder);
    if (body === undefined) {
      continue;
    }
    byBody.set(body, [...(byBody.get(body) ?? []), write]);
  }

  const first = startingValueOf(declaration);
  if (first !== undefined && !byBody.has(null)) {
    byBody.set(null, []);
  }

  const stores: FieldStore[] = [];
  for (const [method, writes] of byBody) {
    const store = storeOf(method, method === null ? first : undefined, writes);
    if (store !== null) {
      stores.push(store);
    }
  }
  return stores;
}

/** One body's writes as a store, or null when a write states no value of its own. */
function storeOf(
  method: MethodDeclaration | null,
  first: Node | undefined,
  writes: readonly Write[],
): FieldStore | null {
  const values: Node[] = first === undefined ? [] : [first];
  for (const write of writes) {
    if (write.value === null) {
      return null;
    }
    values.push(write.value);
  }
  return values.length === 0
    ? null
    : {
        method,
        values,
        inOrder: writes.every((write) => runsDirectly(write.node)),
      };
}

/**
 * The value a field has before anything assigns to it. A parameter
 * property's is the parameter, which the language sets the field to
 * before the constructor's first statement runs.
 */
export function startingValueOf(
  declaration: FieldDeclaration,
): Node | undefined {
  return Node.isParameterDeclaration(declaration)
    ? declaration
    : declaration.getInitializer();
}

/**
 * Whether a write is a statement of the class's own constructor. A
 * write anywhere else runs at a time the reader cannot know, and a
 * write in another class's constructor is about another field of the
 * same name.
 */
function writeRunsInConstructor(
  declaration: FieldDeclaration,
  write: Write,
): boolean {
  return (
    bodyWriting(write.node, classHolding(declaration)) === null &&
    runsDirectly(write.node)
  );
}

/**
 * The method a write to a field is written in, null for the class's own
 * constructor, and undefined for a write anywhere else. A write inside a
 * callback belongs to the body around the callback.
 */
function bodyWriting(
  node: Node,
  holder: Node | undefined,
): MethodDeclaration | null | undefined {
  for (
    let current = node.getParent();
    current !== undefined;
    current = current.getParent()
  ) {
    if (Node.isConstructorDeclaration(current)) {
      return current.getParent() === holder ? null : undefined;
    }
    if (Node.isMethodDeclaration(current)) {
      return current.getParent() === holder ? current : undefined;
    }
  }
  return undefined;
}

/** Whether a write is a statement of its body's own list, rather than one a branch runs. */
function runsDirectly(node: Node): boolean {
  const body = statementOf(node)?.getParent();
  if (body === undefined || !Node.isBlock(body)) {
    return false;
  }
  const owner = body.getParent();
  return (
    owner !== undefined &&
    (Node.isConstructorDeclaration(owner) || Node.isMethodDeclaration(owner))
  );
}

/** The class a field belongs to. */
function classHolding(declaration: FieldDeclaration): Node | undefined {
  return Node.isParameterDeclaration(declaration)
    ? declaration.getParent().getParent()
    : declaration.getParent();
}

/** Whether a binding takes a second value somewhere after its declaration. */
export function isWrittenAgain(declaration: LocalDeclaration): boolean {
  return assignmentsTo(declaration).length > 0;
}

/**
 * Whether two reads of a local can have different values, so that what
 * one of them came to says nothing about the other. After
 * `let row; row = load();` they can't, since there is one write.
 */
export function readsMayDiffer(declaration: LocalDeclaration): boolean {
  const later = assignmentsTo(declaration).length;
  return later > 1 || (later === 1 && startsWithAValue(declaration));
}

/** Whether a name refers to a local that something writes again. */
export function refersToReassigned(name: Node): boolean {
  const declarations = symbolOf(name)?.getDeclarations() ?? [];
  return declarations.some(
    (declaration) => declaresALocal(declaration) && isWrittenAgain(declaration),
  );
}

/** What each write after a local's declaration sets it to, null for one that doesn't write its value out. */
export function valuesAssignedTo(
  declaration: LocalDeclaration,
): (Expression | null)[] {
  return assignmentsTo(declaration).map((write) => write.value);
}

/** Every local of a file that something writes after its declaration, with those writes. */
export function localsWrittenAgainIn(
  sourceFile: SourceFile,
): readonly { local: LocalDeclaration; writes: readonly Write[] }[] {
  if (sourceFile.isDeclarationFile()) {
    return [];
  }
  return [...writesInFile(sourceFile).toNames].flatMap(([local, writes]) =>
    declaresALocal(local) ? [{ local, writes }] : [],
  );
}

const textsWrittenAgain = new WeakMap<SourceFile, ReadonlySet<string>>();

/** Whether a file writes a local with this text after its declaration, to rule most names out without a walk. */
export function mayBeWrittenAgain(name: Identifier): boolean {
  const file = name.getSourceFile();
  const texts =
    textsWrittenAgain.get(file) ??
    new Set(
      localsWrittenAgainIn(file).map(({ local }) =>
        local.getNameNode().getText(),
      ),
    );
  textsWrittenAgain.set(file, texts);
  return texts.has(name.getText());
}

/** The expression or statement that makes each write after a local's declaration. */
export function writeNodesOf(declaration: LocalDeclaration): Node[] {
  return assignmentsTo(declaration).map((write) => write.node);
}

/** What a declaration sets its name to, when the name isn't written again. */
export function onlyValueOf(
  declaration: VariableDeclaration,
): Expression | undefined {
  const initializer = declaration.getInitializer();
  return initializer === undefined || isWrittenAgain(declaration)
    ? undefined
    : initializer;
}

/** What the variable behind a symbol is set to, as `onlyValueOf` reads its declaration. */
export function onlyValueOfVariable(symbol: TsSymbol): Expression | undefined {
  const declaration = symbol.getDeclarations().find(Node.isVariableDeclaration);
  return declaration === undefined ? undefined : onlyValueOf(declaration);
}

/**
 * Which of the values a caller can pass are gone once a function has
 * written its parameter. `missing` is null and undefined.
 */
export type ReplacedValues = "none" | "missing" | "falsy" | "any";

const MOST_REPLACED_FIRST: readonly ReplacedValues[] = [
  "any",
  "falsy",
  "missing",
];

/**
 * Which values the writes to a parameter replace. `opts = opts || {}`
 * only fills in what a caller left out, the way a default does, and any
 * other write replaces whatever was passed.
 */
export function valuesReplacedIn(
  parameter: ParameterDeclaration,
): ReplacedValues {
  const replaced = assignmentsTo(parameter).map(valuesReplacedAt);
  return (
    MOST_REPLACED_FIRST.find((values) => replaced.includes(values)) ?? "none"
  );
}

/** Whether a parameter is what its callers pass, wherever they pass something. */
export function keepsWhatCallersPass(parameter: ParameterDeclaration): boolean {
  return valuesReplacedIn(parameter) !== "any";
}

/** Which of a parameter's values one write to it replaces. A write to the field of the same name replaces none. */
export function valuesReplacedAt({ target, node }: Write): ReplacedValues {
  if (!Node.isIdentifier(target)) {
    return "none";
  }
  if (!Node.isBinaryExpression(node)) {
    return "any";
  }
  const operator = node.getOperatorToken().getKind();
  if (operator !== SyntaxKind.EqualsToken) {
    return REPLACED_BY.get(operator) ?? "any";
  }
  const value = peelValue(node.getRight());
  return Node.isBinaryExpression(value) &&
    peelValue(value.getLeft()).getText() === target.getText()
    ? (REPLACED_BY.get(value.getOperatorToken().getKind()) ?? "any")
    : "any";
}

const REPLACED_BY: ReadonlyMap<SyntaxKind, ReplacedValues> = new Map([
  [SyntaxKind.BarBarToken, "falsy"],
  [SyntaxKind.BarBarEqualsToken, "falsy"],
  [SyntaxKind.QuestionQuestionToken, "missing"],
  [SyntaxKind.QuestionQuestionEqualsToken, "missing"],
]);

/**
 * Whether the checker's type at a read leaves one of the local's writes
 * out. It doesn't follow a write in a function nested in the one the
 * read is in, or a write through a cast, so it goes on narrowing the
 * local to what it was before them.
 */
export function checkerMissesAWrite(
  declaration: LocalDeclaration,
  read: Node,
): boolean {
  const around = bodyOwning(read);
  return assignmentsTo(declaration).some(({ target, node }) => {
    const body = bodyOwning(node);
    return (
      (body !== around && body.getAncestors().includes(around)) ||
      isCast(target.getParent())
    );
  });
}

function isCast(node: Node | undefined): boolean {
  return (
    node !== undefined &&
    isTypeLevelWrapper(node) &&
    !Node.isParenthesizedExpression(node)
  );
}

export function declaresALocal(node: Node): node is LocalDeclaration {
  return (
    Node.isVariableDeclaration(node) ||
    Node.isBindingElement(node) ||
    Node.isParameterDeclaration(node)
  );
}

/** A `const` cannot be written again, and nearly every binding a pack asks about is one. */
function isConst(declaration: Written): boolean {
  const declared = Node.isBindingElement(declaration)
    ? takenApartBy(declaration)
    : declaration;
  return (
    Node.isVariableDeclaration(declared) &&
    declared.getVariableStatement()?.getDeclarationKind() ===
      VariableDeclarationKind.Const
  );
}

function assignmentsTo(declaration: Written): Write[] {
  // Answering from the declaration keyword keeps the file walk off the
  // common path entirely.
  if (isConst(declaration)) {
    return [];
  }
  const sourceFile = declaration.getSourceFile();
  // `declare var console` and everything else a types file states has
  // no assignment to find, and those files are the largest anything
  // here would walk: the DOM library alone dwarfs a project file.
  if (sourceFile.isDeclarationFile()) {
    return [];
  }
  return writesInFile(sourceFile).toNames.get(declaration) ?? [];
}

/**
 * Each write through a local's members, `ref.current = value` or
 * `ref.current.error = message`, wherever in its file it is. A `const`
 * can be written through, so every declaration asks the file.
 */
export function writesThroughLocal(declaration: LocalDeclaration): Node[] {
  const sourceFile = declaration.getSourceFile();
  return sourceFile.isDeclarationFile()
    ? []
    : (writesInFile(sourceFile).throughLocals.get(declaration) ?? []);
}

/**
 * Every assignment in a file, grouped by the declaration it writes to or
 * through. Built once per file: the walk costs what one of the walks
 * extraction already makes costs, and a file where nothing is written
 * again ends up with empty maps.
 */
function writesInFile(sourceFile: SourceFile): FileWrites {
  const cached = byFile.get(sourceFile);
  if (cached !== undefined) {
    return cached;
  }

  const found: FileWrites = { toNames: new Map(), throughLocals: new Map() };
  byFile.set(sourceFile, found);

  forEachDescendantWhere(sourceFile, mayWriteAName, (node) => {
    for (const { target, value } of namesWrittenAt(node)) {
      for (const declaration of declarationsOf(target)) {
        // A second `var` of a name is a write to the first, and none to itself.
        if (declaration.getNameNode() === target) {
          continue;
        }
        addTo(found.toNames, declaration, { target, value, node });
      }

      for (const local of localsWrittenThrough(target)) {
        addTo(found.throughLocals, local, node);
      }
    }
    return false;
  });
  return found;
}

function addTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values === undefined) {
    map.set(key, [value]);
  } else {
    values.push(value);
  }
}

/** The local a member write starts at: `ref` in `ref.current.error = message`. */
function localsWrittenThrough(target: Node): LocalDeclaration[] {
  if (!isMemberAccess(target)) {
    return [];
  }
  const start = memberStart(target);
  return Node.isIdentifier(start)
    ? declarationsOf(start).filter(declaresALocal)
    : [];
}

function memberStart(access: Node): Node {
  const bare = peelSyntax(access);
  return isMemberAccess(bare) ? memberStart(bare.getExpression()) : bare;
}

function isMemberAccess(
  node: Node,
): node is PropertyAccessExpression | ElementAccessExpression {
  return (
    Node.isPropertyAccessExpression(node) ||
    Node.isElementAccessExpression(node)
  );
}

function declarationsOf(name: Node): Written[] {
  // A write to an element is a write through its object, never to a name.
  if (Node.isElementAccessExpression(name)) {
    return [];
  }
  // `this.tableName = x` writes to the field the name refers to, and
  // the name is where the symbol is.
  const nameNode = Node.isPropertyAccessExpression(name)
    ? name.getNameNode()
    : name;
  const parent = nameNode.getParent();
  // The checker gives `url` in `({ url } = row)` the property's symbol.
  const symbol = Node.isShorthandPropertyAssignment(parent)
    ? parent.getValueSymbol()
    : symbolOf(nameNode);
  // A parameter property is the field's only declaration, so
  // `this.dao = other` in the constructor writes to it.
  return (symbol?.getDeclarations() ?? []).filter(
    (declaration): declaration is Written =>
      declaresALocal(declaration) || Node.isPropertyDeclaration(declaration),
  );
}

/**
 * Whether the writes run once each, in the order they are written.
 *
 * They do when every one of them is a statement of the module itself.
 * A module's top-level statements run through once, top to bottom;
 * they cannot repeat, and nothing skips one. A write anywhere else
 * runs when something calls or enters the construct it is inside, and
 * how many times is not a question this reads.
 *
 * The last write also has to be the one every read sees, so a read
 * between the declaration and it makes the result depend on
 * where the reader is, which the rules have no way to express.
 */
function writesRunInOrder(
  declaration: VariableDeclaration,
  writes: Write[],
): boolean {
  const sourceFile = declaration.getSourceFile();

  for (const write of writes) {
    const statement = statementOf(write.node);
    if (statement === null || statement.getParent() !== sourceFile) {
      return false;
    }
  }

  const last = writes[writes.length - 1];
  return last !== undefined && !isReadBefore(declaration, last.node.getStart());
}

function statementOf(node: Node): Statement | null {
  let current: Node | undefined = node;
  while (current !== undefined) {
    if (Node.isStatement(current)) {
      return current;
    }
    current = current.getParent();
  }
  return null;
}

/**
 * Whether a module statement before `position` reads the binding.
 * A reference inside a function body is not a read yet: the body runs
 * when something calls it, which for a module's exports is after the
 * module has finished.
 */
function isReadBefore(
  declaration: VariableDeclaration,
  position: number,
): boolean {
  const name = declaration.getName();
  const sourceFile = declaration.getSourceFile();
  const file = sourceFile.compilerNode;

  const readsHere = (raw: ts.Node): boolean => {
    if (!ts.isIdentifier(raw) || raw.getText(file) !== name) {
      return false;
    }
    const node = wrapperOf(sourceFile, raw);
    if (node === declaration.getNameNode() || isAssignedTo(node)) {
      return false;
    }
    return declarationsOf(node).includes(declaration);
  };
  return someBefore(file, position, readsHere);
}

/**
 * Whether `test` is true of a node that starts before `position`, outside
 * any body that runs later. Type syntax is searched too, since `typeof x`
 * reads the binding `x`.
 */
function someBefore(
  root: ts.Node,
  position: number,
  test: (raw: ts.Node) => boolean,
): boolean {
  const file = root.getSourceFile();
  const visit = (raw: ts.Node): true | undefined => {
    if (raw.getStart(file) >= position || OWN_BODY_KINDS.has(raw.kind)) {
      return undefined;
    }
    if (test(raw)) {
      return true;
    }
    return ts.forEachChild(raw, visit);
  };
  return ts.forEachChild(root, visit) === true;
}

const OWN_BODY_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.ClassDeclaration,
]);

/** What a write to a property or an entry has on its left: `client.timeout`, `getApp().save` or `box[name]`. */
export type MemberWritten = PropertyAccessExpression | ElementAccessExpression;

/** One write to a property or an entry. */
export interface PropertyWrite {
  assignment: BinaryExpression;
  target: MemberWritten;
}

/**
 * The writes one body makes to a property or an entry of anything, noted
 * by the walk that already visits the body. `owner` is the function or
 * file the body belongs to, and `statements` is the list its own
 * statements are written in.
 */
export interface BodyPropertyWrites {
  owner: Node;
  statements: Node;
  found: PropertyWrite[];
}

/** Notes the node when it writes a property or an entry. */
export function notePropertyWrite(
  writes: BodyPropertyWrites,
  node: Node,
): void {
  if (
    !Node.isBinaryExpression(node) ||
    !isAssignmentOperator(node.getOperatorToken().getKind())
  ) {
    return;
  }
  const target = peelSyntax(node.getLeft());
  if (isMemberAccess(target)) {
    writes.found.push({ assignment: node, target });
  }
}

/** A property a body leaves with one value, written through a name. */
export interface NamedStore {
  receiver: Expression;
  property: string;
  value: Expression;
}

/**
 * The value each property written through a name ends up with, for a
 * name the same body declares. A name declared anywhere else is written
 * at a time this body cannot order against its reads, and a parameter
 * leads to no object, so `unplacedStoresOf` has those. The writes to one
 * property settle the way a reassigned binding's do: they run once each
 * in order with no read of the property before the last, or they build
 * the same value. Otherwise they are unplaced too.
 */
export function namedStoresOf(writes: BodyPropertyWrites): NamedStore[] {
  const byDeclaration = new Map<Node, Map<string, WriteToName[]>>();
  for (const { assignment, target } of writes.found) {
    if (!Node.isPropertyAccessExpression(target)) {
      continue;
    }
    const receiver = target.getExpression();
    const declaration = Node.isIdentifier(receiver)
      ? declarationHere(receiver, writes.owner)
      : null;
    if (declaration === null) {
      continue;
    }
    const byProperty = byDeclaration.get(declaration) ?? new Map();
    byDeclaration.set(declaration, byProperty);
    const property = target.getName();
    byProperty.set(property, [
      ...(byProperty.get(property) ?? []),
      { assignment, target },
    ]);
  }

  const stores: NamedStore[] = [];
  for (const byProperty of byDeclaration.values()) {
    for (const group of byProperty.values()) {
      const store = settledStore(writes.statements, group);
      if (store !== null) {
        stores.push(store);
      }
    }
  }
  return stores;
}

/** A write that `namedStoresOf` can't place on an object. */
export interface UnplacedStore {
  target: MemberWritten;
  value: Expression;
}

/** The writes that `namedStoresOf` leaves out. They still say that a value went somewhere. */
export function unplacedStoresOf(
  writes: BodyPropertyWrites,
  placed: readonly NamedStore[],
): UnplacedStore[] {
  const isPlaced = new Set(placed.map(({ value }) => value));
  return writes.found.flatMap(({ assignment, target }) => {
    const value = assignment.getRight();
    return writesItsWholeValue(assignment.getOperatorToken().getKind()) &&
      !isPlaced.has(value)
      ? [{ target, value }]
      : [];
  });
}

/** A write to a property of a plain name. */
interface WriteToName extends PropertyWrite {
  target: PropertyAccessExpression;
}

/** The value one property's writes settle on, or null. */
function settledStore(
  statements: Node,
  group: readonly WriteToName[],
): NamedStore | null {
  const last = group[group.length - 1];
  const values: Expression[] = [];
  for (const { assignment } of group) {
    if (!writesItsWholeValue(assignment.getOperatorToken().getKind())) {
      return null;
    }
    values.push(assignment.getRight());
  }
  // Every write in a group has a property access on its left.
  /* istanbul ignore start */
  if (last === undefined) {
    return null;
  }
  /* istanbul ignore stop */
  const { target } = last;
  const receiver = target.getExpression();
  const inOrder =
    group.every(
      ({ assignment }) => statementOf(assignment)?.getParent() === statements,
    ) &&
    !isPropertyReadBefore(
      statements,
      receiver.getText(),
      target.getName(),
      last.assignment.getStart(),
    );
  const settled = valueLeftByWrites(describeWrites(values), inOrder);
  const value = settled === null ? undefined : values[Number(settled)];
  return value === undefined
    ? null
    : { receiver, property: target.getName(), value };
}

/** The variable or import a name refers to, when `owner` declares it. */
function declarationHere(name: Node, owner: Node): Node | null {
  const declarations = symbolOf(name)?.getDeclarations() ?? [];
  for (const declaration of declarations) {
    const declaresAValue =
      Node.isVariableDeclaration(declaration) ||
      Node.isImportSpecifier(declaration) ||
      Node.isImportClause(declaration) ||
      Node.isNamespaceImport(declaration);
    if (declaresAValue && bodyOwning(declaration) === owner) {
      return declaration;
    }
  }
  return null;
}

/** The function or file whose body a node is written in. */
export function bodyOwning(node: Node): Node {
  for (let at = node.getParent(); at !== undefined; at = at.getParent()) {
    if (Node.isSourceFile(at) || runsAsItsOwnBody(at)) {
      return at;
    }
  }
  return node.getSourceFile();
}

export function runsAsItsOwnBody(node: Node): boolean {
  return (
    Node.isFunctionDeclaration(node) ||
    Node.isFunctionExpression(node) ||
    Node.isArrowFunction(node) ||
    Node.isMethodDeclaration(node) ||
    Node.isConstructorDeclaration(node) ||
    Node.isGetAccessorDeclaration(node) ||
    Node.isSetAccessorDeclaration(node)
  );
}

/** Whether the scope declaring `symbol` writes a property of it: `error.status = 500` or `error["status"] = 500`. */
export function writesPropertyOfVariable(symbol: TsSymbol): boolean {
  const declaration = symbol.getDeclarations().find(Node.isVariableDeclaration);
  if (declaration === undefined) {
    return false;
  }
  const name = declaration.getNameNode();
  if (!Node.isIdentifier(name)) {
    return true;
  }
  const scope = bodyOwning(declaration);
  return scope
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .some(
      (use) =>
        use !== name &&
        use.getText() === name.getText() &&
        writesPropertyOf(use) &&
        symbolOf(use) === symbol,
    );
}

function writesPropertyOf(use: Node): boolean {
  const access = use.getParent();
  const write = access?.getParent();
  return (
    access !== undefined &&
    (Node.isPropertyAccessExpression(access) ||
      Node.isElementAccessExpression(access)) &&
    access.getExpression() === use &&
    write !== undefined &&
    Node.isBinaryExpression(write) &&
    write.getLeft() === access &&
    write.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  );
}

/** Whether the body reads `name.property` anywhere before `position`. */
function isPropertyReadBefore(
  statements: Node,
  name: string,
  property: string,
  position: number,
): boolean {
  const file = statements.getSourceFile().compilerNode;
  return someBefore(
    statements.compilerNode,
    position,
    (raw) =>
      ts.isPropertyAccessExpression(raw) &&
      raw.name.getText(file) === property &&
      raw.expression.getText(file) === name &&
      !isAssignedTo(wrapperOf(statements, raw)),
  );
}
