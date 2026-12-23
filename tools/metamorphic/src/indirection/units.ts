/**
 * What suss says about the units a framework calls that aren't routes,
 * such as a resolver, a consumer or a component, and how that differs
 * from what it says about the direct program.
 */

import { stable } from "../extract.js";
import { differenceInCalls } from "./calls.js";
import { guarded } from "./conditions.js";
import { changeBetween, missing, wrong } from "./difference.js";
import { missingFrom } from "./lists.js";
import { EVERYTHING } from "./seed.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";
import type { ProgramSeed } from "./seed.js";

/** The ending a unit has when it isn't given what it needs, which is the one that shows it read it. */
const REFUSAL = "the refusal";

/** What a unit is, without the variables and files a rewrite changes. */
function unitOf(summary: BehavioralSummary): string {
  const semantics = summary.identity.boundaryBinding?.semantics;
  return `${summary.kind} ${semantics === undefined ? "" : stable(semantics)}`;
}

/** Each way a unit ends, with its status when it sends one and the conditions it ends that way under. */
function endingOf({ output, conditions }: Transition): unknown {
  return {
    ends: output.type,
    status: output.type === "response" ? output.statusCode : null,
    ...guarded(conditions),
  };
}

function endingsOf(units: readonly BehavioralSummary[]): unknown[] {
  return units.flatMap((unit) => unit.transitions).map(endingOf);
}

/** How a program is compared when it is about units of these kinds, the first of which can refuse. */
export function comparedAsUnits(
  ...kinds: readonly string[]
): Pick<ProgramSeed, "compare" | "missingDirectly" | "shownBy"> {
  const isUnit = (summary: BehavioralSummary) => kinds.includes(summary.kind);
  const compare: ProgramSeed["compare"] = (direct, rewritten) => {
    const before = direct.filter(isUnit);
    const after = rewritten.filter(isUnit);
    if (missingFrom(after.map(unitOf), before.map(unitOf)).length > 0) {
      return wrong("another unit");
    }

    const [lost] = missingFrom(before.map(unitOf), after.map(unitOf));
    if (lost !== undefined) {
      return missing(`no ${lost.split(" ")[0]}`);
    }

    const endings = changeBetween(endingsOf(before), endingsOf(after));
    if (endings === "says another") {
      return wrong("another ending");
    }

    return endings === "says less"
      ? missing("part of an ending")
      : differenceInCalls(direct, rewritten, isUnit);
  };
  return {
    compare,
    shownBy: {
      request: REFUSAL,
      context: REFUSAL,
      event: REFUSAL,
      props: REFUSAL,
    },
    missingDirectly: (direct) => {
      const units = direct.filter(isUnit);
      if (units.length === 0) {
        return [EVERYTHING];
      }

      const canRefuse = units.some((unit) => unit.transitions.length > 1);
      return canRefuse ? [] : [REFUSAL];
    },
  };
}
