/**
 * Where each step of a function counts on a path. This is the one place
 * that decides whether a path that passes a step's statement ran the step.
 * A path did, unless the step is on the right of a `&&`, in a goroutine or
 * in a deferred call. A path past a loop doesn't say how often its body
 * ran. In all of those the step may have happened, so it leaves the status
 * and the fields it can change in doubt. A call of a function the reader
 * followed is the exception on the right of a `&&`, where each path's own
 * tests decide.
 */

import { FUNCTION_TYPES } from "../facts/names.js";
import { handedOver } from "./builderSteps.js";
import { testsBefore } from "./shortCircuit.js";
import { changedBy, hasSent } from "./state.js";
import { OWN_VALUE, variableNameIn } from "./values.js";

import type { IdSet, RawTerminal } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { PlacedStep } from "./builderSteps.js";
import type { FollowedRead, Step } from "./state.js";

/** When a node runs, on a path that passes the statement it is written in. */
export type RunsWhen =
  | "always"
  | "after tests"
  | "maybe"
  | "beside"
  | "leaving";

/** The field a node can be in without running each time its statement does, by the type of what it is in. */
const MAY_RUN_IN: Readonly<Record<string, string>> = {
  expression_case: "value",
  communication_case: "communication",
  for_clause: "update",
};

/** The statements that run the call written in them some other time, after they have worked out what it is passed. */
const CALLED_LATER: Record<string, RunsWhen> = {
  go_statement: "beside",
  defer_statement: "leaving",
};

export function runsWhen(node: GoNode): RunsWhen {
  const called = CALLED_LATER[node.parent?.type ?? ""];
  if (called !== undefined && node.type === "call_expression") {
    return called;
  }
  for (let at = node; at.parent !== null; at = at.parent) {
    const { type } = at.parent;
    if (type in MAY_RUN_IN && MAY_RUN_IN[type] === at.fieldName) {
      return "maybe";
    }

    if (type === "statement_list" || FUNCTION_TYPES.has(type)) {
      break;
    }
  }
  return testsBefore(node).length > 0 ? "after tests" : "always";
}

const IN_PLACE: ReadonlySet<RunsWhen> = new Set(["always", "after tests"]);

/** Whether a node that runs does so where it is written, once a path is at its statement. */
export function runsInPlace(node: GoNode): boolean {
  return IN_PLACE.has(runsWhen(node));
}

/** The parts of a loop's header that run once, before the first pass. */
const RUNS_ONCE: ReadonlySet<string> = new Set(["initializer", "right"]);

/** The loops of the function that can run the node more than once. */
export function loopsAround(node: GoNode, fn: GoNode): GoNode[] {
  const loops: GoNode[] = [];
  let isOnce = false;
  for (
    let at = node;
    at.parent !== null && at.parent.id !== fn.id;
    at = at.parent
  ) {
    const { type } = at.parent;
    if (type === "for_clause" || type === "range_clause") {
      isOnce = RUNS_ONCE.has(at.fieldName ?? "");
    }

    if (type === "for_statement") {
      loops.push(...(isOnce ? [] : [at.parent]));
      isOnce = false;
    }
  }
  return loops;
}

const JUMPS = ["break_statement", "continue_statement", "goto_statement"];

function jumps(node: GoNode): boolean {
  return node.descendantsOfType(JUMPS).length > 0;
}

/**
 * Whether a path can run the node and go on past `around`, or into its
 * next pass, before the function leaves. `http.Error(w, "no", 400)` with
 * a `return` after it can't. The list `around` is itself isn't asked.
 */
export function canGoOnPast(
  node: GoNode,
  around: GoNode,
  exits: IdSet<GoNode>,
): boolean {
  for (
    let at: GoNode = node;
    at.parent !== null && at.parent.id !== around.id;
    at = at.parent
  ) {
    const next = whatEndsTheList(at, exits);
    if (next !== null) {
      return next === "jumps";
    }
  }
  return true;
}

/**
 * How the list a statement is in ends after it: with a statement that
 * leaves the function, or with one that can jump. Null when no statement
 * up to `end` does either.
 */
export function whatEndsTheList(
  statement: GoNode,
  exits: IdSet<GoNode>,
  end: number = Number.POSITIVE_INFINITY,
): "leaves" | "jumps" | null {
  if (statement.parent?.type !== "statement_list") {
    return null;
  }
  const next = statement.parent.namedChildren.find(
    (one) =>
      one.startIndex >= statement.startIndex &&
      one.endIndex <= end &&
      (exits.has(one) || jumps(one)),
  );
  if (next === undefined) {
    return null;
  }
  return exits.has(next) ? "leaves" : "jumps";
}

