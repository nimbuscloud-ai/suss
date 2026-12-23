/**
 * One branch per place a function body ends, with the conditions that
 * gate it. The shared path engine enumerates the paths. This module lowers
 * the Python body for it and turns each path back into a `RawBranch`.
 *
 * The caller decides what each terminal means through `branchOf`. A
 * return in a route responds, and a return in a dependency hands the
 * request on to the handler.
 */

import {
  carryRethrows,
  effectsFiringOn,
  enumerateWithCalls,
  skippedBy,
  withSettledCondition,
} from "@suss/extractor";

import { children, NodeMap, NodeSet } from "../ast.js";
import { catchersIn, handlersIn, rethrownTry } from "../caughtBy.js";
import { guardInputs } from "../provenance.js";
import { lowerPythonBody } from "./lowering.js";
import { type GuardInputs, operandsOf, predicateOf } from "./predicates.js";
import { settledConditionOf } from "./settledConditions.js";
import {
  type StatusWrite,
  statusSetLastOn,
  statusSetSomewhere,
} from "./statusWrites.js";

import type { Predicate, RaisedClass } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  BranchOnPath,
  CaughtThrow,
  ConditionInfo,
  KeepsArms,
  PlacedEffect,
  RawBranch,
  RawCondition,
  RawEffect,
  RawTerminal,
  Reading,
  SettledCondition,
  TerminalPlacement,
} from "@suss/extractor";
import type { HandlersIn } from "../caughtBy.js";
import type { PyNode } from "../parser.js";
import type { RaisedResponse } from "./raisedResponses.js";

export type InvocationEffect = Extract<RawEffect, { type: "invocation" }>;

/** One place a body ends: a return, a raise, or a call that hands the request on to what the function wraps. */
export type BodyTerminal =
  | { type: "return"; statement: PyNode }
  | {
      type: "raise";
      statement: PyNode;
      terminal: RawTerminal;
      raised?: RaisedClass | undefined;
    }
  | { type: "continuation"; statement: PyNode };

/** Everything about a branch except the conditions and the effects on the path that reaches it. */
export type TerminalBranch = Pick<RawBranch, "terminal" | "location"> &
  Partial<
    Pick<RawBranch, "statusCodeReading" | "bodyShapeReading" | "handedError">
  >;

/**
 * Every `return` written in this function's own body. A nested function's
 * returns belong to that function, so the walk stops at one.
 */
export function returnStatements(
  node: PyNode | null,
  found: PyNode[] = [],
): PyNode[] {
  for (const child of children(node)) {
    if (child.type === "function_definition" || child.type === "lambda") {
      continue;
    }
    if (child.type === "return_statement") {
      found.push(child);
    }
    returnStatements(child, found);
  }
  return found;
}

/** Every terminal the body writes, in the order they are written. */
export function bodyTerminals(
  body: PyNode | null,
  raised: readonly RaisedResponse[],
  continuations: readonly PyNode[] = [],
): BodyTerminal[] {
  // `return await call_next(request)` both hands on and returns. It counts
  // as a continuation, because the request goes on to the handler.
  const handsOn = new NodeSet(continuations);
  const found: BodyTerminal[] = [
    ...returnStatements(body)
      .filter((statement) => !handsOn.has(statement))
      .map((statement): BodyTerminal => ({ type: "return", statement })),
    ...raised.map(
      (response): BodyTerminal => ({
        type: "raise",
        statement: response.statement,
        terminal: response.terminal,
        raised: response.raised,
      }),
    ),
    ...continuations.map(
      (statement): BodyTerminal => ({ type: "continuation", statement }),
    ),
  ];
  return found.sort((a, b) => a.statement.startIndex - b.statement.startIndex);
}

