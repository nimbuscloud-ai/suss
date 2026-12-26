/**
 * What Rust's operators and the standard library calls a route path, a
 * status or a URL is built from do to an abstract value. A callee row
 * matches on the path its type is imported from, so a project function
 * called `from_u16` doesn't match the `StatusCode` row. A method row
 * matches on the kind of value the receiver is, since nothing tells the
 * engine a receiver's type.
 *
 * `x.join(y)` is a URL's join when x starts with a scheme, which gives a
 * `Result`, and a path's join otherwise. A path or a URL is a string
 * here, and `String::from`, `.to_string()` and `.into()` leave a string
 * as it is.
 */

import {
  concat,
  constant,
  constantOf,
  equals,
  fallbackRow,
  force,
  hole,
  join,
  joined,
  joinedPath,
  literalOf,
  negationRow,
  operand,
  piecesOf,
  readableFallback,
  readingMethods,
  record,
  STRINGS_ONLY,
  takesLeftWhenFalse,
  text,
} from "@suss/values";

import { rustConstantText } from "./constantText.js";
import { SAME } from "./expressions.js";
import { STATUS_RANGE, STATUS_TYPES } from "./httpStatus.js";
import { missing } from "./nodes.js";
import { VARIANT_IS } from "./patterns.js";
import { rustTruthiness, unsettled } from "./truthiness.js";
import { fieldNames, INSIDE_FIELD, VARIANT_FIELD } from "./variants.js";

import type { CallInput, CallOutput, Origin, Row, Value } from "@suss/values";

function numberOf(value: Value): number | null {
  const found = constantOf(value);
  return typeof found === "number" ? found : null;
}

/** `a + b`: a sum of two numbers, and a string with another after it otherwise. */
function rustPlus(a: Value, b: Value): Value {
  const left = force(a);
  const right = force(b);
  if (numberOf(left) !== null || numberOf(right) !== null) {
    const lc = numberOf(left);
    const rc = numberOf(right);
    return lc !== null && rc !== null ? constant(lc + rc) : hole("value");
  }
  return concat([left, right], STRINGS_ONLY);
}

function arithmetic(
  operator: string,
  apply: (a: number, b: number) => number,
): Row {
  return {
    kind: "operator",
    operator,
    arity: 2,
    apply: ([a, b]) => {
      const left = numberOf(force(operand(a)));
      const right = numberOf(force(operand(b)));
      return left !== null && right !== null
        ? constant(apply(left, right))
        : hole("value");
    },
  };
}

function comparison(
  operator: string,
  compare: (a: number, b: number) => boolean,
): Row {
  return {
    kind: "operator",
    operator,
    arity: 2,
    apply: ([a, b]) => {
      const left = numberOf(force(operand(a)));
      const right = numberOf(force(operand(b)));
      return left !== null && right !== null
        ? constant(compare(left, right))
        : hole("value");
    },
  };
}

function negatedEquals(a: Value, b: Value): Value {
  const same = equals(a, b);
  const settled = constantOf(same);
  return typeof settled === "boolean" ? constant(!settled) : same;
}

/** The literal texts a value can be, or null when it can be anything else too. */
function variantNames(value: Value): readonly string[] | null {
  const pieces = piecesOf(value);
  const [only] = pieces;
  return pieces.length === 1 && only?.kind === "text" ? only.options : null;
}

/**
 * Whether a value is the variant `name`: true when every variant it can
 * be is that one, false when none is, and unknown otherwise or for a
 * value that isn't a struct or a variant the engine built.
 */
function variantIs(value: Value, name: Value): Value {
  const wanted = literalOf(name);
  const tag =
    value.kind === "record" ? value.fields.get(VARIANT_FIELD) : undefined;
  const names = tag === undefined ? null : variantNames(force(tag.value));
  if (
    wanted === null ||
    tag === undefined ||
    tag.presence !== "one" ||
    names === null
  ) {
    return hole("value");
  }
  if (names.every((one) => one === wanted)) {
    return constant(true);
  }
  return names.includes(wanted) ? hole("value") : constant(false);
}

