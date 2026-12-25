/**
 * What each TypeScript expression is in a body. `a ?? b`, `a?.b` and the
 * others with a branch in them are written out as steps, and what's left
 * is a read of the variable they write.
 */

import { ts } from "ts-morph";

import { testValue } from "@suss/resolution/body";

import { assignment, changeByOne } from "./assignments.js";
import { callOf, newCall, tagged } from "./calls.js";
import { isChain, throughChain } from "./chains.js";
import { elementMade, fragmentMade } from "./elements.js";
import {
  classValue,
  decorated,
  functionValue,
  namedValue,
} from "./functions.js";
import {
  accessOf,
  elementAt,
  literal,
  operator,
  spreadOf,
  undefinedAt,
  unknown,
  withoutSpread,
} from "./members.js";
import {
  changesItsOperand,
  isAssignment,
  nameOfMember,
  operandsOf,
  RECEIVER,
  withoutTypes,
} from "./syntax.js";
import { goesOnAfter, keyOfField } from "./targets.js";
import { isComparison, testOf } from "./tests.js";

import type {
  Expression,
  Field,
  GiveOut,
  Spread,
  Test,
} from "@suss/resolution/body";
import type { Making } from "./making.js";

const Kind = ts.SyntaxKind;

type Reads<Result> = (node: ts.Node, making: Making) => Result;

export function expressionOf(node: ts.Expression, making: Making): Expression {
  if (isChain(node)) {
    return chainValue(node, making);
  }
  const read = EXPRESSIONS.get(node.kind);
  return read === undefined ? anyPartOf(node, making) : read(node, making);
}

/** Whether the table says how a kind of expression is read. */
export const isExpressionKind = (kind: ts.SyntaxKind): boolean =>
  EXPRESSIONS.has(kind);

/** An entry for the nodes `read` takes, which are all of the kind it's listed under. */
function entry<T extends ts.Node, Result>(
  kind: ts.SyntaxKind,
  read: (node: T, making: Making) => Result,
): [ts.SyntaxKind, Reads<Result>] {
  return [kind, read as Reads<Result>];
}

/** Syntax without an entry. Each value in it may be read or not. */
function anyPartOf(node: ts.Node, making: Making): Expression {
  const parts: Expression[] = [];
  ts.forEachChild(node, (child) => {
    if (isExpressionKind(child.kind)) {
      parts.push(making.withoutSteps(child as ts.Expression));
    }
  });
  return unknown(node, making, parts);
}

const text = (node: ts.StringLiteralLike, making: Making): Expression =>
  literal(node, making, "text", node.text);

const inside = (node: ts.Expression, making: Making): Expression =>
  making.expression(withoutTypes(node));

const EXPRESSIONS: ReadonlyMap<ts.SyntaxKind, Reads<Expression>> = new Map<
  ts.SyntaxKind,
  Reads<Expression>
