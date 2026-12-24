/**
 * Where a value goes once it is built, followed through the project's
 * own code: the names it is written to, the modules that import it, the
 * parameters of the project functions it is passed to, the calls to a
 * project function that returns it, the calls to a method of its own
 * listed in `returnsReceiver`, and the reads of it off an object it was
 * written into. The rules say which call each
 * read of it goes to, so a caller can tell a call into a library from a
 * call into the project.
 *
 * A served-beside reader asks this of an app its pack builds, to find
 * each place the app meets code suss does not read: a method the pack
 * does not list, a library call it is passed to, or an object it is
 * stored on. DESIGN.md, under "Where an app goes", lists the relations.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import { answerRows } from "./answerRows.js";
import { askResolution, resolutionProgram } from "./program.js";

import type { Database, OnDemandRules, Rule, Term } from "@suss/datalog";

/** What a caller asks through, `askResolution(db, keys, HOLDERS_QUESTION)`, to learn where the value built at each key goes. */
export const HOLDERS_QUESTION = "wantedHolders";

/**
 * Asked beside `HOLDERS_QUESTION`, it follows the value into a function
 * that only the call shows, as in `const { setup } = require("./setup")`.
 * A question about the function doesn't find that call. So a reader that
 * finds routes from the function's side must not ask this: it would count
 * the call as followed while the routes in there are missing.
 */
export const TAKEN_OUT_QUESTION = "wantedTakenOut";

const x = v("x");
const y = v("y");
const z = v("z");
const c = v("c");
const n = v("n");
const r = v("r");

/** Each way a name is written with a value. */
const NAME_WRITES = ["binds", "endsHolding", "mayHold"];

/**
 * `heldBy(x, y)`: the value built at x is held at y. The module's own
 * namespace-import constant comes in from the caller, since the rules
 * are built while that module is still loading.
 */
export function heldByRules(namespaceImport: Term): Rule[] {
  return [
    rule("heldBy", [x, x], [lit(HOLDERS_QUESTION, x)], "built"),
    ...NAME_WRITES.map((relation) =>
      rule(
        "heldBy",
        [x, y],
        [lit("heldBy", x, z), lit(relation, y, z)],
        "written to a name",
      ),
    ),
    rule(
      "heldBy",
      [x, y],
      [
        lit("heldBy", x, z),
        lit("moduleExport", v("m"), v("e"), z),
        lit("imports", y, v("m"), v("e")),
      ],
      "imported",
    ),
    rule(
      "heldBy",
      [x, y],
      [
        lit("heldBy", x, z),
        lit("moduleExport", v("m"), v("e"), z),
        lit("imports", v("ns"), v("m"), namespaceImport),
        lit("readsProperty", y, v("ns"), v("e")),
      ],
      "read off a module",
    ),
    rule(
      "heldBy",
      [x, y],
      [
        lit("heldBy", x, z),
        lit("callArg", r, v("k"), z),
        lit("callsFunction", r, v("f")),
        lit("paramOf", v("f"), v("k"), y),
      ],
      "a parameter",
    ),
    rule(
      "heldBy",
      [x, y],
      [
        lit("heldBy", x, z),
        lit("callKeywordArg", r, v("k"), z),
        lit("callsFunction", r, v("f")),
        lit("paramNamed", v("f"), v("k"), y),
      ],
      "a parameter by keyword",
    ),
    // `callsFunction` starts from the function and misses a callee taken out
    // of an object, `const { setup } = require("./setup")`. Here the call is
    // known, so its callee can be followed instead.
    rule(
      "heldBy",
      [x, y],
      [
        lit(TAKEN_OUT_QUESTION, x),
        lit("heldBy", x, z),
        lit("callArg", r, v("k"), z),
        lit("call", r, c),
        lit("writtenAs", c, v("f")),
        lit("paramOf", v("f"), v("k"), y),
      ],
      "a parameter of a function taken out of an object",
    ),
    ...writtenAsRules(namespaceImport),
    rule(
      "heldBy",
      [x, y],
      [
        lit("heldBy", x, z),
        lit("returnsValue", v("f"), z),
        lit("callsFunction", y, v("f")),
      ],
      "returned",
    ),
    rule(
      "heldBy",
      [x, y],
      [
        lit("heldBy", x, z),
        lit("readsProperty", r, z, n),
        lit("returnsReceiver", n),
        lit("call", y, r),
      ],
      "returned by its own method",
    ),
    // An object that has the value goes where any value goes. The object
    // is asked about only once a value is found on it.
    rule("heldBy", [x, x], [lit("holdsProperty", x, n, z)], "an object"),
    rule(
      "heldBy",
      [x, y],
      [
        lit("heldBy", x, z),
        lit("holdsProperty", v("o"), n, z),
        lit("heldBy", v("o"), r),
        lit("readsProperty", y, r, n),
      ],
      "read off an object",
    ),
  ];
}

