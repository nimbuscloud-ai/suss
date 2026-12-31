/**
 * The abstract values the evaluator computes.
 *
 * A value folds everything the source determines and keeps a hole for
 * everything else. A string is a list of pieces, each a small set of
 * literals or a hole that covers some number of path segments. A
 * sequence and a record keep the elements the source wrote, with an
 * element marked optional when only one branch wrote it. A number,
 * boolean, null or undefined is a small set of constants. `floats` says
 * whether its numbers are floats, on all paths or on some.
 *
 * A `ref` points at an allocation in the engine's local heap, so two
 * names bound to the same array see the same pushes. A `deferred` value
 * is one nothing has asked the content of yet; `force` computes it once.
 */

import { secretsUnder, withSecrets } from "@suss/behavioral-ir";

import { textsOfConstant } from "./constantText.js";
import { COUNTS_NOTHING, type Kept, type ReadCounter } from "./reads.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type { ConstantText } from "./constantText.js";

export type Range = "one" | "optional" | "many" | "any";

export type Piece =
  | { readonly kind: "text"; readonly options: readonly string[] }
  | { readonly kind: "hole"; readonly name: string; readonly range: Range };

export type Constant = number | boolean | null | undefined;

export type Presence = "one" | "optional";

/** What a record's key is, in a language where `1` and `"1"`, or `:id` and `"id"`, are two keys. */
export type KeyKind = "constant" | "string" | "symbol";

export interface Item {
  readonly value: Value;
  readonly presence: Presence;
  /**
   * For an entry of a record, when the lowering says what its key is. A
   * record has one entry for each text, so `"several"` marks one that
   * two keys share, and its value is a hole.
   */
  readonly keyKind?: KeyKind | "several" | undefined;
}

export type Value =
  | { readonly kind: "string"; readonly pieces: readonly Piece[] }
  | {
      readonly kind: "constant";
      readonly options: readonly Constant[];
      readonly floats?: "all" | "some" | undefined;
    }
  | { readonly kind: "sequence"; readonly items: readonly Item[] }
  | { readonly kind: "unbounded"; readonly element: Value }
  | {
      readonly kind: "record";
      readonly fields: ReadonlyMap<string, Item>;
      readonly open: boolean;
    }
  | { readonly kind: "hole"; readonly name: string }
  | { readonly kind: "ref"; readonly id: number }
  | { readonly kind: "deferred"; readonly force: () => Value };

/**
 * A set of literals wider than this becomes a hole. The cap is wide
 * enough that a string literal union or an enum of ordinary size, read
 * from a declared type, stays a set of literals.
 */
export const SET_CAP = 16;

export function text(literal: string): Value {
  return { kind: "string", pieces: normalizePieces([textPiece([literal])]) };
}

export function textPiece(options: readonly string[]): Piece {
  return { kind: "text", options: uniqueSorted(options) };
}

export function holePiece(name: string, range: Range = "one"): Piece {
  return { kind: "hole", name, range };
}

export function string(pieces: readonly Piece[]): Value {
  return { kind: "string", pieces: normalizePieces(pieces) };
}

export function hole(name: string): Value {
  return { kind: "hole", name };
}

export function constant(value: Constant): Value {
  return { kind: "constant", options: [value] };
}

/** A number a language keeps as a float, `1.0`. */
export function float(value: number): Value {
  return { kind: "constant", options: [value], floats: "all" };
}

export function sequence(values: readonly Value[]): Value {
  return {
    kind: "sequence",
    items: values.map((value) => ({ value, presence: "one" })),
  };
}

export function unbounded(element: Value): Value {
  return { kind: "unbounded", element };
}

export function record(
  fields: Iterable<readonly [string, Value]>,
  open = false,
): Value {
  const map = new Map<string, Item>();
  for (const [name, value] of fields) {
    map.set(name, { value, presence: "one" });
  }
  return { kind: "record", fields: map, open };
}

