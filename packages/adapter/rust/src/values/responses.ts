/**
 * What a web library makes a response from, and the response as a value.
 * A pack writes the words down: the functions and types whose result is a
 * response, the trait that turns any other value into one, and the
 * builder. `responseRows` gives the evaluator a row for each, so a
 * response built in a helper, in an arm of a `match` or through a name
 * is read the way any other value is.
 *
 * A response is a record with its status in `STATUS_FIELD`. A tuple is a
 * response too: the status or the headers come first, and what is sent
 * comes last. The types a project turns into a response with an impl of
 * its own aren't read here, since that takes the project's facts.
 */

import { constant, force, hole, joinAll, piecesOf, record } from "@suss/values";

import { variantField } from "../facts/variants.js";
import { wrapped } from "./rows.js";
import { VARIANT_FIELD } from "./variants.js";

import type { Constant, Origin, Row, Value } from "@suss/values";

/** The full paths code can import one type or function of a library under, `axum::Json` and `axum::response::Json`. */
export type LibraryPaths = readonly string[];

/** What is sent as the body, when the library says so: the argument at a position, as JSON or as text. */
export interface SentBody {
  readonly at: number;
  readonly as: "json" | "text";
}

/** A function whose result is a response with one status, such as `Redirect::to`. */
export interface ResponseMaker {
  readonly paths: LibraryPaths;
  readonly status: number;
  readonly body?: SentBody;
}

/** A builder of a response, `Response::builder().status(404).body(x)`. */
export interface ResponseBuilder {
  /** The functions that start one, and the status it has until one is set. */
  readonly starts: LibraryPaths;
  readonly status: number;
  /** The method that sets the status to its argument. */
  readonly setsStatus: string;
  /** The methods that hand the builder on with the same status. */
  readonly keeps: readonly string[];
  /** The method that finishes it, with a `Result` of the response. */
  readonly ends: string;
}

/** What a pack says its library sends as a response. */
export interface RustResponseWords {
  /** The trait that turns a value into a response, and its method. */
  readonly converts: { readonly paths: LibraryPaths; readonly method: string };
  /** The status of a value that states none: a string, or a function that gives nothing. */
  readonly unstated: number;
  /** The types whose every value is sent with one status, called as tuple structs to make one, such as `Json`. */
  readonly types: readonly ResponseMaker[];
  readonly makers: readonly ResponseMaker[];
  readonly builders: readonly ResponseBuilder[];
  /** The types that put headers on a tuple's response and leave its status alone. */
  readonly headers: LibraryPaths;
  /** The methods of a response that give a part of it to read or change other than its status. */
  readonly parts: readonly string[];
}

const STATUS_FIELD = "(status)";
const HEADERS_FIELD = "(headers)";

/** A response with a status, and everything else about it unknown. */
function responseWith(status: Value): Value {
  return record([[STATUS_FIELD, status]], true);
}

const HEADERS_ONLY = record([[HEADERS_FIELD, constant(true)]], true);

const UNREAD = hole("value");

function fieldOf(value: Value, name: string): Value | null {
  const item = value.kind === "record" ? value.fields.get(name) : undefined;
  return item === undefined || item.presence !== "one"
    ? null
    : force(item.value);
}

const isNumber = (one: Constant): one is number => typeof one === "number";

/** Whether a tuple's first value is headers: a list of pairs, or a type that is nothing else. */
function addsHeaders(value: Value): boolean {
  return (
    value.kind === "sequence" ||
    value.kind === "unbounded" ||
    fieldOf(value, HEADERS_FIELD) !== null
  );
}

/** A tuple's response: the status that comes first, or for headers, the status of what is sent. */
function tupleResponse(items: readonly Value[], unstated: number): Value {
  const [first] = items;
  const leading = items.length > 1 && first !== undefined ? force(first) : null;
  if (leading !== null && !addsHeaders(leading)) {
    return leading.kind === "constant" && leading.options.every(isNumber)
      ? responseWith(leading)
      : UNREAD;
  }
  return responseOf(items.at(-1) ?? UNREAD, unstated);
}

/**
 * The response the library sends for a value a handler returns, or a
 * hole when the value doesn't say. `Ok(x)` and `Err(x)` are sent as x.
 */
