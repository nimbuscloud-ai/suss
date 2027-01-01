/**
 * The branches of a unit on a Go function, one per path to each place the
 * function ends.
 */

import { scalarOf } from "@suss/values";

import { evaluatedValue } from "../values/evaluator.js";
import { linesOf } from "./syntax.js";

import type { Database } from "@suss/datalog";
import type { RawBranch, RawCondition, RawTerminal } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { GoBodyPaths } from "./bodyPaths.js";
import type { GoExit, GoExitKind } from "./exits.js";

const TERMINAL_KINDS: Record<GoExitKind, RawTerminal["kind"]> = {
  return: "return",
  panic: "throw",
  fatal: "exit",
  processExit: "exit",
};

/** The code a process exits with: 1 for a `log.Fatal` call, and what `os.Exit` is passed. */
const EXIT_CODES: Record<
  GoExitKind,
  (exit: GoExit, db: Database) => RawTerminal["statusCode"]
> = {
  return: () => null,
  panic: () => null,
  fatal: () => ({ type: "literal", value: 1 }),
  processExit: (exit, db) =>
    exit.code === null ? null : exitCodeOf(exit.code, db),
};

function exitCodeOf(code: GoNode, db: Database): RawTerminal["statusCode"] {
  const value = scalarOf(evaluatedValue(code, db));
  return typeof value === "number"
    ? { type: "literal", value }
    : { type: "dynamic", sourceText: code.text };
}

function terminalAt(
  kind: RawTerminal["kind"],
  location: { start: number; end: number },
  statusCode: RawTerminal["statusCode"] = null,
): RawTerminal {
  return {
    kind,
    statusCode,
    body: null,
    exceptionType: null,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location,
  };
}

function branchOf(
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

/**
 * One branch per path to each place the function ends. A function with
 * no results also returns off the end of its body. Go compiles no path
 * off the end of a function with results, so for one of those such a
 * path is one the lowering could not rule out, and gives no branch.
 */
export function functionBranches(
  fn: GoNode,
  paths: GoBodyPaths | null,
  db: Database,
): RawBranch[] {
  const whole = linesOf(fn);
  const ending = (paths?.exits ?? []).flatMap(
    ({ exit, paths: each, placement }) => {
      const terminal = terminalAt(
        TERMINAL_KINDS[exit.kind],
        linesOf(exit.statement),
        EXIT_CODES[exit.kind](exit, db),
      );
      const loopAround = placement?.loopAround;
      return each.map((path) => ({
        ...branchOf(terminal, path.unitConditions),
        ...(path.outcome === "fails" || path.outcome === "unsettled"
          ? { mayReturnFailure: true as const }
          : {}),
        ...(loopAround === undefined ? {} : { loopAround }),
      }));
    },
  );
  const end = { start: whole.end, end: whole.end };
  const offTheEnd =
    paths === null || fn.childForFieldName("result") !== null
      ? []
      : paths.fallthroughConditions.map((conditions) =>
          branchOf(terminalAt("return", end), conditions),
        );
  const branches = [...ending, ...offTheEnd];
  return branches.length === 0
    ? [branchOf(terminalAt("return", whole), [])]
    : branches;
}
