/**
 * A block's statements in the order they run, with neighbors a `cfg`
 * picks between put together as the arms of one step:
 *
 *     #[cfg(feature = "audit")]
 *     { return router.route("/audit", get(audit)); }
 *     #[cfg(not(feature = "audit"))]
 *     { return router; }
 *
 * The value evaluator and the path conditions both lower such a step as
 * an `if` whose condition isn't known. Two statements with another one
 * between them are read as if a build could run both or neither.
 */

import {
  attributesOf,
  buildsUnder,
  cfgPredicates,
  cfgTexts,
  EVERY_BUILD,
} from "./attributes.js";
import { tailIn, tailsOf } from "./facts/values.js";
import { COMMENTS } from "./parser.js";
import { runs } from "./paths/syntax.js";

import type { CfgPredicate } from "./attributes.js";
import type { RustNode } from "./parser.js";

/** One statement of a step. */
export interface StepArm {
  readonly statement: RustNode;
  /** The value it gives when the block can end with it, or null. */
  readonly tail: RustNode | null;
  /** Its `cfg`s as written, or an empty text when it has none. */
  readonly cfg: string;
}

/** Statements of which one build runs at most one, in the order they are written. */
export interface BlockStep {
  readonly arms: readonly StepArm[];
  /** Whether every normal build runs one of the arms. */
  readonly always: boolean;
  /** Whether only a test build runs it. */
  readonly onlyInTests: boolean;
}

/** An arm, and what its `cfg`s require: nothing when it has none. */
interface WrittenArm extends StepArm {
  readonly requires: readonly CfgPredicate[];
}

const stepsByBlock = new WeakMap<RustNode, readonly BlockStep[]>();

export function stepsOf(block: RustNode): readonly BlockStep[] {
  const known = stepsByBlock.get(block);
  if (known !== undefined) {
    return known;
  }
  const steps = groupedArms(block).map((arms): BlockStep => {
    const always = isUnconditional(arms) || !normalUnder(arms.map(isLeftOut));
    return {
      arms,
      always,
      onlyInTests:
        !always && arms.every(({ requires }) => !normalUnder(requires)),
    };
  });
  stepsByBlock.set(block, steps);
  return steps;
}

/** The value a block gives when it runs nothing else, whatever the build, or null. */
export function onlyValueOf(block: RustNode): RustNode | null {
  const [step, ...more] = stepsOf(block);
  const [arm, ...others] = step?.arms ?? [];
  return step?.always === true && more.length === 0 && others.length === 0
    ? (arm?.tail ?? null)
    : null;
}

function isUnconditional(arms: readonly WrittenArm[]): boolean {
  return arms.some(({ requires }) => requires.length === 0);
}

/** That a build leaves the arm out. */
function isLeftOut({ requires }: WrittenArm): CfgPredicate {
  return { kind: "not", of: { kind: "all", of: requires } };
}

/** Whether a normal build could have every predicate true. */
function normalUnder(predicates: readonly CfgPredicate[]): boolean {
  return buildsUnder(predicates, EVERY_BUILD).normal;
}

/** The block's statements, with each run of neighbors no normal build has two of put together. */
function groupedArms(block: RustNode): WrittenArm[][] {
  const groups: WrittenArm[][] = [];
  for (const arm of armsIn(block)) {
    const group = groups.at(-1);
    if (group?.every((other) => areAlternatives(other, arm))) {
      group.push(arm);
    } else {
      groups.push([arm]);
    }
  }
  return groups;
}

/** Whether each of two statements is in some normal build, and no normal build has both. */
function areAlternatives(one: WrittenArm, other: WrittenArm): boolean {
  return (
    one.requires.length > 0 &&
    other.requires.length > 0 &&
    normalUnder(one.requires) &&
    normalUnder(other.requires) &&
    !normalUnder([...one.requires, ...other.requires])
  );
}

function armsIn(block: RustNode): WrittenArm[] {
  const tails = new Set(tailsOf(block).map(({ id }) => id));
  const arms: WrittenArm[] = [];
  let items: RustNode[] = [];
  for (const child of block.namedChildren) {
    if (child.type === "attribute_item") {
      items.push(child);
      continue;
    }

    if (COMMENTS.has(child.type)) {
      continue;
    }

    if (runs(child)) {
      const attributes = attributesOf(items);
      const tail = tailIn(child);
      arms.push({
        statement: child,
        tail: tail !== null && tails.has(tail.id) ? tail : null,
        cfg: cfgTexts(attributes)
          .map((text) => `cfg(${text})`)
          .join(" && "),
        requires: cfgPredicates(attributes),
      });
    }
    items = [];
  }
  return arms;
}
