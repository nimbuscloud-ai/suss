/**
 * Operations on sequences, records and strings that every language's
 * rows need: appending to a sequence, spreading one record over another,
 * joining one into a string, comparing two values. A row is one line
 * that calls one of these.
 */

import { posix } from "node:path";

import {
  type ConstantText,
  STRINGS_ONLY,
  textsOfConstant,
} from "./constantText.js";
import { join, joinAll } from "./lattice.js";
import {
  type Constant,
  concat,
  constant,
  constantOf,
  entryOf,
  environmentHole,
  float,
  force,
  fromSamePlace,
  hole,
  holePiece,
  type Item,
  isUndefined,
  type KeyKindOfValue,
  keyKindOfValue,
  keyTextOf,
  literalOf,
  mayHaveUnread,
  namesOpenTo,
  openOnlyTo,
  overUnread,
  overwritable,
  type Piece,
  type Range,
  record,
  replaceable,
  setEntry,
  string,
  takenOverUnread,
  text,
  textPiece,
  unbounded,
  type Value,
} from "./value.js";

import type { CallInput, CallOutput, Row } from "./language.js";
import type { Truthiness } from "./truthiness.js";

/** The sequence with `values` added at the end. */
export function appended(sequence: Value, values: readonly Value[]): Value {
  const content = force(sequence);
  if (content.kind === "sequence") {
    return {
      kind: "sequence",
      items: [
        ...content.items,
        ...values.map((value) => ({ value, presence: "one" as const })),
      ],
    };
  }
  if (content.kind === "unbounded") {
    return unbounded(joinAll([content.element, ...values]));
  }
  return unbounded(hole("value"));
}

/** The sequence with the elements of `other` added at the end. */
export function extended(sequence: Value, other: Value): Value {
  const added = force(other);
  if (added.kind === "sequence") {
    return appended(
      sequence,
      added.items.map((item) => item.value),
    );
  }
  const content = force(sequence);
  const elements =
    content.kind === "sequence"
      ? content.items.map((item) => item.value)
      : content.kind === "unbounded"
        ? [content.element]
        : [hole("value")];
  return unbounded(
    joinAll([
      ...elements,
      added.kind === "unbounded" ? added.element : hole("value"),
    ]),
  );
}

/**
 * The string a sequence makes when its elements are joined with a
 * separator. An element only one branch added becomes a piece that is
 * either that element with its separator or nothing. `written` is how
 * the join writes a constant, which can differ from how a template does.
 */
export function joined(
  sequence: Value,
  separator: Value | undefined,
  written: ConstantText,
): Value {
  const content = force(sequence);
  const sep = separator === undefined ? "," : (literalOf(separator) ?? null);
  if (content.kind === "unbounded" || sep === null) {
    return string([holePiece("value", "any")]);
  }
  if (content.kind !== "sequence") {
    return hole("value");
  }
  const pieces: Piece[] = [];
  content.items.forEach((item, i) => {
    const value = force(item.value);
    const lead = i === 0 ? "" : sep;
    const literal = literalOf(value) ?? onlyTextOf(value, written);
    if (item.presence === "optional") {
      pieces.push(
        literal === null
          ? holeInPlaceOf(value, "optional")
          : textPiece([`${lead}${literal}`, ""]),
      );
      return;
    }
    pieces.push(textPiece([lead]));
    if (literal !== null) {
      pieces.push(textPiece([literal]));
      return;
    }
    if (value.kind === "string") {
      pieces.push(...value.pieces);
      return;
    }
    pieces.push(holeInPlaceOf(value, "one"));
  });
  return string(pieces);
}

function holeInPlaceOf(value: Value, range: Range): Piece {
  return fromSamePlace(
    value,
    holePiece(value.kind === "hole" ? value.name : "value", range),
  );
}

function onlyTextOf(value: Value, written: ConstantText): string | null {
  const texts =
    value.kind === "constant" ? textsOfConstant(value, written) : null;
  return texts?.length === 1 ? (texts[0] ?? null) : null;
}

