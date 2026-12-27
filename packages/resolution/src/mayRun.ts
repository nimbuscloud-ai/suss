/**
 * The calls that may run a function, found by the names the function has.
 *
 * `mayRun(c)` starts at the function and goes to every name, import,
 * property and parameter it gets. A method is found by its name alone, so
 * every `.fetch(...)` in the project is on the list of a method `fetch`,
 * whatever it is called on. What a call runs is the call's own question,
 * and the walk through the project asks that one for each call anyway.
 *
 * No row says which function a call may run. A row for every pair of a
 * call and a function runs out of memory when many functions have a
 * common name. DESIGN.md, under "What a call passes", has the facts.
 */

import { constant, lit, rule, variable as v } from "@suss/datalog";

import { SELF_AS_CLASS, SELF_AS_INSTANCE } from "./receiverSelf.js";
import { VALUE_ENTRY } from "./valuePositions.js";

import type { Literal, Rule, Term } from "@suss/datalog";

const c = v("c");
const e = v("e");
const f = v("f");
const g = v("g");
const k = v("k");
const m = v("m");
const n = v("n");
const o = v("o");
const r = v("r");
const s = v("s");
const x = v("x");
const y = v("y");

const FIRST_POSITION = constant("0");

/** Every way one expression is another name for a value, whichever write or branch it came from. */
const OTHER_NAMES = [
  "binds",
  "endsHolding",
  "mayHold",
  "fallbackBranch",
  "conditionalBranch",
  "entersAs",
  "decoratedWith",
];

/** Every fact that puts a value under a name on an object or in a module. */
const STORES_UNDER_A_NAME = [
  lit("holdsProperty", o, n, y),
  lit("storesProperty", o, n, y, k),
  lit("moduleExport", o, n, y),
  lit("declaresAssociation", o, n, y),
  lit("fieldDefault", o, n, y),
  lit("declaresDefault", o, n, y),
  lit("fieldCall", o, n, k, y),
];

/** Every fact that reads the member or the entry x under a name the source writes out. */
const READS_BY_NAME = [
  lit("readsProperty", x, o, n),
  lit("choosesNamedEntry", x, o, n),
  lit("readsEntry", x, o, n),
];

/** Every fact that takes x out of something without its name, where a member of a class can be what it takes. */
const CHOOSES_A_MEMBER = [
  lit("choosesEntry", x, r),
  lit("choosesEntryLike", x, r, s, k),
  lit("callsChosenEntry", x),
];

/** The same, where only an entry written into a list or an object can be. */
const CHOOSES_AN_ENTRY = [
  lit("choosesWrittenEntry", x, r),
  lit("elementOf", x, r),
];

/**
 * Every step from y, which `relation` has a row for, to an x that is the
 * same value. It has to take every step the other rules follow a value
 * through, or a call that goes through that step is lost.
 *
 * A member's name doesn't say what it is read off, and a call that y is
 * passed to may give back anything. Those only make x worth following,
 * and one step forward from x says whether it leads to y. Without that, a
 * function stored as `id` would spread to every `id` in the project.
 */
function stepsBackRules(
  relation: string,
  nameRead: string,
  valueStep: Term,
): Rule[] {
  const step = (body: Rule["body"], label: string): Rule =>
    rule(relation, [x], [lit(relation, y), ...body], label);
  const leadsTo = (oneStep: readonly Literal[], label: string): Rule =>
    // `relation` comes last, so that nothing is followed backward from y.
    rule(
      relation,
      [x],
      [lit("worthFollowing", x), ...oneStep, lit(relation, y)],
      label,
    );
  return [
    ...READS_BY_NAME.map((reads) =>
      rule("worthFollowing", [x], [lit(nameRead, n), reads], "by that name"),
    ),
    // Nothing says which entry these take, so each one in the project is
    // worth a look, but only when the value is an entry of something.
    ...CHOOSES_A_MEMBER.map((chooses) =>
      rule("worthFollowing", [x], [lit(nameRead, n), chooses], "a choice"),
    ),
    ...CHOOSES_AN_ENTRY.map((chooses) =>
      rule("worthFollowing", [x], [lit("isEntry", y), chooses], "a choice"),
    ),
    rule("isEntry", [y], [lit(relation, y), lit("writtenEntryAt", o, k, y, s)]),
    rule("isEntry", [y], [lit(relation, y), lit("holdsUnderKey", o, y)]),
    rule(
      "worthFollowing",
      [x],
      [lit(relation, y), lit("callArg", x, k, y)],
      "a call it is passed to",
    ),
    rule(
      "worthFollowing",
      [x],
      [
        lit(relation, y),
        lit("readsProperty", r, y, n),
        lit("returnsReceiver", n),
        lit("call", x, r),
      ],
      "a call that gives its receiver back",
    ),
    leadsTo([lit("stepsTo", x, y, valueStep)], "one step on"),
    leadsTo([lit("overridingMember", x, y)], "a subclass's member"),
    leadsTo([lit("entryAt", x, y)], "an entry"),
    leadsTo([lit("likeEntryAt", x, n, y)], "an entry whose key is like that"),
    leadsTo(
      [
        lit("elementOf", x, o),
        lit("objectOf", o, r),
        lit("writtenEntryAt", r, k, y, s),
      ],
      "an element of a list",
    ),
    ...OTHER_NAMES.map((other) => step([lit(other, x, y)], "another name")),
    step(
      [lit("moduleExport", m, n, y), lit("imports", x, m, n)],
      "an import of it",
    ),
    step(
      [lit("callArg", c, k, y), lit("runs", c, g), lit("paramOf", g, k, x)],
      "a parameter it is passed to",
    ),
    step(
      [
        lit("callKeywordArg", c, n, y),
        lit("runs", c, g),
        lit("paramNamed", g, n, x),
      ],
      "a parameter it is passed to",
    ),
    step(
      [
        lit("readsProperty", m, y, constant("then")),
        lit("call", c, m),
        lit("callArg", c, FIRST_POSITION, g),
        lit("paramOf", g, FIRST_POSITION, x),
      ],
      "the parameter of a callback",
    ),
  ];
}

