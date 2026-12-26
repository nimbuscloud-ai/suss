/**
 * Reads one function's body: the paths to each response and each return,
 * and what a path has done by then. It follows a call through
 * `scope.follow`, and never reads another function itself.
 */

import {
  enumerateWithCalls,
  IdMap,
  IdSet,
  reachingEnd,
  splitAtHandOffs,
  unmodeledFlowCondition,
} from "@suss/extractor";

import { heldAt, heldInLocal, joined } from "../builders.js";
import { parameterNamesIn } from "../facts/names.js";
import { unitConditionReader } from "../paths/bodyPaths.js";
import { goExitsOf } from "../paths/exits.js";
import { lowerGoBody } from "../paths/lowering.js";
import { askAboutCallsOf, bareTerminal, linesOf } from "../terminals.js";
import {
  bodyStepsOf,
  endsItsPath,
  evaluationOrder,
  isRecovering,
} from "./bodySteps.js";
import { buildersIn } from "./builderSteps.js";
import {
  mayRecover,
  resultsAt,
  testedValues,
  withErrorLast,
} from "./callResults.js";
import { noteWhereWritten, withoutCopies } from "./conditions.js";
import {
  errorReturnedAt,
  noFailuresSeen,
  noteSentAfter,
  onlyFailed,
  whenSent,
  withFailures,
} from "./failures.js";
import { isErrorOf, noteFieldTest } from "./fieldTests.js";
import {
  canFail,
  handOffOf,
  landedBranches,
  landingOn,
  stateAfter,
  stateLeaving,
  stateOnceReturned,
  withMayFail,
} from "./landings.js";
import { canPanicAfterSending } from "./panics.js";
import { inDoubt } from "./placing.js";
import { decidedOn } from "./shortCircuit.js";
import {
  AT_START,
  hasSent,
  idByCaller,
  noteReadBack,
  withMark,
} from "./state.js";
import { statusVariablesOf } from "./values.js";
import {
  isWithinStatementOf,
  jumpsBackTo,
  stepsWithoutPaths,
} from "./withoutPaths.js";
import { terminalOn } from "./written.js";

import type {
  ConditionInfo,
  RawBranch,
  RawCondition,
  RawTerminal,
} from "@suss/extractor";
import type { Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoLowering } from "../paths/lowering.js";
import type {
  FieldsReadBack,
  GoResponseScope,
  GoTerminalCall,
} from "../terminals.js";
import type { PlacedStep } from "./builderSteps.js";
import type { TestedValue } from "./callResults.js";
import type { Failure } from "./failures.js";
import type {
  BodyRead,
  CalledStep,
  Ending,
  FollowedRead,
  FollowingScope,
  PathState,
  Returned,
  Step,
} from "./state.js";

/** One path to a place that hasn't sent a response yet, and what it did on the way. */
interface PathAt {
  readonly conditions: RawCondition[];
  readonly state: PathState;
  /** The responses on the way that failed, by the path's own tests. */
  readonly failures: readonly Failure[];
  readonly tested: readonly TestedValue[];
}

/** A branch that ends in the function, and the call that sent it when that call can fail before the status is sent. */
interface SentAt {
  readonly branch: RawBranch;
  readonly by: GoNode | null;
}

/** What a path is being followed to, besides a place in the function. */
interface Reaching {
  readonly sends?: (step: Step) => boolean;
  readonly after?: CalledStep["after"];
  readonly returning?: GoNode | null;
}

/** The paths to one place, and the nodes with steps each passed, at the same index. */
interface PathsTo {
  readonly paths: readonly (readonly ConditionInfo<GoNode>[])[];
  readonly marks: readonly (readonly GoNode[])[];
}

/** One condition reader for every function of a run, so a helper read for each of its callers reads its conditions once. */
const conditionReaders = new WeakMap<
  GoRun["db"],
  ReturnType<typeof unitConditionReader>
>();

