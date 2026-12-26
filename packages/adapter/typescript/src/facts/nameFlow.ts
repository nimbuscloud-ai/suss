/**
 * How each TypeScript and JavaScript construct runs, for the shared walk
 * that finds what a name has where it is read.
 *
 * Every kind of statement has an entry. One the table lacks counts as
 * unknown, so any part of it may run and nothing before it is hidden. An
 * expression without an entry runs its children in order.
 */

import { ts } from "ts-morph";

import { isAssignmentOperator } from "../walk/nameWrites.js";
import { runsNothing } from "../walk/rawDescent.js";

import type {
  Flow,
  InlineFlow,
  NamedFunction,
  Part,
  Parts,
} from "@suss/resolution";

const Kind = ts.SyntaxKind;

type RawFlow = Flow<ts.Node>;
type RawPart = Part<ts.Node>;
type RawParts = Parts<ts.Node>;
type Inline = InlineFlow<ts.Node>;

const NOTHING: RawFlow = { does: "nothing" };
const UNKNOWN: RawFlow = { does: "unknown" };
const READ: RawFlow = { does: "read" };

const inOrder = (...parts: RawParts): Inline => ({ does: "inOrder", parts });

const write = (target: ts.Node): Inline => ({ does: "write", target });

/** What a whole kind of node does, or undefined for its children in order. */
export function flowOf(node: ts.Node): RawFlow | undefined {
  if (runsNothing(node)) {
    return NOTHING;
  }
  const flow = FLOWS.get(node.kind);
  if (flow !== undefined) {
    return flow(node);
  }
  return ts.isStatement(node) ? UNKNOWN : undefined;
}

/**
 * What differs from `flowOf` when the question is where a variable still
 * has no value: `let name;` writes that, and `name ||= a` always gives it
 * another. Undefined for any other node.
 */
export function flowWhileUnset(
  node: ts.Node,
  name: string,
): RawFlow | undefined {
  const isName = (one: ts.Node): boolean =>
    ts.isIdentifier(one) && one.text === name;
  if (ts.isVariableDeclaration(node) && isName(node.name)) {
    return declaredFlow(node, true);
  }
  return ts.isBinaryExpression(node) &&
    isName(node.left) &&
    FILLS_UNSET.has(node.operatorToken.kind)
    ? inOrder(node.left, node.right, write(node.left))
    : undefined;
}

/** Whether the table says how a kind of node runs. */
export function hasFlow(kind: ts.SyntaxKind): boolean {
  return FLOWS.has(kind);
}

/** Every word a path can leave by. */
export const WORDS_THAT_LEAVE: readonly string[] = [
  "return",
  "throw",
  "break",
  "continue",
];

type FlowFor = (node: ts.Node) => RawFlow | undefined;

/** An entry for the nodes `is` accepts, which are all of the kind it is listed under. */
function entry<T extends ts.Node>(
  kind: ts.SyntaxKind,
  flow: (node: T) => RawFlow | undefined,
): [ts.SyntaxKind, FlowFor] {
  return [kind, flow as FlowFor];
}

const childrenInOrder = (kind: ts.SyntaxKind): [ts.SyntaxKind, FlowFor] => [
  kind,
  () => undefined,
];

const runsNothingAt = (kind: ts.SyntaxKind): [ts.SyntaxKind, FlowFor] => [
  kind,
  () => NOTHING,
];

