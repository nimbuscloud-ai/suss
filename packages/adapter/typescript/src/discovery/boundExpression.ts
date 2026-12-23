/**
 * An expression, with the calls that give the parameters in it their
 * values.
 *
 * A project's `Api = (path) => Controller(`api/${path}`)` gives the
 * framework a different path for each class that applies it. The path is
 * written once, in the wrapper, so a reader needs the class's own call
 * beside it to tell which one it is.
 */

import { type CallExpression, Node } from "ts-morph";

import { force, record, text, type Value } from "@suss/values";

import { evaluatedValue, evaluatedValueThrough } from "../values/evaluator.js";
import { declaredParameters } from "../values/lowering.js";
import { couldNameAValue, functionValueOf } from "./resolveValue.js";
import { parameterBinding } from "./shared.js";

import type { ParameterDeclaration } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

export interface BoundExpression {
  node: Node;
  /** Innermost first: the first one runs the function `node` is written in, the next runs the function that call is written in. */
  calls: readonly CallExpression[];
}

/** What the expression comes to for its own calls. `given` takes a value in place of each node it lists. */
export function boundValue(
  { node, calls }: BoundExpression,
  resolution: ResolutionStore | undefined,
  given: readonly (readonly [Node, Value])[] = [],
): Value {
  if (calls.length === 0 && given.length === 0) {
    return evaluatedValue(node, resolution);
  }

  const classes = calls
    .flatMap((call) => call.getArguments())
    .flatMap((argument) => classByName(argument, resolution));
  const read = evaluatedValueThrough(
    node,
    calls,
    resolution,
    new Map([...classes, ...given]),
  );
  return read === null ? evaluatedValue(node, resolution) : force(read);
}

/** A class passed as an argument, as a value whose `name` can be read, for `Controller(entity.name)`. */
function classByName(
  argument: Node,
  resolution: ResolutionStore | undefined,
): [Node, Value][] {
  const passed = couldNameAValue(argument)
    ? (resolution?.resolveWrittenClass(argument) ?? undefined)
    : undefined;
  const name = Node.isClassDeclaration(passed) ? passed.getName() : undefined;
  return name === undefined
    ? []
    : [[argument, record([["name", text(name)]], true)]];
}

/**
 * What the caller wrote for the parameter an expression is, or the
 * parameter's default when the caller leaves it out. Null when it has no
 * default either. An expression that is no parameter comes back as it is.
 */
export function passedFor(
  expression: BoundExpression,
  resolution: ResolutionStore | undefined,
): BoundExpression | null {
  const passed = passedParameter(expression, resolution);
  if (passed === null || passed.parameter.isRestParameter()) {
    return expression;
  }

  const [argument] = passed.from;
  if (argument !== undefined) {
    return Node.isSpreadElement(argument.node)
      ? expression
      : passedFor(argument, resolution);
  }
  return passed.default === null
    ? null
    : { node: passed.default, calls: expression.calls };
}

/**
 * A call's arguments as whoever passed them wrote them, with undefined
 * where nobody passed one. A rest parameter spread into the call gives
 * every argument it collected.
 */
export function boundArguments(
  call: CallExpression,
  calls: readonly CallExpression[],
  resolution: ResolutionStore | undefined,
): (BoundExpression | undefined)[] {
  return call.getArguments().flatMap((node) => {
    const collected = Node.isSpreadElement(node)
      ? passedParameter({ node: node.getExpression(), calls }, resolution)
      : null;
    return collected?.parameter.isRestParameter()
      ? collected.from.map((one) => passedFor(one, resolution) ?? undefined)
      : [passedFor({ node, calls }, resolution) ?? undefined];
  });
}

interface PassedParameter {
  parameter: ParameterDeclaration;
  default: Node | null;
  /** The arguments the call passed from the parameter's position on. */
  from: BoundExpression[];
}

/** The parameter an expression is, when it is one its innermost call gives a value for. */
function passedParameter(
  { node, calls }: BoundExpression,
  resolution: ResolutionStore | undefined,
): PassedParameter | null {
  const [call, ...outer] = calls;
  const parameter = call === undefined ? null : parameterBinding(node);
  // A destructured name is one field of what the caller passed.
  if (
    call === undefined ||
    parameter === null ||
    !Node.isIdentifier(parameter.getNameNode())
  ) {
    return null;
  }

  const called = functionValueOf(call.getExpression(), resolution);
  const position = called?.getParameters().indexOf(parameter) ?? -1;
  const args = call.getArguments();
  // Nothing says how many arguments a spread before this one passes.
  const spreadBefore = args.slice(0, position).some(Node.isSpreadElement);
  if (called === null || position === -1 || spreadBefore) {
    return null;
  }
  return {
    parameter,
    default:
      declaredParameters(called).find((one) => one.position === position)
        ?.default ?? null,
    from: args.slice(position).map((one) => ({ node: one, calls: outer })),
  };
}
