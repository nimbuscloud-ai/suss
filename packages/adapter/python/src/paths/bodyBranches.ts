/**
 * One branch per place a function body ends, with the conditions that
 * gate it. The shared path engine enumerates the paths, and this module
 * turns each one into a `RawBranch`.
 *
 * The caller decides what each terminal means through `branchOf`. A
 * return in a route responds, and a return in a dependency hands the
 * request on to the handler.
 */

import {
  carryRethrows,
  effectsFiringOn,
  pathsThatRespond,
  pathsToNodes,
  rawConditionOf,
  skippedBy,
  withSettledCondition,
} from "@suss/extractor";

import { children, NodeMap, NodeSet } from "../ast.js";
import { catchesIn, handlersIn, rethrownTry } from "../caughtBy.js";
import { guardInputs } from "../provenance.js";
import {
  type GuardInputs,
  operandsOf,
  predicateOf,
  predicateOfBothSides,
} from "./predicates.js";
import { settledConditionOf } from "./settledConditions.js";
import { bodyWithNodes } from "./statementsIn.js";
import { endingCallIn } from "./statusCalls.js";
import {
  type StatusWrite,
  statusSetLastOn,
  statusSetSomewhere,
} from "./statusWrites.js";
import { placeOfTest } from "./testPlaces.js";

import type { Predicate, RaisedClass } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  BranchOnPath,
  CaughtThrow,
  ConditionInfo,
  KeepsArms,
  PathTarget,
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
import type { EndingCall } from "./bodyQuestions.js";
import type { InvocationSite } from "./effects.js";
import type { RaisedResponse } from "./raisedResponses.js";

export type InvocationEffect = Extract<RawEffect, { type: "invocation" }>;

/** A call that hands the request on, and the statement it is written in. */
export interface Continuation {
  statement: PyNode;
  call: PyNode;
}

/** One place a body ends: a return, a raise, or a call that hands the request on to what the function wraps. */
export type BodyTerminal =
  | { type: "return"; statement: PyNode }
  | {
      type: "raise";
      statement: PyNode;
      terminal: RawTerminal;
      raised?: RaisedClass | undefined;
      raisedAtCalls?: true | undefined;
    }
  | ({ type: "continuation" } & Continuation);

/** What the engine finds the paths to. */
type End = PathTarget<PyNode, PyNode>;

/** A body ends at the call that hands the request on, before the rest of its statement runs. */
const endOf = (found: BodyTerminal): PyNode =>
  found.type === "continuation" ? found.call : found.statement;

/** Everything about a branch except the conditions and the effects on the path that reaches it. */
export type TerminalBranch = Pick<RawBranch, "terminal" | "location"> &
  Partial<
    Pick<
      RawBranch,
      "statusCodeReading" | "bodyShapeReading" | "handedError" | "endedBy"
    >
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
  continuations: readonly Continuation[] = [],
): BodyTerminal[] {
  // `return await call_next(request)` both hands on and returns. It counts
  // as a continuation, because the request goes on to the handler.
  const handsOn = new NodeSet(continuations.map((one) => one.statement));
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
        raisedAtCalls: response.raisedAtCalls,
      }),
    ),
    ...continuations.map(
      (one): BodyTerminal => ({ type: "continuation", ...one }),
    ),
  ];
  return found.sort((a, b) => a.statement.startIndex - b.statement.startIndex);
}

