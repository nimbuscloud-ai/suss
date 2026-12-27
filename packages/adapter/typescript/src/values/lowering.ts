/**
 * The TypeScript lowering for `@suss/values`: each ts-morph node is
 * turned into the engine's expression or statement shape when the
 * engine asks for it, and the two cross-file questions, what a name was
 * written as and which function a call reaches, go to the resolution
 * store.
 *
 * A function body's block is not on a site path, since the function
 * itself is the root; a block inside an `if` or a loop is not either,
 * since the arm or the body is read as a list of statements. Only a
 * block written on its own is a statement of its own.
 */

import { Node, SyntaxKind } from "ts-morph";

import { recordFileDependency } from "../depTracking.js";
import { globalNameOf, referencedSymbol } from "../facts/extract.js";
import {
  ARRAY_RECEIVER_WRITES,
  OBJECT_ASSIGN,
} from "../facts/languageWords.js";
import { fileReads } from "../readOnce.js";
import { catchesAround } from "../resolve/handlers.js";
import { hasBody, isInExternalCode } from "../resolve/unfollowedCall.js";
import {
  partTakenBy,
  propertyTakenBy,
  takenApartBy,
} from "../walk/bindingPattern.js";
import { writesUndefined } from "../walk/undefinedValue.js";
import { climbSyntax, peelSyntax, peelValue } from "../walk/unwrap.js";
import { leavesArgumentsAlone } from "./argumentsLeftAlone.js";
import { javascriptConstantText } from "./constantText.js";
import { declaredValueOf, fieldsSpreadMaySet } from "./declaredType.js";
import { failsAt } from "./failing.js";
import { innerVariableOf } from "./innerVariables.js";
import { javascriptTruthiness } from "./truthiness.js";

import type {
  Callee,
  Declaration,
  Element,
  Expression,
  Field,
  FunctionShape,
  Handler,
  Lowering,
  Origin,
  Parameter,
  PatternDefault,
  Row,
  Site,
  Statement,
} from "@suss/values";
import type {
  BindingElement,
  Block,
  CaseClause,
  DefaultClause,
  FunctionExpression,
  FunctionLikeDeclaration,
  Identifier,
  ObjectBindingPattern,
  ParameterDeclaration,
  SwitchStatement,
  TryStatement,
} from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

const ASSIGNMENT_OPERATORS = new Set([
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "??=",
  "||=",
  "&&=",
]);

export interface LoweringOptions {
  readonly resolution?: ResolutionStore;
  readonly rows: readonly Row[];
}

