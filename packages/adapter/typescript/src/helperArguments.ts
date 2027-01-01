// helperArguments.ts: what one call passed for the parameters of the function
// it calls. A name in that function's body means the caller's argument only
// when it is bound to the function's own parameter, not to a callback's.

import { Node, SyntaxKind } from "ts-morph";

import { parameterBinding } from "./discovery/shared.js";

import type { Expression, Node as TsNode } from "ts-morph";
import type { FunctionRoot } from "./conditions.js";

export interface Substitutions {
  /** The function whose parameters the values were passed for. */
  readonly helper: TsNode;
  readonly byParameter: ReadonlyMap<string, Expression>;
  /** The enclosing helper call's substitutions, when a helper calls another. */
  readonly outer?: Substitutions;
}

/** What the caller passed for the parameter that a name, or a shorthand property, in the helper is bound to. */
export function passedFor(
  name: TsNode,
  substitutions: Substitutions | undefined,
): Expression | undefined {
  const owner = parameterBinding(name)?.getParent();
  if (owner === undefined) {
    return undefined;
  }
  let current = substitutions;
  while (current !== undefined) {
    if (owner === current.helper) {
      const text = Node.isShorthandPropertyAssignment(name)
        ? name.getName()
        : name.getText();
      return current.byParameter.get(text);
    }
    current = current.outer;
  }
  return undefined;
}

/** The helper's parameters that a function inside it declares again by the same name. A test read into a value can't say which of the two it tests. */
export function namesTakenAgainIn(helper: FunctionRoot): ReadonlySet<string> {
  const own = new Set(helper.getParameters().map((one) => one.getName()));
  const taken = new Set<string>();
  helper.forEachDescendant((node) => {
    if (!Node.isParameterDeclaration(node) || node.getParent() === helper) {
      return;
    }
    for (const name of namesDeclaredBy(node.getNameNode())) {
      if (own.has(name)) {
        taken.add(name);
      }
    }
  });
  return taken;
}

function namesDeclaredBy(name: TsNode): string[] {
  if (Node.isIdentifier(name)) {
    return [name.getText()];
  }
  return name
    .getDescendantsOfKind(SyntaxKind.BindingElement)
    .map((element) => element.getNameNode())
    .filter((local) => Node.isIdentifier(local))
    .map((local) => local.getText());
}
