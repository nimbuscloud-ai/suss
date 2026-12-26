/**
 * Which function a call runs when a caller further out decides it.
 *
 * `relay(load, "PORT")` and `relay(store, "HOST")` both get to the
 * `fn(key)` in `relay`, so `runs` gives that call `load` and `store`. Only
 * the first of the two callers passes "PORT", and it never runs `store`.
 *
 * A parameter comes to whatever any caller passes it. So the rules here
 * also say which functions a value is without going through a parameter,
 * and which parameter a callee comes from. Whoever follows a chain of
 * calls compares the two. DESIGN.md has more under "What a call passes".
 */

import { constant, lit, rule, variable as v } from "@suss/datalog";

import { answerRows, answersIn } from "./answerRows.js";
import {
  askResolution,
  askResolutionRows,
  resolutionProgram,
} from "./program.js";
import { SELF_AS_CLASS_NAME } from "./receiverSelf.js";
import { VALUE_ENTRY } from "./valuePositions.js";

import type { Database, OnDemandRules, Rule, Term } from "@suss/datalog";

/** What a caller asks through, one row for a call, to learn what `calleeChecksAt` gives. */
export const CALLEE_CHECK_QUESTION = "wantedCalleeCheck";

/** What a caller asks through, one row for a `PassedQuestion`, to learn what `calleesPassedAt` gives. */
export const PASSED_CALLEE_QUESTION = "wantedPassedCallee";

/** A parameter, with the functions that have it. A receiver may belong to every method of a class. */
export interface OwnedParameter {
  readonly parameter: string;
  readonly of: readonly string[];
}

/** Where a call takes its callee from, when a caller further out decides it. */
export interface CalleeParameter extends OwnedParameter {
  /**
   * The method of the parameter that the call runs, or null when it calls
   * the parameter itself. Ruby's `fn.call(key)` may be either.
   */
  readonly methods: readonly (string | null)[];
  /** Whether the call may run something else although its caller passes one, as `(ready ? fn : load)(key)` does. */
  readonly optional: boolean;
}

/** How sure it is which function a call runs. */
export interface CalleeCheck {
  /** Whether more than one function was found that the call may run. */
  readonly runsSeveral: boolean;
  /** The functions that it runs whoever its own caller is. */
  readonly certain: readonly string[];
  /** The parameters that its callee may come from. More than one when a branch picks. */
  readonly from: readonly CalleeParameter[];
}

/** Which function `call` passes to `parameter`, or as this method of what it passes there. */
export interface PassedQuestion {
  readonly call: string;
  readonly parameter: string;
  readonly method: string | null;
}

export interface PassedCallee {
  /** The parameter of the function around the call that it passes on, or null when it passes something else. */
  readonly passedOn: OwnedParameter | null;
  /** What surely runs when it doesn't pass one on. */
  readonly functions: readonly string[];
  /** Whether nothing else can run. */
  readonly isComplete: boolean;
}

/** In place of a method's name when the parameter itself is called. */
const ITSELF_NAME = "";
const ITSELF = constant(ITSELF_NAME);

const c = v("c");
const cls = v("cls");
const e = v("e");
const f = v("f");
const form = v("form");
const g = v("g");
const h = v("h");
const k = v("k");
const n = v("n");
const o = v("o");
const p = v("p");
const q = v("q");
const s = v("s");
const x = v("x");
const y = v("y");
const z = v("z");

/** The two ways an expression in a method is a parameter of it. The receiver is the second. */
const isParameter = (value: Term, parameter: Term) => [
  lit("refersToParam", value, parameter),
  lit("selfBehind", value, parameter, form),
];

/** The facts that the rules of this file go by, which other rules state. */
export interface CalleeSteps {
  /** The kinds of a `hop`. No hop goes from a parameter to an argument. */
  readonly kinds: readonly Term[];
  /** The relations that give an expression one value among several. */
  readonly choices: readonly string[];
}