export function typescriptLowering(options: LoweringOptions): Lowering<Node> {
  const { resolution, rows } = options;
  const rowModules = [
    ...new Set(
      rows.flatMap((row) => (row.kind === "callee" ? [row.origin.module] : [])),
    ),
  ];
  const mutatedByRoot = new Map<Node, Set<string>>();

  const originOf = (callee: Node): Origin | null => {
    const chain = memberChainOf(callee);
    if (chain === null) {
      return null;
    }
    const name = chain.names[chain.names.length - 1] ?? null;
    if (name === null) {
      return null;
    }
    const origins = resolution?.importOriginsOf(chain.root, rowModules) ?? [];
    const first = origins[0];
    if (first !== undefined) {
      return { module: first.module, name };
    }
    // A lib declaration such as `encodeURIComponent` resolves too, but
    // only a callable with a body is the project's own.
    const target = resolution?.resolveCallable(callee) ?? null;
    const local = target !== null && hasBody(target);
    if (chain.names.length > 1 || local) {
      return null;
    }
    return { module: "global", name };
  };

  return {
    expression: (node) => expressionOf(peelValue(node), originOf),
    statement: statementOf,
    siteOf,
    functionOf,
    writtenTo: (node, site) => {
      if (resolution === undefined) {
        return null;
      }
      const read = peelValue(node);
      if (startsAtDefaultedParameter(read)) {
        return null;
      }

      // Nothing can write to an enum or one of its members, so the store
      // has nothing to find, and its declared type is the value.
      const enumRead = enumDeclarationsOf(read);
      if (enumRead !== null) {
        noteDeclaringFiles(enumRead);
        return null;
      }

      if (site !== undefined) {
        return resolution.resolveEvaluatedValueUnder(read, site);
      }
      const written = resolution.resolveEvaluatedValue(read);
      // Where the read may have one of several values, the one object among
      // them that the store knows isn't the answer.
      return written !== null || resolution.resolveEachWritten(read).length > 0
        ? written
        : resolution.resolveObject(read);
    },
    writesBehind: (read) => resolution?.writesBehind(peelValue(read)) ?? null,
    ownerOf,
    isTakenFromCaller: (node) =>
      resolution?.isTakenFromCaller(peelValue(node)) === true,
    defaultBehind: (node) => defaultBehind(peelValue(node)),
    callable: (node) => {
      const call = peelValue(node);
      if (
        resolution === undefined ||
        (!Node.isCallExpression(call) && !Node.isNewExpression(call))
      ) {
        return null;
      }
      const target = resolution.resolveCallable(call.getExpression());
      return target !== null && Node.isFunctionLikeDeclaration(target)
        ? target
        : null;
    },
    mutatedInNestedFunction: (root, name) => {
      let mutated = mutatedByRoot.get(root);
      if (mutated === undefined) {
        mutated = namesMutatedInNestedFunctions(root);
        mutatedByRoot.set(root, mutated);
      }
      return mutated.has(name);
    },
    failsAt,
    leavesArgumentsAlone: (node) =>
      leavesArgumentsAlone(peelValue(node), resolution),
    fieldsSpreadMaySet,
    freeNamesOf,
    holeNameOf: placeholderName,
    mayBeEnvironment: (node) => {
      const read = peelValue(node);
      const isRead =
        Node.isIdentifier(read) ||
        Node.isPropertyAccessExpression(read) ||
        Node.isElementAccessExpression(read);
      return isRead && resolution?.hasEnvironment === true
        ? () => resolution.comesFromEnvironment(read)
        : null;
    },
    declaredValueOf: (node) => declaredValueOf(peelValue(node)),
    truthiness: javascriptTruthiness,
    constantText: javascriptConstantText,
    rows,
    reads: fileReads,
  };
}

/**
 * Whether a name, or a read off one, starts at a name a destructured
 * parameter binds with a default. The facts say nothing of what callers
 * pass for it, so through them the default looks like its only value.
 */
function startsAtDefaultedParameter(value: Node): boolean {
  const element = defaultedElementAt(value);
  return element !== null && Node.isParameterDeclaration(takenApartBy(element));
}

/** The part of a pattern that binds the name a read starts at, when it has a default. */
function defaultedElementAt(value: Node): BindingElement | null {
  const root = memberChainOf(value)?.root;
  const [declared] =
    root === undefined ? [] : (referencedSymbol(root)?.getDeclarations() ?? []);
  return Node.isBindingElement(declared) &&
    declared.getInitializer() !== undefined
    ? declared
    : null;
}

function defaultBehind(read: Node): PatternDefault<Node> | null {
  const element = defaultedElementAt(read);
  if (element === null) {
    return null;
  }
  const owner = element.getParent().getParent();
  return {
    from: Node.isVariableDeclaration(owner)
      ? (owner.getInitializer() ?? null)
      : null,
    field: propertyTakenBy(element),
  };
}

/**
 * The declarations behind a read of an enum, as `Code` in `Code.GONE` is,
 * or of one of its members, written `Code.GONE` or `Code["GONE"]`. Null
 * for a read of anything else.
 */
function enumDeclarationsOf(read: Node): Node[] | null {
  const name = memberNameOf(read);
  if (name === undefined) {
    return null;
  }
  const symbol = referencedSymbol(name);
  const declarations =
    (symbol?.isAlias() === true
      ? symbol.getAliasedSymbol()
      : symbol
    )?.getDeclarations() ?? [];
  return declarations.length > 0 &&
    declarations.every(
      (one) => Node.isEnumDeclaration(one) || Node.isEnumMember(one),
    )
    ? declarations
    : null;
}