export interface EnumerateBodyOptions {
  body: PyNode | null;
  terminals: readonly BodyTerminal[];
  raised: readonly RaisedResponse[];
  effects: readonly PlacedEffect<InvocationEffect>[];
  branchOf: (terminal: BodyTerminal) => TerminalBranch;
  /** What a path that runs off the end of the body does. When unset, those paths are dropped. */
  fallthrough?: TerminalBranch;
  /** The same for a body whose paths suss couldn't read, where the run may never get to the end. `fallthrough` when unset. */
  fallthroughUnproven?: () => TerminalBranch;
  /** The project's facts, so a condition over a named constant reads the value that constant was written as. */
  facts?: Database | undefined;
  /** What a condition reads at a node, where the caller knows more than the node says. */
  known?: GuardInputs;
  /** The tests whose arms stay separate branches after they rejoin. */
  keepsArms?: KeepsArms<PyNode>;
  /** Whether what a `return` gives back is a test to list both ways through. It also has to keep its arms. */
  splitsOnReturned?: ((value: PyNode) => boolean) | undefined;
  /** Calls to read the paths to, each as a branch that ends in `ending`, the way a hand-off to a helper is read. */
  pathsToCalls?: readonly { call: PyNode; ending: TerminalBranch }[];
  /** The statuses the body sets on response objects before it returns. */
  statusWrites?: readonly StatusWrite[];
  /**
   * The objects whose status a terminal sends when one was set on its
   * path, or the path off the end when `terminal` is null. Empty for a
   * terminal that always sends its own.
   */
  sendsStatusOf?: (terminal: BodyTerminal | null) => readonly string[];
}

/**
 * The input each subject of a body's conditions reads, asked once for
 * every path. The body's function is the unit whose parameters count.
 */
function conditionInputs(
  pathSets: ReadonlyArray<readonly ConditionInfo<PyNode>[][]>,
  options: EnumerateBodyOptions,
): GuardInputs | undefined {
  const unit = options.body?.parent ?? null;
  if (options.facts === undefined || unit === null) {
    return undefined;
  }
  const operands = pathSets.flatMap((paths) =>
    paths.flatMap((path) =>
      path.flatMap((condition) =>
        condition.expression === null ? [] : operandsOf(condition.expression),
      ),
    ),
  );
  return operands.length === 0
    ? options.known
    : new Map([
        ...(options.known ?? []),
        ...guardInputs(operands, { facts: options.facts, unit }),
      ]);
}

/** The class a branch raises and the handlers it is written under. */
function underHandlers(
  found: BodyTerminal,
  handlers: HandlersIn | null,
): Pick<RawBranch, "raised" | "caughtBy"> {
  if (found.type !== "raise" || found.raised === undefined) {
    return {};
  }
  const caughtBy = handlers?.around(found.statement) ?? [];
  return {
    raised: found.raised,
    ...(caughtBy.length === 0 ? {} : { caughtBy: [caughtBy] }),
  };
}

/** Which objects' status a terminal sends, and the marks each path to it passed. */
interface StatusSent {
  on: readonly string[];
  passed: readonly (readonly PyNode[])[];
}

const NOTHING_SENT: StatusSent = { on: [], passed: [] };

/** The branch with the status its path set last, when it set one on what the terminal sends. */
function withStatusSet(
  branch: TerminalBranch,
  reading: Reading<number> | null,
): TerminalBranch {
  if (reading === null) {
    return branch;
  }
  const { statusDoubt: _ofTheOldStatus, ...terminal } = branch.terminal;
  return {
    ...branch,
    terminal,
    statusCodeReading: { ...branch.statusCodeReading, reading },
  };
}

