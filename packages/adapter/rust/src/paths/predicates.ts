/**
 * Turns a condition on a Rust path into a Predicate, so the checker can
 * tell a test of a response's status from any other test:
 *
 *     if resp.status() == StatusCode::NOT_FOUND { return Ok(None); }
 *     let order: Order = resp.error_for_status()?.json().await?;
 *
 * Rust reads a member by calling it, so `resp.status()` is the member
 * `status` of `resp`. `is_success()` and its siblings are the http
 * crate's names for ranges of statuses. A `?` on the client's own method
 * that fails for some statuses is a test of the status too. Anything this
 * doesn't model stays opaque, with its source text.
 */

import { statusWithin } from "@suss/behavioral-ir";
import { constantOf, literalOf } from "@suss/values";

import { peeledValue } from "../facts/keys.js";
import { valuesIn } from "../facts/values.js";
import {
  calledDefinition,
  evaluatedValue,
  writtenNodeOf,
} from "../values/evaluator.js";
import { STATUS_RANGE_METHODS } from "../values/httpStatus.js";
import { parsedNodeOf } from "../values/nodes.js";
import { KEEPING } from "../values/rows.js";
import { UNWRAPS } from "./exits.js";
import {
  LITERAL_PATTERNS,
  matchesAll,
  overlaps,
  patternParts,
  unwrappedPattern,
} from "./matchArms.js";
import { lastSegmentOf } from "./nameReading.js";
import { innerValue } from "./syntax.js";

import type { ComparisonOp, Predicate, ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  ConditionInfo,
  RaisesOnFailure,
  RawCondition,
} from "@suss/extractor";
import type { RustNode } from "../parser.js";

/** The method of a client's response that gives an error for a failed status, and the member the status is read from. */
export interface FailsOnStatus {
  readonly method: string;
  /** The statuses it gives the response back for. */
  readonly passes: RaisesOnFailure["passes"];
  readonly statusMember: string;
}

interface Reading {
  readonly db: Database;
  readonly fails: FailsOnStatus | null;
}

const COMPARISONS: Readonly<Record<string, ComparisonOp>> = {
  "==": "eq",
  "!=": "neq",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
};

const JOINS: Readonly<Record<string, "and" | "or">> = {
  "&&": "and",
  "||": "or",
};

/** The methods of a `Result` that give one which fails when it does, the ones anyhow adds included. */
export const FAILS_THE_SAME: ReadonlySet<string> = new Set([
  "map_err",
  "inspect_err",
  "context",
  "with_context",
  "ok",
  "ok_or",
  "ok_or_else",
]);

const KEEPS: ReadonlySet<string> = new Set(KEEPING);

/** How many names a value is followed through to what it was written as. */
const MAX_NAMES = 4;

const opaque = (sourceText: string): Predicate => ({
  type: "opaque",
  sourceText,
  reason: "complexExpression",
});

const not = (operand: Predicate): Predicate => ({ type: "negation", operand });

function joined(op: "and" | "or", operands: readonly Predicate[]): Predicate {
  const [only] = operands;
  return operands.length === 1 && only !== undefined
    ? only
    : { type: "compound", op, operands: [...operands] };
}

/** A method call's receiver, its name and how many arguments it is passed, or null for any other node. */
export function methodCall(
  node: RustNode,
): { receiver: RustNode; name: string; args: number } | null {
  const written =
    node.type === "call_expression" ? node.childForFieldName("function") : null;
  const callee = written === null ? null : peeledValue(written);
  const receiver = callee?.childForFieldName("value") ?? null;
  const name = callee?.childForFieldName("field")?.text;
  return callee?.type !== "field_expression" ||
    receiver === null ||
    name === undefined
    ? null
    : {
        receiver,
        name,
        args: valuesIn(node.childForFieldName("arguments")).length,
      };
}

/** The value a node reads the same value as: through `?`, `.await`, a reference, an `unwrap()` and a conversion. */
function sameValue(node: RustNode): RustNode {
  const peeled = peeledValue(node);
  const inner = peeled.type === "try_expression" ? innerValue(peeled) : null;
  if (inner !== null) {
    return sameValue(inner);
  }
  const call = methodCall(peeled);
  return call !== null &&
    (UNWRAPS.has(call.name) || (call.args === 0 && KEEPS.has(call.name)))
    ? sameValue(call.receiver)
    : peeled;
}