/** A value `compute` works out the first time something asks for it. Each later use counts what that read again. */
export function deferred(
  compute: () => Value,
  name = "value",
  counter: ReadCounter = COUNTS_NOTHING,
): Value {
  let kept: Kept<Value> | undefined;
  let computing = false;
  return {
    kind: "deferred",
    force: () => {
      if (kept !== undefined) {
        counter.again(kept.reads);
        return kept.value;
      }
      // A value that depends on itself is unknown.
      if (computing) {
        return hole(name);
      }
      computing = true;
      kept = counter.noted(() => force(compute()));
      computing = false;
      return kept.value;
    },
  };
}

/** The value with any deferral computed. Never a `deferred`. */
export function force(value: Value): Value {
  return value.kind === "deferred" ? value.force() : value;
}

/**
 * Defaults a fallback took only because the value before it did not
 * read, such as `500` in `x || 500` when `x` is a hole, each with the
 * name of that hole when it has one. Every other reader sees the default
 * as the value, which is what a route path or a config default wants.
 * The mark is kept apart from the value, so a summary never changes
 * because of it.
 */
const TAKEN_OVER_UNREAD = new WeakMap<Value, string | undefined>();

/** A copy of a fallback's default, marked as taken over an unread value, with `over` as that value's name when the source gives one. */
export function overUnread(value: Value, over?: string): Value {
  const forced = force(value);
  const copy = withSecretsOf(forced, { ...forced });
  TAKEN_OVER_UNREAD.set(copy, over);
  return copy;
}

/**
 * Strings suss read under the name of a password, a token or a key, and
 * strings computed from one, each with the secrets in its text. Whoever
 * writes the text into a summary passes them on, so they can be hidden
 * there. The evaluator itself goes on with the whole text.
 */
const SECRETS_IN = new WeakMap<Value, readonly string[]>();

const NO_SECRETS: readonly string[] = [];

export function secretsIn(value: Value): readonly string[] {
  return SECRETS_IN.get(force(value)) ?? NO_SECRETS;
}

/** References to a list under such a name, `API_TOKENS`. Its items get the name when somebody follows the reference. */
const LIST_UNDER = new WeakMap<Value, string>();

/** The value of something that has the name of a secret, `API_TOKEN` or `settings["password"]`. */
export function readAsSecret(value: Value, name: string): Value {
  const forced = force(value);
  if (forced.kind !== "ref") {
    const texts = literalsOf(forced, SET_CAP) ?? NO_SECRETS;
    return havingSecrets(itemsUnder(forced, name), secretsUnder(name, texts));
  }

  const copy = keepingMark(forced, { ...forced });
  LIST_UNDER.set(copy, name);
  return copy;
}

/** A list with each item read under the list's name, and any other value as it is. */
function itemsUnder(value: Value, name: string): Value {
  const under = (item: Value): Value =>
    item.kind === "deferred"
      ? deferred(() => readAsSecret(item, name), name)
      : readAsSecret(item, name);
  if (value.kind === "sequence") {
    const items = value.items.map((item) => ({
      ...item,
      value: under(item.value),
    }));
    return keepingMark(value, { ...value, items });
  }

  return value.kind === "unbounded"
    ? keepingMark(value, unbounded(under(value.element)))
    : value;
}

function havingSecrets(value: Value, secrets: readonly string[]): Value {
  if (secrets.length === 0) {
    return value;
  }
  const copy = keepingMark(value, { ...value });
  SECRETS_IN.set(copy, [...new Set([...secretsIn(value), ...secrets])]);
  return copy;
}

/** `to`, which nobody else has yet, with what is known of secrets in `from`, which it's a copy of. */
export function withSecretsOf(from: Value, to: Value): Value {
  const secrets = SECRETS_IN.get(from);
  if (secrets !== undefined) {
    SECRETS_IN.set(to, secrets);
  }

  const listName = LIST_UNDER.get(from);
  if (listName !== undefined && to.kind === "ref") {
    LIST_UNDER.set(to, listName);
  }
  return to;
}

/** A value computed from others, with what is known of them: an unread one that a default was taken over, and the secrets that are still in its text. */
export function computedFrom(
  result: Value,
  sources: readonly (Value | null)[],
): Value {
  return keepingSecrets(overUnreadFrom(result, sources), sources);
}