/** One branch per path to each terminal, and one per path off the end when the caller says what that does. */
export function enumerateBodyBranches(
  options: EnumerateBodyOptions,
): RawBranch[] {
  const statements = options.terminals.map((found) => found.statement);
  // A raise statement ends the unit by itself. A declared status call or a
  // continuation ends it through a call, which the lowering would otherwise
  // treat as an ordinary step in the body.
  const continuations = options.terminals
    .filter((found) => found.type === "continuation")
    .map((found) => found.statement);
  const leavesByCall = new NodeSet([
    ...options.raised
      .filter((response) => response.thrownByCall)
      .map((response) => response.statement),
    ...continuations,
  ]);
  const returnsWhen = new NodeMap<Predicate>();
  for (const { statement, unless } of options.raised) {
    if (unless !== undefined) {
      returnsWhen.set(statement, unless);
    }
  }
  const { keepsArms } = options;
  const calls = options.pathsToCalls ?? [];
  const writes = options.statusWrites ?? [];
  const handlers =
    options.body === null ? null : handlersIn(options.body, options.facts);
  const catchers =
    handlers === null
      ? undefined
      : catchersIn(
          handlers,
          options.facts,
          options.raised,
          new NodeSet(continuations),
        );
  const enumerated = enumerateWithCalls({
    body: options.body,
    own: statements,
    calls: calls.map(({ call }) => call),
    marks: writes.map((write) => write.node),
    lower: (terminals) =>
      lowerPythonBody(options.body, terminals, leavesByCall, catchers, {
        mayReturn: returnsWhen,
        onTest: keepsArms,
        onReturned: options.splitsOnReturned,
      }),
    keepsArms:
      keepsArms === undefined
        ? undefined
        : (condition) => returnsWhen.has(condition) || keepsArms(condition),
  });
  const writesAt = new Map<number, StatusWrite[]>();
  writes.forEach((write, index) => {
    const key = enumerated.markKeys[index];
    if (key !== undefined) {
      writesAt.set(key.id, [...(writesAt.get(key.id) ?? []), write]);
    }
  });
  const sendsStatusOf = options.sendsStatusOf ?? (() => []);
  const pathsRead = enumerated.degraded === null;
  const statusSetOn = (sent: StatusSent, at: number) =>
    pathsRead
      ? statusSetLastOn(sent.passed[at] ?? [], writesAt, sent.on)
      : statusSetSomewhere(writes, sent.on);

  const inputs = conditionInputs(
    [...enumerated.byTerminal.values(), enumerated.fallthrough],
    options,
  );
  const settled = new Map<number, SettledCondition | null>();
  const conditionOf = (condition: ConditionInfo<PyNode>): RawCondition => {
    const expression = condition.expression;
    const raw: RawCondition = {
      sourceText: condition.sourceText,
      structured:
        expression === null
          ? null
          : (returnsWhen.get(expression) ??
            predicateOf(expression, options.facts, inputs)),
      polarity: condition.polarity,
      source: condition.source,
    };
    return withSettledCondition(raw, expression?.id ?? null, settled, () =>
      expression === null
        ? null
        : settledConditionOf(expression, options.facts),
    );
  };
  const branches: BranchOnPath<PyNode | null>[] = [];
  const push = (
    branch: TerminalBranch,
    terminal: PyNode | null,
    paths: readonly ConditionInfo<PyNode>[][],
    caughtThrows: readonly (readonly CaughtThrow<PyNode>[])[],
    placement: TerminalPlacement | undefined,
    sent: StatusSent = NOTHING_SENT,
  ): void => {
    const loopAround = placement?.loopAround;
    for (const [at, path] of paths.entries()) {
      const conditions: RawCondition[] = path.map(conditionOf);
      const caught = caughtThrows[at] ?? [];
      const ending = {
        ...withStatusSet(branch, statusSetOn(sent, at)),
        conditions,
        ...(loopAround === undefined ? {} : { loopAround }),
        ...skippedBy(caught),
      };
      branches.push({
        branch: {
          ...ending,
          effects: effectsFiringOn<RawEffect>(options.effects, ending),
          isDefault: path.length === 0,
        },
        terminal,
        caughtThrows: caught,
      });
    }
  };
  const pathsTo = (key: PyNode) => ({
    paths: enumerated.byTerminal.get(key),
    caughtThrows: enumerated.caughtThrows.get(key) ?? [],
  });

  for (const found of options.terminals) {
    const { paths, caughtThrows } = pathsTo(found.statement);
    if (paths !== undefined) {
      push(
        { ...options.branchOf(found), ...underHandlers(found, handlers) },
        found.statement,
        paths,
        caughtThrows,
        enumerated.placement.get(found.statement),
        {
          on: sendsStatusOf(found),
          passed: enumerated.marks.get(found.statement) ?? [],
        },
      );
    }
  }
  const offTheEnd = pathsRead
    ? options.fallthrough
    : (options.fallthroughUnproven?.() ?? options.fallthrough);
  if (offTheEnd !== undefined) {
    push(
      offTheEnd,
      null,
      enumerated.fallthrough,
      enumerated.fallthroughCaughtThrows,
      undefined,
      { on: sendsStatusOf(null), passed: enumerated.fallthroughMarks },
    );
  }
  calls.forEach(({ ending }, index) => {
    const key = enumerated.keys[index];
    const { paths, caughtThrows } =
      key === undefined ? { paths: undefined, caughtThrows: [] } : pathsTo(key);
    // A call's ending can be filed under a raise's statement, and is not that raise.
    if (key !== undefined && paths !== undefined) {
      push(ending, null, paths, caughtThrows, enumerated.placement.get(key));
    }
  });
  return carryRethrows(branches, (terminal) =>
    terminal === null ? undefined : rethrownTry(terminal, options.facts),
  );
}
