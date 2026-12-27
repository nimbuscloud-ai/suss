/**
 * Remembers what the type checker said about a node.
 *
 * The checker works out the symbol of `store.orders.find` from `store`
 * again on every question, and one call site is asked about from discovery,
 * the facts, the paths and the effects. ts-morph doesn't keep the result.
 *
 * What is kept belongs to one checker. ts-morph makes a new one when a file
 * is added to the project or read again, so nothing from an older program is
 * ever returned, and nobody has to empty this.
 */

import type { Node, Symbol as TsSymbol, ts } from "ts-morph";

export function rememberedByChecker<N extends Node, V>(
  ask: (node: N) => V,
): (node: N) => V {
  const byChecker = new WeakMap<ts.TypeChecker, WeakMap<N, { value: V }>>();
  return (node) => {
    const checker = node.getProject().getTypeChecker().compilerObject;
    let known = byChecker.get(checker);
    if (known === undefined) {
      known = new WeakMap();
      byChecker.set(checker, known);
    }

    const before = known.get(node);
    if (before !== undefined) {
      return before.value;
    }

    const value = ask(node);
    known.set(node, { value });
    return value;
  };
}

const symbolFromChecker = rememberedByChecker((node) => node.getSymbol());

/** The symbol of a node, the same as `node.getSymbol()` returns. */
export function symbolOf(node: Node): TsSymbol | undefined {
  // A declaration has its symbol on it, which takes no checker.
  const bound = (node.compilerNode as { symbol?: ts.Symbol }).symbol;
  return bound === undefined ? symbolFromChecker(node) : node.getSymbol();
}
