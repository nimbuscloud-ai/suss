/** Says which JavaScript statements may fail, and so start the `catch` around them. */

import { type Node, ts } from "ts-morph";

import { type Failing, failingIn, RUNS_ELSEWHERE } from "@suss/values";

/**
 * Calls, and whatever waits for a promise. A `#` or a `?.` read counts
 * like any other, since the object in front of it may be missing too.
 */
const FAILS: ReadonlyMap<ts.SyntaxKind, Failing> = new Map([
  [ts.SyntaxKind.CallExpression, "call"],
  [ts.SyntaxKind.NewExpression, "call"],
  [ts.SyntaxKind.TaggedTemplateExpression, "call"],
  [ts.SyntaxKind.AwaitExpression, "call"],
  [ts.SyntaxKind.YieldExpression, "call"],
  [ts.SyntaxKind.PropertyAccessExpression, "read"],
  [ts.SyntaxKind.ElementAccessExpression, "read"],
]);

/** What `statement` evaluates itself that may fail, read off the compiler's nodes so none of them is wrapped. */
export function failsAt(statement: Node): Failing | null {
  return failingIn<ts.Node>(statement.compilerNode, {
    childrenOf: (node) => {
      const inside: ts.Node[] = [];
      ts.forEachChild(node, (child) => {
        inside.push(child);
      });
      return inside;
    },
    failing: (node) => (runsElsewhere(node) ? RUNS_ELSEWHERE : whatFails(node)),
  });
}

function whatFails(node: ts.Node): Failing | null {
  return FAILS.get(node.kind) ?? null;
}

function runsElsewhere(node: ts.Node): boolean {
  return (
    ts.isStatement(node) || ts.isFunctionLike(node) || ts.isClassLike(node)
  );
}