const FLOWS: ReadonlyMap<ts.SyntaxKind, FlowFor> = new Map([
  // Names.
  entry(Kind.Identifier, () => READ),
  entry(Kind.PropertyAccessExpression, (node: ts.PropertyAccessExpression) =>
    inOrder(node.expression),
  ),
  entry(Kind.PropertyAssignment, (node: ts.PropertyAssignment) =>
    inOrder(computedName(node), node.initializer),
  ),
  entry(
    Kind.ShorthandPropertyAssignment,
    (node: ts.ShorthandPropertyAssignment) => inOrder(node.name),
  ),
  entry(Kind.JsxAttribute, (node: ts.JsxAttribute) =>
    inOrder(node.initializer),
  ),
  entry(Kind.EnumMember, (node: ts.EnumMember) =>
    inOrder(computedName(node), node.initializer),
  ),
  runsNothingAt(Kind.MetaProperty),

  // Writes.
  entry(Kind.BinaryExpression, binaryFlow),
  entry(Kind.PrefixUnaryExpression, steppedFlow),
  entry(Kind.PostfixUnaryExpression, steppedFlow),
  entry(Kind.VariableDeclaration, (node: ts.VariableDeclaration) =>
    declaredFlow(node, node.initializer !== undefined || isGivenValue(node)),
  ),
  entry(Kind.BindingElement, (node: ts.BindingElement) =>
    inOrder(
      node.propertyName !== undefined &&
        ts.isComputedPropertyName(node.propertyName)
        ? node.propertyName
        : null,
      node.initializer,
      ...declaredNames(node.name),
    ),
  ),
  entry(Kind.Parameter, (node: ts.ParameterDeclaration) =>
    declaredFlow(node, true),
  ),

  // Expressions that skip a part of themselves.
  entry(Kind.ConditionalExpression, (node: ts.ConditionalExpression) => ({
    does: "choose",
    first: [node.condition],
    arms: [[node.whenTrue], [node.whenFalse]],
  })),
  // `a?.b(c)` runs `c` only when there is an `a`.
  entry(Kind.CallExpression, (node: ts.CallExpression) =>
    ts.isOptionalChain(node)
      ? {
          does: "choose",
          first: [node.expression],
          arms: [node.arguments, []],
        }
      : undefined,
  ),
  entry(Kind.ElementAccessExpression, (node: ts.ElementAccessExpression) =>
    ts.isOptionalChain(node)
      ? {
          does: "choose",
          first: [node.expression],
          arms: [[node.argumentExpression], []],
        }
      : undefined,
  ),

  // Statements that run what is written in them, in order.
  childrenInOrder(Kind.VariableStatement),
  childrenInOrder(Kind.ExpressionStatement),
  childrenInOrder(Kind.ExportAssignment),
  childrenInOrder(Kind.EnumDeclaration),
  childrenInOrder(Kind.ModuleDeclaration),
  entry(Kind.Block, (node: ts.Block) => scope(node.statements)),
  entry(Kind.ModuleBlock, (node: ts.ModuleBlock) => scope(node.statements)),

  // An `export { name }` gives other modules the name itself, so it
  // reads nothing where it is written.
  runsNothingAt(Kind.ExportDeclaration),
  runsNothingAt(Kind.ImportDeclaration),
  runsNothingAt(Kind.ImportEqualsDeclaration),
  runsNothingAt(Kind.NamespaceExportDeclaration),
  runsNothingAt(Kind.InterfaceDeclaration),
  runsNothingAt(Kind.TypeAliasDeclaration),
  runsNothingAt(Kind.EmptyStatement),
  runsNothingAt(Kind.DebuggerStatement),

  // Statements that decide what runs.
  entry(Kind.IfStatement, (node: ts.IfStatement) => ({
    does: "choose",
    first: [node.expression],
    arms: [[node.thenStatement], [node.elseStatement]],
  })),
  entry(Kind.ForStatement, (node: ts.ForStatement) => ({
    does: "repeat",
    before: [node.initializer],
    test: [node.condition],
    endless: isAlwaysTrue(node.condition),
    round: [node.statement],
    step: [node.incrementor],
  })),
  entry(Kind.ForOfStatement, itemsFlow),
  entry(Kind.ForInStatement, itemsFlow),
  entry(Kind.WhileStatement, (node: ts.WhileStatement) => ({
    does: "repeat",
    before: [],
    test: [node.expression],
    endless: isAlwaysTrue(node.expression),
    round: [node.statement],
  })),
  entry(Kind.DoStatement, (node: ts.DoStatement) => ({
    does: "repeat",
    before: [],
    test: [node.expression],
    testLast: true,
    endless: isAlwaysTrue(node.expression),
    round: [node.statement],
  })),
  entry(Kind.SwitchStatement, (node: ts.SwitchStatement) => ({
    does: "switch",
    first: [node.expression],
    cases: node.caseBlock.clauses.map((clause) => ({
      first: ts.isCaseClause(clause) ? [clause.expression] : [],
      body: clause.statements,
      falls: true,
      isDefault: ts.isDefaultClause(clause),
    })),
    endsOnBreak: true,
  })),
  entry(Kind.TryStatement, (node: ts.TryStatement) => ({
    does: "guard",
    body: [node.tryBlock],
    handlers:
      node.catchClause === undefined
        ? []
        : [[node.catchClause.variableDeclaration, node.catchClause.block]],
    after: [],
    cleanup: [node.finallyBlock],
  })),
  entry(Kind.LabeledStatement, (node: ts.LabeledStatement) => ({
    does: "labelled",
    label: node.label.text,
    body: node.statement,
  })),
  // `with (o)` can turn any name in it into a property of `o`.
  entry(Kind.WithStatement, () => UNKNOWN),

  // Statements that leave.
  entry(Kind.ReturnStatement, (node: ts.ReturnStatement) => ({
    does: "leave",
    first: [node.expression],
    how: "return",
  })),
  entry(Kind.ThrowStatement, (node: ts.ThrowStatement) => ({
    does: "leave",
    first: [node.expression],
    how: "throw",
  })),
  entry(Kind.BreakStatement, (node: ts.BreakStatement) => ({
    does: "leave",
    first: [],
    how: "break",
    to: node.label?.text,
  })),
  entry(Kind.ContinueStatement, (node: ts.ContinueStatement) => ({
    does: "leave",
    first: [],
    how: "continue",
    to: node.label?.text,
  })),

  // Functions and classes.
  entry(Kind.FunctionDeclaration, (node: ts.FunctionDeclaration) =>
    functionFlow(node, node.name ?? null),
  ),
  entry(Kind.FunctionExpression, (node: ts.FunctionExpression) =>
    functionFlow(node, constantGivenTo(node)),
  ),
  entry(Kind.ArrowFunction, (node: ts.ArrowFunction) =>
    functionFlow(node, constantGivenTo(node)),
  ),
  entry(Kind.MethodDeclaration, (node: ts.MethodDeclaration) =>
    functionFlow(node, null),
  ),
  entry(Kind.Constructor, (node: ts.ConstructorDeclaration) =>
    functionFlow(node, null),
  ),
  entry(Kind.GetAccessor, (node: ts.GetAccessorDeclaration) =>
    functionFlow(node, null),
  ),
  entry(Kind.SetAccessor, (node: ts.SetAccessorDeclaration) =>
    functionFlow(node, null),
  ),
  entry(Kind.PropertyDeclaration, (node: ts.PropertyDeclaration) =>
    inOrder(node.initializer),
  ),
  entry(Kind.ClassDeclaration, (node: ts.ClassDeclaration) =>
    classFlow(node, node.name ?? null),
  ),
  entry(Kind.ClassExpression, (node: ts.ClassExpression) =>
    classFlow(node, null),
  ),
]);