/** `result` with the secrets of the values it's made from, as far as they're still in its text. */
export function keepingSecrets(
  result: Value,
  sources: readonly (Value | null)[],
): Value {
  // Asking a source for its secrets computes it, so that's left for a result that can have one.
  const forced = force(result);
  if (forced.kind !== "string") {
    return result;
  }

  const secrets = sources.flatMap((source) =>
    source === null ? NO_SECRETS : secretsIn(source),
  );
  return secrets.length === 0
    ? result
    : havingSecrets(forced, secretsLeftIn(forced.pieces, secrets));
}

/** The secrets as the pieces write them, which a computation can have trimmed or written in another case. */
function secretsLeftIn(
  pieces: readonly Piece[],
  secrets: readonly string[],
): string[] {
  const texts = pieces.flatMap((piece) =>
    piece.kind === "text" ? piece.options : NO_SECRETS,
  );
  return secrets.flatMap((secret) => {
    const sought = secret.trim().toLowerCase();
    return texts.flatMap((text) => {
      const at = text.toLowerCase().indexOf(sought);
      return at === -1 ? NO_SECRETS : [text.slice(at, at + sought.length)];
    });
  });
}

/**
 * Whether a value is a fallback's default taken over an unread value.
 * A reader that claims the value outright, as a response status does,
 * claims nothing for one, since the unread value may be anything.
 */
export function takenOverUnread(value: Value): boolean {
  return TAKEN_OVER_UNREAD.has(force(value));
}

/**
 * The name of the unread value a fallback's default was taken over,
 * `BASE_PATH` for `process.env.BASE_PATH ?? ""`, or undefined when the
 * value is no such default or the source gives no name for what it replaced.
 */
export function defaultTakenOver(value: Value): string | undefined {
  return TAKEN_OVER_UNREAD.get(force(value));
}

/**
 * Holes the evaluator left for a read without asking about it, each with
 * the question, which says whether the read has an answer.
 */
const LEFT_UNASKED = new WeakMap<Value | Piece, () => boolean>();

/** A hole for a read nobody asked about yet. `hasAnswer` asks. */
export function unaskedHole(name: string, hasAnswer: () => boolean): Value {
  const made = hole(name);
  LEFT_UNASKED.set(made, hasAnswer);
  return made;
}

/**
 * Holes for what the program may read out of its environment, each with
 * the question that says whether it does. The deployment may set a
 * variable to `reports/daily`, so a reader of a request's path asks
 * about each hole there. Nobody else does, because following a name back
 * to `process.env` takes time.
 */
const FROM_ENVIRONMENT = new WeakMap<Value | Piece, () => boolean>();

/**
 * Holes that met a query or fragment string (`?…` or `#…`) at a branch
 * join, so at the end of a request URL they may start the query rather
 * than add to the path.
 */
const MAY_START_QUERY = new WeakSet<Value | Piece>();

export function markedMayStartQuery<Hole extends Value | Piece>(
  unread: Hole,
): Hole {
  if (MAY_START_QUERY.has(unread)) {
    return unread;
  }
  const copy = fromSamePlace(unread, copyOfHole(unread));
  MAY_START_QUERY.add(copy);
  return copy;
}

export function mayStartQuery(unread: Value | Piece): boolean {
  return MAY_START_QUERY.has(unread);
}

const CERTAINLY = () => true;

/** A hole for an environment variable, or for the environment itself. */
export function environmentHole(name: string): Value {
  return askedOfEnvironment(hole(name), CERTAINLY);
}

/** `made`, a hole nobody else has yet, with the question whether it's read out of the environment. */
export function askedOfEnvironment<Hole extends Value | Piece>(
  made: Hole,
  isRead: () => boolean,
): Hole {
  FROM_ENVIRONMENT.set(made, isRead);
  return made;
}

export function isFromEnvironment(unread: Value | Piece): boolean {
  return FROM_ENVIRONMENT.get(unread)?.() === true;
}

/**
 * `read`, the hole for a member of a hole, from the environment too when
 * the object is, as `env.AREA` is off `process.env`. A question `read`
 * already has follows the object too, so an unsure one adds nothing.
 */
