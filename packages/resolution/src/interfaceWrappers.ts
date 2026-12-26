/**
 * The types that have a field typed with an interface, embedded or named:
 *
 * ```go
 * type traced struct{ API }
 *
 * func (t traced) GetItem(in *Input) error { return t.API.GetItem(in) }
 * ```
 *
 * When `traced` is the only type in the run that implements `API`, the
 * value in its field is of some other type, such as a library's client.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import { askResolution } from "./program.js";

import type { Database, OnDemandRules, Rule } from "@suss/datalog";

/** What a caller asks through to learn which interfaces a type's own fields are typed with. */
export const FIELD_INTERFACES_QUESTION = "wantedFieldInterfaces";

const t = v("t");
const x = v("x");
const written = v("written");
const iface = v("iface");

export const INTERFACE_WRAPPER_QUESTIONS: readonly Rule[] = [
  rule(
    "wantedFieldInterface",
    [t, iface],
    [
      lit(FIELD_INTERFACES_QUESTION, t),
      lit("holdsProperty", t, v("n"), x),
      lit("instanceOf", x, written),
      lit("comesTo", written, iface),
      lit("interfaceType", iface),
    ],
  ),
];

/** The interfaces that the fields each type declares itself are typed with. */
export function interfacesInFields(
  db: Database,
  types: Iterable<string>,
  program: OnDemandRules,
): Map<string, ReadonlySet<string>> {
  const asked = [...new Set(types)];
  askResolution(db, asked, FIELD_INTERFACES_QUESTION, program);
  return new Map(
    asked.map((type) => [
      type,
      new Set(
        db.lookup("wantedFieldInterface", 0, type).map((row) => String(row[1])),
      ),
    ]),
  );
}
