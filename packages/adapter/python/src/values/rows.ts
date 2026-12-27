/**
 * What Python's operators and the string, list, path and environment
 * helpers a route path is usually built from do to an abstract value.
 * A callee row matches on the import origin, so a project function
 * spelled `join` does not match the `os.path` row.
 */

import { readSpellingsOf } from "@suss/recognize";
import {
  appended,
  caseRows,
  changedInPlaceRows,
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
  negated,
  negationRow,
  operand,
  percentFormatted,
  plus,
  type Row,
  readableFallback,
  readingKeyRows,
  record,
  removingKeyRows,
  STRINGS_ONLY,
  settingWhenMissingRows,
  spreadInPlaceRows,
  stripped,
  takesLeftWhenFalse,
  truthOf,
} from "@suss/values";

import { ENVIRONMENT } from "../stdlib/environment.js";
import { pythonConstantText } from "./constantText.js";
import { braceFormatted, pythonLetters } from "./formatText.js";
import { pythonTruthiness } from "./truthiness.js";

const operatorRows: Row[] = [
  {
    kind: "operator",
    operator: "+",
    arity: 2,
    apply: ([a, b]) => plus(operand(a), operand(b), STRINGS_ONLY),
  },
  {
    kind: "operator",
    operator: "%",
    arity: 2,
    apply: ([a, b], contentOf) =>
      percentFormatted(
        operand(a),
        formatArguments(contentOf(operand(b))),
        pythonLetters,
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
  {
    kind: "operator",
    operator: "is",
    arity: 2,
    apply: ([a, b]) => equals(operand(a), operand(b)),
  },
  {
    kind: "operator",
    operator: "is not",
    arity: 2,
    apply: ([a, b]) => negated(equals(operand(a), operand(b))),
  },
  {
    kind: "operator",
    operator: "not",
    arity: 1,
    apply: ([a]) => negated(operand(a)),
  },
  {
    kind: "operator",
    operator: "or",
    arity: 2,
    apply: ([a, b]) => readableFallback(operand(a), operand(b), truthOf),
  },
  {
    kind: "operator",
    operator: "and",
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
    method: "join",
    on: "string",
    apply: ({ receiver, args, contentOf }) => ({
      result: joined(
        contentOf(operand(args[0])),
        operand(receiver),
        STRINGS_ONLY,
      ),
    }),
  },
  {
    kind: "method",
    method: "format",
    on: "string",
    apply: ({ receiver, args, named }) => ({
      result: braceFormatted(operand(receiver), {
        positional: args,
        named: record(named ?? []),
      }),
    }),
  },
  {
    kind: "method",
    method: "strip",
    on: "string",
    apply: ({ receiver, args }) => ({
      result: args.length === 0 ? stripped(operand(receiver)) : hole("value"),
    }),
  },
  {
    kind: "method",
    method: "rstrip",
    on: "string",
    apply: ({ receiver, args }) => ({
      result:
        args.length === 0 ? stripped(operand(receiver), "end") : hole("value"),
    }),
  },
  {
    kind: "method",
    method: "lstrip",
    on: "string",
    apply: ({ receiver, args }) => ({
      result:
        args.length === 0
          ? stripped(operand(receiver), "start")
          : hole("value"),
    }),
  },
  ...caseRows("lower", "upper"),
];

const sequenceRows: Row[] = ["sequence", "unbounded"].flatMap((on): Row[] => [
  {
    kind: "method",
    method: "append",
    on: on as "sequence" | "unbounded",
    writes: true,
    apply: ({ receiver, args }) => ({
      result: constant(null),
      receiver: appended(operand(receiver), args),
    }),
  },
  {
    kind: "method",
    method: "extend",
    on: on as "sequence" | "unbounded",
    writes: true,
    apply: ({ receiver, args, contentOf }) => ({
      result: constant(null),
      receiver: extended(operand(receiver), contentOf(operand(args[0]))),
    }),
  },
]);

/** The methods of Python's dict that read a key or change it, from the Mapping Types section of the standard library docs. */
const dictRows: Row[] = [
  ...readingKeyRows(["get"]),
  ...spreadInPlaceRows(["update"]),
  ...settingWhenMissingRows(["setdefault"]),
  ...removingKeyRows(["pop"]),
  ...changedInPlaceRows(["popitem", "clear"]),
];

const calleeRows: Row[] = [
  {
    kind: "callee",
    origin: { module: "builtins", name: "str" },
    apply: ({ args }) => ({
      result: concat([operand(args[0])], pythonConstantText),
    }),
  },
  // Each makes a new collection of the items it is given.
  ...["frozenset", "set", "tuple", "list"].map(
    (name): Row => ({
      kind: "callee",
      origin: { module: "builtins", name },
      apply: ({ args, contentOf }) => {
        const items = contentOf(operand(args[0]));
        return { result: items.kind === "sequence" ? items : hole("value") };
      },
    }),
  ),
  {
    kind: "callee",
    origin: { module: "os.path", name: "join" },
    apply: ({ args }) => ({ result: joinedPath(args) }),
  },
  ...environmentRows(readSpellingsOf(ENVIRONMENT.declared)),
];

export const pythonRows: readonly Row[] = [
  ...operatorRows,
  ...stringRows,
  ...sequenceRows,
  ...dictRows,
  ...calleeRows,
];

/**
 * The rows a sound evaluator uses: `not`, `and` and `or`, with an
 * unknown left side joining the two sides instead of being read as the
 * right one. `+` and `==` are left out, since a hole on one side leaves
 * what kind of value comes out unknown.
 */
export const pythonSoundRows: readonly Row[] = [
  negationRow("not", pythonTruthiness),
  fallbackRow("and", takesLeftWhenFalse(pythonTruthiness)),
  fallbackRow("or", pythonTruthiness),
];