/** The node the checker resolves a name or a member read by: the name itself, the name after the dot, or a literal key. */
function memberNameOf(read: Node): Node | undefined {
  if (Node.isIdentifier(read)) {
    return read;
  }
  if (Node.isPropertyAccessExpression(read)) {
    return read.getNameNode();
  }
  const key = Node.isElementAccessExpression(read)
    ? read.getArgumentExpression()
    : undefined;
  return Node.isStringLiteral(key) ? key : undefined;
}

/** The value the checker works out for the enum member a read is, or undefined for a computed member or any other read. */
function enumMemberValueOf(
  read: Node,
): { value: string | number; member: Node } | undefined {
  // The object goes first, since its name is cheaper to look up than a
  // member of its type, and most member reads are not of an enum.
  if (
    (!Node.isPropertyAccessExpression(read) &&
      !Node.isElementAccessExpression(read)) ||
    enumDeclarationsOf(read.getExpression()) === null
  ) {
    return undefined;
  }
  const [member, ...others] = enumDeclarationsOf(read) ?? [];
  if (!Node.isEnumMember(member) || others.length > 0) {
    return undefined;
  }
  const value = member.getValue();
  return value === undefined ? undefined : { value, member };
}

/**
 * Records each project file an enum read takes its value from. Nothing
 * else ties the reading file to the declaring one, so without it a cached
 * summary would keep an enum value that has since changed.
 */
function noteDeclaringFiles(declarations: readonly Node[]): void {
  for (const declaration of declarations) {
    const file = declaration.getSourceFile();
    if (!isInExternalCode(file)) {
      recordFileDependency(file.getFilePath());
    }
  }
}

/** The function or file a name is declared in, or null for one with no declaration. */
function ownerOf(read: Node): Node | null {
  const name = peelValue(read);
  const [declared] = Node.isIdentifier(name)
    ? (referencedSymbol(name)?.getDeclarations() ?? [])
    : [];
  return (
    declared?.getAncestors().find(isRoot) ??
    (Node.isSourceFile(declared) ? declared : null)
  );
}

/** The statement a write is, or null for one inside an expression or a pattern, which a run doesn't read. */
export function assignmentStatementOf(written: Node): Node | null {
  const assignment = climbSyntax(written).getParent();
  const statement =
    assignment === undefined ? undefined : climbSyntax(assignment).getParent();
  if (!Node.isExpressionStatement(statement)) {
    return null;
  }
  const lowered = statementOf(statement);
  return lowered.kind === "assign" && peelSyntax(lowered.target) === written
    ? statement
    : null;
}

/**
 * The clauses of a `switch` the engine reads as arms. An empty clause
 * falls into the next one, so it is no arm of its own, unless it is the
 * last.
 */
export function switchArms(
  node: SwitchStatement,
): (CaseClause | DefaultClause)[] {
  const clauses = node.getClauses();
  return clauses.filter(
    (clause, at) =>
      clause.getStatements().length > 0 || at === clauses.length - 1,
  );
}

/** Whether a clause with statements runs on into the next one. */
export function fallsThrough(node: SwitchStatement): boolean {
  return switchArms(node)
    .slice(0, -1)
    .some((clause) => {
      const end = endOfClause(clause);
      return end === undefined || !ENDS_CLAUSE.has(end.getKind());
    });
}

/** The statement a clause ends on, through a block written around its statements. */
export function endOfClause(
  clause: CaseClause | DefaultClause | Block,
): Node | undefined {
  const last = clause.getStatements().at(-1);
  return Node.isBlock(last) ? endOfClause(last) : last;
}

const ENDS_CLAUSE = new Set([
  SyntaxKind.BreakStatement,
  SyntaxKind.ReturnStatement,
  SyntaxKind.ThrowStatement,
  SyntaxKind.ContinueStatement,
]);