/** `a + b` when either side is a string; a sum when both are numbers. */
export function plus(a: Value, b: Value, written: ConstantText): Value {
  const left = force(a);
  const right = force(b);
  if (left.kind !== "constant" || right.kind !== "constant") {
    return concat([left, right], written);
  }
  const lc = constantOf(left);
  const rc = constantOf(right);
  if (typeof lc !== "number" || typeof rc !== "number") {
    return hole("value");
  }
  if (left.floats === "all" || right.floats === "all") {
    return float(lc + rc);
  }
  const floats = left.floats ?? right.floats;
  return floats === undefined
    ? constant(lc + rc)
    : { kind: "constant", options: [lc + rc], floats };
}

/**
 * Whether two values are the same, when both are one literal or
 * constant, or when one is present and the other is null or undefined.
 */
export function equals(a: Value, b: Value): Value {
  const left = literalOrConstant(a);
  const right = literalOrConstant(b);
  if (left !== null && right !== null) {
    return constant(left.is === right.is);
  }
  const present = [isPresent(a), isPresent(b)];
  return present.includes(true) && present.includes(false)
    ? constant(false)
    : hole("value");
}

/** The one literal or constant a value is, wrapped because the constant may be undefined. */
function literalOrConstant(value: Value): { is: string | Constant } | null {
  const literal = literalOf(value);
  if (literal !== null) {
    return { is: literal };
  }
  const only = constantOf(value);
  return only !== undefined || isUndefined(value) ? { is: only } : null;
}

/**
 * Whether a value is known to be a string that starts with `literal`.
 * The pieces before the first hole or set of literals form a known
 * head. Once that head is long enough to decide, the rest of the value
 * is never folded.
 */
export function startsWith(value: Value, literal: string): Value {
  const forced = force(value);
  if (forced.kind !== "string") {
    return hole("value");
  }
  let head = "";
  let settledToEnd = true;
  for (const piece of forced.pieces) {
    if (piece.kind === "hole" || piece.options.length !== 1) {
      settledToEnd = false;
      break;
    }
    head += piece.options[0] ?? "";
    if (head.length >= literal.length) {
      break;
    }
  }
  if (head.length >= literal.length) {
    return constant(head.startsWith(literal));
  }
  if (settledToEnd || literal.slice(0, head.length) !== head) {
    return constant(false);
  }
  return hole("value");
}

export function negated(value: Value): Value {
  const c = constantOf(value);
  if (c !== undefined) {
    return constant(!c);
  }
  const literal = literalOf(value);
  return literal === null ? hole("value") : constant(literal === "");
}

/** `!a` or `not a`, by the language's rule for what counts as true. */
export function negatedBy(truthiness: Truthiness, value: Value): Value {
  const truth = truthiness(value);
  return truth === null ? hole("value") : constant(!truth);
}

/**
 * Whether `a && b` takes its left side, by the language's rule. `a || b`
 * takes it when the rule says the left side is true, so its row is
 * given the rule itself.
 */
export function takesLeftWhenFalse(
  truthiness: Truthiness,
): (left: Value) => boolean | null {
  return (left) => {
    const truth = truthiness(left);
    return truth === null ? null : !truth;
  };
}

/** A language's `!` or `not`. */
export function negationRow(operator: string, truthiness: Truthiness): Row {
  return {
    kind: "operator",
    operator,
    arity: 1,
    apply: ([a], contentOf) => negatedBy(truthiness, contentOf(operand(a))),
  };
}

/**
 * A language's `&&`, `||` or `??`, which takes the left side when
 * `takesLeft` says so and the right side when it says not. A row that
 * cannot tell joins the two.
 */
export function fallbackRow(
  operator: string,
  takesLeft: (left: Value) => boolean | null,
): Row {
  return {
    kind: "operator",
    operator,
    arity: 2,
    apply: ([a, b], contentOf) =>
      fallback(operand(a), operand(b), (left) => takesLeft(contentOf(left))),
  };
}