export function readOffHole(object: Value, read: Value): Value {
  return FROM_ENVIRONMENT.has(read) &&
    FROM_ENVIRONMENT.get(object) !== CERTAINLY
    ? read
    : fromSamePlace(object, read);
}

/** `to`, from the environment too when `from` is. */
export function fromSamePlace<Hole extends Value | Piece>(
  from: Value | Piece,
  to: Hole,
): Hole {
  const isRead = FROM_ENVIRONMENT.get(from);
  const own = FROM_ENVIRONMENT.get(to);
  if (isRead === undefined || own === CERTAINLY || own === isRead) {
    return to;
  }

  const either =
    own === undefined || isRead === CERTAINLY
      ? isRead
      : () => own() || isRead();
  return askedOfEnvironment(copyOfHole(to), either);
}

/** `value` once its slashes are escaped, which leaves an environment variable in it one segment of a path like any other value. */
export function withSlashesEscaped(value: Value): Value {
  const read = force(value);
  return read.kind === "string"
    ? {
        kind: "string",
        pieces: read.pieces.map((piece) =>
          FROM_ENVIRONMENT.has(piece) ? copyOfHole(piece) : piece,
        ),
      }
    : read;
}

/** `to`, a hole nobody else has yet and that is one only because `from` is, so what is known of `from` is known of it: the question about it, and where it comes from. */
export function inPlaceOf<Hole extends Value | Piece>(
  from: Value,
  to: Hole,
): Hole {
  const hasAnswer = LEFT_UNASKED.get(from);
  if (hasAnswer !== undefined) {
    LEFT_UNASKED.set(to, hasAnswer);
  }
  if (MAY_START_QUERY.has(from)) {
    MAY_START_QUERY.add(to);
  }
  const isRead = FROM_ENVIRONMENT.get(from);
  return isRead === undefined ? to : askedOfEnvironment(to, isRead);
}

function copyOfHole<Hole extends Value | Piece>(unread: Hole): Hole {
  const copy = { ...unread };
  const hasAnswer = LEFT_UNASKED.get(unread);
  if (hasAnswer !== undefined) {
    LEFT_UNASKED.set(copy, hasAnswer);
  }
  if (MAY_START_QUERY.has(unread)) {
    MAY_START_QUERY.add(copy);
  }
  return copy;
}

/** `a`, a hole two reads left alike, with the question of both. It has none when either has none. */
export function askingBoth<Hole extends Value | Piece>(
  a: Hole,
  b: Value | Piece,
): Hole {
  const startsQuery = MAY_START_QUERY.has(a) || MAY_START_QUERY.has(b);
  const withQuery = (holeValue: Hole): Hole =>
    startsQuery ? markedMayStartQuery(holeValue) : holeValue;
  const first = LEFT_UNASKED.get(a);
  const second = LEFT_UNASKED.get(b);
  if (first === undefined || first === second) {
    return withQuery(a);
  }
  const made = fromSamePlace(a, { ...a });
  if (second !== undefined) {
    LEFT_UNASKED.set(made, () => first() || second());
  }
  return withQuery(made);
}

/** A hole that wins over another value where two branches meet. Which branch runs could change it too, so its own question isn't enough. */
export function withoutQuestion(unread: Value): Value {
  if (!LEFT_UNASKED.has(unread)) {
    return unread;
  }
  const copy = fromSamePlace(unread, { ...unread });
  if (MAY_START_QUERY.has(unread)) {
    MAY_START_QUERY.add(copy);
  }
  return copy;
}

/**
 * Whether asking what the evaluator left unasked could give another
 * value. A hole says so when it still has its question. A hole without
 * one, a choice between several values, and anything else that is open
 * could each depend on something nobody asked, so they always count.
 */