/** What a name was written as, when that is an expression worth reading in its place. */
function writtenFor(name: RustNode, { db }: Reading): RustNode | null {
  const written = writtenNodeOf(name, db);
  const node = written === null ? null : parsedNodeOf(written);
  return node === null || node.id === name.id ? null : node;
}

/** The value a member is read off, and each member after it. */
interface MemberChain {
  readonly root: RustNode;
  readonly members: readonly string[];
}

/** What a node reads a member of, and the member: `resp` and `status` for `resp.status()`, or null for any other node. */
function memberRead(value: RustNode): { from: RustNode; name: string } | null {
  const call = methodCall(value);
  if (call !== null) {
    return call.args === 0 ? { from: call.receiver, name: call.name } : null;
  }
  const from = value.childForFieldName("value");
  const name = value.childForFieldName("field")?.text;
  return value.type === "field_expression" &&
    from !== null &&
    name !== undefined
    ? { from, name }
    : null;
}

/** `resp.status().as_u16()` as `status` of `resp`, following a name that keeps such a read. */
function chainOf(node: RustNode, reading: Reading, names = 0): MemberChain {
  const value = sameValue(node);
  const read = memberRead(value);
  if (read !== null) {
    const { root, members } = chainOf(read.from, reading, names);
    return { root, members: [...members, read.name] };
  }
  const written =
    value.type === "identifier" && names < MAX_NAMES
      ? writtenFor(value, reading)
      : null;
  const kept = written === null ? null : chainOf(written, reading, names + 1);
  return kept !== null && kept.members.length > 0
    ? kept
    : { root: value, members: [] };
}

const NAMES: ReadonlySet<string> = new Set(["identifier", "self"]);

/** The members read off a value, `extra` after the ones it reads itself. */
function readOf(
  node: RustNode,
  reading: Reading,
  extra: readonly string[] = [],
): ValueRef {
  const { root, members } = chainOf(node, reading);
  const all = [...members, ...extra];
  if (all.length > 0 && NAMES.has(root.type)) {
    return { type: "dependency", name: root.text, accessChain: all };
  }
  return all.reduce<ValueRef>(
    (from, property) => ({
      type: "derived",
      from,
      derivation: { type: "propertyAccess", property },
    }),
    { type: "unresolved", sourceText: root.text },
  );
}

function valueRefOf(node: RustNode, reading: Reading): ValueRef {
  const value = evaluatedValue(peeledValue(node), reading.db);
  const constant = constantOf(value) ?? literalOf(value);
  return constant === null || constant === undefined
    ? readOf(node, reading)
    : { type: "literal", value: constant };
}

/** The test that a `Result` succeeds, when it fails for a status alone: `resp.error_for_status().map_err(..)`. Null for any other. */
function succeedsForStatus(node: RustNode, reading: Reading): Predicate | null {
  const { fails } = reading;
  const call = methodCall(peeledValue(node));
  if (fails === null || call === null) {
    return null;
  }

  if (call.name === fails.method && call.args === 0) {
    const status = readOf(call.receiver, reading, [fails.statusMember]);
    return statusWithin(status, fails.passes);
  }
  return FAILS_THE_SAME.has(call.name)
    ? succeedsForStatus(call.receiver, reading)
    : null;
}

function binaryOf(node: RustNode, reading: Reading): Predicate {
  const sides = [
    node.childForFieldName("left"),
    node.childForFieldName("right"),
  ].filter((side): side is RustNode => side !== null);
  const [left, right] = sides;
  const operator = node.childForFieldName("operator")?.text ?? "";
  const join = JOINS[operator];
  if (join !== undefined) {
    return joined(
      join,
      sides.flatMap((side) => {
        const each = read(side, reading);
        return each.type === "compound" && each.op === join
          ? each.operands
          : [each];
      }),
    );
  }
  const op = COMPARISONS[operator];
  return op === undefined || left === undefined || right === undefined
    ? opaque(node.text)
    : {
        type: "comparison",
        left: valueRefOf(left, reading),
        op,
        right: valueRefOf(right, reading),
      };
}