/**
 * `&&` or `||` in a language where both sides are always booleans, by the
 * side that settles it: false for `&&` and true for `||`. Either side is
 * enough, so `open && false` is false whatever `open` is.
 */
export function booleanRow(
  operator: string,
  truthiness: Truthiness,
  settling: boolean,
): Row {
  return {
    kind: "operator",
    operator,
    arity: 2,
    apply: ([a, b], contentOf) => {
      const left = truthiness(contentOf(operand(a)));
      if (left === settling) {
        return constant(settling);
      }
      const right = truthiness(contentOf(operand(b)));
      return right === settling || (left !== null && right !== null)
        ? constant(right)
        : hole("value");
    },
  };
}

/** `a ?? b`, `a || b` and `a && b`, with the choice folded when the left side settles it. */
export function fallback(
  a: Value,
  b: Value,
  takesLeft: (left: Value) => boolean | null,
): Value {
  const left = force(a);
  const settled = takesLeft(left);
  if (settled === true) {
    return left;
  }
  if (settled === false) {
    return force(b);
  }
  return join(left, b);
}

/** Whether a value is certainly not null or undefined, or certainly is. */
export function isPresent(value: Value): boolean | null {
  const forced = force(value);
  if (
    forced.kind === "string" ||
    forced.kind === "sequence" ||
    forced.kind === "record" ||
    forced.kind === "unbounded"
  ) {
    return true;
  }
  if (forced.kind !== "constant") {
    return null;
  }
  const present = forced.options.map(
    (option) => option !== null && option !== undefined,
  );
  if (present.every(Boolean)) {
    return true;
  }
  return present.some(Boolean) ? null : false;
}

/** An operand the row received no value for becomes a hole. */
export function operand(value: Value | null | undefined): Value {
  return value ?? hole("value");
}

/**
 * `a ?? b` and `a || b` when one side is a hole return the other side,
 * because the resolution rules read a fallback that way. The value of
 * `process.env.X ?? "/v1"` becomes `/v1`, since the literal is the only
 * part of that expression the source spells out.
 */
export function readableFallback(
  a: Value,
  b: Value,
  takesLeft: (left: Value) => boolean | null,
): Value {
  const left = force(a);
  const right = force(b);
  if (left.kind === "hole") {
    return overUnread(right, left.name);
  }
  if (right.kind === "hole") {
    return left;
  }
  return fallback(left, right, takesLeft);
}

/** A path join of literal segments is folded as the library would; otherwise the segments are joined with `/`. */
export function joinedPath(args: readonly Value[]): Value {
  const forced = args.map(force);
  const literals = forced.map(literalOf);
  if (literals.every((literal) => literal !== null)) {
    return text(posix.join(...(literals as string[])));
  }
  return concat(
    forced.flatMap((arg, i) => (i === 0 ? [arg] : [text("/"), arg])),
    STRINGS_ONLY,
  );
}

/** A literal with its whitespace trimmed; anything else is a hole. */
export function stripped(
  value: Value,
  side: "both" | "start" | "end" = "both",
): Value {
  const literal = literalOf(value);
  if (literal === null) {
    return hole("value");
  }
  if (side === "start") {
    return text(literal.trimStart());
  }
  if (side === "end") {
    return text(literal.trimEnd());
  }
  return text(literal.trim());
}

/**
 * A string with each literal in it changed the same way, as a lower or
 * upper case call does. A set changes member by member. A hole stays a
 * hole, because its case is unknown.
 */
export function recased(value: Value, change: (text: string) => string): Value {
  const forced = force(value);
  if (forced.kind !== "string") {
    return forced.kind === "hole" ? forced : hole("value");
  }
  return string(
    forced.pieces.map((piece) =>
      piece.kind === "text" ? textPiece(piece.options.map(change)) : piece,
    ),
  );
}

/** A record's fields and whether it may have more, as the engine keeps one on the heap. */
export type RecordContent = Extract<Value, { kind: "record" }>;

const ANY_FIELD = (): null => null;

