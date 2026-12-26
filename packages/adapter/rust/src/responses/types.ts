/**
 * What a function's declared return type says about its responses:
 *
 *     async fn show(..) -> Result<(StatusCode, Json<Order>), AppError>
 *
 * The success side sends an `Order` as JSON, the error side is an
 * `AppError`, and an alias such as `type ApiResult<T> = Result<T, AppError>`
 * is read through.
 */

import { factSourceOf, rustNodeAt } from "../factSource.js";
import { typeNameNode } from "../facts/names.js";
import { valuesIn } from "../facts/values.js";
import { importedPathsOf } from "./conversions.js";

import type { Database } from "@suss/datalog";
import type { RustNode } from "../parser.js";
import type { ResponseMaker, RustResponseWords } from "../values/responses.js";

/** The two sides of a `Result` type, each null when the type doesn't write it. */
export interface ResultSides {
  readonly ok: RustNode | null;
  readonly err: RustNode | null;
}

function typeArgumentsOf(type: RustNode): readonly RustNode[] {
  return type.type === "generic_type"
    ? valuesIn(type.childForFieldName("type_arguments")).filter(
        (argument) => argument.type !== "lifetime",
      )
    : [];
}

/** The alias a type's name refers to, or null for any other type. */
function aliasOf(type: RustNode, db: Database): RustNode | null {
  const name = typeNameNode(type);
  const key = name === null ? null : factSourceOf(db).keyOf(name);
  const [bound] = key === null ? [] : db.lookup("binds", 0, key);
  const item = bound === undefined ? null : rustNodeAt(db, String(bound[1]));
  return item?.type === "type_item" ? item : null;
}

/** An alias's own parameters, `T` in `type ApiResult<T>`. */
function parametersOf(alias: RustNode): readonly string[] {
  return valuesIn(alias.childForFieldName("type_parameters")).map(
    (parameter) => parameter.childForFieldName("name")?.text ?? parameter.text,
  );
}

/** How many aliases of aliases a type is read through. */
const MAX_ALIASES = 4;

/** The sides of a written type that is a `Result`, through its aliases, or null for any other type. */
export function resultSidesOf(
  type: RustNode,
  db: Database,
  hops = 0,
): ResultSides | null {
  const given = typeArgumentsOf(type);
  const alias = hops < MAX_ALIASES ? aliasOf(type, db) : null;
  const target = alias?.childForFieldName("type") ?? null;
  if (alias !== null && target !== null) {
    const sides = resultSidesOf(target, db, hops + 1);
    const parameters = parametersOf(alias);
    const filled = (side: RustNode | null): RustNode | null => {
      const at = side === null ? -1 : parameters.indexOf(side.text);
      return at === -1 ? side : (given[at] ?? null);
    };
    return sides === null
      ? null
      : { ok: filled(sides.ok), err: filled(sides.err) };
  }

  if (typeNameNode(type)?.text.split("::").at(-1) !== "Result") {
    return null;
  }
  return { ok: given[0] ?? null, err: given[1] ?? null };
}

/** The library type a written type is, when its pack says how a value of it is sent. */
export function libraryTypeOf(
  type: RustNode,
  words: RustResponseWords,
  db: Database,
): ResponseMaker | null {
  const paths = importedPathsOf(type, db);
  return (
    words.types.find((one) => one.paths.some((path) => paths.includes(path))) ??
    null
  );
}

/** The part of a tuple type that is sent, its last, or the type itself. */
export function sentPartOf(type: RustNode): RustNode {
  const last = type.type === "tuple_type" ? valuesIn(type).at(-1) : undefined;
  return last ?? type;
}

const TEXT_TYPES: ReadonlySet<string> = new Set(["str", "String"]);

/** Whether a type is text, `String`, `&'static str` or `Cow<'static, str>`. */
export function isText(type: RustNode): boolean {
  if (type.type === "reference_type") {
    const inner = type.childForFieldName("type");
    return inner !== null && isText(inner);
  }
  return type.type === "generic_type"
    ? typeNameNode(type)?.text === "Cow"
    : TEXT_TYPES.has(type.text);
}

/**
 * The status every value of a type is sent with, or null for a type that
 * says nothing, such as `Response` or `impl IntoResponse`. A tuple whose
 * first part isn't headers states its own status in the value.
 */
export function statusOfType(
  type: RustNode,
  words: RustResponseWords,
  db: Database,
): number | null {
  if (type.type === "unit_type" || isText(type)) {
    return words.unstated;
  }

  if (type.type === "tuple_type") {
    const [first, ...more] = valuesIn(type);
    const isHeaders =
      first !== undefined &&
      (first.type === "array_type" ||
        importedPathsOf(first, db).some((path) =>
          words.headers.includes(path),
        ));
    return more.length === 0 || isHeaders
      ? statusOfType(sentPartOf(type), words, db)
      : null;
  }
  return libraryTypeOf(type, words, db)?.status ?? null;
}

/** The type a library type sends, `Order` for `Json<Order>`, or null when it isn't written. */
export function sentInside(
  type: RustNode,
  { body }: ResponseMaker,
): RustNode | null {
  return body === undefined ? null : (typeArgumentsOf(type)[body.at] ?? null);
}
