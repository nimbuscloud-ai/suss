/**
 * A member read off a value that leads to a module: `lib.load` after
 * `const lib = await import("./lib")` or in `.then((lib) => lib.load())`,
 * and `lib.load` after `import lib from "./lib"` when `lib` is a CommonJS
 * file, whose default import is everything it exports.
 *
 * A read straight off the import of a module is a rule in the main list,
 * which the calls and holders of a function are found by too.
 */

import { constant, lit, rule, variable as v } from "@suss/datalog";

import { VALUE_STEP } from "./stepKinds.js";

import type { Literal, Rule, Term } from "@suss/datalog";

/** The export name of the value a whole module is, for `module.exports = value` and `export = value`. */
export const WHOLE_EXPORT_NAME = "export=";

/** The label on the step from such a member to what the module exports. */
export const MODULE_MEMBER_RULE = "member of a module";

const x = v("x");
const o = v("o");
const m = v("m");
const n = v("n");
const from = v("from");
const value = v("value");

/** Both import names come in from the caller, since the rules are built while the module that has them is still loading. */
export function moduleMemberRules(
  namespaceImport: Term,
  defaultImport: Term,
): Rule[] {
  const importsAllOf = (importing: Term): Literal[] => [
    lit("imports", importing, m, defaultImport),
    lit("exportsAs", m, constant(WHOLE_EXPORT_NAME), v("whole")),
  ];
  return [
    rule("moduleBehind", [o, m], importsAllOf(o)),
    rule(
      "moduleBehind",
      [o, m],
      [
        lit("reaches", o, from, VALUE_STEP),
        lit("imports", from, m, namespaceImport),
      ],
    ),
    rule(
      "moduleBehind",
      [o, m],
      [lit("reaches", o, from, VALUE_STEP), ...importsAllOf(from)],
    ),
    rule(
      "stepsTo",
      [x, value, VALUE_STEP],
      [
        lit("readsProperty", x, o, n),
        lit("moduleBehind", o, m),
        lit("moduleExport", m, n, value),
      ],
      MODULE_MEMBER_RULE,
    ),
  ];
}