/**
 * `record` with `spread` written over it, as `{ ...record, ...spread }`
 * and Python's `dict.update` write it. A spread suss couldn't read may
 * set any field `mayWrite` gives, or any field at all when it gives
 * null. A field before it with such a name keeps its value, marked as
 * one the spread may replace. A field a spread has on only some runs
 * joins with the field before it.
 */
export function spreadOnto(
  record: RecordContent,
  spread: Value,
  mayWrite: () => ReadonlySet<string> | null = ANY_FIELD,
): RecordContent {
  const content = force(spread);
  const items =
    content.kind !== "record"
      ? new Map<string, Item>()
      : takenOverUnread(content)
        ? overwritable(content.fields)
        : content.fields;
  const unread =
    content.kind !== "record" || content.open || takenOverUnread(content);
  const names = unread ? (mayWrite() ?? namesOpenTo(content) ?? null) : null;
  const fields = new Map<string, Item>();
  for (const [name, item] of record.fields) {
    const replaced = unread && (names === null || names.has(name));
    fields.set(
      name,
      replaced ? { ...item, value: replaceable(item.value) } : item,
    );
  }
  for (const [name, item] of items) {
    setEntry(fields, name, spreadOver(fields.get(name), item));
  }
  if (!unread) {
    return recordLike(record, fields);
  }
  return withOpenNames(
    { kind: "record", fields, open: true },
    names === null ? undefined : namesStillOpen(record, names),
  );
}

/** Which fields an open record may still have unread after a spread that may set `names` is written over `record`. */
function namesStillOpen(
  record: RecordContent,
  names: ReadonlySet<string>,
): ReadonlySet<string> | undefined {
  if (!record.open) {
    return names;
  }
  const before = namesOpenTo(record);
  return before === undefined ? undefined : new Set([...before, ...names]);
}

/** A copy of `record` with `name` set to `item`. */
export function withField(
  record: RecordContent,
  name: string,
  item: Item,
): RecordContent {
  const fields = new Map(record.fields);
  setEntry(fields, name, item);
  return recordLike(record, fields);
}

/** A copy of `like` with `fields` in place of its own. */
function recordLike(
  like: RecordContent,
  fields: ReadonlyMap<string, Item>,
): RecordContent {
  return withOpenNames(
    { kind: "record", fields, open: like.open },
    namesOpenTo(like),
  );
}

function withOpenNames(
  record: RecordContent,
  names: ReadonlySet<string> | undefined,
): RecordContent {
  return openOnlyTo(record, names) as RecordContent;
}

/** `record` once something may have changed it so that no field is settled and any may have been added. */
function unsettled(record: RecordContent): RecordContent {
  return { kind: "record", fields: overwritable(record.fields), open: true };
}

/** A field a spread writes over `before`. One the spread has on only some runs leaves `before` on the others. */
function spreadOver(before: Item | undefined, item: Item): Item {
  if (before === undefined || item.presence === "one") {
    return item;
  }
  return {
    ...item,
    value: join(before.value, item.value),
    presence: before.presence,
  };
}

/**
 * Rows for a language's own methods that spread their arguments over a
 * dict or a hash in place, such as Python's `dict.update` and Ruby's
 * `merge!`: each positional argument in turn, then the keywords. A call
 * that may pass more than the row sees is read as one more spread suss
 * couldn't read.
 */
export function spreadInPlaceRows(methods: readonly string[]): Row[] {
  return recordRows(
    methods,
    ({ receiver, args, named, complete, contentOf }) => {
      let written = receiver;
      for (const arg of args) {
        written = spreadOnto(written, contentOf(arg));
      }
      if (named !== undefined && named.size > 0) {
        written = spreadOnto(written, record(named));
      }
      return complete === false ? spreadOnto(written, hole("value")) : written;
    },
  );
}