export function mayChangeWhenAsked(value: Value): boolean {
  if (
    value.kind === "deferred" ||
    takenOverUnread(value) ||
    mayBeReplaced(value)
  ) {
    return true;
  }
  if (value.kind === "string") {
    return value.pieces.some((piece) =>
      piece.kind === "text" ? piece.options.length !== 1 : hasAnswer(piece),
    );
  }
  if (value.kind === "constant") {
    return value.options.length !== 1;
  }
  if (value.kind === "sequence") {
    return value.items.some(itemMayChange);
  }
  if (value.kind === "record") {
    return value.open || [...value.fields.values()].some(itemMayChange);
  }
  return value.kind !== "hole" || hasAnswer(value);
}

function itemMayChange({ value, presence }: Item): boolean {
  return presence === "optional" || mayChangeWhenAsked(value);
}

function hasAnswer(unread: Value | Piece): boolean {
  return LEFT_UNASKED.get(unread)?.() ?? true;
}

/**
 * Values written into an object before something suss couldn't read
 * that may write over them, such as `"GET"` in `{ method: "GET",
 * ...options }`. The value is still the likeliest one, so only a reader
 * that reports how sure it is, as a request's method does, asks.
 */
const MAY_BE_REPLACED = new WeakSet<Value>();

/**
 * For an open record, the only names the part suss couldn't read may
 * have, when a declared type says which, as the type of `options` does
 * for `{ url, ...options }`.
 */
const OPEN_ONLY_TO = new WeakMap<Value, ReadonlySet<string>>();

/** A copy of `value` marked as one something written later may replace. A default taken over an unread value stays as it is. */
export function replaceable(value: Value): Value {
  const forced = force(value);
  if (takenOverUnread(forced) || MAY_BE_REPLACED.has(forced)) {
    return forced;
  }
  const copy = withSecretsOf(forced, { ...forced });
  MAY_BE_REPLACED.add(copy);
  copyOpenOnlyTo(forced, copy);
  return copy;
}

export function mayBeReplaced(value: Value): boolean {
  return MAY_BE_REPLACED.has(force(value));
}

/** A copy of an open record whose unread part may have only `names`, or the record as it is when `names` is undefined. */
export function openOnlyTo(
  record: Value,
  names: ReadonlySet<string> | undefined,
): Value {
  if (names === undefined) {
    return record;
  }
  const copy = { ...force(record) };
  OPEN_ONLY_TO.set(copy, names);
  if (MAY_BE_REPLACED.has(force(record))) {
    MAY_BE_REPLACED.add(copy);
  }
  return copy;
}

/** The only names an open record's unread part may have, or undefined when it may have any. */
export function namesOpenTo(record: Value): ReadonlySet<string> | undefined {
  return OPEN_ONLY_TO.get(force(record));
}

/** Whether the part of a record suss couldn't read may have the field `name`. */
export function mayHaveUnread(
  record: Extract<Value, { kind: "record" }>,
  name: string,
): boolean {
  return record.open && (namesOpenTo(record)?.has(name) ?? true);
}

function copyOpenOnlyTo(from: Value, to: Value): void {
  const names = OPEN_ONLY_TO.get(from);
  if (names !== undefined) {
    OPEN_ONLY_TO.set(to, names);
  }
}

/**
 * `to`, marked the way `from` is marked, for a value rebuilt from
 * another: a record read out of the heap, or one with its deferrals
 * computed.
 */
export function keepingMark(from: Value, to: Value): Value {
  const listName = LIST_UNDER.get(force(from));
  const read =
    listName === undefined || to.kind === "ref"
      ? withSecretsOf(force(from), to)
      : itemsUnder(to, listName);
  if (takenOverUnread(from)) {
    return overUnread(read, defaultTakenOver(from));
  }
  const kept = openOnlyTo(read, namesOpenTo(from));
  return mayBeReplaced(from) ? replaceable(kept) : kept;
}

/**
 * The fields, each marked as a default taken over an unread value, for
 * an object that something suss did not read may have changed in a way
 * that leaves none of them settled, as Python's `dict.clear` does.
 */
export function overwritable(
  fields: ReadonlyMap<string, Item>,
): Map<string, Item> {
  const marked = new Map<string, Item>();
  for (const [name, item] of fields) {
    marked.set(name, { ...item, value: overUnread(item.value) });
  }
  return marked;
}

