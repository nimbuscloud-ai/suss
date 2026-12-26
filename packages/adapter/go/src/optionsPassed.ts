/**
 * What each call gives one field of the options struct it passes, as
 * code generated from an OpenAPI spec reads them:
 *
 *     func HandlerWithOptions(si ServerInterface, options ChiServerOptions) http.Handler {
 *         r := options.BaseRouter
 *         if r == nil { r = chi.NewRouter() }
 *         r.Get(options.BaseURL+"/users", si.ListUsers)
 *
 * The facts have only the values that some literal writes, so a field
 * that a literal leaves out, which is `""` or nil, is missing there.
 */

import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import { ownerOf } from "./fieldSets.js";
import { calledUnseen, mayRun } from "./functionUses.js";
import { readAt } from "./namesSetAgain.js";
import { fieldsOf } from "./routerTypes.js";
import { fieldPassed, usesOf } from "./structPassed.js";
import { stringValueOf } from "./values/evaluator.js";
import { peelParens } from "./values/nodes.js";
import { isParameter, mayBeSetAgain, writtenBefore } from "./valuesBefore.js";
import { fileWritten } from "./variableBehind.js";

import type { Database } from "@suss/datalog";
import type { StructFields } from "./fieldSets.js";
import type { HandedValues } from "./handedValues.js";
import type { ReadAt } from "./handlerReads.js";
import type { NameUses } from "./nameUses.js";
import type { GoNode } from "./parser.js";

/** What one call gives a field, `"leftOut"` when its struct has none, `"unread"` when suss can't tell, or `"unseen"` for a call suss may not know of. */
export type FieldPassed = ReadAt | "leftOut" | "unread" | "unseen";

/** Whether suss has what every call gives a field. */
export function isAllSeen(passed: readonly FieldPassed[]): boolean {
  return !passed.includes("unread") && !passed.includes("unseen");
}

/** What each call that may run gives the field an expression reads off a parameter, or null when no call's struct can be read or something else sets the field. */
export type OptionsPassed = (
  read: GoNode,
  file: string,
) => readonly FieldPassed[] | null;

export function optionsPassed(
  { types, setsOf }: Pick<StructFields, "types" | "setsOf">,
  uses: () => NameUses,
  handed: HandedValues,
  db: Database,
): OptionsPassed {
  const runs = mayRun(uses, db);
  const mayBeCalledUnseen = calledUnseen(types, uses, db);

  // A function may read one field for each of hundreds of routes, and every read has the same answer.
  const known = new Map<string, readonly FieldPassed[] | null>();
  return (read, file) => {
    const node = peelParens(read);
    const operand = node.childForFieldName("operand");
    const field = node.childForFieldName("field")?.text ?? "";
    const declared =
      node.type === "selector_expression" && operand !== null
        ? localDeclarationOf(operand)?.declaration.name
        : undefined;
    if (
      operand === null ||
      declared === undefined ||
      !isParameter(declared) ||
      mayBeSetAgain(operand)
    ) {
      return null;
    }
    const key = `${nodeKey(file, declared)}.${field}`;
    const found = known.get(key);
    if (found !== undefined) {
      return found;
    }
    const passed = isOnlyRead(declared) ? passedTo(operand, field, file) : null;
    known.set(key, passed);
    return passed;
  };

  function passedTo(
    operand: GoNode,
    field: string,
    file: string,
  ): readonly FieldPassed[] | null {
    const type = types.typeOf(operand, file);
    const struct = type === null ? null : types.structOf(type);
    // A field of an embedded struct may be given by the literal for that one.
    if (struct === null || ownerOf(struct, field, types)?.id !== struct.id) {
      return null;
    }
    const position = fieldsOf(struct).findIndex(({ name }) => name === field);
    const passed = handed(readAt(operand, file, db).value).filter(
      ({ node: at }) => at === null || runs(enclosingFunction(at)),
    );
    const structs = passed.map((one) => ({
      file: fileWritten(one.value, file),
      ...(one.node === null
        ? { given: "unread" as const, sets: [] }
        : fieldPassed(one.node, { name: field, position })),
    }));
    const byStatement = new Set(
      structs.flatMap(({ sets }) => sets.map(({ id }) => id)),
    );
    const isSetElsewhere = setsOf(struct, field).assigned.some(
      (one) => one === null || !byStatement.has(one.node.id),
    );
    const given = structs.map(
      ({ given: value, file: at }): FieldPassed =>
        typeof value === "string" ? value : readAt(value, at, db),
    );
    // `register(With)` may call it with a struct that `handed` doesn't have.
    if (mayBeCalledUnseen(functionOf(operand))) {
      return [...given, "unseen"];
    }
    if (isSetElsewhere) {
      return null;
    }
    return given.every((one) => one === "unread") ? null : given;
  }
}

/** The function whose parameter an expression reads. */
function functionOf(operand: GoNode): GoNode | null {
  const declared = localDeclarationOf(operand)?.declaration.name;
  return declared === undefined ? null : enclosingFunction(declared);
}

