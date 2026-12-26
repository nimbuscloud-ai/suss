/**
 * What a step, an expression and a test consist of, in the order they
 * run. A reader that only wants a few kinds of node passes everything
 * else on to these. What's in the body of a function or a class belongs
 * to that body, so nothing here goes into it.
 */

import type {
  Argument,
  Arm,
  Expression,
  Field,
  Handler,
  Spread,
  Step,
  Steps,
  Takes,
  Target,
  Test,
} from "./body.js";

/** Something with a number that is only part of a step or an expression. */
export type Fragment = Arm | Handler | Argument | Field | Spread;

export interface Visitor {
  step(step: Step): void;
  expression(expression: Expression): void;
  /** What a step writes or unsets. The variable, member or element itself isn't read there. */
  target(target: Target): void;
  test(test: Test): void;
  /** Its parts come right after it. */
  fragment(fragment: Fragment): void;
}

type PartsOf<Node extends { readonly kind: string }> = {
  readonly [Kind in Node["kind"]]: (
    node: Extract<Node, { readonly kind: Kind }>,
    visitor: Visitor,
  ) => void;
};

/** The table has a function for each kind, which TypeScript can't match with the node by itself. */
function visitParts<Node extends { readonly kind: string }>(
  parts: PartsOf<Node>,
  node: Node,
  visitor: Visitor,
): void {
  const visit = parts[node.kind as Node["kind"]] as (
    node: Node,
    visitor: Visitor,
  ) => void;
  visit(node, visitor);
}

export function visitStep(step: Step, visitor: Visitor): void {
  visitParts(STEP_PARTS, step, visitor);
}

export function visitExpression(
  expression: Expression,
  visitor: Visitor,
): void {
  visitParts(EXPRESSION_PARTS, expression, visitor);
}

export function visitTarget(target: Target, visitor: Visitor): void {
  visitParts(TARGET_PARTS, target, visitor);
}

export function visitTest(test: Test, visitor: Visitor): void {
  visitParts(TEST_PARTS, test, visitor);
}

/** Everything a visitor gets to that isn't a fragment. */
export type Part = Step | Expression | Target | Test;

/** A visitor that goes into every part and shows it to `see` first. */
export function showingEachTo(see: (part: Part) => void): Visitor {
  const visitor: Visitor = {
    step: (step) => {
      see(step);
      visitStep(step, visitor);
    },
    expression: (expression) => {
      see(expression);
      visitExpression(expression, visitor);
    },
    target: (target) => {
      see(target);
      visitTarget(target, visitor);
    },
    test: (test) => {
      see(test);
      visitTest(test, visitor);
    },
    fragment: nothing,
  };
  return visitor;
}

const nothing = (): void => {};

function each(steps: Steps, visitor: Visitor): void {
  for (const step of steps) {
    visitor.step(step);
  }
}

function all(expressions: readonly Expression[], visitor: Visitor): void {
  for (const expression of expressions) {
    visitor.expression(expression);
  }
}

function maybe(expression: Expression | null, visitor: Visitor): void {
  if (expression !== null) {
    visitor.expression(expression);
  }
}

function spread(one: Spread, visitor: Visitor): void {
  visitor.fragment(one);
  visitor.expression(one.value);
}

function written(text: string | Expression, visitor: Visitor): void {
  if (typeof text !== "string") {
    visitor.expression(text);
  }
}

const TAKES_PARTS: PartsOf<Takes> = {
  every: nothing,
  classes: (takes, visitor) => all(takes.classes, visitor),
  decidedBy: (takes, visitor) => visitor.expression(takes.object),
};

