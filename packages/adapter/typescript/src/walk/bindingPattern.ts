// bindingPattern.ts: which properties and places a name in a destructuring
// pattern takes, and off which value. `const { owner: { id: label } } = row`
// sets `label` to `row.owner.id`, so no reader goes by the local's name.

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
  const steps = bindingStepsOf(element);
  if (steps === null || !steps.every(isPropertyStep)) {
    return null;
  }
  return {
    declaration: takenApartBy(element),
    properties: steps.map((step) => step.name),
    hasDefault: hasDefaultAround(element),
  };
}

/** One step from the value a pattern takes apart toward a name: a property an object pattern takes, or a place in an array pattern. */
export type BindingStep = PropertyStep | PositionStep;

interface PropertyStep {
  readonly kind: "property";
  readonly name: string;
}

interface PositionStep {
  readonly kind: "position";
  readonly index: number;
}

function isPropertyStep(step: BindingStep): step is PropertyStep {
  return step.kind === "property";
}

/**
 * The steps from the value the outermost pattern takes apart to the
 * name's, outermost first. Null when one isn't written out, as for the
 * rest of an object or an array, or a key the source computes.
 */
export function bindingStepsOf(element: BindingElement): BindingStep[] | null {
  const step = stepTakenBy(element);
  if (step === null) {
    return null;
  }

  const owner = element.getParent().getParent();
  if (!Node.isBindingElement(owner)) {
    return [step];
  }

  const outer = bindingStepsOf(owner);
  return outer === null ? null : [...outer, step];
}

function stepTakenBy(element: BindingElement): BindingStep | null {
  const pattern = element.getParent();
  if (Node.isArrayBindingPattern(pattern)) {
    return element.getDotDotDotToken() === undefined
      ? { kind: "position", index: pattern.getElements().indexOf(element) }
      : null;
  }

  const property = propertyTakenBy(element);
  return property === null ? null : { kind: "property", name: property };
}

/**
 * The key an element takes its value from: the property for `{ id }`, and
 * the position for a name in a list, `"1"` for `url` in `[method, url]`.
 * Null where `propertyTakenBy` is, and for the rest of a list.
 */
export function partTakenBy(element: BindingElement): string | null {
  const step = stepTakenBy(element);
  if (step === null) {
    return null;
  }
  return isPropertyStep(step) ? step.name : String(step.index);
}

/** Whether the name, or a pattern around it, has a default. */
function hasDefaultAround(element: BindingElement): boolean {
  const owner = element.getParent().getParent();
  return (
    element.getInitializer() !== undefined ||
    (Node.isBindingElement(owner) && hasDefaultAround(owner))
  );
}
