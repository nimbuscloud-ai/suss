/**
 * The values an expression may come to when the code picks one as it
 * runs: an entry of a table the project writes, `guards[mode]`, or one
 * side of `isDev ? allow : requireAuth` or `custom ?? requireAuth`.
 */

import { type BinaryExpression, Node, SyntaxKind } from "ts-morph";

import { peelValue } from "../walk/unwrap.js";
import { changesInItsFile } from "./listChanges.js";
import { listedValuesOf } from "./mountLoop.js";
import { membersOf } from "./objectMembers.js";
import { couldNameAValue, objectLiteralOf } from "./resolveValue.js";

import type { ObjectLiteralExpression } from "ts-morph";
import type { ResolutionStore, SourceFound } from "../facts/store.js";

export interface PickedValues {
  values: readonly Node[];
  /** Whether the code can only pick one of these. A table may have more, from a spread or a write suss couldn't read. */
  complete: boolean;
}

/** What the code picks from, or null for an expression that picks nothing suss can see. */
export function pickedValuesOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): PickedValues | null {
  const here = peelValue(value);
  const sides = sidesOf(here);
  if (sides !== null) {
    return { values: sides, complete: true };
  }
  // A call gives what its function returns, which other questions follow.
  if (
    resolution === undefined ||
    Node.isCallExpression(here) ||
    !couldNameAValue(here)
  ) {
    return null;
  }

  const sources =
    resolution.sourcesOf([here], "wantedInputRead").get(here) ?? [];
  const [source] = sources;
  if (source === undefined) {
    return null;
  }
  return sources.length === 1
    ? pickedAt(source, here, resolution)
    : setInSeveralPlaces(sources);
}

function pickedAt(
  { leaf, node, computedAt }: SourceFound,
  from: Node,
  resolution: ResolutionStore,
): PickedValues | null {
  if (node === null || leaf.path.length > 0) {
    return null;
  }

  if (leaf.computedAt !== null) {
    return computedAt !== null && Node.isElementAccessExpression(computedAt)
      ? entriesOfTable(computedAt.getExpression(), resolution)
      : null;
  }
  const sides = node === from ? null : sidesOf(peelValue(node));
  return sides === null ? null : { values: sides, complete: true };
}

/** `let guard = requireAuth; if (isDev) { guard = allow; }`. */
function setInSeveralPlaces(
  sources: readonly SourceFound[],
): PickedValues | null {
  const values = sources.flatMap(({ leaf, node }) =>
    node === null ||
    leaf.path.length > 0 ||
    leaf.computedAt !== null ||
    leaf.end.is === "parameter"
      ? []
      : [node],
  );
  return values.length === 0
    ? null
    : { values, complete: values.length === sources.length };
}

/** Every entry of a table, with what the project sets on it later, or null for one without any suss can see. */
function entriesOfTable(
  table: Node,
  resolution: ResolutionStore,
): PickedValues | null {
  const object = objectLiteralOf(table, resolution);
  const picked =
    object === null
      ? elementsOf(table, resolution)
      : entriesOf(object, resolution);
  return picked === null || picked.values.length === 0 ? null : picked;
}

function elementsOf(
  list: Node,
  resolution: ResolutionStore,
): PickedValues | null {
  const listed = listedValuesOf(list, resolution);
  return listed === null
    ? null
    : {
        values: listed.values,
        complete: !changesInItsFile(listed.changedAt),
      };
}

function entriesOf(
  object: ObjectLiteralExpression,
  resolution: ResolutionStore,
): PickedValues | null {
  const table = membersOf([object], resolution).get(object);
  if (table === undefined) {
    return null;
  }
  const members = [...table.members.values()];
  const values = members.flatMap(({ value, at }) =>
    Node.isMethodDeclaration(at) ? [at] : (value ?? []),
  );
  return {
    values,
    complete:
      values.length === members.length &&
      table.unread.length === 0 &&
      !members.some(({ isSetAgain }) => isSetAgain),
  };
}

/** Which sides of an operator its value may be. What `&&` tests only counts when it's false, and a call can't register that. */
const SIDES: Partial<
  Record<SyntaxKind, (node: BinaryExpression) => readonly Node[]>
> = {
  [SyntaxKind.BarBarToken]: (node) => [node.getLeft(), node.getRight()],
  [SyntaxKind.QuestionQuestionToken]: (node) => [
    node.getLeft(),
    node.getRight(),
  ],
  [SyntaxKind.AmpersandAmpersandToken]: (node) => [node.getRight()],
};

/** Each value a condition written here picks between, or null for any other expression. */
function sidesOf(node: Node): readonly Node[] | null {
  const sides = directSidesOf(node);
  return sides?.flatMap((side) => sidesOf(peelValue(side)) ?? [side]) ?? null;
}

function directSidesOf(node: Node): readonly Node[] | undefined {
  if (Node.isConditionalExpression(node)) {
    return [node.getWhenTrue(), node.getWhenFalse()];
  }
  return Node.isBinaryExpression(node)
    ? SIDES[node.getOperatorToken().getKind()]?.(node)
    : undefined;
}