/** `status.is_success()` as its range, and `found.is_none()` as a null check. A method the project writes is its own. */
function callOf(node: RustNode, reading: Reading): Predicate {
  const call = methodCall(node);
  if (
    call === null ||
    call.args > 0 ||
    calledDefinition(node, reading.db) !== null
  ) {
    return opaque(node.text);
  }

  if (call.name === "is_none" || call.name === "is_some") {
    return {
      type: "nullCheck",
      subject: valueRefOf(call.receiver, reading),
      negated: call.name === "is_some",
    };
  }
  const range = STATUS_RANGE_METHODS.get(call.name);
  return range === undefined
    ? opaque(node.text)
    : statusWithin(valueRefOf(call.receiver, reading), range);
}

const KEPT_TESTS: ReadonlySet<string> = new Set([
  "binary_expression",
  "unary_expression",
  "call_expression",
]);

/** A name with a test kept in it, `let ok = status.is_success();`, is that test. */
function nameOf(node: RustNode, reading: Reading): Predicate {
  const written = writtenFor(node, reading);
  return written !== null && KEPT_TESTS.has(written.type)
    ? read(written, reading)
    : {
        type: "truthinessCheck",
        subject: valueRefOf(node, reading),
        negated: false,
      };
}

/** The variant a pattern asks for, `Ok` for `Ok(x)`, or null when it tests the value inside as well. */
function wholeVariantOf(pattern: RustNode): string | null {
  const type = pattern.childForFieldName("type");
  const inside = valuesIn(pattern).filter((child) => child.id !== type?.id);
  return type === null || !inside.every(matchesAll)
    ? null
    : lastSegmentOf(type);
}

const RESULTS: ReadonlySet<string | null> = new Set(["Ok", "Err"]);

/** Whether a condition asks only if a value is an `Ok` or an `Err`, as `x?`, `if let Ok(v) = x` and `Err(_) =>` do. */
function asksIfItFailed(node: RustNode): boolean {
  if (node.type === "try_expression") {
    return true;
  }
  const { pattern, guard } =
    node.type === "match_arm"
      ? patternParts(node)
      : { pattern: node.childForFieldName("pattern"), guard: null };
  return (
    pattern !== null &&
    guard === null &&
    RESULTS.has(wholeVariantOf(unwrappedPattern(pattern)))
  );
}

/** What a pattern of one variant tests, or null when that isn't a test suss can state. */
function variantTest(
  subject: RustNode,
  pattern: RustNode,
  reading: Reading,
): Predicate | null {
  const variant = wholeVariantOf(pattern);
  if (variant === "Some") {
    return {
      type: "nullCheck",
      subject: valueRefOf(subject, reading),
      negated: true,
    };
  }
  const succeeds =
    variant === "Ok" || variant === "Err"
      ? succeedsForStatus(subject, reading)
      : null;
  return succeeds !== null && variant === "Err" ? not(succeeds) : succeeds;
}

/** `200..=299`, with either end left off. */
function rangeTest(
  subject: RustNode,
  pattern: RustNode,
  reading: Reading,
): Predicate {
  const left = valueRefOf(subject, reading);
  const at = pattern.children.findIndex((child) => child.type.startsWith(".."));
  const closed = pattern.children[at]?.type !== "..";
  const bound = (op: ComparisonOp, end: RustNode | undefined): Predicate[] =>
    end === undefined
      ? []
      : [{ type: "comparison", left, op, right: valueRefOf(end, reading) }];
  return joined("and", [
    ...bound("gte", pattern.children[at - 1]),
    ...bound(closed ? "lte" : "lt", pattern.children[at + 1]),
  ]);
}

/** What a pattern tests about the value it is matched against. */
function patternTest(
  subject: RustNode,
  written: RustNode,
  reading: Reading,
): Predicate {
  const pattern = unwrappedPattern(written);
  const unread = opaque(`${subject.text} matches ${written.text}`);
  if (pattern.type === "or_pattern") {
    return joined(
      "or",
      pattern.namedChildren.map((one) => patternTest(subject, one, reading)),
    );
  }

  if (pattern.type === "range_pattern") {
    return rangeTest(subject, pattern, reading);
  }

  if (pattern.type === "tuple_struct_pattern") {
    return variantTest(subject, pattern, reading) ?? unread;
  }

  if (pattern.text === "None") {
    return {
      type: "nullCheck",
      subject: valueRefOf(subject, reading),
      negated: false,
    };
  }
  const right = valueRefOf(pattern, reading);
  return right.type === "literal" || LITERAL_PATTERNS.has(pattern.type)
    ? {
        type: "comparison",
        left: valueRefOf(subject, reading),
        op: "eq",
        right,
      }
    : unread;
}

