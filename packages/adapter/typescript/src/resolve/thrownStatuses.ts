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
  type CallExpression,
  type ClassDeclaration,
  type ConstructorDeclaration,
  type NewExpression,
  Node,
  SyntaxKind,
} from "ts-morph";

import {
  constant,
  force,
  hole,
  joinAll,
  mayBeReplaced,
  mayHaveUnread,
  settledConstantOf,
  type Value,
} from "@suss/values";

import { startingValueOf } from "../facts/assignments.js";
import { evaluatedValue, evaluatedValueUnder } from "../values/evaluator.js";
import { declaredParameters } from "../values/lowering.js";
import {
  classNamed,
  isBuiltinError,
  isProjectClass,
} from "./exceptionClasses.js";
import { thrownValueOf } from "./thrownValue.js";

import type { ResolutionStore } from "../facts/store.js";

/** By field, the status set, or null where the field may be set to a value the run didn't read. */
type Fields = Record<string, number | null>;

/** The key standing for every field, where any of them may be set to something unread. */
const ANY_FIELD = "*";

/**
 * Bound in place of an argument no field can reach. The parameter keeps
 * a binding, so a run that passes it on to `super(...)` reads this
 * instead of asking where the parameter's value comes from.
 */
const NOT_EVALUATED: Value = hole("value");

/** What the run read of the statuses a thrown value sets. */
export interface StatusFieldsRead {
  /** The statuses set, by field, or undefined when the run read none. */
  fields: Record<string, number> | undefined;
  /** The fields that may be set to a value the run didn't read, with "*" for any field. */
  unread: string[];
}

/** The statuses a thrown value sets, by field, or undefined when the run didn't read any. */
export function statusFieldsOf(
  thrown: Node,
  resolution: ResolutionStore | undefined,
): Record<string, number> | undefined {
  return statusFieldsRead(thrown, resolution).fields;
}

export function statusFieldsRead(
  thrown: Node,
  resolution: ResolutionStore | undefined,
): StatusFieldsRead {
  const fields = readFields(thrown, resolution);
  const settled: Record<string, number> = {};
  const unread: string[] = [];
  for (const [field, status] of Object.entries(fields)) {
    if (status === null) {
      unread.push(field);
      continue;
    }
    settled[field] = status;
  }
  return {
    fields: Object.keys(settled).length === 0 ? undefined : settled,
    unread: unread.sort(),
  };
}

