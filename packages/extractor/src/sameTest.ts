/**
 * Whether two conditions come from the same test.
 *
 * Their text isn't enough. After `if (conn) return; conn = open();` the
 * next `if (conn)` is another test, and a call under it runs although the
 * path went past the first one with no `conn`. So an adapter also says
 * where it read each condition, and its language's bodies say whether two
 * places read the same values. Only the text counts for a condition
 * without a place, such as one that a pack writes.
 */

import { stableJson } from "@suss/behavioral-ir";

import type { Predicate } from "@suss/behavioral-ir";
import type { PlacesOfTest } from "@suss/resolution";
import type { RawCondition } from "./index.js";
import type { MirroredNode } from "./paths/mirroredTree.js";
import type { ConditionInfo, LineRange } from "./paths/structuredStatement.js";

/** Where a condition was read. */
export interface TestedAt {
  readonly places: PlacesOfTest;
  /** Whether it's what one arm of a `switch`, a `match` or a `case` tests. */
  readonly isArm: boolean;
  /** The tests of the file, and always the same object for one file. */
  readonly file: {
    readSame(one: PlacesOfTest, other: PlacesOfTest): boolean;
    /** Where only one of these two arms can run, or null when nothing says so. */
    linesOfOneArm(one: PlacesOfTest, other: PlacesOfTest): LineRange | null;
  };
}

/** Where a condition with this syntax is tested, for a language whose functions have bodies. */
export type ReadsPlace<Cond> = (expression: Cond) => TestedAt;

/** The same for a language that tree-sitter parses. `testedNodes` gives what a `case` arm reads, and null for a test that is all of its node. */
export function placesInTrees(
  testsIn: (
    root: MirroredNode,
    lineOf: (offset: number) => number,
  ) => TestedAt["file"],
  testedNodes: (node: MirroredNode) => readonly MirroredNode[] | null,
): ReadsPlace<MirroredNode> {
  const byTree = new WeakMap<MirroredNode["tree"], TestedAt["file"]>();
  return (node) => {
    const { tree } = node;
    const file =
      byTree.get(tree) ??
      testsIn(tree.rootNode, (offset) => tree.pointAt(offset).row + 1);
    byTree.set(tree, file);
    const ofArm = testedNodes(node);
    const places = (ofArm ?? [node]).map(({ startIndex, endIndex }) => ({
      start: startIndex,
      end: endIndex,
    }));
    return { places, isArm: ofArm !== null, file };
  };
}

/** Kept beside the condition, since it means nothing outside of this run and must not get into a summary or a cache. */
const placeOf = new WeakMap<RawCondition, TestedAt>();

/** For a `catch`, the lines of its try, kept beside the condition for the same reason. */
const triedLinesOf = new WeakMap<RawCondition, LineRange>();

/** Whether the condition says that an error nobody saw thrown, somewhere in the try on these lines, got to one of its handlers. */
export function entersHandlerOf(
  condition: RawCondition,
  { start, end }: LineRange,
): boolean {
  const tried = triedLinesOf.get(condition);
  return tried !== undefined && tried.start === start && tried.end === end;
}

/** A path's condition as a branch states it. */
export function rawConditionOf<Cond>(
  { sourceText, polarity, source, expression, handlerOf }: ConditionInfo<Cond>,
  structured: Predicate | null,
  readsPlace: ReadsPlace<Cond> | null,
): RawCondition {
  const condition = { sourceText, structured, polarity, source };
  if (handlerOf !== undefined) {
    triedLinesOf.set(condition, handlerOf);
  }

  return expression === null || readsPlace === null
    ? condition
    : testedAt(condition, readsPlace(expression));
}

export function testedAt(
  condition: RawCondition,
  place: TestedAt,
): RawCondition {
  placeOf.set(condition, place);
  return condition;
}

/** Gives a changed copy of a condition the place of the one it was made from. */
export function withPlaceOf(
  original: RawCondition,
  copy: RawCondition,
): RawCondition {
  const tried = triedLinesOf.get(original);
  if (tried !== undefined) {
    triedLinesOf.set(copy, tried);
  }

  const place = placeOf.get(original);
  return place === undefined ? copy : testedAt(copy, place);
}

/** What a condition tests, with the try a `catch` handles, since every catch prints the same. */
export function testKey({ sourceText, handlerOf }: RawCondition): string {
  return handlerOf === undefined
    ? sourceText
    : `${sourceText}@${handlerOf.file}:${handlerOf.start}-${handlerOf.end}`;
}

/** Whether both conditions say that one test came out the same way. */
export const agree = (one: RawCondition, other: RawCondition): boolean =>
  one.polarity === other.polarity && areOfOneTest(one, other);

/** Whether the two say that one test came out both ways. */
export const contradict = (one: RawCondition, other: RawCondition): boolean =>
  one.polarity !== other.polarity && areOfOneTest(one, other);

/**
 * Whether a branch that states `one` states `guard` with it. After
 * `if (res.ok && isFresh(item))`, the branch where that's true ran on an
 * ok response, as if the two tests were each in an `if`.
 */
export function states(one: RawCondition, guard: RawCondition): boolean {
  if (agree(one, guard)) {
    return true;
  }
  const asked = partsStatedBy(guard);
  const stated = new Set(partsStatedBy(one));
  return asked.length > 0 && asked.every((part) => stated.has(part));
}

/** The tests a condition says came out one way, each as a string that includes which way. */
function partsStatedBy({ structured, polarity }: RawCondition): string[] {
  return structured === null
    ? []
    : partsOf(structured, polarity === "positive");
}

function partsOf(test: Predicate, isTrue: boolean): string[] {
  if (test.type === "negation") {
    return partsOf(test.operand, !isTrue);
  }
  if (test.type === "compound" && (test.op === "and") === isTrue) {
    return test.operands.flatMap((one) => partsOf(one, isTrue));
  }
  return [`${isTrue} ${stableJson(test)}`];
}

/**
 * Whether the two are of different arms of one `switch`, and only one of
 * them can have run on a path that ends on these lines. After a loop or a
 * callback both can have, each one in another round or call.
 */
export function areOtherArms(
  one: RawCondition,
  other: RawCondition,
  end: LineRange,
): boolean {
  const [first, second] = [placeOf.get(one), placeOf.get(other)];
  if (
    one.polarity !== "positive" ||
    other.polarity !== "positive" ||
    first?.isArm !== true ||
    second?.isArm !== true ||
    first.file !== second.file
  ) {
    return false;
  }
  const lines = first.file.linesOfOneArm(first.places, second.places);
  return lines !== null && lines.start <= end.start && end.end <= lines.end;
}

function areOfOneTest(one: RawCondition, other: RawCondition): boolean {
  if (one.sourceText !== other.sourceText || testKey(one) !== testKey(other)) {
    return false;
  }
  return readSame(placeOf.get(one), placeOf.get(other));
}

/** Two files never share a value under one name here, even when a helper was handed it. */
export function readSame(
  one: TestedAt | undefined,
  other: TestedAt | undefined,
): boolean {
  if (one === undefined || other === undefined) {
    return true;
  }
  return one.file === other.file && one.file.readSame(one.places, other.places);
}