/** What one arm tests by itself: its pattern and its guard, or the guard alone when the pattern matches anything. */
function armTest(
  subject: RustNode,
  arm: RustNode,
  reading: Reading,
): Predicate {
  const { pattern, guard } = patternParts(arm);
  const tests = guard === null ? [] : [read(guard, reading)];
  // `_` has no pattern node. Without a guard it's the default arm, which nothing asks about.
  const guardAlone =
    pattern === null || (guard !== null && matchesAll(pattern));
  return joined(
    "and",
    guardAlone ? tests : [patternTest(subject, pattern, reading), ...tests],
  );
}

/** An arm runs when its own test is true and no earlier arm that could match the same value did. */
function armOf(arm: RustNode, reading: Reading): Predicate {
  const subject = arm.parent?.parent?.childForFieldName("value") ?? null;
  return subject === null
    ? opaque(arm.text)
    : armTestedOn(subject, arm, reading);
}

function armTestedOn(
  subject: RustNode,
  arm: RustNode,
  reading: Reading,
): Predicate {
  const { pattern } = patternParts(arm);
  const arms = (arm.parent?.namedChildren ?? []).filter(
    (child) => child.type === "match_arm",
  );
  const earlier = arms
    .slice(
      0,
      arms.findIndex((one) => one.id === arm.id),
    )
    .filter((one) => overlaps(patternParts(one).pattern, pattern));
  return joined("and", [
    ...earlier.map((one) => not(armTest(subject, one, reading))),
    armTest(subject, arm, reading),
  ]);
}

/** `let P = v`, as a condition or before an `else`. */
function letOf(node: RustNode, reading: Reading): Predicate {
  const value = node.childForFieldName("value");
  const pattern = node.childForFieldName("pattern");
  return value === null || pattern === null
    ? opaque(node.text)
    : patternTest(value, pattern, reading);
}

type Reader = (node: RustNode, reading: Reading) => Predicate;

/** A reader of a node through the one expression inside it. */
const through =
  (given: (inner: RustNode, reading: Reading) => Predicate | null): Reader =>
  (node, reading) => {
    const inner = innerValue(node);
    return (inner === null ? null : given(inner, reading)) ?? opaque(node.text);
  };

/** `x?` leaves the function when x failed. */
const failsOf: Reader = through((operand, reading) => {
  const succeeds = succeedsForStatus(operand, reading);
  return succeeds === null ? null : not(succeeds);
});

const READERS: Readonly<Record<string, Reader>> = {
  parenthesized_expression: through(read),
  unary_expression: (node, reading) =>
    node.children[0]?.type === "!"
      ? through((inner) => not(read(inner, reading)))(node, reading)
      : opaque(node.text),
  binary_expression: binaryOf,
  call_expression: callOf,
  identifier: nameOf,
  field_expression: nameOf,
  match_arm: armOf,
  let_condition: letOf,
  // The `else` of `let P = v else { .. }` runs when v doesn't match P.
  let_declaration: (node, reading) => not(letOf(node, reading)),
  let_chain: (node, reading) =>
    joined(
      "and",
      valuesIn(node).map((one) => read(one, reading)),
    ),
  try_expression: failsOf,
};

function read(node: RustNode, reading: Reading): Predicate {
  return READERS[node.type]?.(node, reading) ?? opaque(node.text);
}

/** The reader of a body's conditions. `fails` is the client's own check of a response's status, for a body that sends a request. */
export function conditionReader(
  db: Database,
  fails: FailsOnStatus | null = null,
): (node: RustNode) => Predicate {
  const known = new Map<number, Predicate>();
  return (node) => {
    const predicate = known.get(node.id) ?? read(node, { db, fails });
    known.set(node.id, predicate);
    return predicate;
  };
}

/**
 * A path's condition as a branch states it. A summary has no predicate
 * for "this call failed", so that one stays as its text, and is marked as
 * read so it doesn't lower the unit's confidence.
 */
export function rawConditionOf(
  { sourceText, polarity, source, expression }: ConditionInfo<RustNode>,
  predicateOf: (node: RustNode) => Predicate,
): RawCondition {
  const read = expression === null ? null : predicateOf(expression);
  const structured = read?.type === "opaque" ? null : read;
  const known =
    structured === null && expression !== null && asksIfItFailed(expression);
  return {
    sourceText,
    structured,
    polarity,
    source,
    ...(known ? { readAndLeftOut: true } : {}),
  };
}