/** Rows for a language's own methods that set a key only when the dict lacks it, such as Python's `setdefault`. */
export function settingWhenMissingRows(methods: readonly string[]): Row[] {
  return recordRows(methods, ({ receiver, args }) => {
    const key = literalOf(operand(args[0]));
    if (key === null) {
      return settingSomeMissingKey(receiver);
    }
    const before = receiver.fields.get(key);
    if (
      before?.presence === "one" ||
      (before === undefined && mayHaveUnread(receiver, key))
    ) {
      return receiver;
    }
    const given = args[1] ?? constant(null);
    const fields = new Map(receiver.fields);
    fields.set(key, {
      value: before === undefined ? given : join(before.value, given),
      presence: "one",
    });
    return recordLike(receiver, fields);
  });
}

/** A key suss couldn't read set only when missing: a field every run has stays, and any other may now be set. */
function settingSomeMissingKey(receiver: RecordContent): RecordContent {
  const fields = new Map<string, Item>();
  for (const [name, item] of receiver.fields) {
    fields.set(
      name,
      item.presence === "one"
        ? item
        : { ...item, value: overUnread(item.value) },
    );
  }
  return { kind: "record", fields, open: true };
}

/** Rows for a language's own methods that set one key, as Ruby's `store(key, value)` does, read as `record[key] = value` is. */
export function storingKeyRows(methods: readonly string[]): Row[] {
  return recordRows(methods, ({ receiver, args }) => {
    const key = literalOf(operand(args[0]));
    return key === null
      ? spreadOnto(receiver, hole("value"))
      : withField(receiver, key, {
          value: args[1] ?? constant(null),
          presence: "one",
        });
  });
}

/**
 * Rows for a language's own methods that take one key out of a dict or a
 * hash and give what was under it, such as Python's `pop` and Ruby's `delete`.
 */
export function removingKeyRows(methods: readonly string[]): Row[] {
  return recordRows(
    methods,
    ({ receiver, args }) => {
      const asked = operand(args[0]);
      const key = keyTextOf(asked);
      if (key === null) {
        return unsettled(receiver);
      }
      const item = entryOf(receiver.fields, key, keyKindOfValue(asked));
      if (item === undefined || item.keyKind === "several") {
        return receiver;
      }
      const fields = new Map(receiver.fields);
      fields.delete(key);
      return recordLike(receiver, fields);
    },
    entryUnderKey,
  );
}

/**
 * Rows for a language's own methods that read one key of a dict or a
 * hash, such as Python's `get` and Ruby's `fetch`. An argument after the
 * key is what they give when the key is missing.
 */
export function readingKeyRows(methods: readonly string[]): Row[] {
  return methods.map((method) => ({
    kind: "method",
    method,
    on: "record",
    apply: (call) => ({
      result:
        call.receiver?.kind === "record"
          ? entryUnderKey({ ...call, receiver: call.receiver })
          : hole("value"),
    }),
  }));
}

function entryUnderKey({ receiver, args, complete }: RecordCall): Value {
  const asked = operand(args[0]);
  const key = keyTextOf(asked);
  const found =
    key === null ? "unread" : fieldIn(receiver, key, keyKindOfValue(asked));
  if (key === null || found === "unread") {
    return hole(key ?? "value");
  }
  if (found !== "missing" && receiver.fields.get(key)?.presence === "one") {
    return found;
  }
  if (complete === false) {
    return hole(key);
  }
  const given = args[1] ?? constant(null);
  return found === "missing" ? given : join(found, given);
}

/** What a value has under a key: "missing" for no entry, and "unread" when suss can't tell. */
export type Member = Value | "missing" | "unread";

/** What a record, a sequence or an unbounded list has under a key, or null when it is none of those. */
export function memberIn(
  content: Value,
  name: string,
  keyKind?: KeyKindOfValue,
): Member | null {
  if (content.kind === "record") {
    return fieldIn(content, name, keyKind);
  }
  if (content.kind === "sequence") {
    return name === "length"
      ? constant(content.items.length)
      : (content.items[Number(name)]?.value ?? "unread");
  }
  return content.kind === "unbounded" && Number.isInteger(Number(name))
    ? content.element
    : null;
}