export function calledParameterRules({ kinds, choices }: CalleeSteps): Rule[] {
  return [
    ...[lit("func", x), lit("objectValue", x), lit("allocates", x, cls)].map(
      (isValue) => rule("surelyIs", [x, x], [isValue]),
    ),
    ...[
      ...kinds.map((kind) => lit("hop", x, y, kind)),
      ...choices.map((choice) => lit(choice, x, y)),
    ].map((step) => rule("surelyIs", [x, z], [step, lit("surelyIs", y, z)])),
    rule(
      "surelyIs",
      [x, z],
      [
        lit("readsProperty", x, o, n),
        lit("surelyIs", o, s),
        lit("contains", s, n, y),
        lit("surelyIs", y, z),
      ],
      "a member of an object",
    ),
    rule(
      "surelyIs",
      [x, z],
      [
        lit("elementOf", x, y),
        lit("surelyIs", y, o),
        lit("writtenEntryAt", o, k, s, constant(VALUE_ENTRY)),
        lit("surelyIs", s, z),
      ],
      "an element of a list",
    ),

    rule(
      "surelyRuns",
      [c, f],
      [lit("call", c, e), lit("surelyIs", e, f), lit("func", f)],
    ),
    rule(
      "surelyRuns",
      [c, f],
      [
        lit("call", c, e),
        lit("surelyIs", e, cls),
        lit("runsConstructor", cls, f),
      ],
      "the constructor",
    ),
    rule(
      "surelyRuns",
      [c, f],
      [
        lit("call", c, e),
        lit("readsProperty", e, y, n),
        lit("runsReceiver", n),
        lit("surelyIs", y, f),
        lit("func", f),
      ],
      "the function a method of it runs",
    ),
    rule("surelyRuns", [c, f], [lit("dispatchesTo", c, f)]),

    ...["nameHop", ...choices].flatMap((step) => [
      rule("pickedFrom", [x, y], [lit(step, x, y)]),
      rule("pickedFrom", [x, z], [lit(step, x, y), lit("pickedFrom", y, z)]),
    ]),
  ];
}

const CALLS = [lit(CALLEE_CHECK_QUESTION, c), lit("call", c, e)];
const CALLS_METHOD = [...CALLS, lit("readsProperty", e, o, n)];

const CALLEE_QUESTIONS: readonly Rule[] = [
  rule(
    "wantedMayRun",
    [c, g],
    [lit(CALLEE_CHECK_QUESTION, c), lit("runs", c, g)],
  ),
  rule(
    "wantedSurelyRuns",
    [c, g],
    [lit(CALLEE_CHECK_QUESTION, c), lit("surelyRuns", c, g)],
  ),
  rule(
    "wantedCalleeFrom",
    [c, p, ITSELF],
    [...CALLS, lit("refersToParam", e, p)],
  ),
  rule(
    "wantedCalleeFrom",
    [c, p, ITSELF],
    [...CALLS_METHOD, lit("runsReceiver", n), lit("refersToParam", o, p)],
  ),
  ...isParameter(o, p).map((itself) =>
    rule("wantedCalleeFrom", [c, p, n], [...CALLS_METHOD, itself]),
  ),
  rule(
    "wantedCalleeOption",
    [c, p, ITSELF],
    [...CALLS, lit("pickedFrom", e, x), lit("refersToParam", x, p)],
  ),
  ...isParameter(x, p).map((itself) =>
    rule(
      "wantedCalleeOption",
      [c, p, n],
      [...CALLS_METHOD, lit("pickedFrom", o, x), itself],
    ),
  ),
];

/** The relations with the rows about one way that a parameter gets a value. */
interface PassedRelations {
  readonly gets: string;
  /** The value that the parameter gets. */
  readonly value: string;
  /** The parameter that it passes on. */
  readonly from: string;
  /** What the value may run and what it surely runs, by the value that says so. */
  readonly may: string;
  readonly surely: string;
  /** What a field runs that the constructor fills with its parameter, for the one construction. */
  readonly onSite: string;
  readonly overridden: string;
  /** What a subclass of the object's class runs, and where the object was made if anything shows it. */
  readonly onSubclass: string;
  readonly madeAt: string;
}

