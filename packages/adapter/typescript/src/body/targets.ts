/**
 * What gets a value in TypeScript: a name, `row.total`, `rows[at]`, or a
 * pattern that takes the value apart. A declaration and an assignment
 * write their patterns differently, and mean the same.
 */

import { ts } from "ts-morph";

import { isTrue, not } from "@suss/resolution/body";

import { literal, undefinedAt } from "./members.js";
import { isPlainAssignment, nameOfMember, withoutTypes } from "./syntax.js";

import type {
  Element,
  Expression,
  Member,
  Read,
  StepPlace,
  Test,
} from "@suss/resolution/body";
import type { Making } from "./making.js";

/** Something the source writes a value to. */
type Written = ts.BindingName | ts.Expression;

/** Whether a name starts here, as after `let` and `const`. A `var` starts with its function. */
export type Starts = "here" | "before";

export function assign(
  target: Written,
  value: Expression,
  step: StepPlace,
  making: Making,
  starts: Starts = "before",
): void {
  const to = isPatternOfNames(target) ? target : withoutTypes(target);
  const pieces = piecesOf(to);
  if (pieces !== null) {
    takeApart(pieces, making.readable(value), making, starts);
    return;
  }

  if (starts === "here" && ts.isIdentifier(to)) {
    declare(to, true, making);
  }
  making.push({
    kind: "write",
    ...step,
    to: targetOf(to as ts.Expression, making),
    value,
    changesValue: false,
  });
}

/** From here on the name is a new variable. */
export function declare(
  name: ts.Identifier,
  hasValue: boolean,
  making: Making,
): void {
  const variable = making.file.declaredAt(name);
  if (variable !== null) {
    making.push({
      kind: "declare",
      ...(hasValue ? making.added(name) : making.written(name)),
      variable,
      type: null,
    });
  }
}

const isPatternOfNames = (target: Written): target is ts.BindingPattern =>
  ts.isObjectBindingPattern(target) || ts.isArrayBindingPattern(target);

// ---------------------------------------------------------------------------
// One target
// ---------------------------------------------------------------------------

/** A target that isn't a pattern. The same syntax can read it. */
export type OneTarget = Read | Member | Element;

/** The object and the key that a target needs, and the target made from them. */
export interface TargetParts {
  readonly parts: readonly (() => Expression)[];
  make(parts: readonly Expression[]): OneTarget;
}

export function partsOfTarget(
  target: ts.Expression,
  making: Making,
): TargetParts {
  if (ts.isIdentifier(target)) {
    const { file, scope } = making;
    const variable =
      file.declaredAt(target) ?? file.variableOutsideWith(target.text, scope);
    return { parts: [], make: () => making.readAt(variable, target) };
  }
  if (ts.isElementAccessExpression(target)) {
    return {
      parts: [target.expression, target.argumentExpression].map(
        (part) => () => making.expression(part),
      ),
      make: ([object, index]) => ({
        kind: "element",
        ...making.at(target),
        object: object as Expression,
        index: index as Expression,
      }),
    };
  }
  const isMember = ts.isPropertyAccessExpression(target);
  return {
    parts: [() => making.expression(isMember ? target.expression : target)],
    make: ([object]) => ({
      kind: "member",
      ...making.at(target),
      object: object as Expression,
      name: isMember ? target.name.text : "",
    }),
  };
}

export function targetOf(target: ts.Expression, making: Making): OneTarget {
  const { parts, make } = partsOfTarget(target, making);
  return make(making.eachInOrder(parts));
}

/** Whether a value only reads, so that reading it twice in a row gives the same. */
export function isPath(value: Expression): boolean {
  if (value.kind === "member") {
    return isPath(value.object);
  }
  if (value.kind === "element") {
    return isPath(value.object) && isPath(value.index);
  }
  return PLAIN.has(value.kind);
}

const PLAIN: ReadonlySet<Expression["kind"]> = new Set([
  "read",
  "literal",
  "super",
]);

/** The same path once more. Every place in a body has a number of its own, so no part is used twice. */
export function copyOf(path: Expression): Expression {
  if (path.kind === "member") {
    return { ...path, object: copyOf(path.object) };
  }
  if (path.kind === "element") {
    return {
      ...path,
      object: copyOf(path.object),
      index: copyOf(path.index),
    };
  }
  return { ...path };
}

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

/** `total: sum = 0` in a pattern. */
interface Piece {
  readonly node: ts.Node;
  readonly target: Written;
  readonly otherwise: ts.Expression | undefined;
  readonly from: From;
}

/** Which part of the value a piece gets. */
type From =
  | { readonly kind: "field"; readonly name: ts.PropertyName }
  | { readonly kind: "otherFields" }
  | { readonly kind: "element"; readonly at: number }
  | { readonly kind: "otherElements"; readonly from: number };