>([
  // Names and members.
  entry(Kind.Identifier, nameRead),
  entry(Kind.ThisKeyword, (node, making) =>
    making.readAt(making.file.variableOf(RECEIVER, making.scope), node),
  ),
  entry(Kind.SuperKeyword, (node, making) => ({
    kind: "super",
    ...making.at(node),
    after: null,
  })),
  entry(
    Kind.PropertyAccessExpression,
    (node: ts.PropertyAccessExpression, making) =>
      accessOf(node, making.expression(node.expression), making),
  ),
  entry(
    Kind.ElementAccessExpression,
    (node: ts.ElementAccessExpression, making) => {
      const [object, index] = making.inOrder([
        node.expression,
        node.argumentExpression,
      ]);
      return elementAt(node, object as Expression, index as Expression, making);
    },
  ),
  entry(Kind.MetaProperty, (node: ts.MetaProperty, making) =>
    node.keywordToken === Kind.ImportKeyword
      ? {
          kind: "member",
          ...making.at(node),
          object: importRead(node, making),
          name: node.name.text,
        }
      : unknown(node, making),
  ),

  // Values.
  entry(Kind.StringLiteral, text),
  entry(Kind.NoSubstitutionTemplateLiteral, text),
  entry(Kind.TemplateExpression, template),
  entry(Kind.NumericLiteral, (node: ts.NumericLiteral, making) =>
    literal(node, making, "number", node.text),
  ),
  // `10n` isn't equal to `10`, and a body has no value for it.
  entry(Kind.BigIntLiteral, (node, making) => unknown(node, making)),
  entry(
    Kind.RegularExpressionLiteral,
    (node: ts.RegularExpressionLiteral, making) =>
      literal(node, making, "pattern", node.text),
  ),
  entry(Kind.TrueKeyword, (node, making) =>
    literal(node, making, "boolean", "true"),
  ),
  entry(Kind.FalseKeyword, (node, making) =>
    literal(node, making, "boolean", "false"),
  ),
  entry(Kind.NullKeyword, (node, making) =>
    literal(node, making, "nothing", "null"),
  ),
  entry(Kind.OmittedExpression, undefinedAt),
  entry(Kind.ArrayLiteralExpression, listOf),
  entry(Kind.ObjectLiteralExpression, recordOf),

  // Functions, classes and elements.
  entry(Kind.ArrowFunction, functionValue),
  entry(Kind.FunctionExpression, (node: ts.FunctionExpression, making) =>
    namedValue(node, () => functionValue(node, making), making),
  ),
  entry(Kind.ClassExpression, (node: ts.ClassExpression, making) =>
    namedValue(
      node,
      () => decorated(node, () => classValue(node, making), making),
      making,
    ),
  ),
  entry(Kind.JsxElement, (node: ts.JsxElement, making) =>
    elementMade(node.openingElement, node.children, making),
  ),
  entry(Kind.JsxSelfClosingElement, (node: ts.JsxSelfClosingElement, making) =>
    elementMade(node, [], making),
  ),
  entry(Kind.JsxFragment, fragmentMade),

  // Calls.
  entry(Kind.CallExpression, (node: ts.CallExpression, making) => {
    const callee = making.expression(withoutTypes(node.expression));
    return callOf(node, callee, node.arguments, making);
  }),
  entry(Kind.NewExpression, newCall),
  entry(Kind.TaggedTemplateExpression, tagged),
  entry(Kind.ImportKeyword, importRead),

  // Operators.
  entry(Kind.ParenthesizedExpression, inside),
  entry(Kind.AsExpression, inside),
  entry(Kind.SatisfiesExpression, inside),
  entry(Kind.NonNullExpression, inside),
  entry(Kind.TypeAssertionExpression, inside),
  entry(Kind.ExpressionWithTypeArguments, inside),
  entry(Kind.BinaryExpression, binary),
  entry(Kind.ConditionalExpression, conditional),
  entry(Kind.PrefixUnaryExpression, prefix),
  entry(
    Kind.PostfixUnaryExpression,
    (node: ts.PostfixUnaryExpression, making) =>
      changeByOne(node, making, true) as Expression,
  ),
  entry(Kind.AwaitExpression, (node: ts.AwaitExpression, making) => ({
    kind: "wait",
    ...making.at(node),
    for: making.expression(node.expression),
  })),
  entry(Kind.TypeOfExpression, (node: ts.TypeOfExpression, making) =>
    operator(node, "typeof", [making.expression(node.expression)], making),
  ),
  entry(Kind.VoidExpression, (node: ts.VoidExpression, making) => {
    making.run(node.expression);
    return undefinedAt(node, making);
  }),
  entry(Kind.DeleteExpression, (node: ts.DeleteExpression, making) => {
    takeAway(node, making);
    return literal(node, making, "boolean", "true");
  }),
  entry(Kind.YieldExpression, (node: ts.YieldExpression, making) => {
    const into = making.temporary();
    making.push({ ...givenOut(node, making), into });
    return making.readAt(into, node);
  }),
]);

// ---------------------------------------------------------------------------
// Names and chains
// ---------------------------------------------------------------------------

/** `undefined` is a name that nothing in the file declares again, so it's written as the value. */
function nameRead(node: ts.Identifier, making: Making): Expression {
  const variable = making.file.variableOf(node.text, making.scope);
  return node.text === "undefined" && variable.declaredBy === "outside"
    ? undefinedAt(node, making)
    : making.readAt(variable, node);
}

/** The function behind `import("./x")` and the object behind `import.meta`. */
function importRead(node: ts.Node, making: Making): Expression {
  return making.readAt(making.file.variableOf("import", making.scope), node);
}

/** The value of `order?.customer.name`. */
function chainValue(node: ts.Expression, making: Making): Expression {
  const result = making.temporary();
  const step = making.added(node);
  const give = (value: Expression) =>
    making.push({
      kind: "write",
      ...step,
      to: making.readAt(result, node),
      value,
      changesValue: false,
    });
  throughChain<void>(node, making, give, (test, rest) =>
    making.push({
      kind: "if",
      ...step,
      test,
      steps: making.steps(rest),
      otherwise: making.steps(() => give(undefinedAt(node, making))),
    }),
  );
  return making.readAt(result, node);
}

// ---------------------------------------------------------------------------
// Texts, lists and records
// ---------------------------------------------------------------------------