const OPERATORS: readonly Row[] = [
  {
    kind: "operator",
    operator: "+",
    arity: 2,
    apply: ([a, b]) => rustPlus(operand(a), operand(b)),
  },
  arithmetic("-", (a, b) => a - b),
  {
    kind: "operator",
    operator: "-",
    arity: 1,
    apply: ([a]) => {
      const value = numberOf(force(operand(a)));
      return value === null ? hole("value") : constant(-value);
    },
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
    apply: ([a, b]) => negatedEquals(operand(a), operand(b)),
  },
  comparison("<", (a, b) => a < b),
  comparison("<=", (a, b) => a <= b),
  comparison(">", (a, b) => a > b),
  comparison(">=", (a, b) => a >= b),
  fallbackRow("&&", takesLeftWhenFalse(rustTruthiness)),
  fallbackRow("||", (left) => rustTruthiness(left)),
  negationRow("!", rustTruthiness),
  { kind: "operator", operator: SAME, arity: 1, apply: ([a]) => operand(a) },
  {
    kind: "operator",
    operator: VARIANT_IS,
    arity: 2,
    apply: ([value, name], contentOf) =>
      variantIs(force(contentOf(operand(value))), force(operand(name))),
  },
];

/** A value of a variant with one field, as `Ok(x)` makes. */
export function wrapped(variant: string, inside: Value): Value {
  return record([
    [VARIANT_FIELD, text(variant)],
    ...fieldNames(variant, "0", "variant").map((name): [string, Value] => [
      name,
      inside,
    ]),
  ]);
}

const RECEIVER: CallOutput = { result: "receiver" };

type On = Extract<Row, { kind: "method" }>["on"];

type Receiver<Kind extends On> = Kind extends Value["kind"]
  ? Extract<Value, { kind: Kind }>
  : Value;

/** A method row, which the engine runs only on a receiver of the kind it is for. */
function method<Kind extends On>(
  name: string,
  on: Kind,
  apply: (receiver: Receiver<Kind>, input: CallInput) => Value | "receiver",
): Row {
  return {
    kind: "method",
    method: name,
    on,
    apply: (input) => {
      const receiver = input.receiver ?? missing(`receiver of ${name}`);
      const result = apply(receiver as Receiver<Kind>, input);
      return result === "receiver" ? RECEIVER : { result };
    },
  };
}

/** The methods that give their receiver's value as it is, for a string, a number, a path or a status. */
export const KEEPING: readonly string[] = [
  "to_string",
  "to_owned",
  "into",
  "clone",
  "as_str",
  "as_ref",
  "as_deref",
  "borrow",
  "display",
  "to_string_lossy",
  "into_owned",
  "as_u16",
  "to_path_buf",
  "as_path",
];

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

/** The text a value starts with before its first hole, when it has a single text there. */
function headOf(value: Value): string | null {
  const [first] = piecesOf(value);
  return first?.kind === "text" && first.options.length === 1
    ? (first.options[0] ?? null)
    : null;
}

/**
 * `Url::join`: a relative path replaces what follows the base's last
 * `/`, and one starting with `/` replaces the base's whole path. Only a
 * base and a path both known to the end settle; anything else is unknown.
 */
function urlJoined(base: Value, path: Value): Value {
  const written = literalOf(base);
  const added = literalOf(path);
  if (written === null || added === null || !URL.canParse(added, written)) {
    return hole("value");
  }
  return text(new URL(added, written).href);
}

function joinedOn(receiver: Value, args: readonly Value[]): Value {
  const [path] = args;
  if (path === undefined) {
    return hole("value");
  }
  const head = headOf(receiver);
  if (head !== null && SCHEME.test(head)) {
    return wrapped("Ok", urlJoined(receiver, force(path)));
  }
  const added = literalOf(path);
  if (added?.startsWith("/") === true) {
    return text(added);
  }
  return joinedPath([receiver, force(path)]);
}

/** The value inside an `Ok` or a `Some`, the default, or both, by which the receiver can be. */
function insideOr(receiver: Value, fallback: Value): Value {
  if (receiver.kind !== "record") {
    return readableFallback(receiver, fallback, unsettled);
  }
  const inside = receiver.fields.get(INSIDE_FIELD);
  if (inside === undefined) {
    return receiver.open ? hole("value") : fallback;
  }
  return inside.presence === "one"
    ? inside.value
    : join(inside.value, fallback);
}

