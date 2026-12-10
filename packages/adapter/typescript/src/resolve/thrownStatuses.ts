/**
 * Reads the statuses a thrown value sets, by field, so an error handler
 * that sends `err.status` can be given the status of each throw that
 * reaches it.
 *
 *   class HttpError extends Error { constructor(public status: number) { super(); } }
 *   class NotFound extends HttpError { constructor() { super(404); } }
 *   class Gone extends Error { status = 410; }
 *
 * A project class is read in the order it runs: base classes first, with
 * the `super(...)` arguments, then parameter properties, field
 * initializers and writes to `this` in the constructor. A library class
 * sets nothing the run reads. Only a whole number from 100 to 599 counts.
 */

import {
  type ClassDeclaration,
  type ConstructorDeclaration,
  type NewExpression,
  Node,
  SyntaxKind,
} from "ts-morph";

import {
  force,
  mayBeReplaced,
  mayHaveUnread,
  settledConstantOf,
  type Value,
} from "@suss/values";

import { startingValueOf } from "../facts/assignments.js";
import { evaluatedValue, evaluatedValueUnder } from "../values/evaluator.js";
import { declaredParameters } from "../values/lowering.js";
import { classNamed } from "./exceptionClasses.js";
import { thrownValueOf } from "./thrownValue.js";

import type { ResolutionStore } from "../facts/store.js";

type Fields = Record<string, number>;

/** The statuses a thrown value sets, by field, or undefined when the run didn't read any. */
export function statusFieldsOf(
  thrown: Node,
  resolution: ResolutionStore | undefined,
): Fields | undefined {
  const value = thrownValueOf(thrown);
  if (value === null) {
    return undefined;
  }
  const { made } = value;
  const fields: Fields = Node.isObjectLiteralExpression(made)
    ? {}
    : builtFields(made, resolution);
  if (Node.isObjectLiteralExpression(made)) {
    applyRecordFields(fields, made, resolution);
  }

  for (const source of value.assigned) {
    applyRecordFields(fields, source, resolution);
  }

  // `const error = new Error(); error.status = 410; throw error;`
  if (!value.fieldsKept) {
    applyRecordFields(fields, thrown, resolution);
  }
  return Object.keys(fields).length === 0 ? undefined : fields;
}

/**
 * Applies the settled fields of an object expression to `fields`. An
 * open record or a value that doesn't evaluate to a record may set any
 * earlier field, so prior entries are cleared first.
 */
function applyRecordFields(
  fields: Fields,
  source: Node,
  resolution: ResolutionStore | undefined,
): void {
  const evaluated = evaluatedValue(source, resolution);
  if (evaluated.kind !== "record") {
    clear(fields);
    return;
  }

  if (evaluated.open) {
    for (const name of Object.keys(fields)) {
      if (mayHaveUnread(evaluated, name)) {
        delete fields[name];
      }
    }
  }

  for (const [name, item] of evaluated.fields) {
    const value = force(item.value);
    if (item.presence === "one" && !mayBeReplaced(value)) {
      setField(fields, name, value);
    } else {
      delete fields[name];
    }
  }
}

/** `new X(...)`, for a class the project declares. */
function builtFields(
  made: NewExpression,
  resolution: ResolutionStore | undefined,
): Fields {
  const named = classNamed(made.getExpression());
  if (named === null || named.outside || named.declaration === null) {
    return {};
  }
  const args = (made.getArguments() ?? []).map((one) =>
    Node.isSpreadElement(one) ? undefined : evaluatedValue(one, resolution),
  );
  return classFields(named.declaration, args, resolution, new Set());
}

function classFields(
  declaration: ClassDeclaration,
  args: readonly (Value | undefined)[],
  resolution: ResolutionStore | undefined,
  seen: Set<ClassDeclaration>,
): Fields {
  seen.add(declaration);
  const init = declaration.getConstructors().find((one) => one.hasBody());
  const bindings =
    init === undefined
      ? new Map<string, Value>()
      : bound(init, args, resolution);
  const fields = baseFields(declaration, {
    init,
    args,
    bindings,
    resolution,
    seen,
  });
  for (const parameter of init?.getParameters() ?? []) {
    const name = parameter.getNameNode();
    if (parameter.isParameterProperty() && Node.isIdentifier(name)) {
      setField(fields, name.getText(), bindings.get(name.getText()));
    }
  }

  for (const property of declaration.getInstanceProperties()) {
    if (!Node.isPropertyDeclaration(property)) {
      continue;
    }
    const written = startingValueOf(property);
    if (written !== undefined) {
      setField(fields, property.getName(), evaluatedValue(written, resolution));
    }
  }

  if (init !== undefined) {
    writesToThis(init, fields, (written) =>
      evaluatedValueUnder(written, resolution, bindings),
    );
  }
  return fields;
}