function template(node: ts.TemplateExpression, making: Making): Expression {
  const values = making.inOrder(
    node.templateSpans.map(({ expression }) => expression),
  );
  const parts = values.flatMap((value, index) => [
    value,
    node.templateSpans[index]?.literal.text ?? "",
  ]);
  return {
    kind: "template",
    ...making.at(node),
    is: "text",
    parts: [node.head.text, ...parts].filter((part) => part !== ""),
  };
}

function listOf(node: ts.ArrayLiteralExpression, making: Making): Expression {
  const { elements } = node;
  const values = making.inOrder(elements.map(withoutSpread));
  return {
    kind: "list",
    ...making.at(node),
    is: "list",
    items: values.map((value, index) => {
      const element = elements[index] as ts.Expression;
      return ts.isSpreadElement(element)
        ? spreadOf(element, value, making)
        : value;
    }),
  };
}

/** The key of `[key]: value` runs before the value. */
function recordOf(
  node: ts.ObjectLiteralExpression,
  making: Making,
): Expression {
  const made = making.eachInOrder(
    node.properties.flatMap((property) => {
      const value = () => valueOfProperty(property, making);
      const key = workedOutKey(property, making);
      return key === null ? [value] : [key, value];
    }),
  );
  const values = made.values();
  const next = () => values.next().value as Expression;
  const fields = node.properties.map((property): Field | Spread => {
    if (property.name === undefined) {
      return spreadOf(property, next(), making);
    }
    return {
      kind: "field",
      ...making.at(property),
      key: nameOfMember(property.name) ?? next(),
      value: next(),
    };
  });
  return { kind: "record", ...making.at(node), fields };
}

/** Reads the key of a property that the source doesn't write out, or null for any other. */
function workedOutKey(
  { name }: ts.ObjectLiteralElementLike,
  making: Making,
): (() => Expression) | null {
  return name === undefined || nameOfMember(name) !== null
    ? null
    : () => keyOfField(name, making) as Expression;
}

function valueOfProperty(
  property: ts.ObjectLiteralElementLike,
  making: Making,
): Expression {
  if (ts.isPropertyAssignment(property)) {
    return making.expression(property.initializer);
  }
  if (ts.isShorthandPropertyAssignment(property)) {
    return nameRead(property.name, making);
  }
  return ts.isSpreadAssignment(property)
    ? making.expression(property.expression)
    : functionValue(property, making);
}

// ---------------------------------------------------------------------------
// Operators
// ---------------------------------------------------------------------------

function binary(node: ts.BinaryExpression, making: Making): Expression {
  if (isAssignment(node)) {
    return assignment(node, making, true) as Expression;
  }
  const { kind } = node.operatorToken;
  if (isBranch(kind)) {
    return firstOrSecond(node, making);
  }
  if (kind === Kind.CommaToken) {
    making.run(node.left);
    return making.expression(node.right);
  }
  return isComparison(kind)
    ? testValue(testOf(node, making))
    : operator(
        node,
        ts.tokenToString(kind) ?? "",
        making.inOrder(operandsOf(node)),
        making,
      );
}

/** Whether an operator runs its right side only for some values of the left one. */
const isBranch = (kind: ts.SyntaxKind): boolean =>
  kind === Kind.AmpersandAmpersandToken ||
  kind === Kind.BarBarToken ||
  kind === Kind.QuestionQuestionToken;

/** `a ?? b`, `a || b` and `a && b` give one of the two values. */
function firstOrSecond(node: ts.BinaryExpression, making: Making): Expression {
  const result = making.temporary();
  const { left, right, operatorToken } = node;
  making.writeAdded(result, making.expression(left));
  making.push({
    kind: "if",
    ...making.added(node),
    test: goesOnAfter(
      operatorToken.kind,
      left,
      making.readAt(result, left),
      making,
    ),
    steps: making.steps(() =>
      making.writeAdded(result, making.expression(right)),
    ),
    otherwise: [],
  });
  return making.readAt(result, node);
}

function conditional(
  node: ts.ConditionalExpression,
  making: Making,
): Expression {
  const result = making.temporary();
  const writes = (value: ts.Expression) =>
    making.steps(() => making.writeAdded(result, making.expression(value)));
  making.push({
    kind: "if",
    ...making.written(node),
    test: making.test(node.condition),
    steps: writes(node.whenTrue),
    otherwise: writes(node.whenFalse),
  });
  return making.readAt(result, node);
}

function prefix(node: ts.PrefixUnaryExpression, making: Making): Expression {
  if (node.operator === Kind.ExclamationToken) {
    return testValue(testOf(node, making));
  }
  if (changesItsOperand(node)) {
    return changeByOne(node, making, true) as Expression;
  }
  const value = making.expression(node.operand);
  const isNegative =
    node.operator === Kind.MinusToken &&
    value.kind === "literal" &&
    value.is === "number";
  return isNegative
    ? literal(node, making, "number", `-${value.text}`)
    : operator(node, ts.tokenToString(node.operator) ?? "", [value], making);
}