/** The name a hole takes for an expression nothing could read. */
export function placeholderName(expr: Node): string {
  if (Node.isIdentifier(expr)) {
    return expr.getText();
  }
  if (Node.isPropertyAccessExpression(expr)) {
    return expr.getName();
  }
  return "param";
}

function expressionOf(
  node: Node,
  originOf: (callee: Node) => Origin | null,
): Expression<Node> {
  if (
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node)
  ) {
    return { kind: "literal", value: node.getLiteralValue() };
  }
  if (Node.isNumericLiteral(node)) {
    return { kind: "literal", value: node.getLiteralValue() };
  }
  if (Node.isTrueLiteral(node)) {
    return { kind: "literal", value: true };
  }
  if (Node.isFalseLiteral(node)) {
    return { kind: "literal", value: false };
  }
  if (Node.isNullLiteral(node)) {
    return { kind: "literal", value: null };
  }
  if (writesUndefined(node)) {
    return { kind: "literal", value: undefined };
  }
  // A member the checker works out a value for has it wherever it is
  // read, so a run doesn't need the statements before the read.
  const enumMember = enumMemberValueOf(node);
  if (enumMember !== undefined) {
    noteDeclaringFiles([enumMember.member]);
    return { kind: "literal", value: enumMember.value };
  }
  if (Node.isIdentifier(node)) {
    return { kind: "name", text: node.getText(), ...variableOf(node) };
  }
  // A name, so a member read off it goes to the facts when the engine
  // has no object to index, which is where a field the constructor set
  // is answered.
  if (Node.isThisExpression(node)) {
    return { kind: "name", text: "this" };
  }
  if (Node.isTemplateExpression(node)) {
    return {
      kind: "template",
      parts: [
        { text: node.getHead().getLiteralText() },
        ...node
          .getTemplateSpans()
          .flatMap((span) => [
            { expression: span.getExpression() },
            { text: span.getLiteral().getLiteralText() },
          ]),
      ],
    };
  }
  if (Node.isPropertyAccessExpression(node)) {
    return {
      kind: "member",
      object: node.getExpression(),
      name: node.getName(),
    };
  }
  if (Node.isElementAccessExpression(node)) {
    const index = node.getArgumentExpression();
    return index === undefined
      ? { kind: "opaque" }
      : { kind: "element", object: node.getExpression(), index };
  }
  if (Node.isArrayLiteralExpression(node)) {
    return { kind: "array", items: node.getElements().map(elementOf) };
  }
  if (Node.isObjectLiteralExpression(node)) {
    return { kind: "record", fields: node.getProperties().flatMap(fieldOf) };
  }
  if (Node.isCallExpression(node) || Node.isNewExpression(node)) {
    if (givesAssignedObject(node)) {
      return {
        kind: "record",
        fields: node.getArguments().map((arg) => ({
          kind: "spread",
          node: arg,
        })),
      };
    }
    return {
      kind: "call",
      callee: calleeOf(node.getExpression(), originOf),
      args: node.getArguments().map(elementOf),
      constructs: Node.isNewExpression(node),
    };
  }
  if (Node.isBinaryExpression(node)) {
    const operator = node.getOperatorToken().getText();
    return ASSIGNMENT_OPERATORS.has(operator)
      ? { kind: "opaque" }
      : {
          kind: "operator",
          operator,
          operands: [node.getLeft(), node.getRight()],
        };
  }
  if (Node.isPrefixUnaryExpression(node)) {
    const operator = node.getOperatorToken();
    return operator === SyntaxKind.ExclamationToken
      ? { kind: "operator", operator: "!", operands: [node.getOperand()] }
      : { kind: "opaque" };
  }
  if (Node.isConditionalExpression(node)) {
    return {
      kind: "conditional",
      condition: node.getCondition(),
      whenTrue: node.getWhenTrue(),
      whenFalse: node.getWhenFalse(),
    };
  }
  if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) {
    return { kind: "function", node };
  }
  return { kind: "opaque" };
}

