/**
 * Calls of something read off a `require` of a project file.
 *
 * In a TypeScript file `require("./fast")` has the type `any`, so the type
 * checker declares nothing for `m.load`, and the walk would pass over
 * `m.load()` the way it passes over a call into a library.
 */

import { Node } from "ts-morph";

import { symbolOf } from "../checkerMemo.js";
import { referencedSymbol, requiredProjectFile } from "../facts/extract.js";
import { takenApartBy } from "../walk/bindingPattern.js";
import { peelValue } from "../walk/unwrap.js";
import { valuesGiven, valuesInNoOrder } from "./severalWrites.js";
import { declarationsBehind } from "./unfollowedCall.js";

import type { ResolutionStore } from "../facts/store.js";

/** Whether a callee the type checker declares nothing for is a member of a project file's module. */
export function readsRequiredProjectFile(
  callee: Node,
  resolution: ResolutionStore | undefined,
): boolean {
  const receiver = receiverOf(callee);
  if (receiver === null || !comesFromRequire(receiver, new Set())) {
    return false;
  }
  // `NAME.toUpperCase()` runs the language's own method on what the
  // module exports.
  const written = resolution?.resolveWrittenValue(receiver) ?? null;
  return written === null || !isBuiltInValue(written);
}

/**
 * The callees the rules followed through a `require` and past a name with
 * several writes in no order. In a TypeScript file the type checker can't
 * show the walk that name, and the rules leave out a write they can't
 * follow, so the function they came to may not be the one that runs.
 */
export function followedPastSeveralWrites(
  callees: readonly Node[],
  resolution: ResolutionStore,
): ReadonlySet<Node> {
  const passed = resolution.passedThroughRequire(callees);
  return new Set(
    callees.filter((callee) => passed.get(callee)?.some(mayBeSeveral) ?? false),
  );
}

function mayBeSeveral(passed: Node): boolean {
  // The `load` of `{ load }` has the same key as the property, which is
  // the node the store gives for it.
  const name = Node.isShorthandPropertyAssignment(passed)
    ? passed.getNameNode()
    : passed;
  const declarations = Node.isIdentifier(name)
    ? declarationsBehind(referencedSymbol(name))
    : [name];
  return valuesInNoOrder(declarations).length > 0;
}

function receiverOf(callee: Node): Node | null {
  const written = Node.isExpression(callee) ? peelValue(callee) : callee;
  return Node.isPropertyAccessExpression(written) ||
    Node.isElementAccessExpression(written)
    ? peelValue(written.getExpression())
    : null;
}

function comesFromRequire(value: Node, seen: Set<Node>): boolean {
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);
  if (requiredProjectFile(value) !== null) {
    return true;
  }
  const receiver = receiverOf(value);
  if (receiver !== null) {
    return comesFromRequire(receiver, seen);
  }

  if (!Node.isIdentifier(value)) {
    return false;
  }
  const declared = symbolOf(value)?.getDeclarations() ?? [];
  if (declared.some((one) => requiredProjectFile(one) !== null)) {
    return true;
  }
  return valuesGiven(declarationsBehind(symbolOf(value))).some((given) => {
    const from = given === null ? null : takenFrom(given);
    return from !== null && comesFromRequire(from, seen);
  });
}

/** The value itself, or for a name in `const { load } = m` the `m` it is taken from. */
function takenFrom(value: Node): Node | null {
  if (!Node.isBindingElement(value)) {
    return Node.isExpression(value) ? peelValue(value) : null;
  }
  const from = takenApartBy(value).getInitializer();
  return from === undefined ? null : peelValue(from);
}

function isBuiltInValue(value: Node): boolean {
  return (
    Node.isLiteralExpression(value) ||
    Node.isTemplateExpression(value) ||
    Node.isArrayLiteralExpression(value) ||
    (Node.isNewExpression(value) &&
      (symbolOf(value.getExpression())?.getDeclarations() ?? []).some((one) =>
        one.getSourceFile().isDeclarationFile(),
      ))
  );
}