function conditionReaderOf(run: GoRun): ReturnType<typeof unitConditionReader> {
  const known = conditionReaders.get(run.db);
  if (known !== undefined) {
    return known;
  }
  const reader = unitConditionReader(run.db);
  conditionReaders.set(run.db, reader);
  return reader;
}

const PANICKED_AFTER =
  "a panic can come after another status is sent, and then this one isn't";

export function readBody(scope: FollowingScope): BodyRead {
  const { fn, run } = scope;
  askAboutCallsOf(run, scope.file, fn);
  const exits = goExitsOf(fn, scope.names);
  const steps = bodyStepsOf(scope, exits);
  const { sending, placed } = steps;
  const handOffs = steps.calls
    .flatMap((one) => {
      const handOff = handOffOf(one);
      return handOff === null ? [] : [{ ...handOff, called: one }];
    })
    .sort((one, other) => evaluationOrder(one.call, other.call));
  const ownStatements = [
    ...new IdSet([
      ...sending.map((one) => one.statement),
      ...exits.map((exit) => exit.statement),
    ]),
  ].sort((one, other) => one.startIndex - other.startIndex);
  const endsByCall = new IdSet([
    ...sending.filter(endsItsPath).map((one) => one.statement),
    ...exits
      .filter((exit) => exit.kind !== "return")
      .map((exit) => exit.statement),
  ]);
  const enumerated = enumerateWithCalls({
    body: fn.childForFieldName("body"),
    own: ownStatements,
    calls: handOffs.map((one) => one.call),
    marks: placed.map((one) => one.node),
    lower: (asked) => lowerGoBody(fn, { terminals: asked, endsByCall }),
  });
  const unfollowed = unfollowedFlow(enumerated.lowered);
  const isFollowed = unfollowed === null && enumerated.degraded === null;
  const stepsAt = new IdMap<GoNode, Step[]>();
  const unplaced: Step[] = [];
  placed.forEach(({ node, step }, index) => {
    const key = enumerated.markKeys[index];
    if (key === undefined) {
      // No path says it passed this one, so any of them may have.
      unplaced.push(...inDoubt(step, node));
      return;
    }
    // Dead code gets the key of a statement around it, which paths pass without running the step.
    const steps = isWithinStatementOf(node, key) ? [step] : inDoubt(step, node);
    stepsAt.set(key, [...(stepsAt.get(key) ?? []), ...steps]);
  });
  const { gotoLabels } = enumerated.lowered;
  const body = {
    fn,
    exits: new IdSet(exits.map(({ statement }) => statement)),
    gotoLabels,
    jumpsBack: jumpsBackTo(gotoLabels, fn),
  };
  /** The steps a path took, up to the step that got it to `at` when it stops there. */
  const stepsTo = (
    at: GoNode | null,
    passed: readonly GoNode[],
    isLast: (step: Step) => boolean,
  ): readonly Step[] => {
    const taken = isFollowed
      ? [...unplaced, ...passed.flatMap((key) => stepsAt.get(key) ?? [])]
      : stepsWithoutPaths(at, placed, body);
    const last = taken.map(isLast).lastIndexOf(true);
    return last === -1 ? taken : taken.slice(0, last);
  };
  const pathsTo = (node: GoNode | null): PathsTo => {
    if (unfollowed !== null) {
      return {
        paths: [[unmodeledFlowCondition<GoNode>(unfollowed)]],
        marks: [[]],
      };
    }
    return node === null
      ? { paths: enumerated.fallthrough, marks: enumerated.fallthroughMarks }
      : {
          paths: enumerated.byTerminal.get(node) ?? [],
          marks: enumerated.marks.get(node) ?? [],
        };
  };
  const readCondition = conditionReaderOf(run);
  const conditionOf = (info: ConditionInfo<GoNode>): RawCondition => {
    const condition = readCondition(info);
    noteWhereWritten(condition, info, scope);
    noteFieldTest(condition, info.expression, scope, placed);
    return condition;
  };
  const conditionsAt = (
    path: PathsTo["paths"][number],
    { cameBackWhen }: PathState,
  ): RawCondition[] => [...path.map(conditionOf), ...cameBackWhen];
  const placedIn = (node: GoNode | null): Pick<RawBranch, "loopAround"> => {
    const loopAround =
      node === null ? undefined : enumerated.placement.get(node)?.loopAround;
    return loopAround === undefined ? {} : { loopAround };
  };
  /**
   * The paths to `at`. `sends` picks out the step that responds there, and
   * `after` is what that step's own statement tests before it. The error
   * `returning` gives back counts as a failure.
   */
  const onPaths = (
    at: GoNode | null,
    { sends = () => false, after = [], returning = null }: Reaching = {},
  ): PathAt[] => {
    const { paths, marks } = pathsTo(at);
    return paths.flatMap((toStatement, index) => {
      const path = [...toStatement, ...after];
      const passed = stepsTo(at, marks[index] ?? [], sends);
      const { steps: taken, failures } = withFailures(
        decidedOn(path, passed, conditionOf),
        path,
        scope,
        returning,
      );
      const tested = testedValues(path);
      const steps = taken.map((step) =>
        step.kind === "called" ? { ...step, tested } : step,
      );
      // A path that sent a response earlier sends nothing more.
      const state = steps.some(({ kind }) => kind === "responded")
        ? null
        : stateAfter(steps, scope);
      return state === null
        ? []
        : [{ conditions: conditionsAt(path, state), state, failures, tested }];
    });
  };

  const sendingAt = idMapOf(sending.map((one) => [one.statement, one]));
  const exitAt = idMapOf(exits.map((exit) => [exit.statement, exit]));
  const seen = noFailuresSeen();
  const own: SentAt[] = [];
  const returnedOn = (
    { conditions, state, tested }: PathAt,
    statement: GoNode | null,
  ): Returned => {
    const at = statement ?? fn;
    const known = { tested, byCall: state.gaveBack };
    return {
      gives: statement === null ? [] : resultsAt(statement, scope, known),
      branch: {
        ...branchOf(conditions, bareTerminal("return", at), at),
        ...placedIn(statement),
      },
      ending: { statement, at, state: stateLeaving(state, scope) },
    };
  };
  const returned: Returned[] = [];
  const failed: Returned[] = [];
  const afterFailure: { one: Returned; failures: readonly Failure[] }[] = [];
  const isHandedUp = (statement: GoNode | null): statement is GoNode =>
    scope.hasCaller &&
    statement !== null &&
    errorReturnedAt(statement) !== null;
  const noteReturned = (statement: GoNode | null) => {
    for (const path of onPaths(statement)) {
      const one = returnedOn(path, statement);
      if (!onlyFailed(one.ending.state, path.failures)) {
        noteSentAfter(seen, path.failures);
        returned.push(one);
        continue;
      }

      if (!isHandedUp(statement)) {
        afterFailure.push({ one, failures: path.failures });
      }
    }
  };
  const noteFailed = (statement: GoNode) => {
    for (const path of onPaths(statement, { returning: statement })) {
      const one = returnedOn(path, statement);
      if (onlyFailed(one.ending.state, path.failures)) {
        path.failures.forEach(({ call }) => seen.returned.add(call));
        const error = errorReturnedAt(statement);
        const isTheError = path.failures.some(
          ({ call }) => error !== null && isErrorOf(error, call),
        );
        failed.push(
          isTheError ? { ...one, gives: withErrorLast(one.gives) } : one,
        );
      }
    }
  };
  /** What a path that got to a terminal has done by the time it responds. */
  const stateSending = (
    { call, isError, unsure }: GoTerminalCall,
    reached: PathState,
  ): PathState => {
    const state =
      isError === true ? stateOnceReturned(reached, scope) : reached;
    return unsure === undefined
      ? state
      : withMark(state, { kind: "unread", call, why: unsure });
  };
  for (const statement of ownStatements) {
    const sends = sendingAt.get(statement);
    const exit = exitAt.get(statement);
    if (sends !== undefined) {
      const itself: Reaching = {
        sends: (step) =>
          (step.kind === "responded" || step.kind === "unread") &&
          step.call.id === sends.call.id,
      };
      for (const path of onPaths(statement, itself)) {
        noteSentAfter(seen, path.failures);
        const state = stateSending(sends, path.state);
        const branch = {
          ...branchOf(
            path.conditions,
            terminalOn(state, sends, scope),
            sends.call,
          ),
          ...placedIn(statement),
        };
        const isFinal = sends.isError === true || hasSent(state.marks);
        own.push({ branch, by: isFinal ? null : sends.call });
      }
    }

    if (exit?.kind === "return" && isHandedUp(statement)) {
      noteFailed(statement);
    }

    if (sends !== undefined && sends.unsure === undefined) {
      continue;
    }

    if (exit?.kind === "return") {
      noteReturned(statement);
      continue;
    }

    if (exit !== undefined) {
      const terminal = bareTerminal(
        exit.kind === "panic" ? "throw" : "exit",
        statement,
      );
      for (const { conditions, failures } of onPaths(statement)) {
        noteSentAfter(seen, failures);
        const branch = branchOf(conditions, terminal, statement);
        own.push({ branch: { ...branch, ...placedIn(statement) }, by: null });
      }
    }
  }
  noteReturned(null);

  const canPanicLate = canPanicAfterSending(steps.written, scope.names);
  const beforeCall = (one: FollowedRead, state: PathState): PathState =>
    canPanicLate && isRecovering(one)
      ? withMark(state, { kind: "unread", call: one.call, why: PANICKED_AFTER })
      : state;
  // The split is given one call at a time, since a path's state already says what the calls before it did.
  const endedAtCalls = handOffs.flatMap(({ site, call, called }, index) => {
    const key = enumerated.keys[index];
    if (key === undefined || !isWithinStatementOf(call, key)) {
      return [];
    }
    const { followed, after } = called;
    const itself: Reaching = {
      sends: (step) => step.kind === "called" && step.followed === followed,
      after,
    };
    return onPaths(key, itself).flatMap((path) => {
      const { conditions, state, failures } = path;
      const landing = landingOn(called, beforeCall(followed, state), scope);
      const reaching: RawBranch = {
        conditions,
        ...reachingEnd(site),
        effects: [],
        ...placedIn(key),
        isDefault: false,
      };
      const split = splitAtHandOffs([reaching], [site]);
      const landed = landedBranches(split, landing, scope);
      if (landed.length > 0) {
        noteSentAfter(seen, failures);
      }
      return landed.map((branch): SentAt => {
        const isFinal = !canFail(branch) || hasSent(state.marks);
        return { branch, by: isFinal ? null : call };
      });
    });
  });
  const isListed = ({ failures }: { failures: readonly Failure[] }) =>
    failures.some(({ call }) => seen.sentAfter.has(call));
  returned.push(...afterFailure.filter(isListed).map(({ one }) => one));
  const unlisted = afterFailure
    .filter((one) => !isListed(one))
    .map(({ one }) => one.gives);
  // An empty list says nothing of any result, so it fits whatever a caller tests.
  const isWhole = isFollowed && !mayRecover(scope);
  const ended = [...endedAtCalls, ...own].map(({ branch, by }): RawBranch => {
    const tests = by === null ? [] : whenSent(seen, by);
    const conditions = conditionsAt(tests, AT_START);
    const mayFail = by !== null && seen.returned.has(by);
    return withMayFail(
      tests.length === 0
        ? branch
        : {
            ...branch,
            conditions: [...branch.conditions, ...conditions],
            isDefault: false,
          },
      mayFail,
    );
  });
  const returnStatements = exits.flatMap((exit) =>
    exit.kind === "return" ? [exit.statement] : [],
  );
  const results = resultsIn(returnStatements, scope);
  const made = madeIn(steps.written);
  const givenBack = new Set(results.flatMap((one) => buildersIn(one)));
  const isGoneAfter = (id: string) =>
    scope.passed.has(id) ||
    statusVariablesOf(scope).has(id) ||
    (made.has(id) && !givenBack.has(id));
  const endingFor = ({ state, ...ending }: Ending): Ending => ({
    ...ending,
    state: {
      ...state,
      fields: new Map([...state.fields].filter(([id]) => !isGoneAfter(id))),
    },
  });
  const leaving = ({ ending, ...rest }: Returned): Returned => ({
    ...rest,
    ending: endingFor(ending),
  });
  return {
    scope,
    ended: withoutCopies(ended),
    returned: returned.map(leaving),
    failed: failed.map(leaving),
    unlisted: isWhole ? unlisted : [...unlisted, []],
    results,
    made: new Set([...made].filter((id) => givenBack.has(id))),
    readBack: readBackIn(steps.written, scope),
    canPanicLate,
  };
}