/**
 * Whether the value of `Object.assign(target, ...sources)` is used here,
 * which has the fields of a literal that spreads them all. As a statement
 * it only changes its target, as a call the engine can't follow may.
 */
function givesAssignedObject(call: Node): boolean {
  if (
    !Node.isCallExpression(call) ||
    Node.isExpressionStatement(call.getParent())
  ) {
    return false;
  }
  const callee = peelValue(call.getExpression());
  return (
    Node.isPropertyAccessExpression(callee) &&
    callee.getText() === OBJECT_ASSIGN.name &&
    globalNameOf(callee) === OBJECT_ASSIGN.name
  );
}

function elementOf(node: Node): Element<Node> {
  return Node.isSpreadElement(node)
    ? { kind: "spread", node: node.getExpression() }
    : { kind: "value", node };
}

function fieldOf(property: Node): Field<Node>[] {
  if (Node.isSpreadAssignment(property)) {
    return [{ kind: "spread", node: property.getExpression() }];
  }
  if (Node.isShorthandPropertyAssignment(property)) {
    const nameNode = property.getNameNode();
    return [{ kind: "field", name: nameNode.getText(), value: nameNode }];
  }
  // A method or an accessor is a field too, with a value the engine
  // can't read.
  const member =
    Node.isPropertyAssignment(property) ||
    Node.isMethodDeclaration(property) ||
    Node.isGetAccessorDeclaration(property) ||
    Node.isSetAccessorDeclaration(property)
      ? property
      : null;
  if (member === null) {
    return [];
  }
  const value = Node.isPropertyAssignment(member)
    ? member.getInitializer()
    : member;
  if (value === undefined) {
    return [];
  }
  const nameNode = member.getNameNode();
  if (Node.isComputedPropertyName(nameNode)) {
    return [{ kind: "computed", name: nameNode.getExpression(), value }];
  }
  const name =
    Node.isStringLiteral(nameNode) || Node.isNumericLiteral(nameNode)
      ? String(nameNode.getLiteralValue())
      : nameNode.getText();
  return [{ kind: "field", name, value }];
}

function calleeOf(
  expression: Node,
  originOf: (callee: Node) => Origin | null,
): Callee<Node> {
  const callee = peelValue(expression);
  if (Node.isPropertyAccessExpression(callee)) {
    return {
      receiver: callee.getExpression(),
      name: callee.getName(),
      origin: () => originOf(callee),
    };
  }
  if (Node.isIdentifier(callee)) {
    return {
      receiver: null,
      name: callee.getText(),
      origin: () => originOf(callee),
    };
  }
  return { receiver: null, name: null, origin: () => null };
}

/** `a.b.c` as its root identifier and the names read off it, in order. */
function memberChainOf(node: Node): { root: Node; names: string[] } | null {
  const names: string[] = [];
  let current = peelValue(node);
  while (Node.isPropertyAccessExpression(current)) {
    names.unshift(current.getName());
    current = peelValue(current.getExpression());
  }
  if (!Node.isIdentifier(current)) {
    return null;
  }
  return { root: current, names: [current.getText(), ...names] };
}