function fieldIn(
  content: RecordContent,
  name: string,
  keyKind: KeyKindOfValue | undefined,
): Member {
  const item = entryOf(content.fields, name, keyKind);
  // A record that is a default taken over an unread value may have
  // other fields than these, or none of them.
  const unread = takenOverUnread(content);
  if (item !== undefined) {
    return unread ? overUnread(item.value) : item.value;
  }
  return unread || mayHaveUnread(content, name) ? "unread" : "missing";
}

/** The first or the last entry of a list. */
type ListEnd = "first" | "last";

/** Rows for a language's own methods that read an end of a list, such as Ruby's `first`. */
export function readingEndRows(methods: Record<string, ListEnd>): Row[] {
  return listRows(
    Object.keys(methods),
    ({ receiver, args, complete }, name) => ({
      result:
        args.length > 0 || complete === false
          ? hole("value")
          : entryAtEnd(receiver, methods[name] ?? "first"),
    }),
  );
}

/** Rows for a language's own methods that take an end of a list off and give it, such as Ruby's `shift`. */
export function takingEndRows(methods: Record<string, ListEnd>): Row[] {
  return writingListRows(
    Object.keys(methods),
    ({ receiver, args, complete }, name) => {
      const end = methods[name] ?? "first";
      if (
        args.length > 0 ||
        complete === false ||
        receiver.kind !== "sequence"
      ) {
        return { result: hole("value"), receiver: reordered(receiver) };
      }
      const items =
        end === "first" ? receiver.items.slice(1) : receiver.items.slice(0, -1);
      return {
        result: entryAtEnd(receiver, end),
        // An entry that isn't always there may leave the one beside it in its place.
        receiver: receiver.items.every((item) => item.presence === "one")
          ? { kind: "sequence", items }
          : reordered(receiver),
      };
    },
  );
}

/**
 * Rows for a language's own methods that change a list in ways the
 * engine doesn't follow, such as `reverse` or `insert`.
 */
export function changedListRows(methods: readonly string[]): Row[] {
  return writingListRows(methods, ({ receiver }) => ({
    result: hole("value"),
    receiver: reordered(receiver),
  }));
}

function entryAtEnd(list: ListContent, end: ListEnd): Value {
  if (list.kind === "unbounded") {
    return list.element;
  }
  const item = end === "first" ? list.items[0] : list.items.at(-1);
  return item?.presence === "one" ? item.value : hole("value");
}

/** The list once its entries may have moved, and others may have come in. */
function reordered(list: ListContent): Value {
  const entries =
    list.kind === "unbounded"
      ? [list.element]
      : list.items.map((item) => item.value);
  return unbounded(joinAll([...entries, hole("value")]));
}

type ListContent = Extract<Value, { kind: "sequence" | "unbounded" }>;

interface ListCall extends Omit<CallInput, "receiver"> {
  readonly receiver: ListContent;
}

function writingListRows(
  methods: readonly string[],
  apply: (call: ListCall, method: string) => CallOutput,
): Row[] {
  return listRows(methods, apply).map((row) => ({ ...row, writes: true }));
}

function listRows(
  methods: readonly string[],
  apply: (call: ListCall, method: string) => CallOutput,
): Extract<Row, { kind: "method" }>[] {
  return methods.flatMap((method) =>
    (["sequence", "unbounded"] as const).map((on) => ({
      kind: "method" as const,
      method,
      on,
      apply: (call: CallInput) => {
        const { receiver } = call;
        return receiver?.kind === "sequence" || receiver?.kind === "unbounded"
          ? apply({ ...call, receiver }, method)
          : { result: hole("value") };
      },
    })),
  );
}

/**
 * Rows for a language's own methods that change a dict or a hash in
 * ways the engine doesn't follow, such as Python's `clear`. Every field
 * may have been written over or taken away and others added.
 */
export function changedInPlaceRows(methods: readonly string[]): Row[] {
  return recordRows(methods, ({ receiver }) => unsettled(receiver));
}

interface RecordCall extends Omit<CallInput, "receiver"> {
  readonly receiver: RecordContent;
}

