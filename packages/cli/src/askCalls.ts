/**
 * `what calls <unit>`: the direct callers of one function.
 *
 * The callers come from the one-hop call facts, however the question
 * spells the function. An empty list always says that a function without
 * a summary may still be a caller. A call suss could not follow can hide
 * one too when it uses the function's name, so any list says when the
 * run recorded one.
 *
 * A function that serves a route or a GraphQL field is called by the
 * clients across it, which no call fact records, so for one the answer
 * is the boundary's, the same one `check` pairs.
 */

import { summaryIdentifier } from "@suss/behavioral-ir";
import {
  boundarySpelling,
  calledMethod,
  methodName,
  providesKeyOf,
  representativeUnit,
  writtenFunctionOf,
} from "@suss/checker";

import { answerAtBoundary, hiddenBehindLine, unfollowedCalls } from "./ask.js";
import { gapCaveats } from "./askCaveats.js";
import { functionsSpelled } from "./reachTarget.js";
import { resolveTarget } from "./target.js";

import type { BehavioralSummary, BoundaryBinding } from "@suss/behavioral-ir";
import type { CallFacts, DirectCall, ReachTarget } from "@suss/checker";
import type { Answer, AnswerItem } from "./ask.js";
import type { LoadedSummaries } from "./loadedSummaries.js";

const CALLERS_WITHOUT_A_SUMMARY =
  "Another function may still call it. suss starts at places such as a route, a job, a request or a file's top level, and writes a summary only for the functions that it reaches from there.";

export function answerCalls(subject: string, loaded: LoadedSummaries): Answer {
  const { summaries, callFacts: facts } = loaded;
  const spelled = functionsSpelled(subject, summaries, facts);
  if (!spelled.found) {
    return {
      shape: "calls",
      subject,
      headline: spelled.headline,
      items: [],
      needs: [],
      caveats: [],
      found: false,
    };
  }

  const { label } = spelled;
  const direct = directCalls(facts, spelled.target, label);
  const across = callersAcross(
    subject,
    loaded,
    spelled.servesFromOutside,
    direct,
  );
  if (across !== null) {
    return across;
  }

  const { items, callers, calls } = direct;
  const needs = alsoDeclaredLines(spelled.units, spelled.alsoDeclaredBy);
  const names = calledAs(spelled.units, label);
  if (items.length === 0) {
    return {
      shape: "calls",
      subject,
      headline: `suss didn't read a function that calls ${label}.`,
      items: [],
      needs,
      caveats: [
        ...unfollowedCaveat(summaries, label, names),
        CALLERS_WITHOUT_A_SUMMARY,
      ],
      found: true,
    };
  }

  return {
    shape: "calls",
    subject,
    headline: `${callers.length} unit${callers.length === 1 ? "" : "s"} ${callVerb(calls, callers.length)} ${label}:`,
    items,
    needs,
    caveats: [
      ...gapCaveats(callers),
      ...unfollowedCaveat(summaries, label, names, callers),
    ],
    found: true,
  };
}

/**
 * The names a call would use to run the subject: each unit's own name,
 * or for a package export, the name it is exported under.
 */
function calledAs(
  units: ReadonlyArray<BehavioralSummary>,
  label: string,
): ReadonlySet<string> {
  if (units.length > 0) {
    return new Set(units.map((unit) => methodName(unit.identity.name)));
  }
  return new Set([methodName(label.slice(label.lastIndexOf("::") + 2))]);
}

/**
 * The answer `what calls <boundary>` gives, for code that serves a
 * boundary clients reach from outside: the clients across it, such as
 * the operations that select a resolver's field, then any code that
 * calls the function. Its line on what provides the boundary lists any
 * spec entry the name also matched. Null when that question would not
 * take the boundary's spelling as this one boundary.
 */
function callersAcross(
  subject: string,
  loaded: LoadedSummaries,
  binding: BoundaryBinding | undefined,
  direct: ReturnType<typeof directCalls>,
): Answer | null {
  if (binding === undefined) {
    return null;
  }
  const boundary = boundarySpelling(binding);
  const resolution = resolveTarget(boundary, loaded.summaries);
  if (!resolution.matched || resolution.target.kind !== "boundary") {
    return null;
  }
  const answer = answerAtBoundary("calls", boundary, loaded, direct);
  return answer.found ? { ...answer, subject } : null;
}

