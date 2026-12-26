/**
 * A function that gives back a query on its parameter:
 *
 *   def filter_logs(logs, params)
 *     logs.where(open: true).order(:id)
 *   end
 *
 *   logs = filter_logs(Log.joins(:user), params)
 *
 * The parameter's class is the caller's business, so `logs.where` says
 * nothing inside the function. What the function does say is that it gives
 * back one of whatever class it is given, by methods a pack declared with
 * `givesBackOne`. A call of it is then one of its argument's class.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import type { Rule, Term } from "@suss/datalog";

/** The label on the step from the call to the class. `explain` words it. */
export const QUERY_ON_ARGUMENT_RULE = "query on its argument";

/** The first steps of a call `r` to a function `f` that gives back a query on its parameter `p`. */
const CALLS_SUCH_A_FUNCTION = [
  lit("call", v("r"), v("c")),
  lit("comesTo", v("c"), v("f")),
  lit("givesBackQueryOn", v("f"), v("p"), v("base")),
];

const RULES: readonly Rule[] = [
  // `queryOnParam(x, p, base)`: x is what methods of a class under `base`
  // give back, called on the parameter p or on another such query.
  rule(
    "queryOnParam",
    [v("x"), v("p"), v("base")],
    [
      lit("call", v("x"), v("c")),
      lit("readsProperty", v("c"), v("o"), v("m")),
      lit("givesBackOne", v("base"), v("m")),
      lit("refersToParam", v("o"), v("p")),
    ],
  ),
  rule(
    "queryOnParam",
    [v("x"), v("p"), v("base")],
    [
      lit("call", v("x"), v("c")),
      lit("readsProperty", v("c"), v("o"), v("m")),
      lit("givesBackOne", v("base"), v("m")),
      lit("queryOnParam", v("o"), v("p"), v("base")),
    ],
  ),
  rule(
    "queryOnParam",
    [v("x"), v("p"), v("base")],
    [
      lit("nameHop", v("x"), v("y")),
      lit("queryOnParam", v("y"), v("p"), v("base")),
    ],
  ),
  // One arm is enough, the way an arm of a conditional gives it a class.
  rule(
    "queryOnParam",
    [v("x"), v("p"), v("base")],
    [
      lit("conditionalBranch", v("x"), v("arm")),
      lit("queryOnParam", v("arm"), v("p"), v("base")),
    ],
  ),
  // A `case` whose arms are the parameter and calls no pack declares
  // still gives back what it was passed on one path. Any method will do,
  // since the rule only needs the bases a pack declares one for.
  rule(
    "queryOnParam",
    [v("x"), v("p"), v("base")],
    [
      lit("conditionalBranch", v("x"), v("arm")),
      lit("refersToParam", v("arm"), v("p")),
      lit("givesBackOne", v("base"), v("m")),
    ],
  ),
  // A helper that hands its parameter, or a query on it, to another one.
  rule(
    "queryOnParam",
    [v("x"), v("p"), v("base")],
    [
      lit("call", v("x"), v("c")),
      lit("queryOnArgument", v("x"), v("a"), v("base")),
      lit("refersToParam", v("a"), v("p")),
    ],
  ),
  rule(
    "queryOnParam",
    [v("x"), v("p"), v("base")],
    [
      lit("call", v("x"), v("c")),
      lit("queryOnArgument", v("x"), v("a"), v("base")),
      lit("queryOnParam", v("a"), v("p"), v("base")),
    ],
  ),
  rule(
    "givesBackQueryOn",
    [v("f"), v("p"), v("base")],
    [
      lit("returnsValue", v("f"), v("x")),
      lit("queryOnParam", v("x"), v("p"), v("base")),
    ],
  ),
  // `queryOnArgument(r, a, base)`: the call r gives back a query on its
  // argument a, passed by position or by name. Whoever asks says first
  // that r is a call, or every value anybody follows adds a question.
  rule(
    "queryOnArgument",
    [v("r"), v("a"), v("base")],
    [
      ...CALLS_SUCH_A_FUNCTION,
      lit("paramOf", v("f"), v("k"), v("p")),
      lit("callArg", v("r"), v("k"), v("a")),
    ],
  ),
  rule(
    "queryOnArgument",
    [v("r"), v("a"), v("base")],
    [
      ...CALLS_SUCH_A_FUNCTION,
      lit("paramNamed", v("f"), v("n"), v("p")),
      lit("callKeywordArg", v("r"), v("n"), v("a")),
    ],
  ),
];

/** Takes the instance step, since a table built here would read it before its module has loaded. */
export function queryOnParameterRules(instanceStep: Term): readonly Rule[] {
  return [
    ...RULES,
    rule(
      "hop",
      [v("r"), v("cls"), instanceStep],
      [
        lit("call", v("r"), v("c")),
        lit("queryOnArgument", v("r"), v("a"), v("base")),
        lit("objectOf", v("a"), v("cls")),
        lit("objectValue", v("cls")),
        lit("libraryBase", v("cls"), v("base")),
      ],
      QUERY_ON_ARGUMENT_RULE,
    ),
  ];
}
