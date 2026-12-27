/**
 * What a storage access reaches when its unit gets the target from
 * outside.
 *
 * A storage layer can take the bucket as an argument, so its access
 * records `{location.bucket}`, the value to look up. The callers are in
 * the same run, and each call records which summary it reaches and what
 * it passed, so grounding is a join and needs no further walk.
 *
 * `{SOME_TABLE}` is a variable the deployment sets, and its value comes
 * from the runtime that runs the code. The pairing pass parses the
 * container with the shared boundary-name parser and passes the
 * reference in, so nothing here parses the string again.
 */

import {
  deploymentOf,
  namePatternFromSub,
  parameterNamed,
  patternFilledIn,
  referenceName,
  referencesInPattern,
  summaryIdentifier,
  variableAsked,
} from "@suss/behavioral-ir";

import { argumentForParameter } from "../calls/passedArguments.js";

import type {
  BehavioralSummary,
  Effect,
  Reference,
  SummaryDeployment,
} from "@suss/behavioral-ir";
import type { RecordedArgument as Argument } from "../calls/passedArguments.js";

/** A template or module resource a deployment variable points at. */
export interface GroundedResource {
  logicalId: string;
  source: BehavioralSummary;
}

/** A name a reference reaches, and the summary that supplied it. */
export interface GroundedName {
  name: string;
  /**
   * The runtime whose configuration sets the variable, or the caller
   * that passed the value.
   */
  source: BehavioralSummary;
  /** Which of the two the source is. */
  role: "runtime" | "caller";
  /**
   * Present when a deployment sets the variable to a template or module
   * resource rather than a plain string, so pairing reaches that
   * resource by identity instead of comparing its logical id as text.
   */
  resource?: GroundedResource;
}

export interface Grounding {
  /**
   * The names an access reaches, for an access whose container says
   * only where to look. Empty when nobody calls the unit, when every
   * caller passes something nobody can settle, or when the reference
   * itself is null because a part of it was missing.
   */
  namesFor(summary: BehavioralSummary, reference: Reference | null): string[];
  /** The same names, each with the summary that supplied it. */
  groundedNamesFor(
    summary: BehavioralSummary,
    reference: Reference | null,
  ): GroundedName[];
  /**
   * What a name built around variables is in each runtime that sets one
   * of them, such as `orders-dev` for `orders-{STAGE}`. A hole that a
   * runtime does not settle stays in the name.
   */
  filledIn(summary: BehavioralSummary, pattern: string): GroundedName[];
  /**
   * What would ground a reference: the variable whose deployed value
   * settles it, or null when a caller's argument would.
   */
  variableFor(
    summary: BehavioralSummary,
    reference: Reference | null,
  ): string | null;
  /** What the calls into the unit pass for the parameter a reference starts at. */
  passedFor(
    summary: BehavioralSummary,
    reference: Reference | null,
  ): PassedNames;
}

export interface PassedNames {
  /** Each name some call passes, once. */
  names: string[];
  /** Whether the unit is called in this run and every call passes a name. */
  complete: boolean;
}

/** One call a summary received, and who made it. */
interface ReceivedCall {
  caller: BehavioralSummary;
  args: Argument[];
}

/**
 * Ground every reference in this set of summaries, against its callers
 * and against the configuration of the runtime that runs it.
 */
