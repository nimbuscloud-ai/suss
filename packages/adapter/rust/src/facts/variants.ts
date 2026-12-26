/**
 * What the facts call an enum variant's fields. Two variants of one enum
 * can each have a field `0`, and a value can be either variant, so each
 * field is stated with its variant's name in front: e is the field
 * `Database::0` of `AppError::Database(e)`, and a is the field `Ok::0` of
 * `Ok(a)`. A pattern reads the field the same way, so the `Err(e)` arm
 * of a `match` never reads the value inside an `Ok`.
 *
 * Rust code reads a variant's fields only through a pattern, so no other
 * read needs the variant's name. A struct's fields keep their own names,
 * since `p.0` reads one directly.
 */

import { identifierName } from "../modules.js";
import { COMMENTS } from "../parser.js";

import type { Database } from "@suss/datalog";
import type { RustNode } from "../parser.js";

/** The name a variant's field is stated under. */
export function variantField(variant: string, field: string): string {
  return `${variant}::${field}`;
}

/** The last name of the path a pattern or a construction is written with: `Database` for `AppError::Database`, and null for no path. */
export function writtenVariant(path: RustNode | null): string | null {
  const last = path?.text.split("::").at(-1)?.trim();
  return last === undefined || last === "" ? null : identifierName(last);
}

/**
 * The parts of a tuple or a tuple struct pattern by position, up to a
 * `..`. A `_` takes up a position too, though the grammar leaves it out
 * of the named children, so `Database(_, e)` reads e at 1.
 */
export function patternPositions(pattern: RustNode): RustNode[] {
  const parts: RustNode[] = [];
  for (const child of pattern.children) {
    if (child.type === "remaining_field_pattern" || child.type === "..") {
      break;
    }

    if (
      child.fieldName !== "type" &&
      (child.isNamed || child.type === "_") &&
      !COMMENTS.has(child.type)
    ) {
      parts.push(child);
    }
  }
  return parts;
}

/**
 * What `x?`, `x.unwrap()` and `x.expect(..)` give: the value inside an
 * `Ok` or a `Some`. An `Err` or a `None` has neither field, so it adds
 * no answer, and the `?` leaves the function on that path instead.
 */
export const SUCCESS_FIELDS: readonly string[] = [
  variantField("Ok", "0"),
  variantField("Some", "0"),
];

/** States that `key` reads the value inside the value keyed `of` when that is an `Ok` or a `Some`. */
export function emitSuccessRead(db: Database, key: string, of: string): void {
  for (const field of SUCCESS_FIELDS) {
    db.add("readsProperty", [key, of, field]);
  }
}
