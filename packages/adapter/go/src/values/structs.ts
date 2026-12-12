/**
 * The fields a struct type declares, for building a struct value the way
 * Go does. A struct literal, `new(T)` and `var x T` give every field the
 * code doesn't write its zero value, so a read of such a field is that
 * zero value and not whatever a later write in one branch puts there.
 * A struct that embeds another type stays open, since a field promoted
 * from the embedded type is read through it too.
 */

import { namedOf } from "./nodes.js";

import type { GoNode } from "../parser.js";

export interface StructFields {
  /** The name of each field the struct declares, in the order the declaration writes them. */
  readonly named: readonly GoNode[];
  /** Whether the struct embeds another type. */
  readonly embeds: boolean;
}

/** The fields of a `struct_type` node. */
export function structFieldsOf(struct: GoNode): StructFields {
  const declarations = namedOf(struct).flatMap((list) =>
    list.type === "field_declaration_list"
      ? namedOf(list).filter((child) => child.type === "field_declaration")
      : [],
  );
  const named = declarations.flatMap((declaration) =>
    declaration.childrenForFieldName("name"),
  );
  const embeds = declarations.some(
    (declaration) => declaration.childrenForFieldName("name").length === 0,
  );
  return { named, embeds };
}

/** The type a field's declaration gives the field named at `name`. */
export function fieldTypeOf(name: GoNode): GoNode | null {
  return name.parent?.childForFieldName("type") ?? null;
}