export function groundReferences(summaries: BehavioralSummary[]): Grounding {
  const deployment = deploymentOf(summaries);
  const callsInto = new Map<string, ReceivedCall[]>();
  for (const summary of summaries) {
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        const call = invocationInto(effect);
        if (call === null) {
          continue;
        }
        const found = callsInto.get(call.summary) ?? [];
        found.push({ caller: summary, args: call.args });
        callsInto.set(call.summary, found);
      }
    }
  }

  const groundedNamesFor = (
    summary: BehavioralSummary,
    reference: Reference | null,
  ): GroundedName[] => {
    if (reference === null) {
      return [];
    }
    const unit = deployment(summary);
    const found: GroundedName[] = [];
    const seen = new Set<string>();
    const candidates: GroundedName[] = [
      ...unit.targetsOf(reference).map((target) => ({
        name: target.logicalId,
        source: target.source,
        role: "runtime" as const,
        resource: target,
      })),
      ...unit.valuesOf(reference).map((value) => ({
        name: value.value,
        source: value.source,
        role: "runtime" as const,
      })),
      ...passedByEachCall(summary, reference, callsInto).flatMap(
        (passed) => passed ?? [],
      ),
    ];
    for (const grounded of candidates) {
      const kind = grounded.resource === undefined ? "value" : "ref";
      const key = `${kind}\u0000${grounded.name}\u0000${summaryIdentifier(grounded.source)}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      found.push(grounded);
    }
    return found;
  };

  return {
    groundedNamesFor,
    filledIn: (summary, pattern) => filledInBy(deployment(summary), pattern),
    namesFor(summary, reference) {
      return [
        ...new Set(
          groundedNamesFor(summary, reference).map((grounded) => grounded.name),
        ),
      ];
    },
    variableFor(summary, reference) {
      if (reference === null) {
        return null;
      }
      return variableAsked(summary, reference);
    },
    passedFor(summary, reference) {
      const passed =
        reference === null
          ? []
          : passedByEachCall(summary, reference, callsInto);
      return {
        names: [...new Set(passed.flatMap((one) => one?.name ?? []))],
        complete: passed.length > 0 && !passed.includes(null),
      };
    },
  };
}

/** The name each call into the unit passes for a reference, or null for a call that passes something else. */
function passedByEachCall(
  summary: BehavioralSummary,
  reference: Reference,
  callsInto: ReadonlyMap<string, ReceivedCall[]>,
): Array<GroundedName | null> {
  const id = summary.identity.id;
  if (id === undefined) {
    return [];
  }
  const parameter = parameterNamed(summary, reference.root);
  if (parameter === null) {
    return [];
  }
  const parameters = summary.inputs.flatMap((input) =>
    input.type === "parameter" ? [input] : [],
  );
  return (callsInto.get(id) ?? []).map((call) => {
    const passed = valueAt(
      argumentForParameter(
        call.args,
        { name: reference.root, position: parameter.position },
        parameters,
      ) ?? null,
      reference.fields,
    );
    const name = passed === null ? null : nameOf(passed);
    return name === null
      ? null
      : { name, source: call.caller, role: "caller" as const };
  });
}

/**
 * One name per runtime, so two holes of a name never take their values
 * from two deployments. Only plain string values fill a pattern: a
 * resource reference names a template resource, not text to splice into
 * another name.
 */
function filledInBy(unit: SummaryDeployment, pattern: string): GroundedName[] {
  const setBy = new Map<BehavioralSummary, Map<string | null, string>>();
  for (const reference of referencesInPattern(pattern)) {
    for (const { value, source } of unit.valuesOf(reference)) {
      const values = setBy.get(source) ?? new Map();
      values.set(referenceName(reference), value);
      setBy.set(source, values);
    }
  }
  return [...setBy].map(([source, values]) => ({
    name: patternFilledIn(
      pattern,
      (reference) => values.get(referenceName(reference)) ?? null,
    ),
    source,
    role: "runtime" as const,
  }));
}

/** The call this effect makes, when it records which summary it reaches. */
function invocationInto(
  effect: Effect,
): { summary: string; args: Argument[] } | null {
  if (effect.type !== "invocation" || effect.summary === undefined) {
    return null;
  }
  return { summary: effect.summary, args: effect.args as Argument[] };
}

/** The part of an argument a reference's fields point at. */
function valueAt(argument: Argument, fields: string[]): Argument {
  let found = argument;
  for (const field of fields) {
    if (found === null || found.kind !== "object") {
      return null;
    }
    found = found.fields[field] ?? null;
  }
  return found;
}

/**
 * The name an argument states. A template states a pattern, the same
 * way a name built from a stage prefix does anywhere else. An argument
 * that refers to another value gives no name here, because grounding it
 * would need that value's own call site.
 */
function nameOf(argument: Argument): string | null {
  if (argument === null) {
    return null;
  }
  if (argument.kind === "string") {
    return argument.value;
  }
  if (argument.kind === "template") {
    return namePatternFromSub(argument.sourceText.replace(/^`|`$/g, ""));
  }
  return null;
}