const scope = (statements: readonly ts.Node[]): RawFlow => ({
  does: "scope",
  statements,
});

function computedName(node: { readonly name: ts.PropertyName }): RawPart {
  return ts.isComputedPropertyName(node.name) ? node.name : null;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

function declaredFlow(
  node: ts.VariableDeclaration | ts.ParameterDeclaration,
  isWrite: boolean,
): RawFlow {
  return inOrder(
    node.initializer,
    ...(isWrite ? declaredNames(node.name) : []),
  );
}

/** The name a declaration writes, or the pattern, whose elements write theirs. */
const declaredNames = (name: ts.BindingName): RawParts =>
  ts.isIdentifier(name) ? [write(name)] : [name];

/** Whether something other than an initializer gives a variable its value. */
function isGivenValue(node: ts.VariableDeclaration): boolean {
  if (ts.isCatchClause(node.parent)) {
    return true;
  }
  const loop = node.parent.parent;
  return ts.isForOfStatement(loop) || ts.isForInStatement(loop);
}

/** The operators that evaluate their right side only for some values of the left one. */
const MAY_SKIP_RIGHT: ReadonlySet<ts.SyntaxKind> = new Set([
  Kind.AmpersandAmpersandToken,
  Kind.BarBarToken,
  Kind.QuestionQuestionToken,
]);

const FILLS_UNSET: ReadonlySet<ts.SyntaxKind> = new Set([
  Kind.BarBarEqualsToken,
  Kind.QuestionQuestionEqualsToken,
]);

const MAY_SKIP_WRITE: ReadonlySet<ts.SyntaxKind> = new Set([
  Kind.AmpersandAmpersandEqualsToken,
  ...FILLS_UNSET,
]);

function binaryFlow(node: ts.BinaryExpression): RawFlow {
  const operator = node.operatorToken.kind;
  if (MAY_SKIP_RIGHT.has(operator)) {
    return { does: "choose", first: [node.left], arms: [[node.right], []] };
  }
  if (!isAssignmentOperator(operator)) {
    return inOrder(...operandsOf(node));
  }
  const targets = targetsOf(node.left);
  if (operator === Kind.EqualsToken) {
    // The object and the key of `o[k] = v` come before the value, and a
    // pattern takes the value apart after it.
    const [only] = targets;
    return only === node.left
      ? inOrder(node.left, node.right)
      : inOrder(node.right, ...targets);
  }
  // `a ||= b` leaves `a` alone at times, and then doesn't run `b` either.
  return MAY_SKIP_WRITE.has(operator)
    ? {
        does: "choose",
        first: [node.left],
        arms: [[node.right, ...targets], []],
      }
    : inOrder(node.left, node.right, ...targets);
}

/**
 * The operands of `a + b + c`, which nests once for each `+`. A page of
 * strings joined that way is too deep to walk one level at a time.
 */
function operandsOf(node: ts.BinaryExpression): RawParts {
  const operands: ts.Node[] = [];
  let left: ts.Expression = node;
  while (
    ts.isBinaryExpression(left) &&
    !MAY_SKIP_RIGHT.has(left.operatorToken.kind) &&
    !isAssignmentOperator(left.operatorToken.kind)
  ) {
    operands.push(left.right);
    left = left.left;
  }
  operands.push(left);
  return operands.reverse();
}

function steppedFlow(
  node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression,
): RawFlow | undefined {
  return node.operator === Kind.PlusPlusToken ||
    node.operator === Kind.MinusMinusToken
    ? inOrder(node.operand, ...targetsOf(node.operand))
    : undefined;
}

/**
 * What an assignment does at its left side, in the order it runs: each
 * name written, and each default and object evaluated on the way.
 */
function targetsOf(target: ts.Node): RawParts {
  if (ts.isIdentifier(target)) {
    return [write(target)];
  }
  if (
    ts.isParenthesizedExpression(target) ||
    ts.isNonNullExpression(target) ||
    ts.isAsExpression(target) ||
    ts.isSatisfiesExpression(target) ||
    ts.isTypeAssertionExpression(target) ||
    ts.isSpreadElement(target) ||
    ts.isSpreadAssignment(target)
  ) {
    return targetsOf(target.expression);
  }
  if (ts.isShorthandPropertyAssignment(target)) {
    return [target.objectAssignmentInitializer, write(target.name)];
  }
  if (ts.isPropertyAssignment(target)) {
    return [computedName(target), ...targetsOf(target.initializer)];
  }
  if (ts.isBinaryExpression(target)) {
    return [target.right, ...targetsOf(target.left)];
  }
  if (ts.isArrayLiteralExpression(target)) {
    return target.elements.flatMap(targetsOf);
  }
  return ts.isObjectLiteralExpression(target)
    ? target.properties.flatMap(targetsOf)
    : [target];
}

// ---------------------------------------------------------------------------
// Loops
// ---------------------------------------------------------------------------

function itemsFlow(node: ts.ForOfStatement | ts.ForInStatement): RawFlow {
  const given = ts.isVariableDeclarationList(node.initializer)
    ? [node.initializer]
    : targetsOf(node.initializer);
  return {
    does: "repeat",
    before: [node.expression],
    round: [...given, node.statement],
  };
}

/** Whether a loop with this test ends only by a way out in its body. */
function isAlwaysTrue(test: ts.Expression | undefined): boolean {
  return (
    test === undefined ||
    test.kind === Kind.TrueKeyword ||
    (ts.isNumericLiteral(test) && test.text === "1")
  );
}

// ---------------------------------------------------------------------------
// Functions and classes
// ---------------------------------------------------------------------------

type Function = ts.FunctionLikeDeclaration;

function functionFlow(node: Function, name: ts.Node | null): RawFlow {
  return node.body === undefined
    ? NOTHING
    : {
        does: "later",
        now: [...decoratorsOf(node), keyInObject(node)],
        body: [...node.parameters, ...bodyOf(node.body)],
        name,
      };
}

/** The computed key of `{ [key]() {} }`. A class evaluates the ones of its members itself. */
const keyInObject = (node: Function): RawPart =>
  ts.isObjectLiteralExpression(node.parent) &&
  node.name !== undefined &&
  ts.isComputedPropertyName(node.name)
    ? node.name
    : null;

/** A body's own statements, so a function in it can move to the first one that mentions it. */
const bodyOf = (body: ts.ConciseBody): readonly ts.Node[] =>
  ts.isBlock(body) ? body.statements : [body];

const decoratorsOf = (node: ts.Node): readonly ts.Node[] =>
  ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];

