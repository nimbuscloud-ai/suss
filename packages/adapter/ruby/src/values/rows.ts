/**
 * What Ruby's operators and the string, array, path and environment
 * methods a route path is usually built from do to an abstract value.
 * A callee row matches on the receiver's constant path, so a project
 * method spelled `join` does not match the `File` row.
 */

import { readSpellingsOf } from "@suss/recognize";
import {
  appended,
  caseRows,
  changedInPlaceRows,
  changedListRows,
  concat,
  constant,
  environmentRows,
  equals,
  extended,
  fallback,
  fallbackRow,
  formatArguments,
  hole,
  joined,
  joinedPath,
  keyKindOfValue,
  keyTextOf,
  memberIn,
  negated,
  negationRow,
  operand,
  percentFormatted,
  percentLetters,
  plus,
  type Row,
  readableFallback,
  readingEndRows,
  readingKeyRows,
  record,
  removingKeyRows,
  STRINGS_ONLY,
  spreadInPlaceRows,
  storingKeyRows,
  stripped,
  takesLeftWhenFalse,
  takingEndRows,
  text,
  truthOf,
  type Value,
} from "@suss/values";

import { RECEIVER_RETURNS } from "../facts/languageWords.js";
import { ENVIRONMENT } from "../stdlib/environment.js";
import { rubyConstantText } from "./constantText.js";
import { rubyTruthiness } from "./truthiness.js";

/** What `format("/%02d", v)` and `"/%s" % v` write. */
const rubyLetters = percentLetters(rubyConstantText);

function orRow(operator: string): Row {
  return {
    kind: "operator",
    operator,
    arity: 2,
    apply: ([a, b]) => readableFallback(operand(a), operand(b), truthOf),
  };
}

function andRow(operator: string): Row {
  return {
    kind: "operator",
    operator,
    arity: 2,
    apply: ([a, b]) =>
      fallback(operand(a), operand(b), (left) => {
        const truth = truthOf(left);
        return truth === null ? null : !truth;
      }),
  };
}

function notRow(operator: string): Row {
  return {
    kind: "operator",
    operator,
    arity: 1,
    apply: ([a]) => negated(operand(a)),
  };
}

const operatorRows: Row[] = [
  {
    kind: "operator",
    operator: "+",
    arity: 2,
    apply: ([a, b]) => plus(operand(a), operand(b), STRINGS_ONLY),
  },
  {
    kind: "operator",
    operator: "<<",
    arity: 2,
    apply: ([a, b], contentOf) => shifted(contentOf(operand(a)), operand(b)),
  },
  {
    kind: "operator",
    operator: "%",
    arity: 2,
    apply: ([a, b], contentOf) =>
      percentFormatted(
        operand(a),
        formatArguments(contentOf(operand(b))),
        rubyLetters,
      ),
  },
  {
    kind: "operator",
    operator: "==",
    arity: 2,
    apply: ([a, b]) => equals(operand(a), operand(b)),
  },
  {
    kind: "operator",
    operator: "!=",
    arity: 2,
    apply: ([a, b]) => negated(equals(operand(a), operand(b))),
  },
  orRow("||"),
  orRow("or"),
  andRow("&&"),
  andRow("and"),
  notRow("!"),
  notRow("not"),
];

/** `a << b` appends to an array and concatenates onto a string. */
function shifted(receiver: Value, value: Value): Value {
  if (receiver.kind === "sequence" || receiver.kind === "unbounded") {
    return appended(receiver, [value]);
  }
  return plus(receiver, value, STRINGS_ONLY);
}

function stripRow(method: string, side: "both" | "start" | "end"): Row {
  return {
    kind: "method",
    method,
    on: "string",
    apply: ({ receiver, args }) => ({
      result:
        args.length === 0 ? stripped(operand(receiver), side) : hole("value"),
    }),
  };
}

const objectRows: Row[] = [
  {
    kind: "method",
    method: "nil?",
    on: "any",
    apply: ({ receiver }) => ({
      result: equals(operand(receiver), constant(null)),
    }),
  },
];

const stringRows: Row[] = [
  {
    kind: "method",
    method: "to_s",
    on: "any",
    apply: ({ receiver }) => ({
      result: concat([operand(receiver)], rubyConstantText),
    }),
  },
  ...RECEIVER_RETURNS.map(
    (method): Row => ({
      kind: "method",
      method,
      on: "any",
      apply: () => ({ result: "receiver" }),
    }),
  ),
  ...caseRows("downcase", "upcase"),
  ...["concat", "<<"].map(
    (method): Row => ({
      kind: "method",
      method,
      on: "string",
      apply: ({ receiver, args }) => ({
        result: plus(operand(receiver), operand(args[0]), STRINGS_ONLY),
      }),
    }),
  ),
  stripRow("strip", "both"),
  stripRow("lstrip", "start"),
  stripRow("rstrip", "end"),
  stripRow("chomp", "end"),
];

/**
 * Methods that query a list without changing it. Nothing here reads the
 * result, so each row returns a hole. The row still records that the
 * call left the list unchanged, so a constant queried in one method
 * stays readable in another.
 */
const ASKING_METHODS = [
  "include?",
  "member?",
  "any?",
  "all?",
  "none?",
  "empty?",
  "size",
  "length",
  "count",
  "map",
];

