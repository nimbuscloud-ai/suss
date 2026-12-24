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

/** Whether an ending says that the unit returns, and neither what nor when. That's all suss has for a function it couldn't follow. */
function saysNothing({ output, conditions }: Transition): boolean {
  return output.type === "return" && conditions.length === 0;
}

function endingsOf(units: readonly BehavioralSummary[]): unknown[] {
  return units
    .flatMap((unit) => unit.transitions)
    .filter((transition) => !saysNothing(transition))
    .map(endingOf);
}

/** Whether a unit only says that suss couldn't read all the resolvers, which is right when one of them is missing. */
function saysPartUnread({ identity }: BehavioralSummary): boolean {
  const semantics = identity.boundaryBinding?.semantics;
  return semantics?.name === "graphql-resolver" && semantics.fieldName === "";
}

/** How a program is compared when it is about units of these kinds, the first of which can refuse. */
export function comparedAsUnits(...kinds: readonly string[]): UnitComparison {
  return comparedAsUnitsWhere((summary) => kinds.includes(summary.kind));
}

type UnitComparison = Pick<
  ProgramSeed,
  "compare" | "missingDirectly" | "shownBy"
>;

/** The same, for a program where the kind doesn't tell its units apart from the functions a rewrite adds. */
export function comparedAsUnitsWhere(
  isUnit: (summary: BehavioralSummary) => boolean,
): UnitComparison {
  const compare: ProgramSeed["compare"] = (direct, rewritten) => {
    const before = direct.filter(isUnit);
    const after = rewritten.filter(isUnit);
    const added = missingFrom(after.map(unitOf), before.map(unitOf));
    const [lost] = missingFrom(before.map(unitOf), after.map(unitOf));
    const unread = new Set(after.filter(saysPartUnread).map(unitOf));
    if (added.some((unit) => lost === undefined || !unread.has(unit))) {
      return wrong("another unit");
    }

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