/** The constant a function is written into, which is how other code calls it. */
function constantGivenTo(node: ts.Node): ts.Node | null {
  const { parent } = node;
  return ts.isVariableDeclaration(parent) &&
    ts.isIdentifier(parent.name) &&
    (ts.getCombinedNodeFlags(parent) & ts.NodeFlags.Const) !== 0
    ? parent.name
    : null;
}

/** Whether a part of a class runs once, where the class is written. */
const isStaticPart = (member: ts.ClassElement): boolean =>
  ts.isClassStaticBlockDeclaration(member) ||
  (ts.isPropertyDeclaration(member) &&
    (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0);

function classFlow(
  node: ts.ClassLikeDeclaration,
  name: ts.Node | null,
): RawFlow {
  const after = node.members.filter(isStaticPart);
  return {
    does: "later",
    now: [
      ...decoratorsOf(node),
      ...(node.heritageClauses ?? []),
      ...node.members.flatMap(({ name: member }) =>
        member !== undefined && ts.isComputedPropertyName(member)
          ? [member]
          : [],
      ),
    ],
    body: node.members.filter((member) => !isStaticPart(member)),
    after,
    // A static part can call a method, so then they are all made here.
    name: after.length === 0 ? name : null,
  };
}

/** Every function and class in a file that has a name other code calls it by. */
export function functionsWithNamesIn(file: ts.SourceFile): NamedFunction[] {
  const found: NamedFunction[] = [];
  const visit = (node: ts.Node): undefined => {
    const name = nameCalledBy(node);
    if (name !== null && ts.isIdentifier(name)) {
      found.push({ name: name.text, start: node.pos, end: node.end });
    }
    ts.forEachChild(node, visit);
    return undefined;
  };
  visit(file);
  return found;
}

function nameCalledBy(node: ts.Node): ts.Node | null {
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
    return node.name ?? null;
  }
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node)
    ? constantGivenTo(node)
    : null;
}