// ---------------------------------------------------------------------------
// Expressions whose value nobody uses
// ---------------------------------------------------------------------------

/** What reads differently when nobody uses the value. A branch then needs no variable for its result. */
const RUNS: ReadonlyMap<ts.SyntaxKind, Reads<void>> = new Map<
  ts.SyntaxKind,
  Reads<void>
>([
  entry(Kind.BinaryExpression, runBinary),
  entry(
    Kind.ConditionalExpression,
    (node: ts.ConditionalExpression, making) => {
      making.push({
        kind: "if",
        ...making.written(node),
        test: making.test(node.condition),
        steps: making.steps(() => making.run(node.whenTrue)),
        otherwise: making.steps(() => making.run(node.whenFalse)),
      });
    },
  ),
  entry(
    Kind.PrefixUnaryExpression,
    (node: ts.PrefixUnaryExpression, making) => {
      if (changesItsOperand(node)) {
        changeByOne(node, making, false);
        return;
      }
      making.run(node.operand);
    },
  ),
  entry(
    Kind.PostfixUnaryExpression,
    (node: ts.PostfixUnaryExpression, making) => {
      changeByOne(node, making, false);
    },
  ),
  entry(Kind.VoidExpression, (node: ts.VoidExpression, making) => {
    making.run(node.expression);
  }),
  entry(Kind.DeleteExpression, takeAway),
  entry(Kind.YieldExpression, (node: ts.YieldExpression, making) => {
    making.push(givenOut(node, making));
  }),
]);

export function runOnly(node: ts.Expression, making: Making): void {
  const at = withoutTypes(node);
  if (isChain(at)) {
    ifAllThere(at, making, (value) =>
      making.push({ kind: "run", ...making.written(node), value }),
    );
    return;
  }
  const run = RUNS.get(at.kind) ?? runValue;
  run(at, making);
}

/** `"use strict"` and a variable nobody wrote do nothing. */
function runValue(node: ts.Node, making: Making): void {
  const value = making.expression(node as ts.Expression);
  const doesNothing =
    value.kind === "literal" ||
    (value.kind === "read" && value.variable.name === null);
  if (!doesNothing) {
    making.push({ kind: "run", ...making.written(node), value });
  }
}

function runBinary(node: ts.BinaryExpression, making: Making): void {
  const { kind } = node.operatorToken;
  if (isAssignment(node)) {
    assignment(node, making, false);
    return;
  }
  if (kind === Kind.CommaToken) {
    making.run(node.left);
    making.run(node.right);
    return;
  }
  if (!isBranch(kind)) {
    runValue(node, making);
    return;
  }
  making.push({
    kind: "if",
    ...making.written(node),
    test: leftSideAsTest(node, making),
    steps: making.steps(() => making.run(node.right)),
    otherwise: [],
  });
}

/** `ok && send()` runs the right side when the left side is true, and `||` when it isn't. */
function leftSideAsTest(node: ts.BinaryExpression, making: Making): Test {
  const { left, operatorToken } = node;
  if (operatorToken.kind === Kind.QuestionQuestionToken) {
    const value = making.expression(left);
    return goesOnAfter(operatorToken.kind, left, value, making);
  }
  const test = making.test(left);
  return operatorToken.kind === Kind.AmpersandAmpersandToken
    ? test
    : { kind: "not", ...making.at(left), test };
}

/** The end of a chain, when nothing on the way to it is missing. */
function ifAllThere(
  node: ts.Expression,
  making: Making,
  last: (value: Expression) => void,
): void {
  throughChain<void>(node, making, last, (test, rest) =>
    making.push({
      kind: "if",
      ...making.added(node),
      test,
      steps: making.steps(rest),
      otherwise: [],
    }),
  );
}

function takeAway(node: ts.DeleteExpression, making: Making): void {
  const step = making.written(node);
  ifAllThere(withoutTypes(node.expression), making, (value) => {
    if (value.kind === "member" || value.kind === "element") {
      making.push({ kind: "unset", ...step, what: value });
    }
  });
}

/** `yield row` and `yield* rows` */
const givenOut = (node: ts.YieldExpression, making: Making): GiveOut => ({
  kind: "giveOut",
  ...making.written(node),
  value:
    node.expression === undefined
      ? undefinedAt(node, making)
      : making.expression(node.expression),
  each: node.asteriskToken !== undefined,
  into: null,
});
