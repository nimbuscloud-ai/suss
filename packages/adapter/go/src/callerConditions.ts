/**
 * What Go says to the shared rule about routes that only some callers
 * get: which function a registration runs in, what the call before it
 * passes, and which conditions come first.
 *
 *     func resource(r chi.Router, path string, writable bool) {
 *         if !writable {
 *             return
 *         }
 *         r.Post(path, create)
 *     }
 *
 * A clause of a `switch` is a condition too, which comes out true when the
 * `switch` takes it. A parameter the function writes to has no value.
 */

import { constant, hole, settledLiteralOf } from "@suss/values";

import { functionRunning } from "./callerReads.js";
import { factSourceOf, goNodeAt } from "./factSource.js";
import { enclosingFunction, nodeKey, parameterNamesIn } from "./facts/names.js";
import { fileOfKey } from "./handlerReads.js";
import { importsOf } from "./nameUses.js";
import { ownNodesOfType, statementsOf } from "./paths/syntax.js";
import { functionRun } from "./routerTypes.js";
import { localDeclarationFor } from "./values/bindings.js";
import { evaluatedValue, soundValueOf } from "./values/evaluator.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { goEquals } from "./values/rows.js";
import {
  caseValuesOf,
  clausesOf,
  EXPRESSION_SWITCH,
  fallsThrough,
  tagOf,
  testedCasesOf,
} from "./values/switches.js";
import { goTruthiness } from "./values/truthiness.js";
import { declaredAsPointer, declaredValueOf, useOf } from "./values/writes.js";
import { mayBeSetAgain } from "./valuesBefore.js";

import type { Database } from "@suss/datalog";
import type { RouteFunctions } from "@suss/recognize";
import type {
  ConditionFor,
  GivenValues,
  NameSet,
  NamesGiven,
  Value,
} from "@suss/values";
import type { PackageVariables } from "./namesSetAgain.js";
import type { GoPackFile } from "./pack.js";
import type { GoNode } from "./parser.js";

interface ConditionSources {
  readonly db: Database;
  readonly variables: () => PackageVariables;
  readonly byPath: ReadonlyMap<string, GoPackFile>;
}

/** The file of a node in a function that registers something. */
type FileOf = (node: GoNode) => string;

type Condition = ConditionFor<GoNode>;

const NOTHING: NamesGiven<GoNode> = { kind: "nothing" };

const CALLS: ReadonlySet<string> = new Set(["call_expression"]);

const NAMES: ReadonlySet<string> = new Set([
  "identifier",
  "selector_expression",
]);

export function goRouteFunctions(
  sources: ConditionSources,
): RouteFunctions<GoNode> {
  const files = new Map<number, string>();
  const fileOf: FileOf = (node) =>
    files.get(functionRunning(node)?.id ?? node.id) ?? "";
  const again = new Map<number, boolean>();
  return {
    callAt: (site) => {
      const node = goNodeAt(sources.db, site);
      const fn = node === null ? null : functionRunning(node);
      if (fn === null) {
        return null;
      }
      files.set(fn.id, fileOfKey(site));
      return node;
    },
    scopes: (callBefore) => ({
      around: functionRunning,
      namesGiven: (fn) => {
        const before = callBefore(fn);
        const caller =
          before === null
            ? null
            : callRunning(fn, before, (call) =>
                functionRun(nodeKey(fileOf(call), call), sources.db),
              );
        return caller === null ? NOTHING : passedBy(fn, caller);
      },
      conditionsBefore,
      namesSetBy,
      readsOf: (name) => (name.type === "identifier" ? readsOf(name) : []),
      idOf: ({ id }) => id,
    }),
    mayRunAgain: (fn) => {
      const key = nodeKey(files.get(fn.id) ?? fileOf(fn), fn);
      const known = again.get(fn.id) ?? runsItself(key, sources);
      again.set(fn.id, known);
      return known;
    },
    read: (node, given) => readWith(node, given, fileOf, sources),
    truthiness: goTruthiness,
  };
}

/**
 * The call that ran a function: the last one on the way to it, or one
 * written in its arguments, as in `r.Mount("/tags", resource(false))`.
 * Null when more than one may be.
 */
function callRunning(
  fn: GoNode,
  before: GoNode,
  runBy: (call: GoNode) => { readonly node: GoNode } | null,
): GoNode | null {
  const runs = (call: GoNode): boolean => runBy(call)?.node.id === fn.id;
  const given = argumentsOf(before).flatMap(callsGiving);
  const [caller = null, ...others] = [before, ...given].filter(runs);
  return others.length > 0 ? null : caller;
}

/**
 * Whether a function may call itself, straight or through others. The way
 * to a route shows only the first turns, and a route under `if n == 0`
 * may be registered on a later one. Nothing lists the callers of a
 * function in test code, so that one always may.
 */
