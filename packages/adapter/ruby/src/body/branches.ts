/** Ruby's `if`, `unless`, `case`, `&&` and `&.`. Each gives its value in every arm. */

import {
  added,
  at,
  isTrue,
  not,
  readOf,
  testValue,
  written,
} from "@suss/resolution/body";

import { field } from "../ast.js";
import { callFunction } from "./functions.js";
import {
  type GivesValue,
  type Goes,
  type Making,
  nil,
  partsOf,
  partsOfType,
} from "./making.js";
import { allOf, type Fit, fitOf, testOfWhen } from "./patterns.js";
import { unknown } from "./targets.js";
import { JOINS } from "./tests.js";
import { literal } from "./texts.js";

import type {
  Arm,
  Expression,
  Step,
  StepPlace,
  Test,
} from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

/** `if`, `elsif` and `? :`, with the parts after them. */
export const branch: GivesValue = (node, to, making) =>
  choose(
    node,
    field(node, "condition"),
    [field(node, "consequence"), field(node, "alternative")],
    to,
    making,
  );

/** `code = 410 if gone` */
export const modifier: GivesValue = (node, to, making) =>
  choose(
    node,
    field(node, "condition"),
    [field(node, "body"), null],
    to,
    making,
  );

/** An arm that isn't there gives `nil`. */
function choose(
  node: RbNode,
  condition: RbNode | null,
  arms: readonly [RbNode | null, RbNode | null],
  to: Goes,
  making: Making,
): void {
  if (condition === null) {
    return;
  }
  const test = making.test(condition);
  const [steps, otherwise] = arms.map((arm) =>
    making.steps(() => making.giveAll(arm === null ? [] : [arm], to, node)),
  ) as [Step[], Step[]];
  making.push({
    kind: "if",
    ...written(node),
    test: node.type.startsWith("unless") ? not(at(condition), test) : test,
    steps,
    otherwise,
  });
}

/** `paid? && ship` and `find(id) or raise`. The right side only runs when the left one left the result open. */
export const either: GivesValue = (node, to, making) => {
  const [left, right] = [field(node, "left"), field(node, "right")];
  if (left === null || right === null) {
    return;
  }
  const isAnd = JOINS[field(node, "operator")?.text ?? ""] === "every";
  const goesOn = (test: Test): Test => (isAnd ? test : not(at(left), test));
  if (to === "nowhere") {
    making.push({
      kind: "if",
      ...written(node),
      test: goesOn(making.test(left)),
      steps: making.steps(() => making.give(right, "nowhere")),
      otherwise: [],
    });
    return;
  }
  const result = to === "back" ? making.temporary() : to;
  making.writeAdded(result, testValue(making.test(left)));
  making.push({
    kind: "if",
    ...added(node),
    test: goesOn(isTrue(at(left), readOf(result, at(left)))),
    steps: making.steps(() => making.give(right, result)),
    otherwise: [],
  });
  if (to === "back") {
    making.deliver(readOf(result, at(node)), to, node);
  }
};

// ---------------------------------------------------------------------------
// `case`
// ---------------------------------------------------------------------------

/** `case status` with `when 200, 201`, and a `case` without a value, whose tests decide by themselves. */
export const caseWhen: GivesValue = (node, to, making) => {
  const value = field(node, "value");
  const subject =
    value === null ? null : making.readable(making.expression(value));
  const arms = partsOfType(node, "when").map((clause): Arm => {
    const { steps, value: test } = making.apart(() =>
      whenTest(clause, subject, making),
    );
    return {
      ...at(clause),
      before: steps,
      test,
      takes: [],
      guard: null,
      steps: valueOfArm(field(clause, "body"), clause, to, making),
      falls: false,
    };
  });
  making.push({
    kind: "switch",
    ...written(node),
    arms: [...arms, ...otherwiseOf(node, to, making)],
  });
};

const valueOfArm = (
  body: RbNode | null,
  arm: RbNode,
  to: Goes,
  making: Making,
): Step[] =>
  making.steps(() => making.giveAll(body === null ? [] : [body], to, arm));

/** The `else`, or an arm that gives `nil` when somebody uses the value. */
function otherwiseOf(node: RbNode, to: Goes, making: Making): Arm[] {
  const [otherwise] = partsOfType(node, "else");
  return otherwise === undefined && to === "nowhere"
    ? []
    : [
        rest(
          otherwise ?? node,
          valueOfArm(otherwise ?? null, node, to, making),
        ),
      ];
}

const rest = (node: RbNode, steps: readonly Step[]): Arm => ({
  ...at(node),
  before: [],
  test: null,
  takes: [],
  guard: null,
  steps,
  falls: false,
});