/**
 * `writtenAs(x, z)`: x is the function or the object literal z under
 * another name, or as a member of an object. It has fewer steps than
 * `comesTo`, since calling x has to run z and nothing else, with the same
 * arguments. A `setup.bind(null, options)` moves them, and
 * `custom || setup` may be another function.
 */
function writtenAsRules(namespaceImport: Term): Rule[] {
  const steps = [
    [lit("binds", x, y)],
    [lit("endsHolding", x, y)],
    [lit("imports", x, v("m"), v("e")), lit("moduleExport", v("m"), v("e"), y)],
    [
      lit("readsProperty", x, v("ns"), v("e")),
      lit("imports", v("ns"), v("m"), namespaceImport),
      lit("moduleExport", v("m"), v("e"), y),
    ],
    [
      lit("readsProperty", x, v("o"), n),
      lit("writtenAs", v("o"), v("obj")),
      lit("contains", v("obj"), n, y),
    ],
  ];
  return [
    rule("writtenAs", [x, x], [lit("func", x)]),
    rule("writtenAs", [x, x], [lit("objectValue", x)]),
    ...steps.map((step) =>
      rule("writtenAs", [x, z], [...step, lit("writtenAs", y, z)]),
    ),
  ];
}

/** The two ways a call is passed a value. */
const ARGUMENTS = ["callArg", "callKeywordArg"];

/**
 * What `wantedHolders(x)` derives. Each answer starts from the question,
 * so a row cleared with it comes back when the question is asked again.
 */
export const HELD_BY_QUESTIONS: readonly Rule[] = [
  rule("wantedHeldAt", [x, z], [lit(HOLDERS_QUESTION, x), lit("heldBy", x, z)]),
  rule(
    "wantedHeldCall",
    [x, c, n],
    [
      lit(HOLDERS_QUESTION, x),
      lit("heldBy", x, z),
      lit("readsProperty", r, z, n),
      lit("call", c, r),
    ],
  ),
  ...ARGUMENTS.map((relation) =>
    rule(
      "wantedHeldArgument",
      [x, c],
      [
        lit(HOLDERS_QUESTION, x),
        lit("heldBy", x, z),
        lit(relation, c, v("k"), z),
      ],
    ),
  ),
  ...[
    ["callArg", "paramOf"],
    ["callKeywordArg", "paramNamed"],
  ].map(([passed, parameter]) =>
    rule(
      "wantedHeldInto",
      [x, c],
      [
        lit(HOLDERS_QUESTION, x),
        lit("heldBy", x, z),
        lit(passed ?? "", c, v("k"), z),
        lit("callsFunction", c, v("f")),
        lit(parameter ?? "", v("f"), v("k"), y),
      ],
    ),
  ),
  rule(
    "wantedHeldTaken",
    [x, c],
    [
      lit(HOLDERS_QUESTION, x),
      lit(TAKEN_OUT_QUESTION, x),
      lit("heldBy", x, z),
      lit("callArg", c, v("k"), z),
      lit("call", c, r),
      lit("writtenAs", r, v("f")),
      lit("paramOf", v("f"), v("k"), y),
    ],
  ),
  ...[
    lit("holdsProperty", v("o"), v("k"), z),
    lit("storesProperty", v("o"), v("k"), z, v("s")),
    lit("holdsUnderKey", v("o"), z),
  ].map((stored) =>
    rule(
      "wantedHeldStored",
      [x, v("o")],
      [lit(HOLDERS_QUESTION, x), lit("heldBy", x, z), stored],
    ),
  ),
  rule(
    "wantedHeldPartCall",
    [x, c, n],
    [
      lit(HOLDERS_QUESTION, x),
      lit("heldBy", x, z),
      lit("readsProperty", r, z, n),
      lit("readsProperty", v("m"), r, v("k")),
      lit("call", c, v("m")),
    ],
  ),
  ...ARGUMENTS.map((relation) =>
    rule(
      "wantedHeldPartArgument",
      [x, c, r, n],
      [
        lit(HOLDERS_QUESTION, x),
        lit("heldBy", x, z),
        lit("readsProperty", r, z, n),
        lit(relation, c, v("k"), r),
      ],
    ),
  ),
  rule(
    "wantedHeldPartPassed",
    [x, r, n],
    [
      lit(HOLDERS_QUESTION, x),
      lit("heldBy", x, z),
      lit("readsProperty", r, z, n),
      lit("passedOn", r),
    ],
  ),
];