function runsItself(
  fn: string,
  { db, byPath }: Pick<ConditionSources, "db" | "byPath">,
): boolean {
  if (byPath.get(fileOfKey(fn))?.parsed.testCode !== null) {
    return true;
  }
  const { callers } = factSourceOf(db);
  const above = new Set([fn]);
  for (const one of above) {
    for (const { call } of callers?.callersOf([one]).get(one) ?? []) {
      const node = goNodeAt(db, call);
      const caller = node === null ? null : functionRunning(node);
      if (caller !== null) {
        const key = nodeKey(fileOfKey(call), caller);
        if (key === fn) {
          return true;
        }
        above.add(key);
      }
    }
  }
  return false;
}

/** The calls an argument is written from, straight or through a local name. */
function callsGiving(argument: GoNode): readonly GoNode[] {
  const written = peelParens(argument);
  if (written.type !== "identifier") {
    const inside = ownNodesOfType(written, CALLS);
    return CALLS.has(written.type) ? [written, ...inside] : inside;
  }
  const declared = localDeclarationFor(written)?.name;
  const value =
    declared === undefined || mayBeSetAgain(written)
      ? undefined
      : declaredValueOf(declared);
  return value === undefined ? [] : callsGiving(value);
}

function passedBy(fn: GoNode, call: GoNode): NamesGiven<GoNode> {
  const passed = parametersPassed(fn, call);
  return {
    kind: "calls",
    parameters: passed.map(([parameter]) => parameter),
    calls: [{ at: call, passes: passed.map(([, argument]) => argument) }],
  };
}

/** Each parameter a call passes one value for, the receiver among them. */
function parametersPassed(
  fn: GoNode,
  call: GoNode,
): (readonly [name: GoNode, argument: GoNode])[] {
  const operand = call
    .childForFieldName("function")
    ?.childForFieldName("operand");
  const receiver = parameterNamesIn(fn.childForFieldName("receiver")).flatMap(
    (name) => (operand ? [[name, operand] as const] : []),
  );
  const names = parameterNamesIn(fn.childForFieldName("parameters"));
  const given = argumentsOf(call);
  const isVariadic = ({ parent }: GoNode): boolean =>
    parent?.type === "variadic_parameter_declaration";
  // `resource(options())` passes every parameter with one call.
  if (given.length !== names.length && !names.some(isVariadic)) {
    return receiver;
  }
  return [
    ...receiver,
    ...names.flatMap((name, at) => {
      const argument = given[at];
      return argument === undefined || isVariadic(name)
        ? []
        : [[name, argument] as const];
    }),
  ];
}

/** The parameter, and each field read from it when nothing in the function may change one. */
function namesSetBy(parameter: GoNode): NameSet<GoNode>[] {
  const fields = isChanged(parameter)
    ? []
    : readsOf(parameter).flatMap((read) => fieldsReadFrom(read));
  return [{ name: parameter, path: [] }, ...fields];
}

function fieldsReadFrom(
  read: GoNode,
  path: readonly string[] = [],
): NameSet<GoNode>[] {
  const { parent, fieldName } = read;
  const field = parent?.childForFieldName("field")?.text;
  if (
    parent?.type !== "selector_expression" ||
    fieldName !== "operand" ||
    field === undefined
  ) {
    return [];
  }
  const at = [...path, field];
  return [{ name: parent, path: at }, ...fieldsReadFrom(parent, at)];
}

/** Each place that reads what the caller passed in a parameter. */
function readsOf(parameter: GoNode): GoNode[] {
  return usesOf(parameter).filter(
    (one) => useOf(one) === "read" && !mayBeSetAgain(one),
  );
}

function usesOf(parameter: GoNode): GoNode[] {
  const named =
    enclosingFunction(parameter)?.descendantsOfType("identifier") ?? [];
  return named.filter(
    (one) =>
      one.text === parameter.text &&
      one.id !== parameter.id &&
      localDeclarationFor(one)?.name.id === parameter.id,
  );
}

/** Whether something in a function may change a field of a struct it was passed. */
function isChanged(parameter: GoNode): boolean {
  return usesOf(parameter).some(
    (one) =>
      useOf(one) !== "read" ||
      (declaredAsPointer(one) && one.fieldName !== "operand"),
  );
}

/** The conditions on each call, which every caller and every place of its router asks for again. */
const conditionsByNode = new WeakMap<GoNode, readonly Condition[]>();

const BRANCHES: ReadonlySet<string> = new Set([
  "if_statement",
  EXPRESSION_SWITCH,
]);

function conditionsBefore(node: GoNode, fn: GoNode): readonly Condition[] {
  const known = conditionsByNode.get(node);
  if (known !== undefined) {
    return known;
  }

  const found: Condition[] = [];
  let child = node;
  for (
    let at = node.parent;
    at !== null && child.id !== fn.id;
    child = at, at = at.parent
  ) {
    const { startIndex } = child;
    const before =
      at.type === "statement_list"
        ? at.namedChildren.filter(
            (one) => BRANCHES.has(one.type) && one.endIndex <= startIndex,
          )
        : [];
    found.push(
      ...conditionsInto(at, child),
      ...before.flatMap(waysOut).map((notAll) => ({ notAll })),
    );
  }
  conditionsByNode.set(node, found);
  return found;
}