/** Whether nothing is done with a parameter but reading its fields. */
function isOnlyRead(declared: GoNode): boolean {
  return usesOf(declared).every(
    ({ parent }) => parent?.type === "selector_expression",
  );
}

/**
 * The one text every call gives a field, `"several"` when they don't
 * agree or one can't be read, or null to leave the field to the facts:
 * no call was found, or one value was and it doesn't read as text.
 */
export function textPassed(
  passed: readonly FieldPassed[] | null,
  db: Database,
): { readonly text: string } | "several" | null {
  if (passed === null) {
    return null;
  }
  const nodes = passed.flatMap((one) => (isLiteralRead(one) ? one.node : []));
  if (passed.includes("unseen") || nodes.some(isLoopVariable)) {
    return "several";
  }
  const texts = new Set(
    passed.map((one) => {
      if (one === "leftOut") {
        return "";
      }
      return isLiteralRead(one) && one.node !== null
        ? stringValueOf(one.node, db)
        : null;
    }),
  );
  const [text = null, ...others] = texts;
  if (others.length > 0) {
    return "several";
  }
  if (text !== null) {
    return { text };
  }
  // `cfg.Base` passed by every call is one value, though its text isn't known.
  const isOneRead =
    nodes.length === passed.length &&
    new Set(nodes.map((node) => node?.text)).size === 1 &&
    nodes[0]?.type === "selector_expression";
  return passed.length === 1 || isOneRead ? null : "several";
}

function isLiteralRead(one: FieldPassed): one is ReadAt {
  return typeof one !== "string";
}

/** Whether an expression is the variable of a `range` loop, which has another value at each pass. */
function isLoopVariable(node: GoNode | null): boolean {
  const declared =
    node?.type === "identifier"
      ? localDeclarationOf(node)?.declaration.name
      : undefined;
  return declared?.parent?.parent?.type === "range_clause";
}

/**
 * The values a name may have at a read, less those that a check for nil
 * rules out. After `r := o.Router; if r == nil { r = New() }`, a call
 * that gives `Router` never gets `New()`, and one that leaves it out
 * always does. An `else` that sets the name is read the same way.
 */
function withNilChecked(
  read: GoNode,
  values: readonly GoNode[],
  file: string,
  passed: OptionsPassed,
): readonly GoNode[] {
  const checks = values.map((value) => nilCheckAround(read.text, value));
  const check = checks.find((one) => one !== null) ?? null;
  const tested = check === null ? null : writtenBefore(check.tested);
  const [first, ...others] = tested?.values ?? [];
  // Every value has to be what the check tests, or be set right in one of its branches.
  const isAllRead = values.every(
    (value, at) =>
      value.id === first?.id ||
      (checks[at] !== null && checks[at]?.statement.id === check?.statement.id),
  );
  if (
    check === null ||
    first === undefined ||
    others.length > 0 ||
    tested?.fromCaller === true ||
    !isAllRead
  ) {
    return values;
  }
  const given = passed(first, file) ?? [];
  const isNil = given.map(
    (one) =>
      one === "leftOut" || (isLiteralRead(one) && one.node?.type === "nil"),
  );
  if (!isAllSeen(given) || new Set(isNil).size !== 1) {
    return values;
  }
  const set = values.filter(
    (_, at) => checks[at] !== null && checks[at]?.runsWhenNil === isNil[0],
  );
  return set.length > 0 ? set : [first];
}

/** A check for nil that sets a name in one of its branches. */
interface NilCheck {
  readonly statement: GoNode;
  /** The name as the condition reads it. */
  readonly tested: GoNode;
  /** Whether the branch the value is set in is the one for nil. */
  readonly runsWhenNil: boolean;
}

/** The `if name == nil` or `if name != nil` whose branch gives a name this value, or null. */
function nilCheckAround(name: string, value: GoNode): NilCheck | null {
  const block = value.parent?.parent?.parent;
  const body = block?.type === "statement_list" ? block.parent : block;
  const statement = body?.parent;
  const condition = statement?.childForFieldName("condition");
  const operator = condition?.childForFieldName("operator")?.text;
  if (
    statement?.type !== "if_statement" ||
    condition?.type !== "binary_expression" ||
    (operator !== "==" && operator !== "!=")
  ) {
    return null;
  }
  const sides = [
    condition.childForFieldName("left"),
    condition.childForFieldName("right"),
  ];
  const tested = sides.find((side) => side?.text === name);
  const isThen = statement.childForFieldName("consequence")?.id === body?.id;
  return tested === null ||
    tested === undefined ||
    !sides.some((side) => side?.type === "nil")
    ? null
    : { statement, tested, runsWhenNil: isThen === (operator === "==") };
}

/** What a name may be at a read of it, going by the checks for nil as well. */
export function writtenAndChecked(
  read: GoNode,
  file: string,
  passed: OptionsPassed,
): ReturnType<typeof writtenBefore> {
  const before = writtenBefore(read);
  return before === null || before.fromCaller
    ? before
    : { ...before, values: withNilChecked(read, before.values, file, passed) };
}
