/**
 * Where a Go function's own body ends, and whether each place it ends
 * fails. A `return` hands its results back. `panic(..)` unwinds the
 * stack, which the lowering reads as a throw, and so do `log.Panic`,
 * `log.Panicf` and `log.Panicln` after they log. `log.Fatal`, `log.Fatalf`,
 * `log.Fatalln` and `os.Exit` end the process, the way the Python
 * adapter reads `sys.exit(n)`: `os.Exit` with its code, and the
 * `log.Fatal` calls with 1. Only the names that resolve to the language
 * and its standard library count, so a project's own `log` package with
 * a `Fatal` function is a call like any other.
 *
 * A `return` whose last value is a non-nil error, in a function whose
 * last result is an `error`, fails. The README says how each value is
 * read.
 */

import {
  declaresWithColon,
  enclosingFunction,
  enclosingScope,
  importedPackageOf,
  leftNames,
  nameKey,
  nodeKey,
  readName,
  valueKeyOf,
} from "../facts/names.js";
import { ownNodesOfType } from "./syntax.js";

import type { Database } from "@suss/datalog";
import type { ConditionInfo } from "@suss/extractor";
import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";

export type GoExitKind = "return" | "panic" | "fatal" | "processExit";

export interface GoExit {
  readonly kind: GoExitKind;
  /** The statement the exit is written as. */
  readonly statement: GoNode;
  /** The code an `os.Exit` is passed, or null. A `log.Fatal` call exits 1. */
  readonly code: GoNode | null;
}

/** Whether a return hands back a non-nil error: it fails, it does not, or the reading cannot tell. */
export type ReturnOutcome = "succeeds" | "fails" | "unsettled";

/** The calls into the standard library that end the path, by package path and function. */
const ENDING_CALLS: Record<string, Record<string, GoExitKind>> = {
  log: {
    Fatal: "fatal",
    Fatalf: "fatal",
    Fatalln: "fatal",
    Panic: "panic",
    Panicf: "panic",
    Panicln: "panic",
  },
  os: { Exit: "processExit" },
};

/** The standard library calls that always give a non-nil error. */
const NEW_ERRORS: Record<string, ReadonlySet<string>> = {
  errors: new Set(["New"]),
  fmt: new Set(["Errorf"]),
};

const EXIT_STATEMENTS = new Set(["return_statement", "expression_statement"]);

/** The package path and member a call's callee reads, when the package is the standard library's. */
function standardMember(
  callee: GoNode | null,
  names: GoFileNames,
): { path: string; member: string } | null {
  if (callee?.type !== "selector_expression") {
    return null;
  }
  const operand = callee.childForFieldName("operand");
  const member = callee.childForFieldName("field");
  const imported =
    operand?.type === "identifier" ? importedPackageOf(names, operand) : null;
  // An import of a package outside the run whose path has no dot is the standard library's.
  if (
    imported === null ||
    member === null ||
    imported.binding.scope !== null ||
    imported.binding.path.split("/")[0]?.includes(".") !== false
  ) {
    return null;
  }
  return { path: imported.binding.path, member: member.text };
}

function calleeOf(statement: GoNode): GoNode | null {
  const call = statement.namedChildren[0];
  return call?.type === "call_expression"
    ? call.childForFieldName("function")
    : null;
}

/** The kind of exit a statement written as a call is, or null when the call does not end the path. */
export function endingCallKind(
  statement: GoNode,
  names: GoFileNames,
): GoExitKind | null {
  if (statement.type !== "expression_statement") {
    return null;
  }
  const callee = calleeOf(statement);
  if (callee?.type === "identifier") {
    return callee.text === "panic" &&
      readName(names, callee).kind === "universe"
      ? "panic"
      : null;
  }
  const member = standardMember(callee, names);
  return member === null
    ? null
    : (ENDING_CALLS[member.path]?.[member.member] ?? null);
}

function argumentsOf(call: GoNode | undefined): GoNode[] {
  return (call?.childForFieldName("arguments")?.namedChildren ?? []).filter(
    (child) => child.type !== "comment",
  );
}