const STEP_PARTS: PartsOf<Step> = {
  declare: (step, visitor) => maybe(step.type, visitor),
  write: (step, visitor) => {
    visitor.expression(step.value);
    visitor.target(step.to);
  },
  unset: (step, visitor) => visitor.target(step.what),
  run: (step, visitor) => visitor.expression(step.value),
  if: (step, visitor) => {
    visitor.test(step.test);
    each(step.steps, visitor);
    each(step.otherwise, visitor);
  },
  switch: (step, visitor) => {
    for (const arm of step.arms) {
      visitor.fragment(arm);
      each(arm.before, visitor);
      if (arm.test !== null) {
        visitor.test(arm.test);
      }

      each(arm.takes, visitor);
      if (arm.guard !== null) {
        visitor.test(arm.guard);
      }

      each(arm.steps, visitor);
    }
  },
  loop: (step, visitor) => {
    maybe(step.over, visitor);
    if (step.test !== null && !step.testsLast) {
      visitor.test(step.test);
    }

    each(step.steps, visitor);
    each(step.next, visitor);
    if (step.test !== null && step.testsLast) {
      visitor.test(step.test);
    }
  },
  block: (step, visitor) => each(step.steps, visitor),
  leave: nothing,
  return: (step, visitor) => all(step.values, visitor),
  throw: (step, visitor) => {
    visitor.expression(step.value);
    maybe(step.cause, visitor);
  },
  try: (step, visitor) => {
    each(step.steps, visitor);
    for (const handler of step.handlers) {
      visitor.fragment(handler);
      visitParts(TAKES_PARTS, handler.takes, visitor);
      each(handler.steps, visitor);
    }

    each(step.otherwise, visitor);
    each(step.cleanup, visitor);
  },
  giveOut: (step, visitor) => visitor.expression(step.value),
  unknown: (step, visitor) => each(step.steps, visitor),
};

const EXPRESSION_PARTS: PartsOf<Expression> = {
  literal: nothing,
  template: (template, visitor) => {
    for (const part of template.parts) {
      written(part, visitor);
    }
  },
  read: nothing,
  member: (member, visitor) => visitor.expression(member.object),
  element: (element, visitor) => {
    visitor.expression(element.object);
    visitor.expression(element.index);
  },
  super: (one, visitor) => maybe(one.after, visitor),
  behind: (behind, visitor) => visitor.expression(behind.reference),
  reference: (reference, visitor) => visitor.target(reference.to),
  part: (part, visitor) => visitor.expression(part.of),
  item: nothing,
  list: (list, visitor) => {
    for (const item of list.items) {
      if (item.kind === "spread") {
        spread(item, visitor);
        continue;
      }

      visitor.expression(item);
    }
  },
  record: (record, visitor) => {
    for (const field of record.fields) {
      if (field.kind === "spread") {
        spread(field, visitor);
        continue;
      }

      visitor.fragment(field);
      written(field.key, visitor);
      visitor.expression(field.value);
    }
  },
  rest: (rest, visitor) => {
    visitor.expression(rest.of);
    if ("keys" in rest.without) {
      for (const key of rest.without.keys) {
        written(key, visitor);
      }
    }
  },
  call: (call, visitor) => {
    visitor.expression(call.callee);
    for (const argument of call.args) {
      visitor.fragment(argument);
      visitor.expression(argument.value);
    }
  },
  operator: (operator, visitor) => all(operator.operands, visitor),
  test: (value, visitor) => visitor.test(value.test),
  wait: (wait, visitor) => visitor.expression(wait.for),
  function: nothing,
  class: (value, visitor) => {
    all(value.bases, visitor);
    maybe(value.opens?.value ?? null, visitor);
  },
  import: nothing,
  caught: nothing,
  unknown: (unknown, visitor) => all(unknown.parts, visitor),
};

const TARGET_PARTS: PartsOf<Target> = {
  read: nothing,
  member: EXPRESSION_PARTS.member,
  element: EXPRESSION_PARTS.element,
  nextPlace: (next, visitor) => visitor.expression(next.of),
  behind: EXPRESSION_PARTS.behind,
};

function tests(parts: readonly Test[], visitor: Visitor): void {
  for (const part of parts) {
    visitor.test(part);
  }
}

const TEST_PARTS: PartsOf<Test> = {
  isTrue: (test, visitor) => visitor.expression(test.of),
  isNothing: (test, visitor) => visitor.expression(test.of),
  isLeftOut: nothing,
  isEmpty: (test, visitor) => visitor.expression(test.of),
  isEqual: (test, visitor) => all([test.of, test.to], visitor),
  compare: (test, visitor) => all([test.of, test.to], visitor),
  isOneOf: (test, visitor) => all([test.of, ...test.values], visitor),
  isIn: (test, visitor) => all([test.of, test.collection], visitor),
  isA: (test, visitor) => all([test.of, ...test.classes], visitor),
  isVariant: (test, visitor) => all([test.of, test.variant], visitor),
  fits: (test, visitor) => all([test.of, test.pattern], visitor),
  hasKey: (test, visitor) => all([test.of, test.key], visitor),
  not: (test, visitor) => visitor.test(test.test),
  every: (test, visitor) => tests(test.tests, visitor),
  some: (test, visitor) => tests(test.tests, visitor),
  either: nothing,
};
