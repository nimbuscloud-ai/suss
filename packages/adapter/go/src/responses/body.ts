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
import { noteWhereWritten, withoutCopies } from "./conditions.js";
import { needsFailure, noteFieldTest } from "./fieldTests.js";
import {
  handOffOf,
  landedBranches,
  landingOn,
  stateAfter,
  stateLeaving,
} from "./landings.js";
import { canPanicAfterSending } from "./panics.js";
import { inDoubt } from "./placing.js";
import { idByCaller, noteReadBack, withMark } from "./state.js";
import { isWithinStatementOf, stepsWithoutPaths } from "./withoutPaths.js";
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
import type { FieldsReadBack, GoResponseScope } from "../terminals.js";
import type { PlacedStep } from "./builderSteps.js";
import type {
  BodyRead,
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

const DROPPED =
  "the error is returned to code that may not return it unchanged, and then this status isn't sent";

const MAY_HAVE_SENT =
  "the response before it failed, and suss can't tell whether that was after its status was sent";

export function readBody(scope: FollowingScope): BodyRead {
  const { fn, run } = scope;
  askAboutCallsOf(run, scope.file, fn);
  const exits = goExitsOf(fn, scope.names);
  const steps = bodyStepsOf(scope, exits);
  const { sending, placed } = steps;
  const handOffs = steps.calls
    .flatMap((one) => {
      const handOff = handOffOf(one);
      return handOff === null ? [] : [{ ...handOff, followed: one }];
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
  const body = {
    fn,
    exits: new IdSet(exits.map(({ statement }) => statement)),
    gotoLabels: enumerated.lowered.gotoLabels,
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
  const conditionsAt = (
    path: PathsTo["paths"][number],
    { cameBackWhen }: PathState,
  ): RawCondition[] => [
    ...path.map((info) => {
      const condition = readCondition(info);
      noteWhereWritten(condition, info, scope);
      noteFieldTest(condition, info.expression, scope, placed);
      return condition;
    }),
    ...cameBackWhen,
  ];
  const placedIn = (node: GoNode | null): Pick<RawBranch, "loopAround"> => {
    const loopAround =
      node === null ? undefined : enumerated.placement.get(node)?.loopAround;
    return loopAround === undefined ? {} : { loopAround };
  };
  /** The paths to `at`, where `sends` picks out the step that responds there. */
  const onPaths = (
    at: GoNode | null,
    sends: ((step: Step) => boolean) | null = null,
  ): PathAt[] => {
    const { paths, marks } = pathsTo(at);
    return paths.flatMap((path, index) => {
      const passed = stepsTo(at, marks[index] ?? [], sends ?? (() => false));
      const taken = passed.map((step): Step => {
        const hasFailed =
          sends !== null &&
          step.kind === "responded" &&
          path.some((info) => needsFailure(step.call, info, scope));
        return hasFailed
          ? { kind: "unread", call: step.call, why: MAY_HAVE_SENT }
          : step;
      });
      // A path that sent a response earlier sends nothing more.
      const state = taken.some(({ kind }) => kind === "responded")
        ? null
        : stateAfter(taken, scope);
      return state === null
        ? []
        : [{ conditions: conditionsAt(path, state), state }];
    });
  };

  const sendingAt = idMapOf(sending.map((one) => [one.statement, one]));
  const exitAt = idMapOf(exits.map((exit) => [exit.statement, exit]));
  const own: RawBranch[] = [];
  const returnedAt = (statement: GoNode | null, at: GoNode): Returned[] =>
    onPaths(statement).map(({ conditions, state }) => ({
      branch: {
        ...branchOf(conditions, bareTerminal("return", at), at),
        ...placedIn(statement),
      },
      ending: { statement, at, state: stateLeaving(state, scope) },
    }));
  const returned: Returned[] = [];
  for (const statement of ownStatements) {
    const sends = sendingAt.get(statement);
    const exit = exitAt.get(statement);
    if (sends !== undefined) {
      const isItself = (step: Step) =>
        step.kind === "responded" && step.call.id === sends.call.id;
      const stateOf = (state: PathState) =>
        sends.mayBeDropped === true
          ? withMark(state, { kind: "unread", call: sends.call, why: DROPPED })
          : state;
      own.push(
        ...onPaths(statement, isItself).map(({ conditions, state }) => ({
          ...branchOf(
            conditions,
            terminalOn(stateOf(state), sends, scope),
            sends.call,
          ),
          ...placedIn(statement),
        })),
      );
    }

    if (sends !== undefined && sends.mayBeDropped !== true) {
      continue;
    }

    if (exit?.kind === "return") {
      returned.push(...returnedAt(statement, statement));
      continue;
    }

    if (exit !== undefined) {
      const kind = exit.kind === "panic" ? "throw" : "exit";
      own.push(
        ...onPaths(statement).map(({ conditions }) => ({
          ...branchOf(conditions, bareTerminal(kind, statement), statement),
          ...placedIn(statement),
        })),
      );
    }
  }
  returned.push(...returnedAt(null, fn));

  const canPanicLate = canPanicAfterSending(steps.written, scope.names);
  const beforeCall = (one: FollowedRead, state: PathState): PathState =>
    canPanicLate && isRecovering(one)
      ? withMark(state, { kind: "unread", call: one.call, why: PANICKED_AFTER })
      : state;
  // The split is given one call at a time, since a path's state already says what the calls before it did.
  const endedAtCalls = handOffs.flatMap(({ site, call, followed }, index) => {
    const key = enumerated.keys[index];
    if (key === undefined || !isWithinStatementOf(call, key)) {
      return [];
    }
    const isItself = (step: Step) =>
      step.kind === "called" && step.followed === followed;
    return onPaths(key, isItself).flatMap(({ conditions, state }) => {
      const landing = landingOn(followed, beforeCall(followed, state), scope);
      const reaching: RawBranch = {
        conditions,
        ...reachingEnd(site),
        effects: [],
        ...placedIn(key),
        isDefault: false,
      };
      const split = splitAtHandOffs([reaching], [site]);
      return landedBranches(split, landing, scope);
    });
  });
  const returnStatements = exits.flatMap((exit) =>
    exit.kind === "return" ? [exit.statement] : [],
  );
  const results = resultsIn(returnStatements, scope);
  const made = madeIn(steps.written);
  const givenBack = new Set(results.flatMap((one) => buildersIn(one)));
  const isGoneAfter = (id: string) =>
    scope.passed.has(id) || (made.has(id) && !givenBack.has(id));
  const endingFor = ({ state, ...ending }: Ending): Ending => ({
    ...ending,
    state: {
      ...state,
      fields: new Map([...state.fields].filter(([id]) => !isGoneAfter(id))),
    },
  });
  return {
    scope,
    ended: withoutCopies([...endedAtCalls, ...own]),
    returned: returned.map(({ branch, ending }) => ({
      branch,
      ending: endingFor(ending),
    })),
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

/** Which results the function gives back the response object or a builder in, from every return it writes. A `nil` says nothing. */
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