export interface EnumerateBodyOptions {
  body: PyNode;
  terminals: readonly BodyTerminal[];
  raised: readonly RaisedResponse[];
  effects: readonly InvocationSite[];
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
  const unit = options.body.parent;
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

/** The class a branch raises, or that it ends at a call which does, and the handlers it is written under. */
function underHandlers(
  found: BodyTerminal,
  handlers: HandlersIn,
): Pick<RawBranch, "raised" | "raisedAtCalls" | "caughtBy"> {
  if (found.type !== "raise") {
    return {};
  }
  const { raised, raisedAtCalls } = found;
  if (raised === undefined && raisedAtCalls === undefined) {
    return {};
  }
  const caughtBy = handlers.around(found.statement);
  return {
    ...(raised === undefined ? {} : { raised }),
    ...(raisedAtCalls === undefined ? {} : { raisedAtCalls }),
    ...(caughtBy.length === 0 ? {} : { caughtBy: [caughtBy] }),
  };
}

/** The effect of the call a path ends at, when that call always raises. */
function endingEffect(
  found: BodyTerminal,
  sites: readonly InvocationSite[],
): Pick<RawBranch, "endedBy"> {
  if (found.type !== "raise" || found.raisedAtCalls === undefined) {
    return {};
  }
  const call = endingCallIn(found.statement);
  const site = sites.find((one) => one.call.id === call.id);
  return site === undefined ? {} : { endedBy: site.effect };
}

/** Which objects' status a terminal sends, and the marks each path to it passed. */
interface StatusSent {
  on: readonly string[];
  passed: readonly (readonly End[])[];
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
  const { body } = options;
  const returnsWhen = new NodeMap<Predicate>();
  for (const { statement, unless } of options.raised) {
    if (unless !== undefined) {
      returnsWhen.set(statement, unless);
    }
  }
  const { keepsArms } = options;
  const calls = options.pathsToCalls ?? [];
  const writes = options.statusWrites ?? [];
  const handlers = handlersIn(body, options.facts);
  const enumerated = pathsToNodes(
    bodyWithNodes(body, {
      endings: endingsOf(options),
      splits: { onTest: keepsArms, onReturned: options.splitsOnReturned },
      catches: catchesIn(handlers, options.facts, options.raised),
    }),
    {
      ends: options.terminals.map(endOf),
      calls: calls.map(({ call }) => call),
      marks: writes.map((write) => write.node),
      keepsArms:
        keepsArms === undefined
          ? undefined
          : (condition) => returnsWhen.has(condition) || keepsArms(condition),
    },
  );
  const writesAt = new Map<End, StatusWrite[]>();
  writes.forEach((write, index) => {
    const end = enumerated.markEnds[index] ?? null;
    if (end !== null) {
      writesAt.set(end, [...(writesAt.get(end) ?? []), write]);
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
    const read =
      expression !== null && keepsArms?.(expression) === true
        ? predicateOfBothSides
        : predicateOf;
    const raw = rawConditionOf(
      condition,
      expression === null
        ? null
        : (returnsWhen.get(expression) ??
            read(expression, options.facts, inputs)),
      placeOfTest,
    );
    return withSettledCondition(raw, expression?.id ?? null, settled, () =>
      expression === null
        ? null
        : settledConditionOf(expression, options.facts),
    );
  };
  const branches: BranchOnPath<End | null>[] = [];
  const push = (
    branch: TerminalBranch,
    terminal: PyNode | null,
    paths: readonly ConditionInfo<PyNode>[][],
    caughtThrows: readonly (readonly CaughtThrow<End>[])[],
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
  const pathsTo = (end: End) => ({
    paths: enumerated.byTerminal.get(end),
    caughtThrows: enumerated.caughtThrows.get(end) ?? [],
  });

  for (const found of options.terminals) {
    const end = endOf(found);
    const { paths, caughtThrows } = pathsTo(end);
    if (paths !== undefined) {
      push(
        {
          ...options.branchOf(found),
          ...underHandlers(found, handlers),
          ...endingEffect(found, options.effects),
        },
        end,
        paths,
        caughtThrows,
        enumerated.placement.get(end),
        {
          on: sendsStatusOf(found),
          passed: enumerated.marks.get(end) ?? [],
        },
      );
    }
  }
  const offTheEnd = pathsRead
    ? options.fallthrough
    : (options.fallthroughUnproven?.() ?? options.fallthrough);
  if (offTheEnd !== undefined) {
    const paths =
      offTheEnd.terminal.kind === "response"
        ? pathsThatRespond(enumerated)
        : enumerated;
    push(
      offTheEnd,
      null,
      paths.fallthrough,
      paths.fallthroughCaughtThrows ?? [],
      undefined,
      { on: sendsStatusOf(null), passed: paths.fallthroughMarks },
    );
  }
  calls.forEach(({ ending }, index) => {
    const end = enumerated.callEnds[index] ?? null;
    const { paths, caughtThrows } =
      end === null ? { paths: undefined, caughtThrows: [] } : pathsTo(end);
    // A raise in the call's statement has a branch of its own.
    if (end !== null && paths !== undefined) {
      push(ending, null, paths, caughtThrows, enumerated.placement.get(end));
    }
  });
  return carryRethrows(branches, (terminal) =>
    terminal === null || "kind" in terminal
      ? undefined
      : rethrownTry(terminal, options.facts),
  );
}

/**
 * The calls a path goes no further than. A `raise` ends one by itself, and
 * a call is an ordinary step in the body unless the caller says so.
 */
function endingsOf({ raised, terminals }: EnumerateBodyOptions): EndingCall[] {
  return [
    ...raised
      .filter((response) => response.thrownByCall)
      .map(
        ({ statement, unless }): EndingCall => ({
          call: endingCallIn(statement),
          exit: "throw",
          ...(unless === undefined
            ? {}
            : {
                unless: { sourceText: statement.text, expression: statement },
              }),
        }),
      ),
    ...terminals.flatMap((found): EndingCall[] =>
      found.type === "continuation"
        ? [{ call: found.call, exit: "return" }]
        : [],
    ),
  ];
}