/** One writing row per method on a record, each giving the record's new content. */
function recordRows(
  methods: readonly string[],
  write: (call: RecordCall) => RecordContent,
  read: (call: RecordCall) => Value = () => hole("value"),
): Row[] {
  return methods.map((method) => ({
    kind: "method",
    method,
    on: "record",
    writes: true,
    apply: (call) => {
      if (call.receiver?.kind !== "record") {
        return { result: hole("value"), receiver: hole("value") };
      }
      const onRecord = { ...call, receiver: call.receiver };
      return { result: read(onRecord), receiver: write(onRecord) };
    },
  }));
}

/** The rows for a language's lower and upper case methods, under that language's method names. */
export function caseRows(lower: string, upper: string): Row[] {
  return [
    {
      kind: "method",
      method: lower,
      on: "string",
      apply: ({ receiver }) => ({
        result: recased(operand(receiver), (text) => text.toLowerCase()),
      }),
    },
    {
      kind: "method",
      method: upper,
      on: "string",
      apply: ({ receiver }) => ({
        result: recased(operand(receiver), (text) => text.toUpperCase()),
      }),
    },
  ];
}

/** A read of the environment is its default when one is written, else a hole named after the variable. */
export function environmentRead(args: readonly Value[]): Value {
  const name = literalOf(operand(args[0]));
  const fallbackValue = args[1];
  // The deployment sets the variable or leaves it to the default, which
  // is read the way the default of `x || default` is.
  if (fallbackValue !== undefined) {
    return overUnread(force(fallbackValue), name ?? "value");
  }
  return environmentHole(name ?? "value");
}

/** Where a getter takes its key and its fallback: an argument, or a block, which has no value to read. */
export interface GetterPositions {
  readonly key: { readonly at: number };
  readonly fallback?: FallbackPlace | readonly FallbackPlace[];
}

type FallbackPlace = { readonly at: number } | { readonly block: true };

/**
 * How a language spells a read of one environment variable: the global
 * paths of the environment object, the methods called on it that read
 * one entry, and the functions that do, by global path. A read chain
 * says each of these, and the rows below are made from what it says.
 */
export interface EnvironmentSpellings {
  readonly paths: readonly string[];
  readonly getters: Readonly<Record<string, GetterPositions>>;
  readonly functions: Readonly<Record<string, GetterPositions>>;
}

/**
 * A read of the environment through one of its getters or functions,
 * `os.getenv("X", d)`, `os.environ.get("X", d)` or `ENV.fetch("X", d)`,
 * is its fallback when it passes one, read at the getter's own positions.
 */
export function environmentRows(spellings: EnvironmentSpellings): Row[] {
  const origins = [
    ...Object.entries(spellings.functions).map(([path, getter]) => {
      const dot = path.lastIndexOf(".");
      return {
        origin: { module: path.slice(0, dot), name: path.slice(dot + 1) },
        getter,
      };
    }),
    ...Object.entries(spellings.getters).flatMap(([name, getter]) =>
      spellings.paths.map((module) => ({ origin: { module, name }, getter })),
    ),
  ];
  return origins.map(({ origin, getter }) => ({
    kind: "callee",
    origin,
    apply: ({ args }) => ({
      result: environmentRead(getterArguments(args, getter)),
    }),
  }));
}

/** The key a getter call passes, then its fallback, as `environmentRead` takes them. */
function getterArguments(
  args: readonly Value[],
  getter: GetterPositions,
): Value[] {
  const key = args[getter.key.at];
  const fallback = args[fallbackPosition(getter)];
  if (key === undefined) {
    return [];
  }
  return fallback === undefined ? [key] : [key, fallback];
}

/** The position a getter takes its fallback at, or -1 when it takes none by position. */
function fallbackPosition(getter: GetterPositions): number {
  const places = getter.fallback === undefined ? [] : [getter.fallback].flat();
  const place = places.find(
    (one): one is { readonly at: number } => !("block" in one),
  );
  return place?.at ?? -1;
}