/** The fields the function or one it calls stored a value in and read back, once its paths have been read. */
function readBackIn(
  steps: readonly PlacedStep<Step>[],
  scope: GoResponseScope,
): FieldsReadBack {
  const readBack: FieldsReadBack = new Map(scope.readBack);
  for (const { step } of steps) {
    if (step.kind === "called") {
      for (const [id, fields] of step.followed.read.readBack) {
        noteReadBack(readBack, idByCaller(id, step.followed), fields);
      }
    }
  }
  return readBack;
}

/** Why the lowering's paths aren't followed, or null when they are. Each place then gets one path under that reason. */
function unfollowedFlow(lowered: GoLowering): string | null {
  if (lowered.unplacedBreaks.length > 0) {
    return "a break that ends a switch from where its case cannot be followed";
  }

  if (lowered.gotoLabels.length > 0) {
    return "a goto, whose paths past its label are not followed here";
  }
  return null;
}

function branchOf(
  conditions: RawCondition[],
  terminal: RawTerminal,
  at: GoNode,
): RawBranch {
  return {
    conditions,
    terminal,
    effects: [],
    location: linesOf(at),
    isDefault: conditions.length === 0,
  };
}

function idMapOf<V>(entries: readonly [GoNode, V][]): IdMap<GoNode, V> {
  const map = new IdMap<GoNode, V>();
  for (const [node, value] of entries) {
    map.set(node, value);
  }
  return map;
}