const passedRelations = (gets: string, prefix: string): PassedRelations => ({
  gets,
  value: prefix,
  from: `${prefix}From`,
  may: `${prefix}May`,
  surely: `${prefix}Surely`,
  onSite: `${prefix}OnSite`,
  overridden: `${prefix}Overridden`,
  onSubclass: `${prefix}OnSubclass`,
  madeAt: `${prefix}MadeAt`,
});

const WRITTEN = passedRelations("arrives", "wantedCalleePassed");
const DEFAULT = passedRelations("arrivesByDefault", "wantedCalleeDefault");

export const CALLEE_CHECK_QUESTIONS: readonly Rule[] = [
  ...CALLEE_QUESTIONS,
  ...passedRules(WRITTEN),
  ...passedRules(DEFAULT),
];

function passedRules(relations: PassedRelations): Rule[] {
  const gets = (method: Term) => [
    lit(PASSED_CALLEE_QUESTION, c, p, method),
    lit(relations.gets, c, p, x),
  ];
  const object = [...gets(n), lit("objectOf", x, s)];
  const member = [...object, lit("contains", s, n, y)];
  const runsFrom = [
    { relation: relations.may, leadsTo: "comesTo" },
    { relation: relations.surely, leadsTo: "surelyIs" },
  ];
  return [
    rule(relations.value, [c, p, n, x], gets(n)),
    ...isParameter(x, q).map((outer) =>
      rule(relations.from, [c, p, n, q], [...gets(n), outer]),
    ),
    ...runsFrom.flatMap(({ relation, leadsTo }) => [
      rule(
        relation,
        [c, p, ITSELF, x, g],
        [...gets(ITSELF), lit(leadsTo, x, g), lit("func", g)],
      ),
      rule(
        relation,
        [c, p, ITSELF, x, g],
        [...gets(ITSELF), lit(leadsTo, x, cls), lit("runsConstructor", cls, g)],
        "a class it makes one of",
      ),
      rule(
        relation,
        [c, p, n, y, g],
        [...member, lit(leadsTo, y, g), lit("func", g)],
        "a method of an object",
      ),
    ]),
    rule(
      relations.onSite,
      [c, p, n, y, g],
      [
        ...member,
        lit("allocates", s, cls),
        lit("refersToParam", y, q),
        lit("arrives", s, q, z),
        lit("surelyIs", z, g),
        lit("func", g),
      ],
    ),
    rule(
      relations.overridden,
      [c, p, n, y, g],
      [
        ...member,
        lit("overrides", y, n, h),
        lit("comesTo", h, g),
        lit("func", g),
      ],
    ),
    rule(
      relations.onSubclass,
      [c, p, n, y, g],
      [
        ...object,
        lit("overriddenIn", s, n, y),
        lit("comesTo", y, g),
        lit("func", g),
      ],
    ),
    rule(relations.madeAt, [c, p, n, s], [...object, lit("allocates", s, cls)]),
  ];
}

/** How sure it is what each of these calls runs. */
export function calleeChecksAt(
  db: Database,
  calls: readonly string[],
  program: OnDemandRules = resolutionProgram(),
): Map<string, CalleeCheck> {
  if (calls.length > 0) {
    askResolution(db, calls, CALLEE_CHECK_QUESTION, program);
  }
  return new Map(calls.map((call) => [call, readCalleeCheck(db, call)]));
}

/** The same for a call already asked about through the question. */
export function readCalleeCheck(db: Database, call: string): CalleeCheck {
  return {
    runsSeveral: db.lookup("wantedMayRun", 0, call).length > 1,
    certain: answersIn(db, "wantedSurelyRuns", call),
    from: calleeFrom(db, call),
  };
}