/** Which spec entries the name also matched, and so left out, for the boundary the code serves. */
function alsoDeclaredLines(
  code: ReadonlyArray<BehavioralSummary>,
  specs: ReadonlyArray<BehavioralSummary> | undefined,
): string[] {
  const binding = code[0]?.identity.boundaryBinding;
  if (specs === undefined || binding === null || binding === undefined) {
    return [];
  }
  return [
    `${specs.map(summaryIdentifier).join(", ")} declares ${boundarySpelling(binding)}, which this code serves.`,
  ];
}

/** The calls into the target's functions, one item per caller and call, and the units making them. */
export function directCalls(
  facts: CallFacts,
  target: ReachTarget,
  label: string,
): {
  items: AnswerItem[];
  callers: BehavioralSummary[];
  calls: readonly DirectCall[];
} {
  const calls = withoutCopiedCallers(facts, facts.callersOf(target));
  const callers = [...new Set(calls.map((call) => call.caller))].map((fn) =>
    representativeUnit(facts, fn),
  );
  const items = calls.map((call) => {
    const caller = representativeUnit(facts, call.caller);
    const provides = providesKeyOf(caller);
    const at = `${caller.location.file}:${caller.location.range.start}${provides === undefined ? "" : `, provides ${provides}`}`;
    const possibly =
      call.possible === true ? whichMayRun(facts, call, label) : "";
    return {
      text: `${summaryIdentifier(caller)} (${at}) calls ${call.callee}${possibly}`,
      data: {
        unit: summaryIdentifier(caller),
        file: caller.location.file,
        line: caller.location.range.start,
        ...(provides !== undefined ? { provides } : {}),
        call: call.callee,
        ...(call.possible === true ? { possible: true } : {}),
      },
    };
  });
  return { items, callers, calls };
}

/** What else a call may run than the subject: a method of another type, or a function out of a table. */
function whichMayRun(
  facts: CallFacts,
  { caller, callee }: DirectCall,
  label: string,
): string {
  const [types] = (facts.units.get(caller) ?? [])
    .flatMap((unit) => unit.transitions)
    .flatMap((transition) => transition.effects)
    .flatMap((effect) =>
      effect.type === "invocation" && effect.callee === callee
        ? (effect.receiverTypes ?? [])
        : [],
    );
  return types === undefined
    ? `, which may run ${label} or another function it picks at run time`
    : `, which may run ${label}, one of ${types} types that implement it`;
}

/**
 * The calls with each one a copy of a method makes for one construction
 * of its receiver left out when the method itself is listed, since the
 * copy makes the same call. A copy listed alone stays.
 */
function withoutCopiedCallers(
  facts: CallFacts,
  calls: readonly DirectCall[],
): DirectCall[] {
  const unitOf = (call: DirectCall) => representativeUnit(facts, call.caller);
  const listed = new Set(
    calls.flatMap((call) =>
      unitOf(call).receiverConstruction === undefined ? [call.caller] : [],
    ),
  );
  return calls.filter((call) => {
    const unit = unitOf(call);
    return (
      unit.receiverConstruction === undefined ||
      !listed.has(writtenFunctionOf(unit))
    );
  });
}

/** "may call" when every call found may run another function instead, since none of them is sure to reach the subject. */
function callVerb(calls: readonly DirectCall[], callers: number): string {
  if (calls.every((call) => call.possible === true)) {
    return "may call";
  }
  return callers === 1 ? "calls" : "call";
}

/**
 * Warns that a call suss could not follow may hide a caller. A call that
 * uses another name is not one, and a call with no recorded name could
 * be. Units the answer already lists print their own gap lines, so they
 * are left out.
 */
function unfollowedCaveat(
  summaries: ReadonlyArray<BehavioralSummary>,
  label: string,
  names: ReadonlySet<string>,
  listed: ReadonlyArray<BehavioralSummary> = [],
): string[] {
  const already = new Set(listed);
  const stopped = summaries
    .filter((summary) => !already.has(summary))
    .map((summary) => ({
      ...summary,
      gaps: summary.gaps.filter(
        (gap) =>
          gap.type === "unfollowedCall" &&
          (gap.callee === undefined || names.has(calledMethod(gap.callee))),
      ),
    }))
    .filter((summary) => summary.gaps.length > 0);
  if (stopped.length === 0) {
    return [];
  }
  return [hiddenBehindLine(unfollowedCalls(stopped), `a caller of ${label}`)];
}
