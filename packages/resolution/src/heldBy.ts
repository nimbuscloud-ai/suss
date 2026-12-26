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
 * Asked in place of `HOLDERS_QUESTION`, it follows the value into a
 * function that only the call shows too, as in
 * `const { setup } = require("./setup")`. A question about the function
 * doesn't find that call. So a reader that finds routes from the
 * function's side must not ask this: it would count the call as followed
 * while the routes in there are missing.
 */
export const FURTHER_HOLDERS_QUESTION = "wantedFurtherHolders";

/** The two questions about where a value goes. */
export type HeldQuestion =
  | typeof HOLDERS_QUESTION
  | typeof FURTHER_HOLDERS_QUESTION;

/** The relation with the places a question finds, and the answers it fills from them. */
interface HeldRelations {
  places: string;
  at: string;
  call: string;
  argument: string;
  into: string;
  stored: string;
  partCall: string;
  partArgument: string;
  partPassed: string;
}

/**
 * Each question has relations of its own. An answer stays in the database
 * after its question is over, so two questions that follow a value to
 * different places can't share one.
 */
const RELATIONS: Record<HeldQuestion, HeldRelations> = {
  [HOLDERS_QUESTION]: {
    places: "heldBy",
    at: "wantedHeldAt",
    call: "wantedHeldCall",
    argument: "wantedHeldArgument",
    into: "wantedHeldInto",
    stored: "wantedHeldStored",
    partCall: "wantedHeldPartCall",
    partArgument: "wantedHeldPartArgument",
    partPassed: "wantedHeldPartPassed",
  },
  [FURTHER_HOLDERS_QUESTION]: {
    places: "heldFurther",
    at: "wantedFurtherAt",
    call: "wantedFurtherCall",
    argument: "wantedFurtherArgument",
    into: "wantedFurtherInto",
    stored: "wantedFurtherStored",
    partCall: "wantedFurtherPartCall",
    partArgument: "wantedFurtherPartArgument",
    partPassed: "wantedFurtherPartPassed",
  },
};

const HELD_QUESTIONS: readonly HeldQuestion[] = [
  HOLDERS_QUESTION,
  FURTHER_HOLDERS_QUESTION,
];

/** Each call into a function that only the call shows. Only the further question follows one. */
const TAKEN_ANSWER = "wantedFurtherTaken";

const x = v("x");
const y = v("y");
const z = v("z");
const c = v("c");
const n = v("n");
const r = v("r");

/** Each way a name is written with a value. */
const NAME_WRITES = ["binds", "endsHolding", "mayHold"];

/**
 * `heldBy(x, y)`: the value built at x, or the one that comes in at the
 * parameter x, is held at y. The module's own namespace-import constant
 * comes in from the caller, since the rules are built while that module
 * is still loading.
 */
export function heldByRules(namespaceImport: Term): Rule[] {
  return [
    ...HELD_QUESTIONS.map((question) =>
      rule("heldBy", [x, x], [lit(question, x)], "built"),
    ),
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
    ...heldFurtherRules(),
    ...writtenAsRules(namespaceImport),
  ];
}

/**
 * `heldFurther(x, y)`: the same, also past each call into a function that
 * is taken out of an object, `const { setup } = require("./setup")`.
 * `callsFunction` starts from the function and misses that callee. Here
 * the call is known, so its callee can be followed instead, and the value
 * goes wherever that function's parameter goes.
 */