/** The pieces of a pattern, or null for a target that gets the whole value. */
function piecesOf(target: Written): Piece[] | null {
  if (ts.isObjectBindingPattern(target)) {
    return target.elements.map((element) => ({
      node: element,
      target: element.name,
      otherwise: element.initializer,
      from:
        element.dotDotDotToken === undefined
          ? {
              kind: "field",
              name: element.propertyName ?? (element.name as ts.Identifier),
            }
          : { kind: "otherFields" },
    }));
  }
  if (ts.isArrayBindingPattern(target)) {
    return target.elements.flatMap((element, at): Piece[] =>
      ts.isBindingElement(element)
        ? [
            {
              node: element,
              target: element.name,
              otherwise: element.initializer,
              from: elementsFrom(at, element.dotDotDotToken !== undefined),
            },
          ]
        : [],
    );
  }
  if (ts.isArrayLiteralExpression(target)) {
    return target.elements.flatMap((element, at): Piece[] => {
      if (ts.isOmittedExpression(element)) {
        return [];
      }
      return ts.isSpreadElement(element)
        ? [pieceOf(element, element.expression, elementsFrom(at, true))]
        : [pieceOf(element, element, elementsFrom(at, false))];
    });
  }
  return ts.isObjectLiteralExpression(target)
    ? target.properties.flatMap(pieceOfField)
    : null;
}

const elementsFrom = (at: number, isRest: boolean): From =>
  isRest ? { kind: "otherElements", from: at } : { kind: "element", at };

function pieceOfField(property: ts.ObjectLiteralElementLike): Piece[] {
  if (ts.isSpreadAssignment(property)) {
    return [pieceOf(property, property.expression, { kind: "otherFields" })];
  }
  if (ts.isShorthandPropertyAssignment(property)) {
    return [
      {
        node: property,
        target: property.name,
        otherwise: property.objectAssignmentInitializer,
        from: { kind: "field", name: property.name },
      },
    ];
  }
  return ts.isPropertyAssignment(property)
    ? [
        pieceOf(property, property.initializer, {
          kind: "field",
          name: property.name,
        }),
      ]
    : [];
}

/** In an assignment, `b = 1` in `[a, b = 1] = row` is a target and what it gets otherwise. */
function pieceOf(node: ts.Node, target: ts.Expression, from: From): Piece {
  return isPlainAssignment(target)
    ? { node, target: target.left, otherwise: target.right, from }
    : { node, target, otherwise: undefined, from };
}

function takeApart(
  pieces: readonly Piece[],
  value: () => Read,
  making: Making,
  starts: Starts,
): void {
  const taken: (string | Expression)[] = [];
  for (const { node, target, otherwise, from } of pieces) {
    const part = partOf(node, value(), from, taken, making);
    const step = making.written(node);
    if (otherwise === undefined) {
      assign(target, part, step, making, starts);
      continue;
    }
    if (ts.isIdentifier(target)) {
      assign(target, part, step, making, starts);
      whenLeftOut(otherwise, () => targetOf(target, making) as Read, making);
      continue;
    }
    const kept = making.readable(part);
    whenLeftOut(otherwise, kept, making);
    assign(target, kept(), step, making, starts);
  }
}

function partOf(
  node: ts.Node,
  of: Read,
  from: From,
  taken: (string | Expression)[],
  making: Making,
): Expression {
  const place = making.at(node);
  if (from.kind === "field") {
    const key = keyOfField(from.name, making);
    taken.push(typeof key === "string" ? key : copyOf(key));
    return typeof key === "string"
      ? { kind: "member", ...place, object: of, name: key }
      : { kind: "element", ...place, object: of, index: key };
  }
  if (from.kind === "element") {
    return {
      kind: "element",
      ...place,
      object: of,
      index: literal(node, making, "number", String(from.at)),
    };
  }
  return {
    kind: "rest",
    ...place,
    of,
    without:
      from.kind === "otherFields"
        ? { keys: [...taken] }
        : { atTheStart: from.from, atTheEnd: 0 },
  };
}

/** The key as a text, or as a value that can be read again. */
export function keyOfField(
  name: ts.PropertyName,
  making: Making,
): string | Expression {
  const written = nameOfMember(name);
  return written ?? making.kept(making.expression(expressionIn(name)));
}

const expressionIn = (name: ts.PropertyName): ts.Expression =>
  ts.isComputedPropertyName(name) ? name.expression : (name as ts.Expression);

/** The value a name gets when what it was given is `undefined`. */
function whenLeftOut(
  otherwise: ts.Expression,
  variable: () => Read,
  making: Making,
): void {
  making.push({
    kind: "if",
    ...making.added(otherwise),
    test: isUndefined(otherwise, variable(), making),
    steps: making.steps(() => {
      const value = making.expression(otherwise);
      making.push({
        kind: "write",
        ...making.added(otherwise),
        to: variable(),
        value,
        changesValue: false,
      });
    }),
    otherwise: [],
  });
}

export const isUndefined = (
  node: ts.Node,
  of: Expression,
  making: Making,
): Test => ({
  kind: "isEqual",
  ...making.at(node),
  of,
  to: undefinedAt(node, making),
});

/** Whether the right side of `??`, `||` or `&&` runs, by the value on the left. */
export function goesOnAfter(
  operator: ts.SyntaxKind,
  left: ts.Expression,
  value: Expression,
  making: Making,
): Test {
  if (WHEN_NOTHING.has(operator)) {
    return isNothing(left, value, making);
  }
  const isSet = isTrue(making.at(left), value);
  return WHEN_TRUE.has(operator) ? isSet : not(making.at(left), isSet);
}

const WHEN_NOTHING: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

const WHEN_TRUE: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

export const isNothing = (
  node: ts.Node,
  of: Expression,
  making: Making,
): Test => ({ kind: "isNothing", ...making.at(node), of });

export const isThere = (node: ts.Node, of: Expression, making: Making): Test =>
  not(making.at(node), isNothing(node, of, making));
