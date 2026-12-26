import { Node } from "ts-morph";

/**
 * The loop body that runs before `node` does, though the loop starts on a
 * line above it: `node` is in the condition of a `do ... while`, or in the
 * third part of a `for`. Null anywhere else. The search ends at the
 * innermost statement around `node`, and at `root`.
 */
export function bodyRunBefore(node: Node, root?: Node): Node | null {
  let inner = node;
  let outer = node.getParent();
  while (outer !== undefined && inner !== root && !Node.isStatement(inner)) {
    const body = bodyBefore(inner, outer);
    if (body !== null) {
      return body;
    }

    inner = outer;
    outer = outer.getParent();
  }

  return null;
}

function bodyBefore(part: Node, loop: Node): Node | null {
  if (Node.isDoStatement(loop) && loop.getExpression() === part) {
    return loop.getStatement();
  }

  if (Node.isForStatement(loop) && loop.getIncrementor() === part) {
    return loop.getStatement();
  }

  return null;
}
