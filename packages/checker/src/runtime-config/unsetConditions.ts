/**
 * Which reads can't run in a deployment, because a condition they are
 * under needs a variable that the deployment doesn't set.
 *
 *   if (process.env.DB_TYPE) { connect(process.env.DB_HOST); }
 *
 * Without DB_TYPE nothing reads DB_HOST, so a deployment can leave both
 * out. An `else` branch and `!process.env.DB_TYPE` go the other way, and
 * the read under them does run. When suss can't decide whether the
 * conditions are false, the read counts as one that runs.
 */

import path from "node:path";

import {
  evalConditions,
  formatRef,
  replacePredicateRefs,
} from "@suss/behavioral-ir";

import type {
  BehavioralSummary,
  Predicate,
  ValueRef,
} from "@suss/behavioral-ir";

/** The parts of a config read that say which variable a condition is about. */
interface ConditionedRead {
  name: string;
  summary: BehavioralSummary;
  /** How the source writes the read, such as `process.env.DB_TYPE`. */
  spelling?: string;
  /** What has to be true for the read to run. */
  conditions?: readonly Predicate[];
}

/** What a read of an unset variable gives, by file ending. In any other file that's `undefined`. */
const VALUE_WHEN_UNSET: Readonly<Record<string, null | "">> = {
  ".py": null,
  ".rb": null,
  ".go": "",
};

/** The command that starts a framework sets these, so an app can have them when its deployment doesn't list them. */
const SET_BY_FRAMEWORKS: ReadonlySet<string> = new Set([
  "NODE_ENV",
  "NEXT_PHASE",
  "NEXT_RUNTIME",
  "RAILS_ENV",
  "RACK_ENV",
  "DJANGO_SETTINGS_MODULE",
]);

/** What a condition reads in place of a variable that isn't set. */
const UNSET_INPUT = "unset";
const UNSET: ValueRef = { type: "input", inputRef: UNSET_INPUT, path: [] };

type CannotRun = (
  read: ConditionedRead,
  isSet: (variable: string) => boolean,
) => boolean;

/**
 * Takes every read of the run, because a condition only counts as one
 * about a variable when the same file reads that variable off the same
 * object. A field of some other object can have a variable's name too.
 */
export function readsThatCannotRun(
  reads: readonly ConditionedRead[],
): CannotRun {
  const spellings = new Map<string, Set<string>>();
  for (const { name, summary, spelling } of reads) {
    if (spelling !== undefined) {
      const key = keyOf(summary, name);
      spellings.set(key, (spellings.get(key) ?? new Set()).add(spelling));
    }
  }

  return ({ name, summary, conditions = [] }, isSet) => {
    // A test of the read's own variable is how a program finds out that it's
    // missing, and the error is about that.
    const isUnset = (variable: string): boolean =>
      variable !== name && !SET_BY_FRAMEWORKS.has(variable) && !isSet(variable);
    const withoutUnset = (value: ValueRef): ValueRef => {
      const entry = entryOf(value);
      const isVariable =
        entry !== null &&
        [...(spellings.get(keyOf(summary, entry.name)) ?? [])].some((one) =>
          isReadOff(one, entry.object),
        );
      return isVariable && isUnset(entry.name) ? UNSET : value;
    };
    return (
      evalConditions(
        conditions.map((one) => replacePredicateRefs(one, withoutUnset)),
        {
          [UNSET_INPUT]: VALUE_WHEN_UNSET[path.extname(summary.location.file)],
        },
      ) === "false"
    );
  };
}

const keyOf = ({ location }: BehavioralSummary, name: string): string =>
  JSON.stringify([location.file, name]);

/** `process.env.DB_TYPE` as the object and the entry read off it. */
function entryOf(value: ValueRef): { object: string; name: string } | null {
  if (value.type !== "derived") {
    return null;
  }
  const { derivation, from } = value;
  if (derivation.type === "propertyAccess") {
    return { object: formatRef(from), name: derivation.property };
  }
  return derivation.type === "destructured"
    ? { object: formatRef(from), name: derivation.field }
    : null;
}

/** One step from an object: `.DB_TYPE`, `.get("DB_TYPE")` or `["DB_TYPE"]`, and for a function `("DB_TYPE")`. */
const ONE_STEP = /^(\.\w+(?![\w.[])|[[(])/;

/** Whether the spelling reads an entry of the object itself. `process.env.DB_TYPE` doesn't read one of `process`. */
function isReadOff(spelling: string, object: string): boolean {
  return (
    spelling.startsWith(object) && ONE_STEP.test(spelling.slice(object.length))
  );
}