/** Where one value goes, as the rules found it. */
export interface HeldUses {
  /** Each place that has it, the expression that built it included. */
  places: readonly string[];
  /** Each method called on it, by the call's key. */
  calls: readonly { call: string; method: string }[];
  /** Each call it is passed to, by position or keyword. */
  arguments: readonly string[];
  /** The calls among `arguments` that go to a project function whose parameter takes it. */
  into: ReadonlySet<string>;
  /** The calls among `arguments` that go to such a function too, but only the call shows it. Empty unless `TAKEN_OUT_QUESTION` was asked. */
  taken: ReadonlySet<string>;
  /** Each object it is held by or stored on, or stored under a key of. */
  stored: readonly string[];
  /** Each method called on one of its members, `app.router.add_route(...)`, by the call and the member. */
  partCalls: readonly { call: string; member: string }[];
  /** Each call one of its members is passed to, `wrap(app.wsgi_app)`, by the call, the member's read and the member. */
  partArguments: readonly { call: string; read: string; member: string }[];
  /** Each read of one of its members that is passed on in any way, the arguments above included. */
  partsPassed: readonly { read: string; member: string }[];
}

/**
 * Where the value built at each key goes. One question for the batch,
 * so the rules are evaluated once.
 */
export function heldUsesOf(
  db: Database,
  keys: readonly string[],
  program: OnDemandRules = resolutionProgram(),
): Map<string, HeldUses> {
  if (keys.length > 0) {
    askResolution(db, keys, HOLDERS_QUESTION, program);
  }
  return new Map(keys.map((key) => [key, readHeldUses(db, key)]));
}

/** What the rules derived for one key, read after the question was asked, each list by file and place. */
export function readHeldUses(db: Database, key: string): HeldUses {
  const rows = (relation: string): string[][] => answerRows(db, relation, key);
  const into = new Set(rows("wantedHeldInto").map(([, call = ""]) => call));
  return {
    places: rows("wantedHeldAt").map(([, place = ""]) => place),
    calls: rows("wantedHeldCall").map(([, call = "", method = ""]) => ({
      call,
      method,
    })),
    arguments: unique(rows("wantedHeldArgument").map(([, call = ""]) => call)),
    into,
    taken: new Set(
      rows("wantedHeldTaken")
        .map(([, call = ""]) => call)
        .filter((call) => !into.has(call)),
    ),
    stored: unique(rows("wantedHeldStored").map(([, object = ""]) => object)),
    partCalls: rows("wantedHeldPartCall").map(([, call = "", member = ""]) => ({
      call,
      member,
    })),
    partArguments: rows("wantedHeldPartArgument").map(
      ([, call = "", read = "", member = ""]) => ({ call, read, member }),
    ),
    partsPassed: rows("wantedHeldPartPassed").map(
      ([, read = "", member = ""]) => ({ read, member }),
    ),
  };
}

function unique(keys: readonly string[]): string[] {
  return [...new Set(keys)];
}