/** What has to hold for a branch to run one of its arms. */
function conditionsInto(branch: GoNode, arm: GoNode): Condition[] {
  if (branch.type === "if_statement") {
    const condition = branch.childForFieldName("condition");
    const comesOut = COMES_OUT[arm.fieldName ?? ""];
    return condition === null || comesOut === undefined
      ? []
      : [{ condition, comesOut }];
  }

  const clauses =
    branch.type === EXPRESSION_SWITCH ? clausesOf(branch) : undefined;
  if (!clauses?.some(({ id }) => id === arm.id) || clauses.some(fallsThrough)) {
    return [];
  }
  const tested = testedCasesOf(branch);
  const own = tested.findIndex(({ id }) => id === arm.id);
  return [
    ...tested
      .slice(0, own === -1 ? undefined : own)
      .map((condition) => ({ condition, comesOut: false })),
    ...(own === -1 ? [] : [{ condition: arm, comesOut: true }]),
  ];
}

/** How an `if` comes out for each of its arms, by the arm's field. */
const COMES_OUT: Readonly<Record<string, boolean>> = {
  consequence: true,
  alternative: false,
};

const BREAKS: ReadonlySet<string> = new Set(["break_statement"]);

const LEAVING: ReadonlySet<string> = new Set([
  ...BREAKS,
  "return_statement",
  "continue_statement",
]);

/** Each way through a statement that leaves the statements around it, as what has to hold for the program to take it. */
function waysOut(statement: GoNode): (readonly Condition[])[] {
  if (LEAVING.has(statement.type)) {
    return [[]];
  }

  if (statement.type === "block") {
    return statementsOf(statement).flatMap(waysOut);
  }
  return armsOf(statement).flatMap(({ arm, runs }) => {
    const into = conditionsInto(statement, arm);
    return runs.flatMap(waysOut).map((way) => [...into, ...way]);
  });
}

function armsOf(
  statement: GoNode,
): { readonly arm: GoNode; readonly runs: readonly GoNode[] }[] {
  if (statement.type === "if_statement") {
    return Object.keys(COMES_OUT).flatMap((field) => {
      const arm = statement.childForFieldName(field);
      return arm === null ? [] : [{ arm, runs: [arm] }];
    });
  }

  const clauses =
    statement.type === EXPRESSION_SWITCH ? clausesOf(statement) : [];
  // A `break` in a clause only leaves the switch.
  return clauses.some(fallsThrough)
    ? []
    : clauses
        .filter((clause) => ownNodesOfType(clause, BREAKS).length === 0)
        .map((arm) => ({ arm, runs: statementsOf(arm) }));
}

function readWith(
  node: GoNode,
  given: GivenValues<GoNode>,
  fileOf: FileOf,
  sources: ConditionSources,
): Value {
  const read = (one: GoNode): Value => {
    const constants = [one, ...one.descendantsOfType(NAMES)].flatMap((name) =>
      constantAt(name, fileOf, sources),
    );
    return soundValueOf(one, sources.db, new Map([...given, ...constants]));
  };
  return node.type === "expression_case"
    ? whetherTaken(node, read)
    : read(node);
}

/** Whether a `switch` that gets as far as one of its clauses takes it. */
function whetherTaken(clause: GoNode, read: (node: GoNode) => Value): Value {
  const tag = clause.parent === null ? null : tagOf(clause.parent);
  const matches = caseValuesOf(clause).map((one) =>
    goTruthiness(tag === null ? read(one) : goEquals(read(tag), read(one))),
  );
  if (matches.includes(true)) {
    return constant(true);
  }
  return matches.includes(null) ? hole("value") : constant(false);
}

/** The value of a package's constant, which the sound reader leaves open. */
function constantAt(
  name: GoNode,
  fileOf: FileOf,
  { db, byPath, variables }: ConditionSources,
): (readonly [name: GoNode, value: Value])[] {
  const file = fileOf(name);
  const packages =
    name.type === "selector_expression"
      ? importsOf(name.childForFieldName("operand"), file, db)
      : [byPath.get(file)?.parsed.packageDir ?? ""];
  const spelled = name.childForFieldName("field")?.text ?? name.text;
  const isConstant =
    NAMES.has(name.type) &&
    packages.length > 0 &&
    localDeclarationFor(name) === null &&
    packages.every((one) => !variables().has(`${one}#${spelled}`));
  const value = isConstant ? evaluatedValue(name, db) : null;
  return value === null || settledLiteralOf(value) === undefined
    ? []
    : [[name, value]];
}
