/** Reads the programs of a language, and says which value suss gives each caller. */

import { functionOf, readCallFacts } from "@suss/cli";

import { GAPS } from "../indirection/knownGaps.js";
import { isCaller, restPath } from "./languages.js";
import { CALLERS, THINGS, valueIn, WAYS } from "./program.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Cell } from "../indirection/knownGaps.js";
import type { Outcome } from "../indirection/verdicts.js";
import type { CallerLanguage, CallerProgram } from "./languages.js";
import type { CallerName, Thing, Values } from "./program.js";

/** A value suss gives, or "unread" for a thing it found without its value. */
type Found = keyof Values | "unread";

interface CallerVerdict {
  readonly outcome: Exclude<Outcome, "not read directly">;
  readonly what: string;
}

const RIGHT: CallerVerdict = { outcome: "same", what: "" };

function found(text: string): Found {
  return valueIn(text) ?? "unread";
}

/** What the effects on one kind of boundary say, without the source text a call was written with. */
function inEffects(semantics: string): (summary: BehavioralSummary) => Found[] {
  return ({ transitions }) =>
    transitions
      .flatMap((transition) => transition.effects)
      .flatMap((effect) =>
        effect.type === "interaction" &&
        effect.binding.semantics.name === semantics
          ? [found(textOf([effect.binding.semantics, effect.interaction]))]
          : [],
      );
}

function textOf(value: unknown): string {
  return JSON.stringify(value, (key, part) =>
    key === "sourceText" ? undefined : part,
  );
}

/** A route or a request without a path is one suss found and couldn't read the path of. */
function inPath(kind: string): (summary: BehavioralSummary) => Found[] {
  return (summary) =>
    summary.kind === kind ? [found(restPath(summary) ?? "")] : [];
}

/** The statuses a route sends. One it sends without a number is unread, and so is one suss couldn't work out. */
function inStatuses({ kind, transitions }: BehavioralSummary): Found[] {
  return kind === "handler"
    ? transitions.map(({ output }) =>
        found(
          output.type === "response" && output.statusCode !== null
            ? textOf(output.statusCode)
            : "",
        ),
      )
    : [];
}

const FOUND_IN: Record<Thing, (summary: BehavioralSummary) => Found[]> = {
  url: inPath("client"),
  table: inEffects("storage"),
  queue: inEffects("message-bus"),
  env: inEffects("runtime-config"),
  status: inStatuses,
  route: inPath("handler"),
};

/** What one caller is given, and what it should be. */
function verdictOn(
  given: ReadonlySet<Found>,
  expected: readonly CallerName[],
  isElsewhere: boolean,
): CallerVerdict {
  if (given.has("never")) {
    return { outcome: "wrong", what: "a value nobody uses" };
  }

  const own = expected.filter((value) => given.has(value));
  const isOthers = CALLERS.some(
    (value) => given.has(value) && !expected.includes(value),
  );
  if (isOthers) {
    const what =
      own.length === 0 ? "the other caller's value" : "both callers' values";
    return { outcome: "wrong", what };
  }

  if (own.length === expected.length) {
    return RIGHT;
  }

  if (given.has("unread")) {
    return { outcome: "noted", what: "no value" };
  }

  if (own.length > 0) {
    return { outcome: "missing", what: "one of the two values" };
  }

  return { outcome: "missing", what: isElsewhere ? "not reached" : "nothing" };
}

/** One verdict for a program: the worse of its callers', saying which caller when they differ. */
function together(
  verdicts: ReadonlyArray<readonly [CallerName, CallerVerdict]>,
): CallerVerdict {
  const outcome =
    GAPS.find((gap) => verdicts.some(([, each]) => each.outcome === gap)) ??
    "same";
  const texts = new Set(verdicts.map(([, { what }]) => what));
  const what =
    texts.size === 1
      ? [...texts].join("")
      : verdicts
          .filter(([, each]) => each.what !== "")
          .map(([caller, each]) => `${each.what} for the ${caller} caller`)
          .join(", ");
  return { outcome, what };
}

function verdictFor(
  program: CallerProgram,
  summaries: readonly BehavioralSummary[],
  facts: ReturnType<typeof readCallFacts>,
): CallerVerdict {
  const { way, thing, file } = program;
  const inThing = FOUND_IN[thing];
  const inFile = summaries
    .filter(({ location }) => location.file.endsWith(file))
    .flatMap(inThing);
  // Nothing calls a function that registers a route, so the program as a whole has to have both.
  if (thing === "route") {
    return verdictOn(new Set(inFile), CALLERS, false);
  }

  const isElsewhere = inFile.length > 0;
  const callers = way === "loop" ? CALLERS.slice(0, 1) : CALLERS;
  return together(
    callers.map((caller) => {
      const starts = summaries
        .filter((summary) => isCaller(summary, program, caller))
        .map(functionOf);
      const reached = [...starts, ...facts.reachedFrom(starts).keys()];
      const given = reached
        .flatMap((key) => facts.units.get(key) ?? [])
        .flatMap(inThing);
      const expected = way === "loop" ? CALLERS : [caller];
      return [
        caller,
        verdictOn(new Set(given), expected, isElsewhere),
      ] as const;
    }),
  );
}

export function columnName(
  { name }: CallerLanguage,
  { thing }: Pick<CallerProgram, "thing">,
): string {
  return `${name}, ${THINGS[thing]}`;
}

export type CallerCell = Cell & CallerVerdict;

/** What suss gives for every program of a language, which it reads in one run. */
export async function cellsOf(language: CallerLanguage): Promise<CallerCell[]> {
  const files = language.programs.map(({ file, text }) => [file, text]);
  const summaries = await language.read({
    ...language.library,
    ...Object.fromEntries(files),
  });
  const facts = readCallFacts(summaries);
  return language.programs.map((program) => ({
    column: columnName(language, program),
    row: WAYS[program.way],
    ...verdictFor(program, summaries, facts),
  }));
}