function calleeFrom(db: Database, call: string): CalleeParameter[] {
  const surely = answerRows(db, "wantedCalleeFrom", call);
  const options = answerRows(db, "wantedCalleeOption", call);
  // `this.fn(key)` also comes from the constructor's parameter, and which
  // object `this` is decides that one too.
  const members = surely.filter(([, , method]) => method !== ITSELF_NAME);
  const sources = members.length > 0 ? members : [...surely, ...options];
  const parameters = new Set(sources.map(([, parameter = ""]) => parameter));
  return [...parameters].map((parameter) => {
    const isAbout = (row: readonly string[]) => row[1] === parameter;
    const optional = !surely.some(isAbout);
    const rows = (optional ? options : surely).filter(isAbout);
    return {
      ...ownedParameter(db, parameter),
      methods: rows.map(([, , method = ""]) => methodNamed(method)),
      optional,
    };
  });
}

/** What each question's call passes, in the order of the questions. */
export function calleesPassedAt(
  db: Database,
  questions: readonly PassedQuestion[],
  program: OnDemandRules = resolutionProgram(),
): PassedCallee[] {
  if (questions.length > 0) {
    askResolutionRows(
      db,
      questions.map(passedQuestionRow),
      PASSED_CALLEE_QUESTION,
      program,
    );
  }
  return questions.map((question) => readPassedCallee(db, question));
}

/** The row that asks this question. */
export function passedQuestionRow({
  call,
  parameter,
  method,
}: PassedQuestion): [string, string, string] {
  return [call, parameter, method ?? ITSELF_NAME];
}

/**
 * The same for a question already asked. A default counts only for a
 * parameter that the call passes nothing to.
 */
export function readPassedCallee(
  db: Database,
  question: PassedQuestion,
): PassedCallee {
  const [call, parameter, method] = passedQuestionRow(question);
  const about = (relation: string) =>
    answerRows(db, relation, call)
      .filter((row) => row[1] === parameter && row[2] === method)
      .map(([, , , value = "", fn = ""]) => ({ value, fn }));
  const relations = about(WRITTEN.value).length > 0 ? WRITTEN : DEFAULT;
  const [outer, ...others] = about(relations.from);
  return {
    passedOn:
      outer === undefined || others.length > 0
        ? null
        : ownedParameter(db, outer.value),
    ...functionsPassed(
      (which) => about(relations[which]),
      isClassReceiver(db, parameter),
    ),
  };
}

/** What runs when the call passes this, and whether that is everything that may. */
function functionsPassed(
  about: (which: keyof PassedRelations) => { value: string; fn: string }[],
  isClass: boolean,
): Pick<PassedCallee, "functions" | "isComplete"> {
  const overridden = new Set(about("overridden").map(({ fn }) => fn));
  const own = (which: keyof PassedRelations) =>
    about(which).filter(({ fn }) => !overridden.has(fn));

  const onSite = own("onSite");
  const readOnSite = new Set(onSite.map(({ value }) => value));
  const functions = new Set([...own("surely"), ...onSite].map(({ fn }) => fn));
  // An object that nothing shows the construction of may be a subclass's.
  const isOfClass = isClass || about("madeAt").length > 0;
  const others = [
    ...own("may").filter(({ value }) => !readOnSite.has(value)),
    ...(isOfClass ? [] : about("onSubclass")),
  ];
  return {
    functions: [...functions],
    isComplete: others.every(({ fn }) => functions.has(fn)),
  };
}

function ownedParameter(db: Database, parameter: string): OwnedParameter {
  const rows = [
    ...db.lookup("paramOf", 2, parameter),
    ...db.lookup("paramNamed", 2, parameter),
    ...db.lookup("selfReceiver", 1, parameter),
  ];
  return { parameter, of: [...new Set(rows.map(([fn]) => String(fn)))] };
}

/** Whether this is the receiver of methods that run on the class itself. */
function isClassReceiver(db: Database, parameter: string): boolean {
  return db
    .lookup("selfReceiver", 1, parameter)
    .some(([, , receiverForm]) => receiverForm === SELF_AS_CLASS_NAME);
}

function methodNamed(method: string): string | null {
  return method === ITSELF_NAME ? null : method;
}
