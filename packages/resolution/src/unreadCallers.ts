/**
 * Whether a function may have callers that the rules didn't find.
 *
 * `box.save(key)` runs a function that something stores as `save`, if
 * `box` is the object it was stored on. When nothing says which object
 * `box` is, the call isn't one of the function's callers, and it isn't
 * known to be somebody else's either. Whoever lists the callers has to
 * say so, or the list looks complete.
 *
 * The rules give the receivers that a function's names are called on and
 * the ones they found an object for. A rule can't ask for the difference,
 * since the demand rewrite refuses negation, so the reader takes it.
 */

import { lit, rule, variable as v } from "@suss/datalog";

import { answersIn } from "./answerRows.js";
import { fileOfKey } from "./nodeKey.js";

import type { Database, Rule, Term } from "@suss/datalog";

const c = v("c");
const cls = v("cls");
const f = v("f");
const k = v("k");
const m = v("m");
const n = v("n");
const o = v("o");
const s = v("s");
const x = v("x");
const y = v("y");

/** `asking` is the question that has a row for each function, and `mayBe` has one for every expression that may be one of them. */
export function calledByNameRules(asking: string): readonly Rule[] {
  const named = [lit("mayBe", y), lit("storedAs", y, n)];
  return [
    rule(
      "calledAs",
      [f, n],
      [...named, lit("comesTo", y, f), lit(asking, f)],
      "its own name",
    ),
    rule(
      "calledAs",
      [f, n],
      [
        ...named,
        lit("comesTo", y, cls),
        lit("runsConstructor", cls, f),
        lit(asking, f),
      ],
      "the name of the class it constructs",
    ),
    rule(
      "calledOn",
      [n, o],
      [
        lit("calledAs", f, n),
        lit("readsProperty", x, o, n),
        lit("call", c, x),
        lit("callOutsideTests", c),
      ],
    ),
    // `kind.read(key)` reads `read`, also when `kind` is a class with a
    // `.read` of its own.
    rule(
      "calledByPlainName",
      [n, o],
      [
        lit("calledAs", f, n),
        lit("classSpelling", n, m),
        lit("readsProperty", x, o, m),
        lit("call", c, x),
        lit("callOutsideTests", c),
      ],
    ),
    rule("calledOn", [n, o], [lit("calledByPlainName", n, o)]),
  ];
}

export function calledByNameQuestions(
  asking: string,
  valueStep: Term,
): readonly Rule[] {
  return [
    rule("wantedCalledAs", [f, n], [lit(asking, f), lit("calledAs", f, n)]),
    rule("wantedCalledOn", [n, o], [lit("calledOn", n, o)]),
    rule(
      "wantedReceiverObject",
      [o],
      [lit("calledOn", n, o), lit("objectOf", o, s)],
    ),
    rule(
      "wantedReceiverClass",
      [o, n],
      [
        lit("calledByPlainName", n, o),
        lit("objectOf", o, s),
        lit("objectValue", s),
        lit("contains", s, n, y),
      ],
      "the class itself",
    ),
    rule(
      "wantedReceiverImport",
      [o, m],
      [lit("calledOn", n, o), lit("imports", o, m, k)],
    ),
    rule(
      "wantedReceiverImport",
      [o, m],
      [
        lit("calledOn", n, o),
        lit("reaches", o, x, valueStep),
        lit("imports", x, m, k),
      ],
    ),
  ];
}

/**
 * Whether some call by one of the function's names is on a receiver that
 * nothing was found for, or on a class whose own method the rules don't
 * take it to. Nobody looks at what every subscript is on, since a few of
 * them are always unread. `counts` leaves out the files that weren't read
 * for this function, so that what else a run has read makes no difference.
 */
export function mayHaveUnreadCallers(
  db: Database,
  fn: string,
  counts: (file: string) => boolean = () => true,
): boolean {
  return answersIn(db, "wantedCalledAs", fn).some(
    (name) =>
      db.lookup("runsForSubscript", 0, name).length > 0 ||
      db
        .lookup("wantedCalledOn", 0, name)
        .map(([, receiver]) => String(receiver))
        .some(
          (receiver) =>
            counts(fileOfKey(receiver)) &&
            (!isKnown(db, receiver) || isClassReadPlainly(db, receiver, name)),
        ),
  );
}

/** Whether the receiver is a class with the member `name` of its own, and is only read by the plain name. A bare call in a class body reads both. */
function isClassReadPlainly(
  db: Database,
  receiver: string,
  name: string,
): boolean {
  return (
    db.has("wantedReceiverClass", [receiver, name]) &&
    !db.lookup("readsProperty", 1, receiver).some(([, , read]) => read === name)
  );
}

/** Whether the receiver is an object the rules found, or one that a library exports. */
function isKnown(db: Database, receiver: string): boolean {
  return (
    db.lookup("wantedReceiverObject", 0, receiver).length > 0 ||
    db
      .lookup("wantedReceiverImport", 0, receiver)
      .some(([, module]) => !isInProject(db, String(module)))
  );
}

/** The facts that a file states about its exports. `moduleExport` is a rule's, and has rows only where somebody asked. */
const EXPORT_FACTS = ["exportsAs", "reExports", "reExportsAll"];

function isInProject(db: Database, module: string): boolean {
  return EXPORT_FACTS.some((fact) => db.lookup(fact, 0, module).length > 0);
}