/** A class being read, with its constructor and what that was passed. */
interface Built {
  init: ConstructorDeclaration | undefined;
  args: readonly (Value | undefined)[];
  bindings: ReadonlyMap<string, Value>;
  resolution: ResolutionStore | undefined;
  seen: Set<ClassDeclaration>;
}

/** What the class's base sets, given what its `super(...)` passes, or every argument when it declares no constructor. */
function baseFields(declaration: ClassDeclaration, built: Built): Fields {
  const written = declaration.getExtends()?.getExpression();
  const base = written === undefined ? null : classNamed(written);
  if (
    base === null ||
    base.outside ||
    base.declaration === null ||
    built.seen.has(base.declaration)
  ) {
    return {};
  }
  const { init, resolution, seen } = built;
  if (init === undefined) {
    return classFields(base.declaration, built.args, resolution, seen);
  }
  const passed = superCallIn(init)?.getArguments() ?? [];
  const baseArgs = passed.map((one) =>
    Node.isSpreadElement(one)
      ? undefined
      : evaluatedValueUnder(one, resolution, built.bindings),
  );
  return classFields(base.declaration, baseArgs, resolution, seen);
}

/** Each parameter a constructor binds by name, with the argument passed, else its default. */
function bound(
  init: ConstructorDeclaration,
  args: readonly (Value | undefined)[],
  resolution: ResolutionStore | undefined,
): Map<string, Value> {
  const bindings = new Map<string, Value>();
  const rawParameters = init.getParameters();
  for (const parameter of declaredParameters(init)) {
    if (
      parameter.path !== undefined ||
      rawParameters[parameter.position]?.isRestParameter() === true
    ) {
      continue;
    }
    const value =
      args[parameter.position] ??
      (parameter.default === null
        ? undefined
        : evaluatedValue(parameter.default, resolution));
    if (value !== undefined) {
      bindings.set(parameter.name, value);
    }
  }
  return bindings;
}

function superCallIn(init: ConstructorDeclaration) {
  for (const statement of init.getStatements()) {
    const call = Node.isExpressionStatement(statement)
      ? statement.getExpression()
      : undefined;
    if (
      call !== undefined &&
      Node.isCallExpression(call) &&
      call.getExpression().getKind() === SyntaxKind.SuperKeyword
    ) {
      return call;
    }
  }
  return undefined;
}

/**
 * The fields the constructor writes to `this`. A write at the top of its
 * body sets the field. One written anywhere else, under a condition or in
 * a callback, may or may not run, so the field is left out.
 *
 * This reads one construction, so it counts a subclass constructor's write
 * to a field its base declares, and a field a JavaScript class never
 * declares. `storesToField` leaves out the first and can't key the second.
 */
function writesToThis(
  init: ConstructorDeclaration,
  fields: Fields,
  read: (written: Node) => Value,
): void {
  const topLevel = new Set<Node>(init.getStatements());
  for (const write of init.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    const target = write.getLeft();
    if (
      write.getOperatorToken().getKind() !== SyntaxKind.EqualsToken ||
      !Node.isPropertyAccessExpression(target) ||
      target.getExpression().getKind() !== SyntaxKind.ThisKeyword
    ) {
      continue;
    }

    const statement = write.getParent();
    const field = target.getName();
    if (statement !== undefined && topLevel.has(statement)) {
      setField(fields, field, read(write.getRight()));
    } else {
      delete fields[field];
    }
  }
}

/** Sets a field to the status a value comes to, or leaves it out when the value is anything else. */
function setField(
  fields: Fields,
  field: string,
  value: Value | undefined,
): void {
  const settled = value === undefined ? undefined : settledConstantOf(value);
  if (
    typeof settled === "number" &&
    Number.isInteger(settled) &&
    settled >= 100 &&
    settled <= 599
  ) {
    fields[field] = settled;
    return;
  }
  delete fields[field];
}

function clear(fields: Fields): void {
  for (const field of Object.keys(fields)) {
    delete fields[field];
  }
}
