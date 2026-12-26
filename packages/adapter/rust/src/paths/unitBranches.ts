/**
 * The branches of a unit on a Rust function, one per path to each place
 * the function ends, and the parts every unit's branches are made of.
 *
 * Rust hands a failure back as a value, `Err(..)` or `None`, and leaves
 * the function with it at a `?`. A caller in another language would see
 * an exception there, so a path that ends in a failure is a throw, and so
 * is a panic. A value suss can't tell the outcome of is a plain return.
 */

import { returnsValue } from "./lowering.js";
import { rawConditionOf } from "./predicates.js";
import { firstLineOf, lastLineOf } from "./syntax.js";

import type { Predicate } from "@suss/behavioral-ir";
import type {
  ConditionInfo,
  RawBranch,
  RawCondition,
  RawTerminal,
} from "@suss/extractor";
import type { RustNode } from "../parser.js";
import type { RustBodyPaths, RustExitPaths } from "./bodyPaths.js";

type Lines = RawTerminal["location"];

export function linesOf(node: RustNode): Lines {
  return { start: firstLineOf(node), end: lastLineOf(node) };
}

export function terminalOf(
  kind: RawTerminal["kind"],
  location: Lines,
  parts: Partial<RawTerminal> = {},
): RawTerminal {
  return {
    kind,
    statusCode: null,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location,
    ...parts,
  };
}

export function branchOf(
  terminal: RawTerminal,
  conditions: readonly RawCondition[],
): RawBranch {
  return {
    conditions: [...conditions],
    terminal,
    effects: [],
    location: terminal.location,
    isDefault: conditions.length === 0,
  };
}

/** What a path that panics ends in. */
export function panicAt(location: Lines): RawTerminal {
  return terminalOf("throw", location, { exceptionType: "panic" });
}

/** The conditions of a path, each read into a predicate where it can be. */
export function conditionsRead(
  path: readonly ConditionInfo<RustNode>[],
  predicateOf: (node: RustNode) => Predicate,
): RawCondition[] {
  return path.map((one) => rawConditionOf(one, predicateOf));
}

/**
 * The paths off the end of a function's body. Rust compiles no such path
 * for a `fn` that returns a value, so one found there is a path the
 * lowering couldn't rule out, and is left out.
 */
export function pathsOffTheEnd(
  fn: RustNode,
  paths: RustBodyPaths,
): RustBodyPaths["fallthrough"] {
  return fn.type === "function_item" && returnsValue(fn)
    ? []
    : paths.fallthrough;
}

function terminalAt({ exit, outcome }: RustExitPaths): RawTerminal {
  const location = linesOf(exit.node);
  if (exit.kind === "panic") {
    return panicAt(location);
  }
  return outcome === "fails"
    ? terminalOf("throw", location, { exceptionType: "Err" })
    : terminalOf("return", location);
}

/** One branch per path to each place the function ends. */
export function functionBranches(
  fn: RustNode,
  paths: RustBodyPaths,
  predicateOf: (node: RustNode) => Predicate,
): RawBranch[] {
  const ending = paths.exits.flatMap((at) => {
    const loopAround = at.placement?.loopAround;
    return at.paths.map((path) => ({
      ...branchOf(terminalAt(at), conditionsRead(path, predicateOf)),
      ...(loopAround === undefined ? {} : { loopAround }),
    }));
  });
  const end = lastLineOf(fn);
  const offTheEnd = pathsOffTheEnd(fn, paths).map((path) =>
    branchOf(
      terminalOf("return", { start: end, end }),
      conditionsRead(path, predicateOf),
    ),
  );
  const branches = [...ending, ...offTheEnd];
  return branches.length === 0
    ? [branchOf(terminalOf("return", linesOf(fn)), [])]
    : branches;
}