/** `when 200, 201` tries the second only when the first didn't fit. */
function whenTest(
  clause: RbNode,
  subject: (() => Expression) | null,
  making: Making,
): Test {
  const tests = partsOfType(clause, "pattern")
    .flatMap(partsOf)
    .map((pattern) => () => testInWhen(pattern, subject, making));
  const [first = () => isTrue(at(clause), unknown(clause)), ...others] = tests;
  return others.reduce<Test>(
    (before, next) => making.bothTests("some", at(clause), before, next),
    first(),
  );
}

/** A `case` without a value takes the first `when` that's true. */
function testInWhen(
  pattern: RbNode,
  subject: (() => Expression) | null,
  making: Making,
): Test {
  if (pattern.type === "splat_argument") {
    const [list] = partsOf(pattern);
    const collection =
      list === undefined ? unknown(pattern) : making.expression(list);
    return subject === null
      ? isTrue(at(pattern), unknown(pattern, [collection]))
      : { kind: "isIn", ...at(pattern), of: subject(), collection };
  }
  return subject === null
    ? making.test(pattern)
    : testOfWhen(pattern, subject, making);
}

/** `case order` with `in { status: 200 }`. It throws when nothing fits. */
export const caseIn: GivesValue = (node, to, making) => {
  const value = field(node, "value");
  if (value === null) {
    return;
  }
  const subject = making.readable(making.expression(value));
  const arms = partsOfType(node, "in_clause").map((clause) =>
    armOf(clause, subject, to, making),
  );
  const [otherwise] = partsOfType(node, "else");
  making.push({
    kind: "switch",
    ...written(node),
    // An `in found` takes whatever is left, so nothing gets past it.
    arms: arms.some(({ test }) => test === null)
      ? arms
      : [
          ...arms,
          otherwise === undefined
            ? rest(node, [doesNotFit(node, subject(), making)])
            : rest(otherwise, valueOfArm(otherwise, node, to, making)),
        ],
  });
};

function armOf(
  clause: RbNode,
  subject: () => Expression,
  to: Goes,
  making: Making,
): Arm {
  const guard = field(clause, "guard");
  const [condition] = partsOf(guard);
  const isUnless = guard?.type === "unless_guard";
  const decides =
    condition === undefined
      ? null
      : making.apart(() => {
          const test = making.test(condition);
          return isUnless ? not(at(condition), test) : test;
        });
  const { tests, takes } = fitIn(clause, subject, making);
  const test = allOf(clause, tests);
  return {
    ...at(clause),
    before: [],
    // `in found if found.ok?` may still say no, so it isn't what takes the rest.
    test: test === null && decides !== null ? always(clause) : test,
    takes: [...takes, ...(decides?.steps ?? [])],
    guard: decides?.value ?? null,
    steps: valueOfArm(field(clause, "body"), clause, to, making),
    falls: false,
  };
}

function fitIn(clause: RbNode, subject: () => Expression, making: Making): Fit {
  const pattern = field(clause, "pattern");
  return pattern === null
    ? { tests: [isTrue(at(clause), unknown(clause))], takes: [] }
    : fitOf(pattern, subject, making);
}

const always = (node: RbNode): Test =>
  isTrue(at(node), literal(node, "boolean", "true"));

function doesNotFit(node: RbNode, value: Expression, making: Making): Step {
  const place: StepPlace = added(node);
  const error = making.file.fromOutside("NoMatchingPatternError");
  return {
    kind: "throw",
    ...place,
    value: callFunction(
      node,
      readOf(error, at(node)),
      [{ kind: "position", ...at(node), name: null, value }],
      true,
    ),
    cause: null,
  };
}

/** `order => { status: }`, which throws when it doesn't fit. */
export const matchOrThrow: GivesValue = (node, to, making) => {
  oneArm(
    node,
    (subject) => [doesNotFit(node, subject(), making)],
    () => making.deliver(nil(node), to, node),
    making,
  );
};

/** `order in { status: }` gives whether it fits. */
export const matchOrNot: GivesValue = (node, to, making) => {
  const says = (fits: boolean) => () =>
    making.deliver(literal(node, "boolean", String(fits)), to, node);
  oneArm(node, () => making.steps(says(false)), says(true), making);
};

function oneArm(
  node: RbNode,
  otherwise: (subject: () => Expression) => readonly Step[],
  whenItFits: () => void,
  making: Making,
): void {
  const value = field(node, "value");
  if (value === null) {
    return;
  }
  const subject = making.readable(making.expression(value));
  const { tests, takes } = fitIn(node, subject, making);
  const test = allOf(node, tests);
  if (test === null) {
    making.push(...takes);
    whenItFits();
    return;
  }
  making.push({
    kind: "switch",
    ...written(node),
    arms: [
      {
        ...at(node),
        before: [],
        test,
        takes,
        guard: null,
        steps: making.steps(whenItFits),
        falls: false,
      },
      rest(node, otherwise(subject)),
    ],
  });
}