/** What a statement does, as the engine runs it. */
export function statementOf(node: Node): Statement<Node> {
  if (Node.isVariableStatement(node)) {
    return {
      kind: "declare",
      bindings: node
        .getDeclarationList()
        .getDeclarations()
        .flatMap((declaration) =>
          declarationsOf(
            declaration.getNameNode(),
            declaration.getInitializer() ?? null,
          ),
        ),
    };
  }
  if (Node.isExpressionStatement(node)) {
    const expression = peelValue(node.getExpression());
    if (Node.isBinaryExpression(expression)) {
      const operator = expression.getOperatorToken().getText();
      if (ASSIGNMENT_OPERATORS.has(operator)) {
        return {
          kind: "assign",
          target: expression.getLeft(),
          operator: operator === "=" ? null : operator.slice(0, -1),
          value: expression.getRight(),
        };
      }
    }
    return { kind: "expression", value: node.getExpression() };
  }
  if (Node.isIfStatement(node)) {
    const otherwise = node.getElseStatement();
    return {
      kind: "branch",
      condition: node.getExpression(),
      arms: [
        armOf(node.getThenStatement()),
        otherwise === undefined ? [] : armOf(otherwise),
      ],
    };
  }
  if (Node.isSwitchStatement(node)) {
    return {
      kind: "branch",
      condition: null,
      arms: switchArms(node).map((clause) => clause.getStatements()),
    };
  }
  if (Node.isIterationStatement(node)) {
    return { kind: "loop", body: armOf(node.getStatement()) };
  }
  if (Node.isReturnStatement(node)) {
    return { kind: "return", value: node.getExpression() ?? null };
  }
  if (Node.isThrowStatement(node)) {
    return { kind: "throw" };
  }
  if (Node.isBlock(node)) {
    return { kind: "block", body: node.getStatements() };
  }
  if (Node.isTryStatement(node)) {
    return {
      kind: "try",
      steps: node.getTryBlock().getStatements(),
      handlers: handlersOf(node),
      otherwise: [],
      cleanup: node.getFinallyBlock()?.getStatements() ?? [],
    };
  }
  // The name a `catch` gives its error, as the first step of its handler.
  if (Node.isVariableDeclaration(node)) {
    return {
      kind: "declare",
      bindings: declarationsOf(node.getNameNode(), null),
    };
  }
  return { kind: "opaque" };
}

function handlersOf(node: TryStatement): Handler<Node>[] {
  const clause = node.getCatchClause();
  if (clause === undefined) {
    return [];
  }
  const caught = clause.getVariableDeclaration();
  return [
    {
      takes: { kind: "every" },
      steps: [
        ...(caught === undefined ? [] : [caught]),
        ...clause.getBlock().getStatements(),
      ],
    },
  ];
}

/** Whether a `try` with a `catch` in the same function surrounds the statement. */
export function caughtInSameFunction(node: Node): boolean {
  return catchesAround(node, isRoot).length > 0;
}

/** The statements of an `if` arm or a loop body, braced or not. */
function armOf(statement: Node): readonly Node[] {
  return Node.isBlock(statement) ? statement.getStatements() : [statement];
}

/** One name a statement declares, and what it's given there. */
export function declarationOf(
  name: Identifier,
  value: Node | null,
): Declaration<Node> {
  const declaration = { name: name.getText(), ...variableOf(name), value };
  return value === null ? declaration : { ...declaration, at: name };
}

/**
 * The names of a declaration. One with a default, or taken by a key the
 * source works out, has no value here. `takenFrom` is only for a name the
 * outermost pattern takes, since that one is read straight off the value.
 */
function declarationsOf(
  nameNode: Node,
  value: Node | null,
  takes: readonly string[] = [],
  takenFrom: Node | null = null,
): Declaration<Node>[] {
  if (Node.isIdentifier(nameNode)) {
    return [{ ...declarationOf(nameNode, value), takes, takenFrom }];
  }
  if (
    !Node.isObjectBindingPattern(nameNode) &&
    !Node.isArrayBindingPattern(nameNode)
  ) {
    return [];
  }
  return nameNode.getElements().flatMap((element) => {
    if (!Node.isBindingElement(element)) {
      return [];
    }
    const part =
      element.getInitializer() === undefined ? partTakenBy(element) : null;
    return declarationsOf(
      element.getNameNode(),
      part === null ? null : value,
      part === null ? takes : [...takes, part],
      takes.length === 0 ? value : null,
    );
  });
}

function variableOf(name: Identifier): Pick<Declaration<Node>, "variable"> {
  const variable = innerVariableOf(name);
  return variable === undefined ? {} : { variable };
}

function isRoot(node: Node): boolean {
  return Node.isSourceFile(node) || Node.isFunctionLikeDeclaration(node);
}