function heldFurtherRules(): Rule[] {
  const p = v("p");
  return [
    rule("heldBy", [x, x], [lit("paramOf", v("f"), v("k"), x)], "comes in"),
    rule(
      "heldFurther",
      [x, y],
      [lit(FURTHER_HOLDERS_QUESTION, x), lit("heldBy", x, y)],
      "followed as usual",
    ),
    rule(
      "heldFurther",
      [x, y],
      [
        lit("heldFurther", x, z),
        lit("callArg", r, v("k"), z),
        lit("call", r, c),
        lit("writtenAs", c, v("f")),
        lit("paramOf", v("f"), v("k"), p),
        lit("heldBy", p, y),
      ],
      "a parameter of a function taken out of an object",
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
 * What a question about x derives. Each answer starts from the question,
 * so a row cleared with it comes back when the question is asked again.
 */
function answerRulesOf(question: HeldQuestion): Rule[] {
  const answers = RELATIONS[question];
  const heldAt = [lit(question, x), lit(answers.places, x, z)];
  return [
    rule(answers.at, [x, z], heldAt),
    rule(
      answers.call,
      [x, c, n],
      [...heldAt, lit("readsProperty", r, z, n), lit("call", c, r)],
    ),
    ...ARGUMENTS.map((relation) =>
      rule(answers.argument, [x, c], [...heldAt, lit(relation, c, v("k"), z)]),
    ),
    ...[
      ["callArg", "paramOf"],
      ["callKeywordArg", "paramNamed"],
    ].map(([passed, parameter]) =>
      rule(
        answers.into,
        [x, c],
        [
          ...heldAt,
          lit(passed ?? "", c, v("k"), z),
          lit("callsFunction", c, v("f")),
          lit(parameter ?? "", v("f"), v("k"), y),
        ],
      ),
    ),
    ...[
      lit("holdsProperty", v("o"), v("k"), z),
      lit("storesProperty", v("o"), v("k"), z, v("s")),
      lit("holdsUnderKey", v("o"), z),
    ].map((stored) => rule(answers.stored, [x, v("o")], [...heldAt, stored])),
    rule(
      answers.partCall,
      [x, c, n],
      [
        ...heldAt,
        lit("readsProperty", r, z, n),
        lit("readsProperty", v("m"), r, v("k")),
        lit("call", c, v("m")),
      ],
    ),
    ...ARGUMENTS.map((relation) =>
      rule(
        answers.partArgument,
        [x, c, r, n],
        [...heldAt, lit("readsProperty", r, z, n), lit(relation, c, v("k"), r)],
      ),
    ),
    rule(
      answers.partPassed,
      [x, r, n],
      [...heldAt, lit("readsProperty", r, z, n), lit("passedOn", r)],
    ),
  ];
}

/** What the two questions derive. */
export const HELD_BY_QUESTIONS: readonly Rule[] = [
  ...HELD_QUESTIONS.flatMap(answerRulesOf),
  rule(
    TAKEN_ANSWER,
    [x, c],
    [
      lit(FURTHER_HOLDERS_QUESTION, x),
      lit("heldFurther", x, z),
      lit("callArg", c, v("k"), z),
      lit("call", c, r),
      lit("writtenAs", r, v("f")),
      lit("paramOf", v("f"), v("k"), y),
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
  /** The calls among `arguments` that go to such a function too, but only the call shows it. Only `FURTHER_HOLDERS_QUESTION` finds any. */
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
  question: HeldQuestion = HOLDERS_QUESTION,
  program: OnDemandRules = resolutionProgram(),
): Map<string, HeldUses> {
  if (keys.length > 0) {
    askResolution(db, keys, question, program);
  }
  return new Map(keys.map((key) => [key, readHeldUses(db, key, question)]));
}

/** What the rules derived for one key, read after this question was asked, each list by file and place. */
export function readHeldUses(
  db: Database,
  key: string,
  question: HeldQuestion,
): HeldUses {
  const answers = RELATIONS[question];
  const rows = (relation: string): string[][] => answerRows(db, relation, key);
  const into = new Set(rows(answers.into).map(([, call = ""]) => call));
  const taken = question === FURTHER_HOLDERS_QUESTION ? rows(TAKEN_ANSWER) : [];
  return {
    places: rows(answers.at).map(([, place = ""]) => place),
    calls: rows(answers.call).map(([, call = "", method = ""]) => ({
      call,
      method,
    })),
    arguments: unique(rows(answers.argument).map(([, call = ""]) => call)),
    into,
    taken: new Set(
      taken.map(([, call = ""]) => call).filter((call) => !into.has(call)),
    ),
    stored: unique(rows(answers.stored).map(([, object = ""]) => object)),
    partCalls: rows(answers.partCall).map(([, call = "", member = ""]) => ({
      call,
      member,
    })),
    partArguments: rows(answers.partArgument).map(
      ([, call = "", read = "", member = ""]) => ({ call, read, member }),
    ),
    partsPassed: rows(answers.partPassed).map(([, read = "", member = ""]) => ({
      read,
      member,
    })),
  };
}

function unique(keys: readonly string[]): string[] {
  return [...new Set(keys)];
}