/**
 * `mayBe(x)` says that x may be one of the functions `asking` has, or a
 * class that one of them constructs, and `mayGive(x)` that a call of x may
 * give one back.
 */
export function mayRunRules(asking: string, valueStep: Term): Rule[] {
  return [
    ...STORES_UNDER_A_NAME.map((stores) => rule("storedAs", [y, n], [stores])),
    rule("mayBe", [f], [lit(asking, f)], "itself"),
    rule(
      "mayBe",
      [x],
      [lit(asking, f), lit("initializes", x, f)],
      "the class it constructs",
    ),
    rule(
      "mayBe",
      [x],
      [lit("mayBe", y), lit("extends", x, y)],
      "a subclass that inherits the constructor",
    ),
    // `Config["PORT"]` runs `Config`'s own `[]`, so only a subscript on
    // that class can. Following the class costs less than looking at what
    // each subscript in the project is on.
    rule(
      "mayBe",
      [o],
      [
        lit("mayBe", y),
        lit("holdsProperty", o, n, y),
        lit("runsForSubscript", n, SELF_AS_CLASS),
      ],
      "the class it is the subscript method of",
    ),
    rule("nameToFind", [n], [lit("mayBe", y), lit("storedAs", y, n)]),
    ...stepsBackRules("mayBe", "nameToFind", valueStep),
    rule("factoryName", [n], [lit("mayGive", y), lit("storedAs", y, n)]),
    ...stepsBackRules("mayGive", "factoryName", valueStep),
    ...["returnsValue", "returnsClass"].flatMap((returns) =>
      ["mayBe", "mayGive"].map((given) =>
        rule("mayGive", [g], [lit(given, y), lit(returns, g, y)], "a factory"),
      ),
    ),
    ...["mayBe", "mayGive"].map((given) =>
      rule(given, [x], [lit("mayGive", e), lit("call", x, e)], "what it gives"),
    ),

    rule("mayRun", [c], [lit("mayBe", e), lit("call", c, e)]),
    rule("mayRun", [c], [lit("worthFollowing", e), lit("call", c, e)]),
    rule(
      "mayRun",
      [c],
      [lit("worthFollowing", c), lit("callsChosenEntry", c)],
      "a send",
    ),
    rule(
      "mayRun",
      [c],
      [
        lit("nameToFind", n),
        lit("runsForSubscript", n, SELF_AS_INSTANCE),
        lit("subscript", c, o, x),
      ],
      "a subscript, which may be on an instance",
    ),
    ...["mayBe", "worthFollowing"].map((object) =>
      rule(
        "mayRun",
        [c],
        [lit(object, o), lit("subscript", c, o, x)],
        "a subscript on the class",
      ),
    ),
    // `Order.new` makes one of its class, and `send.call(...)` runs what
    // it is read off.
    rule(
      "mayRun",
      [c],
      [lit("mayBe", y), lit("readsProperty", e, y, n), lit("call", c, e)],
      "a method on it",
    ),
    // A test's call never counts for production code. Leaving it out here
    // means that nobody follows what it runs.
    rule("worthAsking", [c], [lit("mayRun", c), lit("callOutsideTests", c)]),
    rule(
      "worthAsking",
      [c],
      [lit(asking, f), lit("functionInTests", f), lit("mayRun", c)],
      "a test's own function",
    ),
    ...handsOverRules(),
  ];
}

/** Each way a call passes r. */
const PASSES = [lit("callArg", c, k, r), lit("callKeywordArg", c, n, r)];

/**
 * `handsOver(c, r, x)`: the call c passes r, which is x or a list or an
 * object written with x in it. Code that c runs may call the function
 * that x is. An instance passed to a library counts for none of its
 * methods, since almost none of the libraries that get one call them.
 */
function handsOverRules(): Rule[] {
  return PASSES.flatMap((passes) => [
    rule("handsOver", [c, r, r], [lit("mayBe", r), passes], "the function"),
    rule(
      "handsOver",
      [c, r, x],
      [
        lit("mayBe", x),
        lit("writtenEntryAt", o, s, x, constant(VALUE_ENTRY)),
        lit("refersToObject", r, o),
        passes,
      ],
      "an object with it",
    ),
    rule(
      "handsOver",
      [c, r, x],
      [lit("mayBe", x), lit("holdsUnderKey", r, x), passes],
      "an object with it under a key",
    ),
  ]);
}