/** A `Result` or an `Option` with the same value inside and anything else unknown, for a call that changes only the error side. */
function keepingInside(receiver: Extract<Value, { kind: "record" }>): Value {
  const inside = receiver.fields.get(INSIDE_FIELD);
  return inside === undefined
    ? record([], true)
    : { kind: "record", fields: new Map([[INSIDE_FIELD, inside]]), open: true };
}

const FALLBACKS: readonly string[] = [
  "unwrap_or",
  "unwrap_or_else",
  "unwrap_or_default",
];

const ERROR_SIDE: readonly string[] = [
  "map_err",
  "ok_or",
  "ok_or_else",
  "context",
  "with_context",
  "ok",
];

const METHODS: readonly Row[] = [
  method("to_string", "constant", (receiver) =>
    concat([receiver], rustConstantText),
  ),
  ...KEEPING.map((name) => method(name, "any", () => "receiver")),
  method("join", "string", (receiver, { args }) => joinedOn(receiver, args)),
  method("join", "sequence", (receiver, { args }) =>
    joined(receiver, args[0], rustConstantText),
  ),
  ...FALLBACKS.flatMap((name) =>
    (["record", "hole"] as const).map((on) =>
      method(name, on, (receiver, { args }) =>
        insideOr(force(receiver), force(operand(args[0]))),
      ),
    ),
  ),
  ...ERROR_SIDE.map((name) => method(name, "record", keepingInside)),
];

/** `StatusCode::from_u16(404)`: an `Ok` of the number, for one in the range a status can be. */
function statusFrom({ args }: CallInput): CallOutput {
  const value = args[0] === undefined ? null : numberOf(force(args[0]));
  const valid =
    value !== null &&
    Number.isInteger(value) &&
    value >= STATUS_RANGE.lowest &&
    value <= STATUS_RANGE.highest;
  return { result: valid ? wrapped("Ok", constant(value)) : hole("value") };
}

const FIRST_ARGUMENT = ({ args }: CallInput): CallOutput => ({
  result: args[0] ?? hole("value"),
});

const EMPTY = (): CallOutput => ({ result: text("") });

const PARSED_URL = ({ args }: CallInput): CallOutput => ({
  result: wrapped("Ok", args[0] ?? hole("value")),
});

const CALLEES: readonly Row[] = [
  ...[
    ["std::string::String", "from"],
    ["std::path::Path", "new"],
    ["std::path::PathBuf", "from"],
  ].map(
    ([module, name]): Row => ({
      kind: "callee",
      origin: { module: module ?? "", name: name ?? "" },
      apply: FIRST_ARGUMENT,
    }),
  ),
  ...[
    ["std::string::String", "new"],
    ["std::path::PathBuf", "new"],
  ].map(
    ([module, name]): Row => ({
      kind: "callee",
      origin: { module: module ?? "", name: name ?? "" },
      apply: EMPTY,
    }),
  ),
  ...["url::Url", "reqwest::Url"].map(
    (module): Row => ({
      kind: "callee",
      origin: { module, name: "parse" },
      apply: PARSED_URL,
    }),
  ),
  ...STATUS_TYPES.map(
    (module): Row => ({
      kind: "callee",
      origin: { module, name: "from_u16" },
      apply: statusFrom,
    }),
  ),
];

export const rustRows: readonly Row[] = [...OPERATORS, ...METHODS, ...CALLEES];

/** The calls some rows read, which leave their receiver and their arguments as they were. */
export interface ReadingCalls {
  readonly methods: ReadonlySet<string>;
  /** Each callee's full path, `http::StatusCode::from_u16`. */
  readonly callees: ReadonlySet<string>;
}

export function readingCallsOf(rows: readonly Row[]): ReadingCalls {
  return {
    methods: readingMethods(rows),
    callees: new Set(
      rows.flatMap((row) =>
        row.kind === "callee" ? [pathOfOrigin(row.origin)] : [],
      ),
    ),
  };
}

/** The full path of what a name comes from. */
export function pathOfOrigin({ module, name }: Origin): string {
  return `${module}::${name}`;
}