/** Whether a block is a statement of its own rather than the body of something. */
function isStandaloneBlock(node: Node): boolean {
  const parent = node.getParent();
  return (
    parent !== undefined &&
    (Node.isBlock(parent) ||
      Node.isSourceFile(parent) ||
      Node.isModuleBlock(parent) ||
      Node.isCaseClause(parent) ||
      Node.isDefaultClause(parent))
  );
}

function isPathStatement(node: Node): boolean {
  if (Node.isBlock(node)) {
    return isStandaloneBlock(node);
  }
  return Node.isStatement(node) && !Node.isFunctionDeclaration(node);
}

function siteOf(node: Node): Site<Node> | null {
  return siteUnder(node, isRoot);
}

/** The code of its own that a node is in, and the statements that lead to it there. */
export function siteUnder(
  node: Node,
  isRoot: (node: Node) => boolean,
): Site<Node> | null {
  const path: Node[] = [];
  let current: Node = node;
  for (;;) {
    const parent = current.getParent();
    if (parent === undefined) {
      return null;
    }
    if (isPathStatement(current)) {
      path.unshift(current);
    }
    if (isRoot(parent)) {
      return { root: parent, path };
    }
    current = parent;
  }
}

/** Each name a function's parameters bind, with the default written for it, as the evaluator binds them. */
export function declaredParameters(
  fn: FunctionLikeDeclaration,
): readonly Parameter<Node>[] {
  return fn.getParameters().flatMap(parametersOf);
}

function functionOf(node: Node): FunctionShape<Node> | null {
  if (Node.isSourceFile(node)) {
    return { parameters: [], body: node.getStatements() };
  }
  return Node.isFunctionLikeDeclaration(node) ? functionShapeOf(node) : null;
}

/** A function of any kind that has a body, a function expression among them. */
export type FunctionNode = Node &
  (FunctionLikeDeclaration | FunctionExpression);

export function functionShapeOf(fn: FunctionNode): FunctionShape<Node> | null {
  const parameters = fn.getParameters().flatMap(parametersOf);
  const body = Node.isBodied(fn)
    ? fn.getBody()
    : Node.isBodyable(fn)
      ? fn.getBody()
      : undefined;
  // A declaration without a body says nothing about what a call is
  // worth; run as an empty body it would spell the result "undefined".
  if (body === undefined) {
    return null;
  }
  return Node.isBlock(body)
    ? { parameters, body: body.getStatements() }
    : { parameters, body: { expression: body } };
}

/**
 * The names one parameter binds. A plain name binds itself. An object
 * binding pattern binds one name per property, and each name says which
 * properties to read off the argument, so a call site can fill them.
 * An array pattern binds nothing, since the evaluator reads a property
 * by name. The position of the argument comes with each entry, because
 * a pattern that binds two names shifts every parameter after it.
 */
function parametersOf(
  parameter: ParameterDeclaration,
  position: number,
): Parameter<Node>[] {
  const nameNode = parameter.getNameNode();
  if (parameter.isRestParameter()) {
    return restNames(nameNode, position, parameter);
  }
  if (Node.isIdentifier(nameNode)) {
    return [
      {
        name: nameNode.getText(),
        default: parameter.getInitializer() ?? null,
        position,
        at: parameter,
      },
    ];
  }
  if (!Node.isObjectBindingPattern(nameNode)) {
    return [];
  }
  // `{ a, b } = {}`: a call that passes nothing has the names read off
  // the pattern's own default.
  const patternDefault = parameter.getInitializer();
  return destructuredNames(nameNode, position, []).map((entry) =>
    patternDefault === undefined ? entry : { ...entry, patternDefault },
  );
}

