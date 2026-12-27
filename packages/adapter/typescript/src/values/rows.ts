/**
 * What JavaScript's operators and the string, array and path helpers a
 * route path is usually built from do to an abstract value, and what
 * constructing one of the language's error classes makes. A callee row
 * matches on the import origin, so a project function spelled `join`
 * does not match the `path` row.
 */

import {
  appended,
  caseRows,
  changedListRows,
  concat,
  constant,
  equals,
  extended,
  fallback,
  fallbackRow,
  isPresent,
  joined,
  joinedPath,
  literalOf,
  negated,
  negationRow,
  operand,
  plus,
  type Row,
  readableFallback,
  record,
  takesLeftWhenFalse,
  takingEndRows,
  text,
  truthOf,
  type Value,
  withSlashesEscaped,
} from "@suss/values";

import { javascriptConstantText, javascriptListText } from "./constantText.js";
import { javascriptTruthiness } from "./truthiness.js";

const PATH_MODULES = ["path", "node:path", "path/posix", "node:path/posix"];

/** `a == b`, which takes null and undefined for the same value. */
function looselyEquals(a: Value, b: Value): Value {
  return isPresent(a) === false && isPresent(b) === false
    ? constant(true)
    : equals(a, b);
}

const operatorRows: Row[] = [
  {
    kind: "operator",
    operator: "+",
    arity: 2,
    apply: ([a, b]) => plus(operand(a), operand(b), javascriptConstantText),
  },
  {
    kind: "operator",
    operator: "===",
    arity: 2,
    apply: ([a, b]) => equals(operand(a), operand(b)),
  },
  {
    kind: "operator",
    operator: "==",
    arity: 2,
    apply: ([a, b]) => looselyEquals(operand(a), operand(b)),
  },
  {
    kind: "operator",
    operator: "!==",
    arity: 2,
    apply: ([a, b]) => negated(equals(operand(a), operand(b))),
  },
  {
    kind: "operator",
    operator: "!=",
    arity: 2,
    apply: ([a, b]) => negated(looselyEquals(operand(a), operand(b))),
  },
  {
    kind: "operator",
    operator: "!",
    arity: 1,
    apply: ([a]) => negated(operand(a)),
  },
  {
    kind: "operator",
    operator: "??",
    arity: 2,
    apply: ([a, b]) => readableFallback(operand(a), operand(b), isPresent),
  },
  {
    kind: "operator",
    operator: "||",
    arity: 2,
    // An object counts as true however empty, so `options || {}` keeps
    // the object a caller passed instead of joining it with a new one.
    apply: ([a, b], contentOf) =>
      readableFallback(operand(a), operand(b), (left) =>
        javascriptTruthiness(contentOf(left)),
      ),
  },
  {
    kind: "operator",
    operator: "&&",
    arity: 2,
    apply: ([a, b]) =>
      fallback(operand(a), operand(b), (left) => {
        const truth = truthOf(left);
        return truth === null ? null : !truth;
      }),
  },
];

const stringRows: Row[] = [
  {
    kind: "method",
    method: "toString",
    on: "string",
    apply: () => ({ result: "receiver" }),
  },
  {
    kind: "method",
    method: "toString",
    on: "constant",
    apply: ({ receiver }) => ({
      result: concat([operand(receiver)], javascriptConstantText),
    }),
  },
  {
    kind: "method",
    method: "concat",
    on: "string",
    apply: ({ receiver, args }) => ({
      result: concat([operand(receiver), ...args], javascriptConstantText),
    }),
  },
  ...caseRows("toLowerCase", "toUpperCase"),
];

const sequenceRows: Row[] = ["sequence", "unbounded"].flatMap((on): Row[] => [
  {
    kind: "method",
    method: "push",
    on: on as "sequence" | "unbounded",
    apply: ({ receiver, args }) => ({
      result: constant(0),
      receiver: appended(operand(receiver), args),
    }),
  },
  {
    kind: "method",
    method: "concat",
    on: on as "sequence" | "unbounded",
    apply: ({ receiver, args, contentOf }) => ({
      result: args.reduce<Value>(
        (sequence, other) => extended(sequence, contentOf(other)),
        operand(receiver),
      ),
    }),
  },
  {
    kind: "method",
    method: "join",
    on: on as "sequence" | "unbounded",
    apply: ({ receiver, args }) => ({
      result: joined(operand(receiver), args[0], javascriptListText),
    }),
  },
]);

/** The methods of an array that take an entry out or change it another way. */
const arrayWriteRows: Row[] = [
  ...takingEndRows({ shift: "first", pop: "last" }),
  ...changedListRows([
    "unshift",
    "splice",
    "sort",
    "reverse",
    "fill",
    "copyWithin",
  ]),
];

// Each spells its argument as text, so a path segment keeps the name of
// the value it was built from.
const TEXT_FUNCTIONS = [
  "String",
  "encodeURIComponent",
  "encodeURI",
  "decodeURIComponent",
  "decodeURI",
];

// A literal goes through the function itself, since
// `encodeURIComponent("a/b")` is one segment, not two.
function recoded(name: string, literal: string): string {
  if (name === "encodeURIComponent") {
    return encodeURIComponent(literal);
  }
  if (name === "encodeURI") {
    return encodeURI(literal);
  }
  if (name === "decodeURIComponent") {
    return decodeURIComponent(literal);
  }
  if (name === "decodeURI") {
    return decodeURI(literal);
  }
  return literal;
}

function textOf(name: string, value: Value): Value {
  const literal = literalOf(value);
  if (literal === null) {
    const unread = concat([value], javascriptConstantText);
    return name === "encodeURIComponent" ? withSlashesEscaped(unread) : unread;
  }
  try {
    return text(recoded(name, literal));
  } catch {
    return concat([value], javascriptConstantText);
  }
}

/**
 * The language's own error classes. `new Error(...)` makes an object
 * whose fields the run doesn't know, and a status the code writes on it
 * before throwing it, `error.status = 404`, is then read off it.
 */
const ERROR_CLASSES = [
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
];

const calleeRows: Row[] = [
  ...TEXT_FUNCTIONS.map(
    (name): Row => ({
      kind: "callee",
      origin: { module: "global", name },
      apply: ({ args }) => ({ result: textOf(name, operand(args[0])) }),
    }),
  ),
  ...ERROR_CLASSES.map(
    (name): Row => ({
      kind: "callee",
      origin: { module: "global", name },
      constructs: true,
      apply: () => ({ result: record([], true) }),
    }),
  ),
  ...PATH_MODULES.map(
    (module): Row => ({
      kind: "callee",
      origin: { module, name: "join" },
      apply: ({ args }) => ({ result: joinedPath(args) }),
    }),
  ),
];

export const typescriptRows: readonly Row[] = [
  ...operatorRows,
  ...stringRows,
  ...sequenceRows,
  ...arrayWriteRows,
  ...calleeRows,
];

/**
 * The rows a sound evaluator uses: `!`, `&&`, `||` and `??`, with an
 * unknown left side joining the two sides instead of being read as the
 * right one. `+` and `==` are left out, since a hole on one side leaves
 * what kind of value comes out unknown.
 */
export const typescriptSoundRows: readonly Row[] = [
  negationRow("!", javascriptTruthiness),
  fallbackRow("&&", takesLeftWhenFalse(javascriptTruthiness)),
  fallbackRow("||", javascriptTruthiness),
  fallbackRow("??", isPresent),
];
