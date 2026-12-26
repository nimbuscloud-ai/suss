/**
 * How the value engine keeps a struct or an enum variant: a record with
 * the type's or the variant's name in `VARIANT_FIELD`, and each field
 * stored with the variant's name in front, `Ok::0` or `Database::0`, the
 * way the facts state it. Two variants joined keep their fields apart,
 * so the `Err` side of a `Result` never reads as its `Ok` side. A
 * struct's field is stored under its plain name too, for `p.0` and
 * `p.name` to read.
 *
 * An `Ok` and a `Some` also put the value inside in `INSIDE_FIELD`,
 * which `?`, `unwrap` and `expect` read. An `Err` or a `None` has
 * nothing there.
 */

import { variantField, writtenVariant } from "../facts/variants.js";
import { missing } from "./nodes.js";

import type { RustNode } from "../parser.js";

export const VARIANT_FIELD = "(variant)";

export const INSIDE_FIELD = "(inside)";

/** The variants whose field 0 is the value `?` passes on. */
const SUCCESS_VARIANTS: ReadonlySet<string> = new Set(["Ok", "Some"]);

/** The last name of a path the source writes, such as `Database` for `AppError::Database`. */
export function variantName(path: RustNode): string {
  return writtenVariant(path) ?? missing(`name at the end of ${path.text}`);
}

/** Whether a type is a struct, whose fields are read by their own names too, or a variant, whose fields only a pattern reads. */
export type Owner = "struct" | "variant";

/** Every field a value of a struct or a variant stores one of its fields in. */
export function fieldNames(
  type: string,
  field: string,
  owner: Owner,
): string[] {
  const names = [variantField(type, field)];
  if (owner === "struct") {
    names.push(field);
  }

  if (owner === "variant" && field === "0" && SUCCESS_VARIANTS.has(type)) {
    names.push(INSIDE_FIELD);
  }
  return names;
}