/** How a path ends that leaves nothing for its caller to send: with a response, or by handing the request on. */
const RESPONDS: ReadonlySet<RawTerminal["kind"]> = new Set([
  "response",
  "delegate",
]);

/** Whether calling the function can send a response, set a status, or hand the request on. */
export function canSend({ read }: FollowedRead): boolean {
  return (
    read.ended.some(({ terminal }) => RESPONDS.has(terminal.kind)) ||
    read.returned.some(({ ending }) => ending.state.marks.length > 0)
  );
}

type InDoubt = {
  readonly [Kind in Step["kind"]]: (
    step: Extract<Step, { kind: Kind }>,
    node: GoNode,
  ) => Step[];
};

const itself = (step: Step): Step[] => [step];

const unread = (_step: Step, node: GoNode): Step[] => [
  { kind: "unread", call: node },
];

const IN_DOUBT: InDoubt = {
  status: unread,
  responded: unread,
  unread: itself,
  stopped: () => [{ kind: "stopped", isSure: false }],
  made: unsettled,
  copied: unsettled,
  lost: itself,
  pointedTo: itself,
  set: unsettled,
  called: (step, node) => {
    const { call, handed } = step.followed;
    // The paths of the function that responded don't say what they did to the builders it was given.
    return canSend(step.followed)
      ? [...handedOver(call, handed), ...unsettled(step, node)]
      : unsettled(step, node);
  },
  deferred: ({ steps }, node) => [
    { kind: "deferred", steps: steps.flatMap((step) => inDoubt(step, node)) },
  ],
};

/** What is left of a step written at `node`, on a path that may have run it. */
export function inDoubt(step: Step, node: GoNode): Step[] {
  // The table gives each kind the step of that kind, which TypeScript can't follow through the lookup.
  return (IN_DOUBT[step.kind] as (step: Step, node: GoNode) => Step[])(
    step,
    node,
  );
}

/**
 * What is left of a step that only some of the paths to a place ran, in a
 * function whose paths aren't listed. A call can send a response on some
 * of its paths and leave it alone on the others. The first ones end at
 * the call, where they are listed, so any path past it still has its
 * response to send.
 */
export function onSomePaths(step: Step, node: GoNode): Step[] {
  return step.kind === "called" && endsWhereItSends(step.followed)
    ? unsettled(step, node)
    : inDoubt(step, node);
}

function endsWhereItSends({ call, read }: FollowedRead): boolean {
  const cameBack = read.returned.map(({ ending }) => ending.state.marks);
  return (
    runsInPlace(call) &&
    read.failed.length === 0 &&
    cameBack.some((marks) => marks.length === 0) &&
    cameBack.every((marks) => marks.length === 0 || hasSent(marks))
  );
}

/** Steps that leave each field this one can change unsettled, with the code that changes it as the text. A variable has its name. */
function unsettled(step: Step, node: GoNode): Step[] {
  return changedBy(step).map(({ id, field }) => {
    if (field === null) {
      return { kind: "lost", id };
    }
    const text = field === OWN_VALUE ? variableNameIn(id) : node.text;
    return { kind: "set", id, field, value: { kind: "unsettled", text } };
  });
}

/** What a goroutine may do, which it can still do after the statements below it. */
function beside(step: Step, node: GoNode): Step[] {
  const writes = changedBy(step).flatMap(({ id, field }): Step[] =>
    field === null ? [] : [{ kind: "pointedTo", id, field }],
  );
  return [...inDoubt(step, node), ...writes];
}

/** A deferred status is worked out where the `defer` is, and is sure to be set. Anything else a deferred call reads can change before it runs. */
function leaving(step: Step, node: GoNode): Step[] {
  const steps = step.kind === "status" ? [step] : inDoubt(step, node);
  return [{ kind: "deferred", steps }];
}

const PLACED: Record<RunsWhen, (step: Step, node: GoNode) => Step[]> = {
  always: itself,
  "after tests": (step, node) =>
    step.kind === "called" ? [step] : inDoubt(step, node),
  maybe: inDoubt,
  beside,
  leaving,
};

/**
 * The steps a step of the function leaves on a path: at the statement it
 * is in, and at each loop it may have run in before.
 */
export function placedSteps(
  { node, step }: PlacedStep<Step>,
  fn: GoNode,
  exits: IdSet<GoNode>,
  runs: RunsWhen = runsWhen(node),
): PlacedStep<Step>[] {
  const here = PLACED[runs](step, node);
  const past = loopsAround(node, fn)
    .filter((loop) => canGoOnPast(node, loop, exits))
    .flatMap((loop) =>
      here
        .flatMap((one) => inDoubt(one, node))
        .map((one) => ({ node: loop, step: one })),
    );
  return [...here.map((one) => ({ node, step: one })), ...past];
}
