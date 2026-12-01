// bindingPattern.ts: which properties a name in a destructuring pattern
// takes, and off which value. `const { owner: { id: label } } = row` sets
// `label` to `row.owner.id`, so no reader goes by the local's name.

import { Node } from "ts-morph";

import { keyNameOf } from "./propertyName.js";

import type {
  BindingElement,
  ParameterDeclaration,
  VariableDeclaration,
} from "ts-morph";

/**
 * The property an element of an object pattern takes: `id` for `{ id }`,
 * `{ id: label }` and `{ "id": label }`. Null for the rest of an object,
 * for an element of an array pattern, and for a key the source computes.
 */
export function propertyTakenBy(element: BindingElement): string | null {
  if (
    !Node.isObjectBindingPattern(element.getParent()) ||
    element.getDotDotDotToken() !== undefined
  ) {
    return null;
  }
  return keyNameOf(element.getPropertyNameNode() ?? element.getNameNode());
}

/** The declaration whose value the outermost pattern around the element takes apart. */
export function takenApartBy(
  element: BindingElement,
): VariableDeclaration | ParameterDeclaration {
  const owner = element.getParent().getParent();
  return Node.isBindingElement(owner) ? takenApartBy(owner) : owner;
}

export interface BindingPath {
  /** The declaration whose value the outermost pattern takes apart. */
  declaration: VariableDeclaration | ParameterDeclaration;
  /** The properties that lead from that value to the name's, outermost first. */
  properties: readonly string[];
  /** Whether the name, or a pattern around it, has a default for a property that is missing. */
  hasDefault: boolean;
}

/** How the name reaches its value, or null when a step on the way is not a property the source writes out. */
export function bindingPathOf(element: BindingElement): BindingPath | null {
  const property = propertyTakenBy(element);
  if (property === null) {
    return null;
  }

  const owner = element.getParent().getParent();
  const hasDefault = element.getInitializer() !== undefined;
  if (!Node.isBindingElement(owner)) {
    return { declaration: owner, properties: [property], hasDefault };
  }

  const outer = bindingPathOf(owner);
  return outer === null
    ? null
    : {
        declaration: outer.declaration,
        properties: [...outer.properties, property],
        hasDefault: hasDefault || outer.hasDefault,
      };
}
