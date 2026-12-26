/** Calls, `new`, and a tag before a template, which is a call too. */

import { ts } from "ts-morph";

import { literal, withoutSpread } from "./members.js";
import { withoutTypes } from "./syntax.js";

import type { Argument, Call, Expression } from "@suss/resolution/body";
import type { Making } from "./making.js";

export function callWith(
  node: ts.Node,
  callee: Expression,
  args: readonly Argument[],
  making: Making,
  writtenAs: Call["writtenAs"] = "call",
): Call {
  return {
    kind: "call",
    ...making.at(node),
    callee,
    args,
    constructs: false,
    runs: "now",
    writtenAs,
  };
}

export const passed = (
  node: ts.Node,
  value: Expression,
  making: Making,
): Argument => ({
  kind: ts.isSpreadElement(node) ? "list" : "position",
  ...making.at(node),
  name: null,
  value,
});

/** The callee's object runs first, then the arguments, and then the call. */
export function callOf(
  node: ts.Node,
  callee: Expression,
  args: readonly ts.Expression[],
  making: Making,
): Call {
  const { parts, make } = calleeInParts(callee);
  const made = making.eachInOrder([
    ...parts.map((part) => () => part),
    ...args.map((one) => () => making.expression(withoutSpread(one))),
  ]);
  return callWith(
    node,
    make(made.slice(0, parts.length)),
    made
      .slice(parts.length)
      .map((value, index) =>
        passed(args[index] as ts.Expression, value, making),
      ),
    making,
  );
}

interface InParts {
  readonly parts: readonly Expression[];
  make(parts: readonly Expression[]): Expression;
}

/** `row` stays apart in `row.save(...)`, so the call has its receiver when an argument needs steps. */
function calleeInParts(callee: Expression): InParts {
  if (callee.kind === "member") {
    return {
      parts: [callee.object],
      make: ([object]) => ({ ...callee, object: object as Expression }),
    };
  }
  if (callee.kind === "element") {
    return {
      parts: [callee.object, callee.index],
      make: ([object, index]) => ({
        ...callee,
        object: object as Expression,
        index: index as Expression,
      }),
    };
  }
  return { parts: [callee], make: ([whole]) => whole as Expression };
}

export function newCall(node: ts.NewExpression, making: Making): Call {
  const callee = making.expression(node.expression);
  return {
    ...callOf(node, callee, node.arguments ?? [], making),
    constructs: true,
  };
}

/** The tag gets the list of texts first, and then each value. */
export function tagged(
  node: ts.TaggedTemplateExpression,
  making: Making,
): Call {
  const { template } = node;
  const isPlain = ts.isNoSubstitutionTemplateLiteral(template);
  const spans = isPlain ? [] : [...template.templateSpans];
  const texts = isPlain
    ? [template]
    : [template.head, ...spans.map((span) => span.literal)];
  const call = callOf(
    node,
    making.expression(withoutTypes(node.tag)),
    spans.map(({ expression }) => expression),
    making,
  );
  const list: Expression = {
    kind: "list",
    ...making.at(template),
    is: "list",
    items: texts.map((one) => literal(one, making, "text", one.text)),
  };
  return {
    ...call,
    args: [passed(template, list, making), ...call.args],
    writtenAs: "template",
  };
}
