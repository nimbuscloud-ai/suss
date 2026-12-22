/**
 * Reads one function's body: where its steps run, the paths to each
 * response and each return, and what a path has done by then. It follows
 * a call through `scope.follow`, and never reads another function itself.
 */

import {
  enumerateWithCalls,
  IdMap,
  IdSet,
  reachingEnd,
  sharedGatingConditions,
  splitAtHandOffs,
  unmodeledFlowCondition,
} from "@suss/extractor";

import { heldAt, heldInLocal, joined } from "../builders.js";
import { parameterNamesIn } from "../facts/names.js";
import { unitConditionReader } from "../paths/bodyPaths.js";
import { goExitsOf } from "../paths/exits.js";
import { lowerGoBody } from "../paths/lowering.js";
import { predicateOf } from "../paths/predicates.js";
import {
  askAboutCallsOf,
  bareTerminal,
  linesOf,
  ownCalls,
  runsLater,
  statusWritesIn,
  terminalCallsIn,
} from "../terminals.js";
import { builderStepsIn, parameterStepsIn } from "./builderSteps.js";
import { loopsAround, noteFieldTest } from "./fieldTests.js";
import {
  handOffOf,
  landedBranches,
  landingOn,
  stateAfter,
  stepsUntil,
} from "./landings.js";
import { changedBy, idByCaller, isRead, withoutCopies } from "./state.js";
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
import type { GoStatusWrite, GoTerminalCall } from "../terminals.js";
import type { PlacedStep } from "./builderSteps.js";
import type { Landing, OnPath } from "./landings.js";
import type {
  BodyRead,
  Ending,
  Followed,
  FollowingScope,
  Mark,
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

export function readBody(scope: FollowingScope): BodyRead {
  const { fn, run } = scope;
  askAboutCallsOf(run, scope.file, fn);
  const terminals = firstPerStatement(terminalCallsIn(scope));
  const writes = statusWritesIn(scope);
  const reserved = new IdSet([
    ...terminals.flatMap((one) => [one.call, one.matched]),
    ...writes.map((one) => one.call),
  ]);
  const exits = goExitsOf(fn, scope.names);
  const followed = ownCalls(fn)
    .filter((call) => !reserved.has(call))
    .flatMap((call) => scope.follow(call) ?? []);
  const handOffs = followed
    .filter(isRead)
    .flatMap((one) => {
      const handOff = handOffOf(one);
      return handOff === null ? [] : [{ ...handOff, followed: one }];
    })
    .sort((one, other) => evaluationOrder(one.call, other.call));
  const written: PlacedStep<Step>[] = [
    ...writes.map((one) => ({ node: one.call, step: stepOfStatus(one) })),
    ...terminals
      .filter((one) => !endsItsPath(one))
      .map((one) => ({ node: one.call, step: { kind: "responded" } as const })),
    ...followed.map((one) => ({ node: one.call, step: stepOfCall(one) })),
    ...parameterStepsIn(scope),
    ...builderStepsIn(scope),
  ];
  const placed = [...written, ...loopSteps(written, fn)].sort((one, other) =>
    evaluationOrder(one.node, other.node),
  );
  const ownStatements = [
    ...new IdSet([
      ...terminals.map((one) => one.statement),
      ...exits.map((exit) => exit.statement),
    ]),
  ].sort((one, other) => one.startIndex - other.startIndex);
  const endsByCall = new IdSet([
    ...terminals.filter(endsItsPath).map((one) => one.statement),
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
  const stepsAt = new IdMap<GoNode, Step[]>();
  placed.forEach((one, index) => {
    const key = enumerated.markKeys[index];
    if (key !== undefined) {
      stepsAt.set(key, [...(stepsAt.get(key) ?? []), one.step]);
    }
  });
  const unfollowed = unfollowedFlow(enumerated.lowered);
  // Where no path says it passed a step, what the step changes is unsettled from the start.
  const isPlaced = unfollowed === null && enumerated.degraded === null;
  const atStart = placed
    .filter((_, index) => !isPlaced || enumerated.markKeys[index] === undefined)
    .flatMap(unsettledBy);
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
  const conditionsOf = (path: PathsTo["paths"][number]): RawCondition[] =>
    path.map((info) => {
      const condition = readCondition(info);
      noteFieldTest(condition, info.expression, scope, placed);
      return condition;
    });
  const conditionsAt = (
    path: PathsTo["paths"][number],
    { cameBackWhen }: PathState,
  ): RawCondition[] => [...conditionsOf(path), ...cameBackWhen];
  const placedIn = (node: GoNode | null): Pick<RawBranch, "loopAround"> => {
    const loopAround =
      node === null ? undefined : enumerated.placement.get(node)?.loopAround;
    return loopAround === undefined ? {} : { loopAround };
  };
  // What a body whose paths weren't followed has still done by a node.
  const stepsRunBy = (at: GoNode | null): Step[] => {
    const hasRun = (statement: GoNode) =>
      hasRunBy(at, statement, fn, enumerated.lowered.gotoLabels);
    return [
      ...writes
        .filter(({ call }) => hasRun(call.parent ?? call))
        .map(stepOfStatus),
      ...terminals
        .filter((one) => endsItsPath(one) && hasRun(one.statement))
        .map(() => ({ kind: "responded" }) as const),
    ];
  };
  // A path that sent a response earlier sends nothing more. The steps a
  // terminal's own statement takes count as passed, so its own is left out.
  const onPaths = (at: GoNode | null): PathAt[] => {
    const { paths, marks } = pathsTo(at);
    const certain = isPlaced ? [] : stepsRunBy(at);
    return paths.flatMap((path, index) => {
      const passed = (marks[index] ?? []).flatMap((key) =>
        (stepsAt.get(key) ?? []).filter(
          (step) => key.id !== at?.id || step.kind !== "responded",
        ),
      );
      const steps = [...certain, ...passed];
      const state = steps.some((step) => step.kind === "responded")
        ? null
        : stateAfter([...atStart, ...steps], scope);
      return state === null
        ? []
        : [{ conditions: conditionsAt(path, state), state }];
    });
  };

  const sendingAt = idMapOf(terminals.map((one) => [one.statement, one]));
  const exitAt = idMapOf(exits.map((exit) => [exit.statement, exit]));
  const own: RawBranch[] = [];
  const returnedAt = (statement: GoNode | null, at: GoNode): Returned[] =>
    onPaths(statement).map(({ conditions, state }) => ({
      branch: {
        ...branchOf(conditions, bareTerminal("return", at), at),
        ...placedIn(statement),
      },
      ending: { statement, at, state },
    }));
  const returned: Returned[] = [];
  for (const statement of ownStatements) {
    const sends = sendingAt.get(statement);
    const exit = exitAt.get(statement);
    if (sends !== undefined) {
      own.push(
        ...onPaths(statement).map(({ conditions, state }) => ({
          ...branchOf(conditions, terminalOn(state, sends, scope), sends.call),
          ...placedIn(statement),
        })),
      );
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

  // A call past what the lowering placed has no key, and no path reaches it.
  const pathsToHandOff = handOffs.map((_, index): PathsTo => {
    const key = enumerated.keys[index];
    return key === undefined ? { paths: [], marks: [] } : pathsTo(key);
  });
  const landings: Landing[] = [];
  const reaching = pathsToHandOff.flatMap(({ paths, marks }, index) => {
    const { site, followed: one } = handOffs[
      index
    ] as (typeof handOffs)[number];
    return paths.flatMap((path, at): OnPath[] => {
      const steps = (marks[at] ?? []).flatMap(
        (node) => stepsAt.get(node) ?? [],
      );
      const state = stateAfter([...atStart, ...stepsUntil(steps, one)], scope);
      if (state === null) {
        return [];
      }
      landings.push(landingOn(one, state, scope));
      return [
        {
          conditions: conditionsAt(path, state),
          ...reachingEnd(site),
          effects: [],
          ...placedIn(enumerated.keys[index] ?? null),
          isDefault: false,
          landing: landings.length - 1,
        },
      ];
    });
  });
  const sites = handOffs.map(({ site }, index) => ({
    ...site,
    preconditions: sharedGatingConditions(
      pathsToHandOff[index]?.paths ?? [],
      (expression) => predicateOf(expression, run.db),
    ),
  }));
  const endings = new Map(returned.map((one) => [one.branch.terminal, one]));
  const split = splitAtHandOffs(
    [...own, ...returned.map((one) => one.branch), ...reaching],
    sites,
  );
  const returnStatements = exits.flatMap((exit) =>
    exit.kind === "return" ? [exit.statement] : [],
  );
  const results = resultsIn(returnStatements, scope);
  const made = madeIn(placed);
  const givenBack = new Set(results.flatMap(buildersIn));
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
    ended: withoutCopies(
      landedBranches(
        split.filter((branch) => !endings.has(branch.terminal)),
        landings,
        scope,
      ),
    ),
    returned: split.flatMap((branch) => {
      const one = endings.get(branch.terminal);
      return one === undefined
        ? []
        : [{ branch, ending: endingFor(one.ending) }];
    }),
    results,
    made: new Set([...made].filter((id) => givenBack.has(id))),
  };
}

/** The ids of the builders a result is or has in a field. */
function buildersIn(held: Held | null): string[] {
  return held?.kind === "builder"
    ? [held.id, ...[...held.keeps.values()].flatMap(buildersIn)]
    : [];
}

/** Orders two nodes of one function by which runs first: the one written before, or the inner one of two that end together. */
function evaluationOrder(one: GoNode, other: GoNode): number {
  return one.endIndex - other.endIndex || other.startIndex - one.startIndex;
}

/** A status a deferred call sets comes after the others, so where it is written it only puts them in doubt. */
function stepOfStatus({ call, status, sends }: GoStatusWrite): Mark {
  return runsLater(call)
    ? { kind: "unread", call }
    : { kind: "status", first: status, last: status, sends, at: call };
}

/**
 * Whether a statement has run by the time a later node does, whatever path
 * led there, for a body whose paths suss didn't follow. That is true of an
 * earlier statement of a block around the node, unless a `goto` can land
 * between the two. A null node is the end of the function.
 */
function hasRunBy(
  at: GoNode | null,
  statement: GoNode,
  fn: GoNode,
  gotoLabels: readonly GoNode[],
): boolean {
  const { parent: list, endIndex } = statement;
  const from = at === null ? fn.endIndex : at.startIndex;
  const isAround =
    at === null
      ? list?.parent?.parent?.id === fn.id
      : from >= endIndex && at.endIndex <= (list?.endIndex ?? endIndex);
  const isLandedIn = gotoLabels.some(
    (label) =>
      label.parent?.id === list?.id &&
      label.startIndex >= endIndex &&
      label.startIndex <= from,
  );
  return isAround && !isLandedIn;
}

function stepOfCall(followed: Followed): Step {
  return isRead(followed)
    ? { kind: "called", followed }
    : { kind: "unread", call: followed.call };
}

/** A response written as a statement of its own ends the path there, and one written in a header or an assignment is remembered. */
function endsItsPath(terminal: GoTerminalCall): boolean {
  return terminal.statement.type === "expression_statement";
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

/** The first terminal written in each statement, since a path ends at the first response it sends. */
function firstPerStatement(
  terminals: readonly GoTerminalCall[],
): GoTerminalCall[] {
  const seen = new IdSet<GoNode>();
  return terminals.filter((one) => {
    const first = !seen.has(one.statement);
    seen.add(one.statement);
    return first;
  });
}

function idMapOf<V>(entries: readonly [GoNode, V][]): IdMap<GoNode, V> {
  const map = new IdMap<GoNode, V>();
  for (const [node, value] of entries) {
    map.set(node, value);
  }
  return map;
}

/** Every builder the steps make in this function, by the ids it uses. */
function madeIn(placed: readonly PlacedStep<Step>[]): Set<string> {
  return new Set(
    placed.flatMap(({ step }) => {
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

/**
 * What a loop's body can change, placed at the loop itself. A path past
 * the loop doesn't say how often the body ran, so from there on a field
 * the body sets is one suss can't settle.
 */
function loopSteps(
  placed: readonly PlacedStep<Step>[],
  fn: GoNode,
): PlacedStep<Step>[] {
  return placed.flatMap((one) => {
    const steps = unsettledBy(one);
    const loops = steps.length === 0 ? [] : loopsAround(one.node, fn);
    return loops.flatMap((node) => steps.map((step) => ({ node, step })));
  });
}

/** Steps that leave each field this one can change unsettled. */
function unsettledBy({ node, step }: PlacedStep<Step>): Step[] {
  return changedBy(step).map(({ id, field }) =>
    field === null
      ? { kind: "lost", id }
      : {
          kind: "set",
          id,
          field,
          value: { kind: "unsettled", text: node.text },
        },
  );
}