/** Every builder the steps make in this function, by the ids it uses. */
function madeIn(steps: readonly PlacedStep<Step>[]): Set<string> {
  return new Set(
    steps.flatMap(({ step }) => {
      if (step.kind === "called") {
        const { copied, read } = step.followed;
        return [...copied, ...read.made].map((id) =>
          idByCaller(id, step.followed),
        );
      }

      if (step.kind === "made") {
        return [step.id];
      }
      return step.kind === "copied" ? [step.to] : [];
    }),
  );
}

/** Which results the function gives back the response object, the next handler or a builder in, from every return it writes. A `nil` says nothing. */
function resultsIn(
  statements: readonly GoNode[],
  scope: FollowingScope,
): (Held | null)[] {
  const each = statements.map((statement) => {
    const values = statement.namedChildren.find(
      (child) => child.type === "expression_list",
    )?.namedChildren;
    if (values === undefined) {
      return parameterNamesIn(scope.fn.childForFieldName("result")).map(
        (name) => heldInLocal(name, scope),
      );
    }
    const [only] = values;
    return values.length === 1 && only?.type === "call_expression"
      ? (scope.resultsOf?.(only) ?? [])
      : values.map((value) =>
          value.type === "nil" ? undefined : heldAt(value, scope),
        );
  });
  const width = Math.max(0, ...each.map((values) => values.length));
  return Array.from({ length: width }, (_, at) =>
    joined(
      each.flatMap((values) => {
        const held = values[at];
        return held === undefined ? [] : [held];
      }),
    ),
  );
}
