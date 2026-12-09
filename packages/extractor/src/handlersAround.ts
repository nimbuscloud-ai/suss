/**
 * Finds the error handlers written around a node, such as the `except`
 * clauses of each `try` a call is inside. An adapter says what its syntax
 * looks like, and the climb from one node to the next is the same for
 * every reader.
 */

/** How one language writes a handler, as far as the climb needs to know. */
export interface HandlerSyntax<Node, Clause> {
  parentOf: (node: Node) => Node | null | undefined;
  /** Whether the climb stops here: code inside this node runs on its own, wherever the node is written. */
  stopsAt: (node: Node) => boolean;
  /** The clauses of `parent` that catch what `child`, one of its parts, raises. */
  clausesOver: (parent: Node, child: Node) => readonly Clause[];
}

/** One construct with handlers, and the clauses of it that cover the node. */
export interface HandlersAround<Node, Clause> {
  at: Node;
  clauses: readonly Clause[];
}

/** The constructs whose handlers cover a node, innermost first. */
export function handlersAround<Node, Clause>(
  node: Node,
  syntax: HandlerSyntax<Node, Clause>,
): HandlersAround<Node, Clause>[] {
  const found: HandlersAround<Node, Clause>[] = [];
  let child = node;
  let parent = syntax.parentOf(node) ?? null;
  while (parent !== null && !syntax.stopsAt(parent)) {
    const clauses = syntax.clausesOver(parent, child);
    if (clauses.length > 0) {
      found.push({ at: parent, clauses });
    }
    child = parent;
    parent = syntax.parentOf(parent) ?? null;
  }
  return found;
}