function readFields(
  thrown: Node,
  resolution: ResolutionStore | undefined,
): Fields {
  const value = thrownValueOf(thrown);
  if (value === null) {
    return { [ANY_FIELD]: null };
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
  return fields;
}

/**
 * Applies the settled fields of an object expression to `fields`. An
 * open record or a value that doesn't evaluate to a record may set any
 * earlier field to something unread.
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

  // An open record may have unread values in some fields, or in any field.
  if (evaluated.open) {
    for (const name of [...Object.keys(fields), ANY_FIELD]) {
      if (mayHaveUnread(evaluated, name)) {
        fields[name] = null;
      }
    }
  }

  for (const [name, item] of evaluated.fields) {
    const value = force(item.value);
    if (item.presence === "one" && !mayBeReplaced(value)) {
      setField(fields, name, value);
    } else {
      fields[name] = null;
    }
  }
}

/** `new X(...)`, for a class the project declares. A built-in error sets nothing, and any other class from outside may set anything. */
function builtFields(
  made: NewExpression,
  resolution: ResolutionStore | undefined,
): Fields {
  const named = classNamed(made.getExpression());
  if (named !== null && isBuiltinError(named)) {
    return {};
  }
  if (named === null || !isProjectClass(named) || named.declaration === null) {
    return { [ANY_FIELD]: null };
  }
  const args = argumentValues(
    made.getArguments() ?? [],
    positionsRead(named.declaration),
    (one) => evaluatedValue(one, resolution),
  );
  return classFields(named.declaration, args, resolution, new Set());
}

/** Each argument's value, evaluated only at a position a field can read. A spread gives undefined, since the run can't tell which parameters it fills. */
function argumentValues(
  passed: readonly Node[],
  read: ReadonlySet<number>,
  evaluate: (argument: Node) => Value,
): (Value | undefined)[] {
  return passed.map((one, position) => {
    if (Node.isSpreadElement(one)) {
      return undefined;
    }
    return read.has(position) ? evaluate(one) : NOT_EVALUATED;
  });
}

/**
 * The positions of the constructor's arguments that can reach a field.
 * A parameter does when it is a parameter property. Any other parameter
 * does only when the constructor evaluates something with its parameters
 * bound, and reads the parameter anywhere other than as a whole
 * `super(...)` argument at a position the base doesn't read, such as a
 * message passed on to `Error`. Every `super(...)` call counts, under a
 * condition or not. Evaluating an argument can mean reading other files,
 * so the rest are never evaluated. A class without a constructor passes
 * every argument on to its base.
 */
export function positionsRead(
  declaration: ClassDeclaration,
  seen: ReadonlySet<ClassDeclaration> = new Set(),
): ReadonlySet<number> {
  const within = new Set(seen).add(declaration);
  const base = baseClassOf(declaration);
  const baseReads =
    base.read && !within.has(base.declaration)
      ? positionsRead(base.declaration, within)
      : new Set<number>();
  const init = constructorOf(declaration);
  if (init === undefined) {
    return baseReads;
  }

  const supers = superCallsIn(init);
  const passedOn = new Set(
    supers.flatMap((call) =>
      call
        .getArguments()
        .filter(
          (one, position) => Node.isIdentifier(one) && !baseReads.has(position),
        ),
    ),
  );
  const namesRead = new Set(
    evaluatesWithParameters(init, supers, baseReads)
      ? (init.getBody()?.getDescendantsOfKind(SyntaxKind.Identifier) ?? [])
          .filter((one) => !passedOn.has(one))
          .map((one) => one.getText())
      : [],
  );
  const read = new Set<number>();
  init.getParameters().forEach((parameter, position) => {
    if (parameter.isParameterProperty() || namesRead.has(parameter.getName())) {
      read.add(position);
    }
  });
  return read;
}

/**
 * The class a class extends, when the run reads its constructor, or the
 * fields a base it doesn't read sets: none for a built-in error or no
 * base at all, and any field for a library class.
 */
type BaseClass =
  | { read: true; declaration: ClassDeclaration }
  | { read: false; fields: Fields };

function baseClassOf(declaration: ClassDeclaration): BaseClass {
  const written = declaration.getExtends()?.getExpression();
  if (written === undefined) {
    return { read: false, fields: {} };
  }
  const base = classNamed(written);
  if (base !== null && isBuiltinError(base)) {
    return { read: false, fields: {} };
  }
  if (base === null || !isProjectClass(base) || base.declaration === null) {
    return { read: false, fields: { [ANY_FIELD]: null } };
  }
  return { read: true, declaration: base.declaration };
}

/**
 * Whether reading the class evaluates anything with the constructor's
 * parameters bound. Only a write to `this` that always runs and a
 * `super(...)` argument the base reads are evaluated that way, so a
 * parameter read in a condition or in a write that may not run reaches
 * no field on its own.
 */
function evaluatesWithParameters(
  init: ConstructorDeclaration,
  supers: readonly CallExpression[],
  baseReads: ReadonlySet<number>,
): boolean {
  return (
    thisWritesIn(init).some((write) => write.always) ||
    supers.some((call) =>
      call.getArguments().some((_, position) => baseReads.has(position)),
    )
  );
}

/** Every `super(...)` call the constructor makes, under a condition or not. */
function superCallsIn(init: ConstructorDeclaration): CallExpression[] {
  return init
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter(
      (call) =>
        call.getExpression().getKind() === SyntaxKind.SuperKeyword &&
        call.getFirstAncestorByKind(SyntaxKind.Constructor) === init,
    );
}

function constructorOf(
  declaration: ClassDeclaration,
): ConstructorDeclaration | undefined {
  return declaration.getConstructors().find((one) => one.hasBody());
}

function classFields(
  declaration: ClassDeclaration,
  args: readonly (Value | undefined)[],
  resolution: ResolutionStore | undefined,
  seen: Set<ClassDeclaration>,
): Fields {
  seen.add(declaration);
  const init = constructorOf(declaration);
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

/**
 * What the class's base sets, given what its `super(...)` passes, or
 * every argument when it declares no constructor. Super calls under
 * different conditions each read the base, and what they set is joined.
 */
function baseFields(declaration: ClassDeclaration, built: Built): Fields {
  const base = baseClassOf(declaration);
  if (!base.read) {
    return base.fields;
  }
  if (built.seen.has(base.declaration)) {
    return {};
  }
  const { init, resolution, seen } = built;
  if (init === undefined) {
    return classFields(base.declaration, built.args, resolution, seen);
  }
  const read = positionsRead(base.declaration, seen);
  const passed = superCallsIn(init).map((call) => call.getArguments());
  const arms = (passed.length === 0 ? [[]] : passed).map((args) =>
    classFields(
      base.declaration,
      argumentValues(args, read, (one) =>
        evaluatedValueUnder(one, resolution, built.bindings),
      ),
      resolution,
      new Set(seen),
    ),
  );
  return arms.length === 1 ? (arms[0] ?? {}) : joinedFields(arms);
}

/**
 * The fields of several arms that may run instead of one another. Each
 * field's statuses are joined the way two arms of a condition join, so a
 * status every arm sets stays, and a field the arms disagree on, or that
 * one arm leaves alone, comes out unread.
 */
function joinedFields(arms: readonly Fields[]): Fields {
  const joined: Fields = {};
  for (const name of new Set(arms.flatMap((arm) => Object.keys(arm)))) {
    setField(
      joined,
      name,
      joinAll(arms.map((arm) => statusValueOf(arm, name))),
    );
  }
  return joined;
}

/** A field's status as a value: a hole where the run didn't read it, and `undefined` where the arm sets no status. */
function statusValueOf(fields: Fields, name: string): Value {
  const status = fields[name];
  if (status === undefined) {
    return constant(undefined);
  }
  return status === null ? hole("value") : constant(status);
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
  for (const write of thisWritesIn(init)) {
    if (write.always) {
      setField(fields, write.field, read(write.value));
    } else {
      fields[write.field] = null;
    }
  }
}

/** A `this.field = value` in a constructor. It always runs when it is a statement at the top of the body. */
interface ThisWrite {
  field: string;
  value: Node;
  always: boolean;
}

function thisWritesIn(init: ConstructorDeclaration): ThisWrite[] {
  const topLevel = new Set<Node>(init.getStatements());
  return init
    .getDescendantsOfKind(SyntaxKind.BinaryExpression)
    .flatMap((write) => {
      const target = write.getLeft();
      if (
        write.getOperatorToken().getKind() !== SyntaxKind.EqualsToken ||
        !Node.isPropertyAccessExpression(target) ||
        target.getExpression().getKind() !== SyntaxKind.ThisKeyword
      ) {
        return [];
      }
      const statement = write.getParent();
      return [
        {
          field: target.getName(),
          value: write.getRight(),
          always: statement !== undefined && topLevel.has(statement),
        },
      ];
    });
}

/**
 * Sets a field to the status a value comes to. A constant of any other
 * kind leaves the field out, and a value the run didn't settle marks it
 * as unread.
 */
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
  if (settled === undefined) {
    fields[field] = null;
    return;
  }
  delete fields[field];
}

function clear(fields: Fields): void {
  for (const field of Object.keys(fields)) {
    fields[field] = null;
  }
  fields[ANY_FIELD] = null;
}