/** Every exit written in `fn`'s own body, in source order. A function literal's exits are its own. */
export function goExitsOf(fn: GoNode, names: GoFileNames): GoExit[] {
  const body = fn.childForFieldName("body");
  if (body === null) {
    return [];
  }
  return ownNodesOfType(body, EXIT_STATEMENTS).flatMap(
    (statement): GoExit[] => {
      if (statement.type === "return_statement") {
        return [{ kind: "return", statement, code: null }];
      }
      const kind = endingCallKind(statement, names);
      if (kind === null) {
        return [];
      }
      const code =
        kind === "processExit"
          ? (argumentsOf(statement.namedChildren[0])[0] ?? null)
          : null;
      return [{ kind, statement, code }];
    },
  );
}

/** What a function's results end with when the last of them is an `error`, or null when it is not. */
export interface ErrorResult {
  /** How many values the function returns. */
  readonly count: number;
  /** The last result's name, which a bare `return` hands back, or null when the results are unnamed. */
  readonly name: GoNode | null;
}

function isErrorType(type: GoNode | null, names: GoFileNames): boolean {
  return (
    type?.type === "type_identifier" &&
    type.text === "error" &&
    readName(names, type).kind === "universe"
  );
}

export function errorResultOf(
  fn: GoNode,
  names: GoFileNames,
): ErrorResult | null {
  const result = fn.childForFieldName("result");
  if (result === null) {
    return null;
  }
  if (result.type !== "parameter_list") {
    return isErrorType(result, names) ? { count: 1, name: null } : null;
  }

  const declarations = result.namedChildren.filter(
    (child) => child.type === "parameter_declaration",
  );
  const last = declarations.at(-1);
  if (
    last === undefined ||
    !isErrorType(last.childForFieldName("type"), names)
  ) {
    return null;
  }
  const count = declarations.reduce(
    (sum, declaration) =>
      sum + Math.max(1, declaration.childrenForFieldName("name").length),
    0,
  );
  return { count, name: last.childrenForFieldName("name").at(-1) ?? null };
}

/** The values a return writes, in order. */
function returnedValues(statement: GoNode): GoNode[] {
  const [first] = statement.namedChildren;
  if (first === undefined) {
    return [];
  }
  const values =
    first.type === "expression_list" ? first.namedChildren : [first];
  return values.filter((value) => value.type !== "comment");
}

function unwrapped(node: GoNode): GoNode {
  const inner =
    node.type === "parenthesized_expression"
      ? node.namedChildren[0]
      : undefined;
  return inner === undefined ? node : unwrapped(inner);
}

/** What the reader needs to settle a return's error. */
export interface ReturnReading {
  readonly names: GoFileNames;
  /** The run's facts, whose `comparesWith` rows say what a condition tests. Without them a returned name stays unsettled. */
  readonly facts?: Database | undefined;
}

/**
 * The error a return hands back, read without its path: settled when it
 * is written as `nil` or as a new error, or else the key of the name
 * whose value the path decides.
 */
type WrittenError = ReturnOutcome | { readonly key: string };

function writtenErrorOf(
  statement: GoNode,
  result: ErrorResult | null,
  names: GoFileNames,
): WrittenError {
  if (result === null) {
    return "succeeds";
  }
  const values = returnedValues(statement);
  if (values.length === 0) {
    return result.name === null
      ? "unsettled"
      : { key: valueKeyOf(names, result.name) };
  }
  // One value where the function returns several is a call that returns them all.
  const last = values.at(-1);
  if (last === undefined || values.length !== result.count) {
    return "unsettled";
  }
  const value = unwrapped(last);
  if (value.type === "nil") {
    return "succeeds";
  }
  if (value.type === "identifier") {
    return { key: valueKeyOf(names, value) };
  }
  const member =
    value.type === "call_expression"
      ? standardMember(value.childForFieldName("function"), names)
      : null;
  return member !== null && NEW_ERRORS[member.path]?.has(member.member) === true
    ? "fails"
    : "unsettled";
}

interface NilTest {
  readonly key: string;
  readonly nonNil: boolean;
}

const CONNECTIVES: Record<string, (positive: boolean) => boolean> = {
  "&&": (positive) => positive,
  "||": (positive) => !positive,
};