/** What a key is, by its value alone. `"text"` is a string or a symbol, which only the source tells apart. */
export type KeyKindOfValue = KeyKind | "text";

export function keyKindOfValue(key: Value): KeyKindOfValue {
  return key.kind === "constant" ? "constant" : "text";
}

/** The text a record has an entry under for this key, or null when the key isn't one value. */
export function keyTextOf(key: Value): string | null {
  const forced = force(key);
  return forced.kind === "constant" && forced.options.length === 1
    ? String(forced.options[0])
    : literalOf(forced);
}

/** The entry for a key, which isn't the one with its text when that is known to be another kind of key. */
export function entryOf(
  fields: ReadonlyMap<string, Item>,
  name: string,
  keyKind: KeyKindOfValue | undefined,
): Item | undefined {
  const item = fields.get(name);
  return item !== undefined && isOtherKey(item.keyKind, keyKind)
    ? undefined
    : item;
}

/** Sets an entry, or leaves a hole when another kind of key with the same text has one. */
export function setEntry(
  fields: Map<string, Item>,
  name: string,
  item: Item,
): void {
  const before = fields.get(name)?.keyKind;
  const isShared = before === "several" || isOtherKey(before, item.keyKind);
  fields.set(
    name,
    isShared
      ? { value: hole("value"), presence: "one", keyKind: "several" }
      : item,
  );
}

function isOtherKey(
  a: Item["keyKind"],
  b: Item["keyKind"] | KeyKindOfValue,
): boolean {
  if (b === "text") {
    return a === "constant";
  }
  const areKnown = a !== undefined && b !== undefined;
  return areKnown && a !== "several" && b !== "several" && a !== b;
}

function uniqueSorted(options: readonly string[]): readonly string[] {
  return [...new Set(options)].sort();
}

/**
 * Adjacent single literals become one literal, and an empty literal
 * disappears. A set of literals stays its own piece, since merging two
 * sets multiplies them.
 */
export function normalizePieces(pieces: readonly Piece[]): readonly Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    if (piece.kind === "text" && piece.options.length > SET_CAP) {
      out.push(holePiece("value"));
      continue;
    }
    if (piece.kind === "text" && piece.options.length === 1) {
      const only = piece.options[0] ?? "";
      if (only === "") {
        continue;
      }
      const last = out[out.length - 1];
      if (last?.kind === "text" && last.options.length === 1) {
        out[out.length - 1] = textPiece([`${last.options[0] ?? ""}${only}`]);
        continue;
      }
    }
    out.push(piece);
  }
  return out;
}

/** The pieces of a string, or one hole for any other value. */
export function piecesOf(value: Value): readonly Piece[] {
  const forced = force(value);
  if (forced.kind === "string") {
    return forced.pieces;
  }
  if (forced.kind === "hole") {
    return [inPlaceOf(forced, holePiece(forced.name))];
  }
  return [holePiece("value")];
}

function writtenPieces(value: Value, written: ConstantText): readonly Piece[] {
  const forced = force(value);
  const texts =
    forced.kind === "constant" ? textsOfConstant(forced, written) : null;
  return texts === null ? piecesOf(forced) : [textPiece(texts)];
}

/** The values written one after another, with the language's text for each constant. */
export function concat(values: readonly Value[], written: ConstantText): Value {
  return computedFrom(
    string(values.flatMap((value) => writtenPieces(value, written))),
    values,
  );
}

const MARKED_KINDS: ReadonlySet<Value["kind"]> = new Set([
  "string",
  "constant",
]);

/**
 * A string or a constant computed from a default taken over an unread
 * value keeps that mark, so a reader of the result, such as a request's
 * URL or a response body, can tell it was not read in full. It keeps the
 * name too when only one source took a default. A list or a record is
 * returned as it is, since the item that took the default keeps its own
 * mark, and a hole is unread already.
 */
