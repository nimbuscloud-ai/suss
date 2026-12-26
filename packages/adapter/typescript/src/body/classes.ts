/**
 * What runs when a class is made, and what its constructor does to a new
 * object. The first values of its fields are steps of the constructor.
 */

import { ts } from "ts-morph";

import { callWith, passed } from "./calls.js";
import { decorated, functionIn, functionValue } from "./functions.js";
import { literal, undefinedAt } from "./members.js";
import {
  baseOf,
  decoratorsOf,
  isFieldParameter,
  isStatic,
  isWrittenConstructor,
  isWrittenMethod,
  nameOfMember,
  RECEIVER,
} from "./syntax.js";
import { keyOfField } from "./targets.js";

import type {
  Contents,
  Expression,
  StepPlace,
  Target,
} from "@suss/resolution/body";
import type { Making } from "./making.js";

// ---------------------------------------------------------------------------
// The class
// ---------------------------------------------------------------------------

/** A class has all its methods before the first of its static fields gets a value. */
export function stepsOfClass(
  node: ts.ClassLikeDeclaration,
  making: Making,
): void {
  if (needsConstructor(node)) {
    const { ofClass, ofConstructor } = making.file.ofClass(node);
    const variable = making.file.memberOf(ofClass.body, "constructor");
    making.push({
      kind: "write",
      ...making.added(node),
      to: making.readAt(variable, node),
      value: functionIn(node, ofConstructor, making),
      changesValue: false,
    });
  }
  for (const member of node.members) {
    if (isWrittenConstructor(member) || isWrittenMethod(member)) {
      method(member, making);
    }
  }
  for (const member of node.members) {
    if (ts.isClassStaticBlockDeclaration(member)) {
      making.ownStatements(making.file.of(member), member.body.statements);
    }

    if (ts.isPropertyDeclaration(member)) {
      staticField(member, making);
    }
  }
}

function method(
  member:
    | ts.ConstructorDeclaration
    | ts.MethodDeclaration
    | ts.AccessorDeclaration,
  making: Making,
): void {
  const variable = making.file.declaredAt(member);
  const to =
    variable !== null
      ? making.readAt(variable, member)
      : memberTarget(member, prototypeOf(member, making), making);
  making.push({
    kind: "write",
    ...making.written(member),
    to,
    value: decorated(member, () => functionValue(member, making), making),
    changesValue: false,
  });
}

/** Static members are the class's own, and `[key]() {}` goes on the object that all instances share. */
function prototypeOf(member: ts.ClassElement, making: Making): Expression {
  const receiver = receiverAt(member, making);
  return isStatic(member)
    ? receiver
    : {
        kind: "member",
        ...making.at(member),
        object: receiver,
        name: "prototype",
      };
}

const receiverAt = (node: ts.Node, making: Making): Expression =>
  making.readAt(making.file.variableOf(RECEIVER, making.scope), node);

/** `this.total`, or `this[key]` for a name that the source works out. */
function memberTarget(
  member: ts.ClassElement,
  object: Expression,
  making: Making,
): Target {
  const place = making.at(member);
  const key = member.name === undefined ? "" : keyOfField(member.name, making);
  return typeof key === "string"
    ? { kind: "member", ...place, object, name: key }
    : { kind: "element", ...place, object, index: key };
}

function staticField(member: ts.PropertyDeclaration, making: Making): void {
  if (decoratorsOf(member).length > 0) {
    const value = decorated(member, () => nameAsText(member, making), making);
    making.push({ kind: "run", ...making.added(member), value });
  }

  if (isStatic(member) && member.initializer !== undefined) {
    const value = making.expression(member.initializer);
    writeMember(member, making.written(member), value, making);
  }
}

/** What a decorator of a field gets, since there's no value yet. */
const nameAsText = (member: ts.PropertyDeclaration, making: Making) =>
  literal(
    member.name,
    making,
    "text",
    nameOfMember(member.name) ?? member.name.getText(),
  );

function writeMember(
  member: ts.PropertyDeclaration,
  step: StepPlace,
  value: Expression,
  making: Making,
): void {
  making.push({
    kind: "write",
    ...step,
    to: memberTarget(member, receiverAt(member, making), making),
    value,
    changesValue: false,
  });
}

// ---------------------------------------------------------------------------
// The constructor
// ---------------------------------------------------------------------------

const fieldsWithValues = (
  node: ts.ClassLikeDeclaration,
): ts.PropertyDeclaration[] =>
  node.members.filter(
    (member): member is ts.PropertyDeclaration =>
      ts.isPropertyDeclaration(member) &&
      !isStatic(member) &&
      member.initializer !== undefined,
  );

/** Whether a class gives its fields values and has no constructor that would do it. */
const needsConstructor = (node: ts.ClassLikeDeclaration): boolean =>
  !node.members.some(isWrittenConstructor) && fieldsWithValues(node).length > 0;

/** `constructor(...args) { super(...args); }`, with the fields after it. */
export function constructorNobodyWrote(
  node: ts.ClassLikeDeclaration,
  making: Making,
): Contents {
  const receiver = making.file.variableOf(RECEIVER, making.scope);
  const args = making.temporary();
  const isDerived = baseOf(node) !== null;
  const steps = making.steps(() => {
    if (isDerived) {
      const list = passed(node, making.readAt(args, node), making);
      const callee: Expression = {
        kind: "super",
        ...making.at(node),
        after: null,
      };
      making.push({
        kind: "run",
        ...making.added(node),
        value: callWith(node, callee, [{ ...list, kind: "list" }], making),
      });
    }
    fieldSteps(node, [], making);
    making.push({
      kind: "return",
      ...making.added(node),
      values: [undefinedAt(node, making)],
      results: [],
      from: making.scope.body,
    });
  });
  return {
    receiver,
    parameters: isDerived
      ? [
          {
            variable: args,
            takes: "otherPositions",
            position: null,
            type: null,
            decorators: [],
          },
        ]
      : [],
    returnType: null,
    steps,
  };
}

/** The statements of a constructor. An object has its fields once `super(...)` is done. */
export function stepsOfConstructor(
  node: ts.ConstructorDeclaration,
  making: Making,
): void {
  const statements = [...(node.body?.statements ?? [])];
  const after = statements.map(isSuperCall).lastIndexOf(true) + 1;
  making.declareVars();
  making.push(...making.statements(statements.slice(0, after)));
  fieldSteps(
    node.parent as ts.ClassLikeDeclaration,
    node.parameters.filter(isFieldParameter),
    making,
  );
  making.push(...making.statements(statements.slice(after)));
}

const isSuperCall = (statement: ts.Statement): boolean =>
  ts.isExpressionStatement(statement) &&
  ts.isCallExpression(statement.expression) &&
  statement.expression.expression.kind === ts.SyntaxKind.SuperKeyword;

/** The fields that parameters give, and then the ones with a value. */
function fieldSteps(
  node: ts.ClassLikeDeclaration,
  parameters: readonly ts.ParameterDeclaration[],
  making: Making,
): void {
  for (const { name } of parameters) {
    const variable = making.file.declaredAt(name);
    if (ts.isIdentifier(name) && variable !== null) {
      making.push({
        kind: "write",
        ...making.added(name),
        to: {
          kind: "member",
          ...making.at(name),
          object: receiverAt(name, making),
          name: name.text,
        },
        value: making.readAt(variable, name),
        changesValue: false,
      });
    }
  }
  making.inScope(making.file.ofClass(node).ofFields, () => {
    for (const field of fieldsWithValues(node)) {
      const value = making.expression(field.initializer as ts.Expression);
      writeMember(field, making.written(field), value, making);
    }
  });
}
