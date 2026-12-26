/**
 * The syntax behind the steps of a body, for the languages that tree-sitter
 * parses.
 *
 * A step only says where it's written. The node it's from is found by that
 * place, since a summary prints a test the way the source has it, and the
 * readers of conditions take a node.
 */

import type { If } from "@suss/resolution/body";
import type { MirroredNode } from "./mirroredTree.js";
import type { WrittenTest } from "./pathQuestions.js";
import type { Span } from "./statementPlaces.js";
import type { ConditionHandle } from "./structuredStatement.js";

type Condition = ConditionHandle<MirroredNode>;

/** The test a branch is written with. */
export interface Decides {
  readonly test: MirroredNode | null | undefined;
  /** Whether the steps of the branch run when it's true. */
  readonly isTrue: boolean;
}

/** For each type of node that branches, what decides it. */
export type DecidedBy = Readonly<
  Record<string, (node: MirroredNode) => Decides>
>;

export class NodesByPlace {
  constructor(private readonly root: MirroredNode) {}

  /** The node of one of these types that has exactly this place. */
  at(place: Span, types: ReadonlySet<string>): MirroredNode | null {
    return this.find(
      place,
      (node) => node.endIndex === place.end && types.has(node.type),
    );
  }

  /** The smallest node of one of these types that starts there. */
  startingAt(start: number, types: ReadonlySet<string>): MirroredNode | null {
    return this.find({ start, end: start }, (node) => types.has(node.type));
  }

  /** The smallest node of any type that has exactly this place. */
  smallestAt(place: Span): MirroredNode | null {
    return this.find(place, ({ endIndex }) => endIndex === place.end);
  }

  /** What a summary prints for a test that has no syntax of its own, with the node when one has exactly this place. */
  conditionAt(place: Span): Condition {
    const node = this.smallestAt(place);
    return node === null
      ? {
          sourceText: this.root.tree.source.slice(place.start, place.end),
          expression: null,
        }
      : handleOf(node);
  }

  /** The test of a branch as the source writes it, or else the text where the body has its test. */
  testOf(step: If, decidedBy: DecidedBy): WrittenTest<MirroredNode> {
    if (isEndOfLoop(step)) {
      return { condition: this.conditionAt(step), holdsInSteps: true };
    }
    const node = this.find(
      step,
      ({ endIndex, type }) =>
        endIndex === step.end && Object.hasOwn(decidedBy, type),
    );
    const decides = node === null ? undefined : decidedBy[node.type]?.(node);
    return decides?.test === undefined || decides.test === null
      ? { condition: this.conditionAt(step.test), holdsInSteps: true }
      : { condition: handleOf(decides.test), holdsInSteps: decides.isTrue };
  }

  private find(
    { start, end }: Span,
    fits: (node: MirroredNode) => boolean,
  ): MirroredNode | null {
    let at: MirroredNode | null = this.root.descendantForIndex(start, end);
    while (at !== null && at.startIndex === start) {
      if (fits(at)) {
        return at;
      }
      at = at.parent;
    }
    return null;
  }
}

export const handleOf = (node: MirroredNode): Condition => ({
  sourceText: node.text,
  expression: node,
});

export const NO_TEXT: Condition = { sourceText: "", expression: null };

/** One number for two offsets, exact for any file under 64 MB. */
export const placeKey = ({ start, end }: Span): number => start * 2 ** 26 + end;

export const isWithin = (inner: Span, outer: Span): boolean =>
  inner.start >= outer.start && inner.end <= outer.end;

/** A loop's test that needs steps, such as `while await next():`, is a branch that leaves the loop. */
function isEndOfLoop({ isWritten, steps, otherwise }: If): boolean {
  const [only] = otherwise;
  return (
    !isWritten &&
    steps.length === 0 &&
    otherwise.length === 1 &&
    only?.kind === "leave" &&
    !only.isWritten
  );
}