export function overUnreadFrom(
  result: Value,
  sources: readonly (Value | null)[],
): Value {
  const forced = force(result);
  if (takenOverUnread(forced) || !MARKED_KINDS.has(forced.kind)) {
    return result;
  }
  const defaulted = sources.filter(
    (source): source is Value => source !== null && takenOverUnread(source),
  );
  if (defaulted.length === 0) {
    return result;
  }
  const [only] = defaulted;
  return overUnread(
    forced,
    defaulted.length === 1 && only !== undefined
      ? defaultTakenOver(only)
      : undefined,
  );
}

/** The one literal a value is, when it is exactly one. */
export function literalOf(value: Value): string | null {
  const forced = force(value);
  if (forced.kind !== "string") {
    return null;
  }
  if (forced.pieces.length === 0) {
    return "";
  }
  const only = forced.pieces[0];
  if (
    forced.pieces.length !== 1 ||
    only === undefined ||
    only.kind !== "text" ||
    only.options.length !== 1
  ) {
    return null;
  }
  return only.options[0] ?? null;
}

/**
 * Every literal a value can be, when each of its pieces is text, in
 * sorted order. Null when a piece is a hole, or when there are more
 * than `cap` of them, since two sets side by side multiply.
 */
export function literalsOf(
  value: Value,
  cap: number,
): readonly string[] | null {
  const forced = force(value);
  if (forced.kind !== "string") {
    return null;
  }
  let literals = [""];
  for (const piece of forced.pieces) {
    if (piece.kind === "hole") {
      return null;
    }
    if (literals.length * piece.options.length > cap) {
      return null;
    }
    literals = literals.flatMap((head) =>
      piece.options.map((option) => `${head}${option}`),
    );
  }
  return uniqueSorted(literals);
}

export function constantOf(value: Value): Constant | undefined {
  const forced = force(value);
  if (forced.kind !== "constant" || forced.options.length !== 1) {
    return undefined;
  }
  return forced.options[0];
}

/** Whether a value can only be undefined, as a parameter is when its caller leaves it out. */
export function isUndefined(value: Value): boolean {
  const forced = force(value);
  return (
    forced.kind === "constant" &&
    forced.options.every((option) => option === undefined)
  );
}

/** The one string, number, boolean or null a value is, or undefined for anything else. */
export function writtenLiteralOf(
  value: Value,
): string | number | boolean | null | undefined {
  const constant = constantOf(value);
  return constant !== undefined ? constant : (literalOf(value) ?? undefined);
}

/** The one constant a value settles on, where a default taken over an unread value does not settle. */
export function settledConstantOf(value: Value): Constant | undefined {
  return takenOverUnread(value) ? undefined : constantOf(value);
}

/** The one literal a value settles on. The default in `found or "UNKNOWN"` doesn't count when suss couldn't read `found`. */
export function settledLiteralOf(
  value: Value,
): ReturnType<typeof writtenLiteralOf> {
  return takenOverUnread(value) ? undefined : writtenLiteralOf(value);
}

/** The one literal a value is, as a condition or a default in a summary writes it, or null for anything else. */
export function writtenRefOf(value: Value): ValueRef | null {
  const literal = writtenLiteralOf(value);
  return literal === undefined
    ? null
    : withSecrets<ValueRef>(
        { type: "literal", value: literal },
        secretsIn(value),
      );
}

/** The same for the literal a value settles on. */
export function settledRefOf(value: Value): ValueRef | null {
  return takenOverUnread(value) ? null : writtenRefOf(value);
}

/**
 * Whether a condition is settled, and which way, or null when it is not.
 * The plain rows for `||` and `&&` still read a value's truth this way;
 * the engine and a sound run use the language's own `truthiness`.
 */
export function truthOf(value: Value): boolean | null {
  const forced = force(value);
  if (forced.kind === "constant" && forced.options.length === 1) {
    return Boolean(forced.options[0]);
  }
  if (forced.kind === "string") {
    const literal = literalOf(forced);
    return literal === null ? null : literal !== "";
  }
  return null;
}

/** The one string, number or boolean a value settles on, or null. */
export function scalarOf(value: Value): string | number | boolean | null {
  const text = literalOf(value);
  if (text !== null) {
    return text;
  }
  const settled = constantOf(value);
  return typeof settled === "number" || typeof settled === "boolean"
    ? settled
    : null;
}
