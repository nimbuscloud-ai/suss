/**
 * The values that a name may have where it's read, for a language that
 * tree-sitter parses. The function's body says which writes get to the
 * read, and the nodes come from the tree.
 */

import { NodesByPlace } from "./paths/nodesByPlace.js";

import type { TestedValueAt, TestedValues } from "@suss/resolution";
import type { MirroredNode } from "./paths/mirroredTree.js";
import type { Span } from "./paths/statementPlaces.js";

/** Every value that a name may have where it's read, and the nodes they're written at. */
export interface ValuesOfName<N> {
  readonly values: readonly TestedValueAt[];
  nodeAt(place: Span): N | null;
}

type ValuesAt = Pick<TestedValues, "at">;

/** Null for a name whose values suss can't tell. */
export function valuesInTrees(
  valuesIn: (root: MirroredNode) => ValuesAt,
): (name: MirroredNode) => ValuesOfName<MirroredNode> | null {
  const byTree = new WeakMap<MirroredNode["tree"], ValuesAt>();
  return ({ tree, startIndex, endIndex }) => {
    const known = byTree.get(tree) ?? valuesIn(tree.rootNode);
    byTree.set(tree, known);
    const values = known.at({ start: startIndex, end: endIndex });
    const nodes = new NodesByPlace(tree.rootNode);
    return values === null
      ? null
      : { values, nodeAt: (place) => nodes.smallestAt(place) };
  };
}

/** The values alone, with null for one that isn't written out and for a name whose values suss can't tell. */
export function writtenValues<N>(
  known: ValuesOfName<N> | null,
): readonly (N | null)[] {
  return known === null
    ? [null]
    : known.values.map(({ value }) =>
        value === null ? null : known.nodeAt(value),
      );
}
