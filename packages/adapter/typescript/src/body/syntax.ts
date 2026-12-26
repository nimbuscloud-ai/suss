/**
 * Small questions about compiler nodes that more than one part of a body
 * asks. Nothing here needs the type checker.
 */

import { ts } from "ts-morph";

import { isAssignmentOperator } from "../walk/nameWrites.js";

const Kind = ts.SyntaxKind;

/** What `this` and `arguments` are called as variables. */
export const RECEIVER = "this";
export const ARGUMENTS = "arguments";

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

/** The expression inside brackets and casts, which run nothing. */
export function withoutTypes(node: ts.Expression): ts.Expression {
  let at = node;
  while (isOnlyAround(at)) {
    at = at.expression;
  }
  return at;
}

type OnlyAround =
  | ts.ParenthesizedExpression
  | ts.NonNullExpression
  | ts.AsExpression
  | ts.SatisfiesExpression
  | ts.TypeAssertion
  | ts.ExpressionWithTypeArguments;

const isOnlyAround = (node: ts.Expression): node is OnlyAround =>
  ts.isParenthesizedExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isExpressionWithTypeArguments(node);

/**
 * The operands of `a + b + c`, which nests once for each `+`. A page of
 * texts joined that way is too deep to go into one level at a time.
 */
export function operandsOf(node: ts.BinaryExpression): ts.Expression[] {
  const operands: ts.Expression[] = [];
  let left: ts.Expression = node;
  while (
    ts.isBinaryExpression(left) &&
    left.operatorToken.kind === node.operatorToken.kind
  ) {
    operands.push(left.right);
    left = left.left;
  }
  operands.push(left);
  return operands.reverse();
}

/** `count++` and `--count` */
export const changesItsOperand = ({
  operator,
}: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): boolean =>
  operator === Kind.PlusPlusToken || operator === Kind.MinusMinusToken;

export const isAssignment = ({ operatorToken }: ts.BinaryExpression): boolean =>
  isAssignmentOperator(operatorToken.kind);

/** `total = 1`, which doesn't read `total` as `total += 1` does. */
export const isPlainAssignment = (
  node: ts.Expression,
): node is ts.AssignmentExpression<ts.EqualsToken> =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === Kind.EqualsToken;

/** `<div>` and `<svg:path>` are texts to whatever makes the elements. */
export function isBuiltInElement(name: ts.JsxTagNameExpression): boolean {
  return (
    ts.isJsxNamespacedName(name) ||
    (ts.isIdentifier(name) && /^[a-z]|-/.test(name.text))
  );
}

// ---------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------

export const decoratorsOf = (node: ts.Node): readonly ts.Decorator[] =>
  ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];

export function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false)
  );
}

export const isStatic = (member: ts.ClassElement): boolean =>
  hasModifier(member, Kind.StaticKeyword);

export const isGenerator = (node: ts.Node): boolean =>
  (ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isMethodDeclaration(node)) &&
  node.asteriskToken !== undefined;

/** Whether a list declares with `var`, so for the whole function. */
export const isVarList = (list: ts.VariableDeclarationList): boolean =>
  (list.flags & ts.NodeFlags.BlockScoped) === 0;

/** `this: Request` in a parameter list, which is only a type. */
export const isReceiverType = ({ name }: ts.ParameterDeclaration): boolean =>
  ts.isIdentifier(name) && name.text === RECEIVER;

/** `constructor(private readonly db: Database)`, which gives the object a field too. */
export const isFieldParameter = (parameter: ts.ParameterDeclaration): boolean =>
  ts.isParameterPropertyDeclaration(parameter, parameter.parent);

export const isWrittenConstructor = (
  member: ts.ClassElement,
): member is ts.ConstructorDeclaration =>
  ts.isConstructorDeclaration(member) && member.body !== undefined;

/** A method or an accessor with a body, which an overload and an abstract one don't have. */
export const isWrittenMethod = (
  member: ts.ClassElement,
): member is ts.MethodDeclaration | ts.AccessorDeclaration =>
  (ts.isMethodDeclaration(member) || ts.isAccessor(member)) &&
  member.body !== undefined;

/** The class that `extends` gives, or null. */
export function baseOf(
  node: ts.ClassLikeDeclaration,
): ts.ExpressionWithTypeArguments | null {
  const clause = node.heritageClauses?.find(
    ({ token }) => token === Kind.ExtendsKeyword,
  );
  return clause?.types[0] ?? null;
}

/** The name of a member that the source writes out, or null for `[key]`. */
export function nameOfMember(name: ts.PropertyName): string | null {
  if (!ts.isComputedPropertyName(name)) {
    return name.text;
  }
  const { expression } = name;
  return ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression)
    ? expression.text
    : null;
}

/** A name that an import gives a value, and the name the other file has for it. */
export interface ImportedName {
  readonly local: ts.Identifier;
  /** Null for the whole module. */
  readonly name: string | null;
}

/** The names an import gives a value, without its types. */
export function importedNames({
  importClause,
}: ts.ImportDeclaration): ImportedName[] {
  if (importClause === undefined || importClause.isTypeOnly) {
    return [];
  }
  const { name, namedBindings } = importClause;
  const first = name === undefined ? [] : [{ local: name, name: "default" }];
  if (namedBindings === undefined) {
    return first;
  }
  return ts.isNamespaceImport(namedBindings)
    ? [...first, { local: namedBindings.name, name: null }]
    : [
        ...first,
        ...namedBindings.elements
          .filter((element) => !element.isTypeOnly)
          .map((element) => ({
            local: element.name,
            name: (element.propertyName ?? element.name).text,
          })),
      ];
}