/**
 * What a condition says about which names are nil, when it holds with
 * `positive`. `a && b` holding says what each side says, and so does
 * `a || b` failing. A comparison is read from the `comparesWith` rows on
 * its key, with `nil` as the value the facts state as `placeholderValue`.
 */
function nilTestsOf(
  expression: GoNode,
  positive: boolean,
  reading: ReturnReading,
): NilTest[] {
  const node = unwrapped(expression);
  const operator = node.childForFieldName("operator")?.text ?? "";
  if (node.type === "unary_expression" && operator === "!") {
    const operand = node.childForFieldName("operand");
    return operand === null ? [] : nilTestsOf(operand, !positive, reading);
  }

  if (node.type === "binary_expression" && operator in CONNECTIVES) {
    if (CONNECTIVES[operator]?.(positive) !== true) {
      return [];
    }
    return ["left", "right"].flatMap((side) => {
      const operand = node.childForFieldName(side);
      return operand === null ? [] : nilTestsOf(operand, positive, reading);
    });
  }

  const db = reading.facts;
  if (db === undefined) {
    return [];
  }
  return db
    .lookup("comparesWith", 0, nodeKey(reading.names.path, node))
    .flatMap((row): NilTest[] => {
      const [, left, written, right] = row.map(String);
      if (left === undefined || right === undefined) {
        return [];
      }
      if (written !== "==" && written !== "!=") {
        return [];
      }
      const nonNil = (written === "!=") === positive;
      if (db.has("placeholderValue", [right])) {
        return [{ key: left, nonNil }];
      }
      return db.has("placeholderValue", [left]) ? [{ key: right, nonNil }] : [];
    });
}

const ASSIGNMENTS = new Set(["assignment_statement", "short_var_declaration"]);

/**
 * The keys of the names an assignment writes, keyed the way the name
 * facts key each write: `=` writes the name a read of it finds, and `:=`
 * writes the name in the scope around it, new or declared before there.
 */
function writtenKeysOf(assignment: GoNode, names: GoFileNames): string[] {
  const targets = leftNames(assignment);
  if (!declaresWithColon(assignment)) {
    return targets.map((target) => valueKeyOf(names, target));
  }
  const scope = enclosingScope(assignment);
  return scope === null
    ? []
    : targets.map((target) => nameKey(nodeKey(names.path, scope), target.text));
}

/** Whether the name with `key` is assigned in the source between a test of it and the return. */
function assignedBetween(
  key: string,
  test: GoNode,
  statement: GoNode,
  names: GoFileNames,
): boolean {
  const body = enclosingFunction(statement)?.childForFieldName("body");
  if (body === null || body === undefined) {
    return false;
  }
  return ownNodesOfType(body, ASSIGNMENTS).some(
    (assignment) =>
      assignment.startIndex >= test.endIndex &&
      assignment.startIndex < statement.startIndex &&
      writtenKeysOf(assignment, names).includes(key),
  );
}

/**
 * Whether a return fails on one path to it. A name the return hands back
 * as its error fails on a path that tested it `!= nil` and went the way
 * the test held, and succeeds on one that found it `== nil`, unless it is
 * assigned again between the test and the return. Any other exit is not
 * a return and gets null.
 */
export function returnOutcomeOn(
  exit: GoExit,
  result: ErrorResult | null,
  conditions: readonly ConditionInfo<GoNode>[],
  reading: ReturnReading,
): ReturnOutcome | null {
  if (exit.kind !== "return") {
    return null;
  }
  const written = writtenErrorOf(exit.statement, result, reading.names);
  if (typeof written === "string") {
    return written;
  }

  // The test nearest the return decides, since a later test of the name sees its latest value.
  for (const condition of [...conditions].reverse()) {
    const tested =
      condition.expression === null
        ? undefined
        : nilTestsOf(
            condition.expression,
            condition.polarity === "positive",
            reading,
          ).find((test) => test.key === written.key);
    if (tested === undefined || condition.expression === null) {
      continue;
    }

    if (
      assignedBetween(
        written.key,
        condition.expression,
        exit.statement,
        reading.names,
      )
    ) {
      return "unsettled";
    }
    return tested.nonNil ? "fails" : "succeeds";
  }
  return "unsettled";
}
