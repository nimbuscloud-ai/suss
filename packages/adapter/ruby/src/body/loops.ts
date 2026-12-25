/** Ruby's loops, and the words that leave one, a block or a method. */

import { added, at, Exit, not, readOf, written } from "@suss/resolution/body";

import { field } from "../ast.js";
import { callFunction } from "./functions.js";
import {
  type GivesValue,
  type LoopExits,
  type Making,
  nil,
  partsOf,
} from "./making.js";
import { valueGiven } from "./records.js";
import { endedByReturn } from "./scopes.js";
import { assign } from "./targets.js";

import type { Expression, Step, Test, Variable } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

const exitsOf = (node: RbNode, result: Variable | null): LoopExits => ({
  breaks: new Exit(at(node)),
  continues: new Exit(at(node)),
  again: new Exit(at(node)),
  result,
});

/** The statements of one round. `redo` runs them again without a test. */
function roundOf(node: RbNode, exits: LoopExits, making: Making): Step[] {
  const body = field(node, "body");
  const steps = making.inLoop(exits, () => {
    if (body !== null) {
      making.give(body, "nowhere");
    }
  });
  return [
    ...making.restartable(exits.continues.around(steps), exits.again, node),
  ];
}

/** `while busy`, `until done`, and `begin ... end while busy`, which runs its body before the first test. */
export const repeat: GivesValue = (node, to, making) => {
  const condition = field(node, "condition");
  if (condition === null) {
    return;
  }
  const isUntil = node.type.startsWith("until");
  const testsLast =
    node.type.endsWith("_modifier") && field(node, "body")?.type === "begin";
  const exits = exitsOf(node, to === "nowhere" ? null : making.temporary());
  const ends = new Exit(at(node));
  const isEndless = condition.type === (isUntil ? "false" : "true");
  const { steps, value: test } = making.apart((): Test | null => {
    if (isEndless) {
      return null;
    }
    const goesOn = making.test(condition);
    return isUntil ? not(at(condition), goesOn) : goesOn;
  });
  // A test that needs steps runs with them in the round, and leaves the loop when it's false.
  const check: Step[] =
    test === null || steps.length === 0
      ? []
      : [
          ...steps,
          {
            kind: "if",
            ...added(condition),
            test,
            steps: [],
            otherwise: [ends.leave(added(condition))],
          },
        ];
  const round = roundOf(node, exits, making);
  const loop: Step = {
    kind: "loop",
    ...written(node),
    over: null,
    test: steps.length === 0 ? test : null,
    testsLast,
    steps: testsLast ? [...round, ...check] : [...check, ...round],
    next: [],
  };
  finish(node, exits, ends.around([loop]), making);
  giveResult(node, exits, to, making);
};

/** `for row in rows` writes to a local of the method, and gives back `rows`. */
export const forEach: GivesValue = (node, to, making) => {
  const [target, collection] = [field(node, "pattern"), field(node, "value")];
  const [over] = partsOf(collection);
  if (target === null || over === undefined) {
    return;
  }
  const given = making.expression(over);
  const exits = exitsOf(node, to === "nowhere" ? null : making.temporary());
  const read = exits.result === null ? null : making.readable(given);
  const next = making.steps(() =>
    assign(
      target,
      { kind: "item", ...at(target), isKey: false },
      written(target),
      making,
    ),
  );
  const loop: Step = {
    kind: "loop",
    ...written(node),
    over: read === null ? given : read(),
    test: null,
    testsLast: false,
    steps: [...next, ...roundOf(node, exits, making)],
    next: [],
  };
  finish(node, exits, [loop], making, read ?? undefined);
  giveResult(node, exits, to, making);
};

/** A loop that ends by itself gives `nil`, or the collection. */
function finish(
  node: RbNode,
  { breaks, result }: LoopExits,
  steps: readonly Step[],
  making: Making,
  value: () => Expression = () => nil(node),
): void {
  const last =
    result === null
      ? []
      : making.steps(() => making.writeAdded(result, value()));
  making.push(...breaks.around([...steps, ...last]));
}

const giveResult = (
  node: RbNode,
  { result }: LoopExits,
  to: Parameters<GivesValue>[1],
  making: Making,
): void => {
  if (result !== null) {
    making.deliver(readOf(result, at(node)), to, node);
  }
};

// ---------------------------------------------------------------------------
// Words that go somewhere else
// ---------------------------------------------------------------------------

/** In a block, `return` ends the method around it. */
export const returns: GivesValue = (node, _to, making) => {
  const value = valueGiven(node, making);
  making.push({
    kind: "return",
    ...written(node),
    values: [value],
    results: [],
    from: endedByReturn(making.scope).body,
  });
};

/** `next` ends the round of a loop, or the run of a block. */
export const next: GivesValue = (node, _to, making) => {
  const { loop, scope } = making;
  const value = valueGiven(node, making);
  if (loop === null) {
    making.push({
      kind: "return",
      ...written(node),
      values: [value],
      results: [],
      from: scope.body,
    });
    return;
  }
  making.deliver(value, "nowhere", node);
  making.push(loop.continues.leave(written(node)));
};

/** `break` ends a loop, or the call that got the block, and gives it its value. */
export const breaks: GivesValue = (node, _to, making) => {
  const { loop, scope } = making;
  const value = valueGiven(node, making);
  if (loop !== null) {
    making.deliver(value, loop.result ?? "nowhere", node);
    making.push(loop.breaks.leave(written(node)));
    return;
  }
  if (scope.endsOnReturn) {
    making.push({
      kind: "return",
      ...written(node),
      values: [value],
      results: [],
      from: scope.body,
    });
    return;
  }
  const { afterBreak } = scope;
  if (afterBreak === null) {
    leavesNothing(node, making);
    return;
  }
  making.deliver(value, afterBreak.result ?? "nowhere", node);
  making.push({
    kind: "leave",
    ...written(node),
    // The steps around this body can be made again, and then the block is another one.
    get block() {
      return (scope.afterBreak ?? afterBreak).block;
    },
  });
};

/** A `break` in `proc { }`, whose call is over by the time it runs. */
function leavesNothing(node: RbNode, making: Making): void {
  const error = making.file.fromOutside("LocalJumpError");
  making.push({
    kind: "throw",
    ...written(node),
    value: callFunction(node, readOf(error, at(node)), [], true),
    cause: null,
  });
}

/** Runs the round, or the block, again from its first statement. */
export const redo: GivesValue = (node, _to, making) => {
  const again = making.loop?.again ?? making.startOfBlock;
  making.push(again.leave(written(node)));
};