/** What `...args` binds. Each name in `...[url, method]` is one argument of its own. */
function restNames(
  nameNode: Node,
  position: number,
  at: Node = nameNode,
): Parameter<Node>[] {
  if (Node.isIdentifier(nameNode)) {
    const name = nameNode.getText();
    return [{ name, default: null, position, rest: "byPosition", at }];
  }
  if (!Node.isArrayBindingPattern(nameNode)) {
    return [];
  }
  return nameNode.getElements().flatMap((element, index) => {
    if (!Node.isBindingElement(element)) {
      return [];
    }
    const inside = element.getNameNode();
    if (element.getDotDotDotToken() !== undefined) {
      return restNames(inside, position + index);
    }
    return Node.isIdentifier(inside)
      ? [
          {
            name: inside.getText(),
            default: element.getInitializer() ?? null,
            position: position + index,
            at: inside,
          },
        ]
      : [];
  });
}

function destructuredNames(
  pattern: ObjectBindingPattern,
  position: number,
  prefix: readonly string[],
): Parameter<Node>[] {
  return pattern.getElements().flatMap((element) => {
    const property = propertyTakenBy(element);
    if (property === null) {
      return [];
    }
    const path = [...prefix, property];
    const nameNode = element.getNameNode();
    if (Node.isIdentifier(nameNode)) {
      return [
        {
          name: nameNode.getText(),
          default: element.getInitializer() ?? null,
          position,
          path,
          at: nameNode,
        },
      ];
    }
    return Node.isObjectBindingPattern(nameNode) &&
      element.getInitializer() === undefined
      ? destructuredNames(nameNode, position, path)
      : [];
  });
}

/** The names a function nested somewhere under `root` writes to or mutates. */
function namesMutatedInNestedFunctions(root: Node): Set<string> {
  const mutated = new Set<string>();
  root.forEachDescendant((descendant) => {
    const written = writtenNameOf(descendant);
    if (written !== null && enclosingRootOf(descendant) !== root) {
      mutated.add(written);
    }
  });
  return mutated;
}

function writtenNameOf(node: Node): string | null {
  if (Node.isBinaryExpression(node)) {
    const target = peelValue(node.getLeft());
    return ASSIGNMENT_OPERATORS.has(node.getOperatorToken().getText()) &&
      Node.isIdentifier(target)
      ? target.getText()
      : null;
  }
  if (
    Node.isPostfixUnaryExpression(node) ||
    Node.isPrefixUnaryExpression(node)
  ) {
    const operand = peelValue(node.getOperand());
    return Node.isIdentifier(operand) ? operand.getText() : null;
  }
  if (Node.isCallExpression(node)) {
    const callee = peelValue(node.getExpression());
    if (!Node.isPropertyAccessExpression(callee)) {
      return null;
    }
    const receiver = peelValue(callee.getExpression());
    // Arrays are the one built-in the engine models, so Map and Set writes need no entry.
    return ARRAY_RECEIVER_WRITES.has(callee.getName()) &&
      Node.isIdentifier(receiver)
      ? receiver.getText()
      : null;
  }
  return null;
}

function enclosingRootOf(node: Node): Node | undefined {
  let current = node.getParent();
  while (current !== undefined && !isRoot(current)) {
    current = current.getParent();
  }
  return current;
}

/** The names a function reads that it does not declare itself. */
function freeNamesOf(fn: Node): readonly string[] {
  const declared = new Set<string>();
  const read = new Set<string>();
  fn.forEachDescendant((descendant) => {
    if (!Node.isIdentifier(descendant)) {
      return;
    }
    const parent = descendant.getParent();
    if (
      Node.isPropertyAccessExpression(parent) &&
      parent.getNameNode() === descendant
    ) {
      return;
    }
    if (
      Node.isVariableDeclaration(parent) ||
      Node.isParameterDeclaration(parent) ||
      Node.isBindingElement(parent) ||
      Node.isFunctionDeclaration(parent)
    ) {
      declared.add(descendant.getText());
      return;
    }
    if (
      Node.isPropertyAssignment(parent) &&
      parent.getNameNode() === descendant
    ) {
      return;
    }
    read.add(descendant.getText());
  });
  return [...read].filter((name) => !declared.has(name));
}
