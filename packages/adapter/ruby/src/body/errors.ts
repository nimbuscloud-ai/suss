/** Ruby's `raise`, `rescue`, `ensure` and `retry`. */

import { at, Exit, readOf, written } from "@suss/resolution/body";

import { field } from "../ast.js";
import { callFunction, passed } from "./functions.js";
import {
  type GivesValue,
  type Goes,
  type Making,
  partsOf,
  partsOfType,
} from "./making.js";
import { recordOf } from "./records.js";
import { assign, unknown } from "./targets.js";

import type {
  Argument,
  Expression,
  Handler,
  Step,
  Takes,
} from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

const CLAUSES: ReadonlySet<string> = new Set(["rescue", "else", "ensure"]);

/** Whether statements have a `rescue` or an `ensure` after them. */
export const isGuarded = (node: RbNode): boolean =>
  partsOf(node).some(({ type }) => type === "rescue" || type === "ensure");

/** `begin ... rescue ... else ... ensure ... end`, also in a method or a block without a `begin`. */
export const guarded: GivesValue = (node, to, making) => {
  const [otherwise] = partsOfType(node, "else");
  const [last] = partsOfType(node, "ensure");
  const again = new Exit(at(node));
  const attempt = {
    kind: "try",
    ...written(node),
    // With an `else`, that one gives the value.
    steps: making.steps(() =>
      making.giveAll(
        partsOf(node).filter(({ type }) => !CLAUSES.has(type)),
        otherwise === undefined ? to : "nowhere",
        node,
      ),
    ),
    handlers: partsOfType(node, "rescue").map((clause) =>
      handlerOf(clause, to, again, making),
    ),
    otherwise: otherwise === undefined ? [] : giveIn(otherwise, to, making),
  } as const;
  const cleanup = last === undefined ? [] : giveIn(last, "nowhere", making);
  if (!again.isUsed) {
    making.push({ ...attempt, cleanup });
    return;
  }
  // `retry` runs the statements again, and the `ensure` only once at the end.
  const steps = making.restartable([{ ...attempt, cleanup: [] }], again, node);
  making.push(
    ...(last === undefined
      ? steps
      : [
          {
            kind: "try",
            ...written(node),
            steps,
            handlers: [],
            otherwise: [],
            cleanup,
          } as const,
        ]),
  );
};

const giveIn = (clause: RbNode, to: Goes, making: Making): Step[] =>
  making.steps(() => making.giveAll(partsOf(clause), to, clause));

/** `rescue Busy, *OTHERS => error`. The name keeps the error after the `end`. */
function handlerOf(
  clause: RbNode,
  to: Goes,
  again: Exit,
  making: Making,
): Handler {
  const [name] = partsOf(field(clause, "variable"));
  const body = field(clause, "body");
  return {
    ...at(clause),
    takes: takesOf(clause, making),
    steps: making.inHandler(again, () => {
      if (name !== undefined) {
        assign(
          name,
          { kind: "caught", ...at(name), stops: false },
          written(name),
          making,
        );
      }
      making.giveAll(body === null ? [] : [body], to, clause);
    }),
  };
}

/** A `rescue` that doesn't say what it takes is for a `StandardError`. */
function takesOf(clause: RbNode, making: Making): Takes {
  const classes = partsOf(field(clause, "exceptions"));
  if (classes.length === 0) {
    return standardError(clause, making);
  }
  return {
    kind: "classes",
    classes: classes.map((one) => {
      const [listed] = one.type === "splat_argument" ? partsOf(one) : [];
      return listed === undefined
        ? making.withoutSteps(one)
        : unknown(one, [making.withoutSteps(listed)]);
    }),
  };
}

const standardError = (node: RbNode, { file }: Making): Takes => ({
  kind: "classes",
  classes: [readOf(file.fromOutside("StandardError"), at(node))],
});

/** `count = Integer(text) rescue 0` */
export const rescueModifier: GivesValue = (node, to, making) => {
  const [body, handler] = [field(node, "body"), field(node, "handler")];
  if (body === null || handler === null) {
    return;
  }
  making.push({
    kind: "try",
    ...written(node),
    steps: making.steps(() => making.give(body, to)),
    handlers: [
      {
        ...at(handler),
        takes: standardError(handler, making),
        steps: making.steps(() => making.give(handler, to)),
      },
    ],
    otherwise: [],
    cleanup: [],
  });
};

// ---------------------------------------------------------------------------
// `raise`
// ---------------------------------------------------------------------------

/**
 * `raise NotFound, "no order", cause: error`. Without a value it raises the
 * error of the `rescue` around it again.
 */
export const raise: GivesValue = (node, _to, making) => {
  const all = partsOf(field(node, "arguments"));
  const cause = all.find(isCause);
  const named = all.filter((one) => one.type === "pair" && one !== cause);
  // The third argument is the lines the error came from, which say nothing about it.
  const [error, message] = all.filter(({ type }) => type !== "pair");
  const reads = [
    ...(error === undefined ? [] : [error]),
    ...(message === undefined ? [] : [message]),
  ];
  const values = making.eachInOrder([
    ...reads.map((one) => () => making.expression(one)),
    ...(named.length === 0 ? [] : [() => recordOf(node, named, making)]),
    ...(cause === undefined ? [] : [() => valueOfCause(cause, making)]),
  ]);
  const because = cause === undefined ? null : (values.pop() ?? null);
  const options = named.length === 0 ? undefined : values.pop();
  const [thrown, says] = values;
  const args: Argument[] = [
    ...(says === undefined ? [] : [passed(node, says)]),
    ...(options === undefined ? [] : [passed(node, options, "names")]),
  ];
  making.push({
    kind: "throw",
    ...written(node),
    value: thrownBy(node, thrown, args, making),
    cause: because,
  });
};

function thrownBy(
  node: RbNode,
  value: Expression | undefined,
  args: readonly Argument[],
  { file }: Making,
): Expression {
  if (value === undefined) {
    return { kind: "caught", ...at(node), stops: false };
  }
  // `raise "no order"` makes a `RuntimeError` with that message.
  if (isText(value)) {
    const error = readOf(file.fromOutside("RuntimeError"), at(node));
    return callFunction(node, error, [passed(node, value)], true);
  }
  return args.length === 0 ? value : callFunction(node, value, args, true);
}

const isText = (value: Expression): boolean =>
  (value.kind === "literal" || value.kind === "template") &&
  value.is === "text";

const isCause = (argument: RbNode): boolean =>
  argument.type === "pair" && field(argument, "key")?.text === "cause";

const valueOfCause = (pair: RbNode, making: Making): Expression => {
  const value = field(pair, "value") ?? field(pair, "key");
  return value === null ? unknown(pair) : making.expression(value);
};