/** The methods of Ruby's Array that change it in ways the engine doesn't follow, from the Array docs. */
const CHANGING_METHODS = [
  "clear",
  "collect!",
  "compact!",
  "delete",
  "delete_at",
  "delete_if",
  "fill",
  "filter!",
  "flatten!",
  "insert",
  "keep_if",
  "map!",
  "prepend",
  "reject!",
  "replace",
  "reverse!",
  "rotate!",
  "select!",
  "shuffle!",
  "slice!",
  "sort!",
  "sort_by!",
  "uniq!",
  "unshift",
];

const sequenceRows: Row[] = ["sequence", "unbounded"].flatMap((on): Row[] => [
  {
    kind: "method",
    method: "join",
    on: on as "sequence" | "unbounded",
    apply: ({ receiver, args }) => ({
      result: joined(operand(receiver), args[0] ?? text(""), rubyConstantText),
    }),
  },
  // Iterating a list returns it unchanged, so `KEYS.each { ... }` does
  // not widen `KEYS` for every other reader.
  ...["each", "each_with_index"].map(
    (method): Row => ({
      kind: "method",
      method,
      on: on as "sequence" | "unbounded",
      apply: () => ({ result: "receiver" }),
    }),
  ),
  ...ASKING_METHODS.map(
    (method): Row => ({
      kind: "method",
      method,
      on: on as "sequence" | "unbounded",
      apply: () => ({ result: hole("value") }),
    }),
  ),
  ...["push", "append", "<<"].map(
    (method): Row => ({
      kind: "method",
      method,
      on: on as "sequence" | "unbounded",
      writes: true,
      apply: ({ receiver, args }) => ({
        result: "receiver",
        receiver: appended(operand(receiver), args),
      }),
    }),
  ),
  {
    kind: "method",
    method: "concat",
    on: on as "sequence" | "unbounded",
    writes: true,
    apply: ({ receiver, args, contentOf }) => ({
      result: "receiver",
      receiver: extended(operand(receiver), contentOf(operand(args[0]))),
    }),
  },
]);

const listRows: Row[] = [
  ...sequenceRows,
  ...readingEndRows({ first: "first", last: "last" }),
  ...takingEndRows({ shift: "first", pop: "last" }),
  ...changedListRows(CHANGING_METHODS),
];

/** `options.dig(:http, :url)` reads one key after the other. */
const digRow: Row = {
  kind: "method",
  method: "dig",
  on: "record",
  apply: ({ receiver, args, contentOf }) => ({
    result: args.reduce(
      (within, key) => entryUnder(contentOf(within), key),
      operand(receiver),
    ),
  }),
};

function entryUnder(content: Value, key: Value): Value {
  const name = keyTextOf(key);
  if (name === null) {
    return hole("value");
  }
  const found = memberIn(content, name, keyKindOfValue(key));
  if (found === "missing") {
    return constant(null);
  }
  return found === null || found === "unread" ? hole(name) : found;
}

/**
 * The methods of Ruby's Hash that read a key or change it, from the Hash
 * docs. A write through `[]=` or `default=` is an assignment, which the
 * lowering reads apart.
 */
const hashRows: Row[] = [
  ...readingKeyRows(["fetch"]),
  digRow,
  ...spreadInPlaceRows(["merge!", "update"]),
  ...storingKeyRows(["store"]),
  ...removingKeyRows(["delete"]),
  ...changedInPlaceRows([
    "replace",
    "clear",
    "delete_if",
    "keep_if",
    "select!",
    "filter!",
    "reject!",
    "compact!",
    "shift",
    "transform_keys!",
    "transform_values!",
    "compare_by_identity",
  ]),
];

const calleeRows: Row[] = [
  {
    kind: "callee",
    origin: { module: "File", name: "join" },
    apply: ({ args }) => ({ result: joinedPath(args) }),
  },
  ...environmentRows(readSpellingsOf(ENVIRONMENT.declared)),
  ...["format", "sprintf"].map(
    (name): Row => ({
      kind: "callee",
      origin: { module: "Kernel", name },
      apply: ({ args: [template, ...positional], named, contentOf }) => ({
        result: percentFormatted(
          operand(template),
          {
            positional,
            named:
              named === undefined || named.size === 0
                ? contentOf(operand(positional[0]))
                : record(named),
          },
          rubyLetters,
        ),
      }),
    }),
  ),
  {
    kind: "callee",
    origin: { module: "Kernel", name: "String" },
    apply: ({ args }) => ({
      result: concat([operand(args[0])], rubyConstantText),
    }),
  },
  // To a reader of paths, a URI is the string it was parsed from. Both
  // spellings come from Ruby's standard library.
  {
    kind: "callee",
    origin: { module: "Kernel", name: "URI" },
    apply: ({ args }) => ({
      result: concat([operand(args[0])], STRINGS_ONLY),
    }),
  },
  {
    kind: "callee",
    origin: { module: "URI", name: "parse" },
    apply: ({ args }) => ({
      result: concat([operand(args[0])], STRINGS_ONLY),
    }),
  },
];

export const rubyRows: readonly Row[] = [
  ...operatorRows,
  ...objectRows,
  ...stringRows,
  ...listRows,
  ...hashRows,
  ...calleeRows,
];

/**
 * The rows a sound evaluator uses: `!`, `not`, `&&`, `and`, `||` and
 * `or`, with an unknown left side joining the two sides instead of being
 * read as the right one.
 */
export const rubySoundRows: readonly Row[] = [
  negationRow("!", rubyTruthiness),
  negationRow("not", rubyTruthiness),
  ...["&&", "and"].map((operator) =>
    fallbackRow(operator, takesLeftWhenFalse(rubyTruthiness)),
  ),
  ...["||", "or"].map((operator) => fallbackRow(operator, rubyTruthiness)),
];