export function responseOf(returned: Value, unstated: number): Value {
  const value = force(returned);
  if (fieldOf(value, STATUS_FIELD) !== null) {
    return value;
  }

  if (value.kind === "string") {
    return responseWith(constant(unstated));
  }

  if (value.kind === "constant") {
    if (value.options.every(isNumber)) {
      return responseWith(value);
    }
    return value.options.every((one) => one === undefined)
      ? responseWith(constant(unstated))
      : UNREAD;
  }

  if (value.kind === "sequence") {
    return tupleResponse(
      value.items.map((item) => item.value),
      unstated,
    );
  }
  return resultResponse(value, unstated);
}

/** The response of a `Result`, from each variant it can be. */
function resultResponse(value: Value, unstated: number): Value {
  const names = variantsOfValue(value);
  if (names === null || !names.every((name) => RESULT_VARIANTS.has(name))) {
    return UNREAD;
  }
  return joinAll(
    names.map((name) => responseOf(insideVariant(value, name), unstated)),
  );
}

const RESULT_VARIANTS: ReadonlySet<string> = new Set(["Ok", "Err"]);

/** The variants or the struct a value can be, or null for a value that doesn't say. */
export function variantsOfValue(value: Value): readonly string[] | null {
  const variant = fieldOf(value, VARIANT_FIELD);
  const [only, ...rest] = variant === null ? [] : piecesOf(variant);
  return only?.kind === "text" && rest.length === 0 ? only.options : null;
}

/** What is inside a variant with one field, `x` for `Err(x)`, or a hole when it doesn't say. */
export function insideVariant(value: Value, variant: string): Value {
  const inside =
    value.kind === "record"
      ? value.fields.get(variantField(variant, "0"))
      : undefined;
  return inside === undefined ? UNREAD : force(inside.value);
}

/** The statuses a response can have, or null when the value doesn't say. */
export function statusesOf(response: Value): readonly number[] | null {
  const status = fieldOf(force(response), STATUS_FIELD);
  return status?.kind === "constant" && status.options.every(isNumber)
    ? status.options.filter(isNumber)
    : null;
}

/** The origin a full path is stated under: the path before its last name, and the name. */
function originAt(path: string): Origin {
  const at = path.lastIndexOf("::");
  return { module: path.slice(0, at), name: path.slice(at + "::".length) };
}

const calleeRow = (path: string, result: Value): Row => ({
  kind: "callee",
  origin: originAt(path),
  apply: () => ({ result }),
});

/** A method of a response or its builder. On any other record it gives nothing suss can read. */
function responseMethod(
  method: string,
  apply: (receiver: Value, argument: Value) => Value,
): Row {
  return {
    kind: "method",
    method,
    on: "record",
    apply: ({ receiver, args }) => ({
      result:
        receiver === null || fieldOf(force(receiver), STATUS_FIELD) === null
          ? UNREAD
          : apply(force(receiver), force(args[0] ?? UNREAD)),
    }),
  };
}

function builderRows(builder: ResponseBuilder): Row[] {
  return [
    ...builder.starts.map((path) =>
      calleeRow(path, responseWith(constant(builder.status))),
    ),
    responseMethod(builder.setsStatus, (_receiver, status) =>
      responseWith(status),
    ),
    ...builder.keeps.map((name) =>
      responseMethod(name, (receiver) => receiver),
    ),
    responseMethod(builder.ends, (receiver) => wrapped("Ok", receiver)),
  ];
}

/** What the calls a pack's words list give, for the evaluator. */
export function responseRows(words: RustResponseWords): Row[] {
  return [
    ...[...words.types, ...words.makers].flatMap(({ paths, status }) =>
      paths.map((path) => calleeRow(path, responseWith(constant(status)))),
    ),
    ...words.headers.flatMap((path) =>
      [path, `${path}::new`].map((one) => calleeRow(one, HEADERS_ONLY)),
    ),
    ...words.builders.flatMap(builderRows),
    ...words.parts.map((name) => responseMethod(name, () => UNREAD)),
    {
      kind: "method",
      method: words.converts.method,
      on: "any",
      apply: ({ receiver }) => ({
        result: responseOf(receiver ?? UNREAD, words.unstated),
      }),
    },
  ];
}
