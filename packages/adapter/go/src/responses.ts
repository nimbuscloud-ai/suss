/**
 * What a Go handler responds with, one branch per path through its body.
 * A call a pack's terminal pattern matches ends a path with the response
 * it sends, and a path that already sent one sends nothing more. A call
 * that passes the response object to a function of the run is followed
 * into it, up to four calls deep, so `writeError(w, 400, "bad id")`
 * written as a statement keeps its status. A call that hands the object
 * to code suss can't follow leaves a path that then returns with a
 * response suss didn't read. The README's responses section says how
 * each case is read.
 */

import {
  enumerateWithCalls,
  handOffAt,
  IdMap,
  IdSet,
  MAX_HELPER_PATHS,
  reachingEnd,
  sharedGatingConditions,
  splitAtHandOffs,
  unmodeledFlowCondition,
} from "@suss/extractor";

import { factSourceOf } from "./factSource.js";
import { bodyReadingIn, unitConditionReader } from "./paths/bodyPaths.js";
import { goExitsOf } from "./paths/exits.js";
import { lowerGoBody, pathKeyOf } from "./paths/lowering.js";
import { predicateOf } from "./paths/predicates.js";
import {
  addressKey,
  askAboutCallsOf,
  bareTerminal,
  endingPattern,
  escapesIn,
  linesOf,
  objectReferredTo,
  ownCalls,
  parameterKey,
  parameterSlots,
  passedFor,
  statusDoubtOf,
  statusWritePatternsOf,
  statusWritesIn,
  terminalCallsIn,
  terminalOf,
  unitObjects,
  unreadSendTerminal,
  writtenStatusRule,
} from "./terminals.js";
import { argumentsOf } from "./values/expressions.js";

import type {
  ConditionInfo,
  HandOffCall,
  RawBranch,
  RawCondition,
  RawParameter,
  RawTerminal,
  TerminalPattern,
} from "@suss/extractor";
import type { GoNode } from "./parser.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { GoLowering } from "./paths/lowering.js";
import type {
  GoResponsePatterns,
  GoResponseScope,
  GoTerminalCall,
  PassedArgument,
  StatusCode,
  WrittenStatus,
  WrittenStatusRule,
} from "./terminals.js";

/** How many helpers deep a hand-off is followed, as in the other adapters. */
const MAX_HELPER_DEPTH = 4;

/** What the response reader needs of the unit a route serves. */
export interface GoResponseReading {
  readonly run: GoRun;
  /** The file the handler is written in. */
  readonly file: string;
  readonly patterns: GoResponsePatterns;
  /** The handler's parameters, with the roles its route gave them. */
  readonly parameters: readonly RawParameter[];
}

export interface GoResponses {
  readonly branches: RawBranch[];
  /**
   * Returns on paths that sent nothing, when the pack declares no
   * terminal for a return. A summary counts them, so a handler the pack
   * can't describe doesn't look like one that sends nothing.
   */
  readonly unmatchedReturns: number;
}

/** One branch per path through the handler, or null when the run didn't read its file. */
export function goResponseBranches(
  fn: GoNode,
  reading: GoResponseReading,
): GoResponses | null {
  const body = bodyReadingIn(reading.run, reading.file);
  if (body === null || body.functionsOf === undefined) {
    return null;
  }
  const addressed = addressesOf(reading.patterns);
  const objects = new Map(
    [...unitObjects(fn, reading.file, reading.parameters)].filter(([address]) =>
      addressed.has(address),
    ),
  );
  const scope: GoResponseScope = {
    run: reading.run,
    fn,
    file: reading.file,
    names: body.names,
    source: factSourceOf(reading.run.db),
    functionsOf: body.functionsOf,
    patterns: reading.patterns,
    objects,
    passed: new Map(),
  };
  const read = readBody(scope, { depth: 0, open: new IdSet([fn]) });
  let unmatchedReturns = 0;
  const returned = read.returned.flatMap(({ branch, ending }): RawBranch[] => {
    const terminal = unitEnding(ending, scope.patterns);
    if (terminal === null) {
      unmatchedReturns += ending.statement === null ? 0 : 1;
      return [];
    }
    return [{ ...branch, terminal }];
  });
  return { branches: [...read.ended, ...returned], unmatchedReturns };
}

/** The addresses a pack's patterns find the response object at. */
function addressesOf(patterns: GoResponsePatterns): Set<string> {
  const addresses = [
    ...patterns.terminals.map((pattern) => pattern.match),
    ...statusWritePatternsOf(patterns),
  ].flatMap((addressed) =>
    "parameterPosition" in addressed || "parameterRole" in addressed
      ? [addressKey(addressed)]
      : [],
  );
  return new Set(addresses.flatMap((one) => (one === null ? [] : [one])));
}

/** Where a path that sent no response leaves the function: a return, or the end of the body. */
interface Ending {
  /** The return statement, or null for the end of the body. */
  readonly statement: GoNode | null;
  readonly at: GoNode;
  /** The status writes and hand-offs the path passed, in order. */
  readonly passed: readonly Mark[];
}

/** What the unit sends where a path ends without a response, or null when the pack reads nothing there. */
function unitEnding(
  ending: Ending,
  patterns: GoResponsePatterns,
): RawTerminal | null {
  const unread = firstUnread(ending.passed);
  if (unread !== null) {
    return unreadSendTerminal(ending.at, unread);
  }
  const pattern = endingPattern(
    ending.statement === null ? "functionFallthrough" : "returnStatement",
    patterns,
  );
  return pattern === null
    ? null
    : terminalOf(
        pattern,
        ending.at,
        { status: null, body: null },
        writtenFor(pattern, ending.passed),
      );
}

/** A function's paths: those that end it with a response, a panic or an exit, and those that return without one. */
interface BodyRead {
  readonly ended: RawBranch[];
  readonly returned: readonly Returned[];
}

interface Returned {
  readonly branch: RawBranch;
  readonly ending: Ending;
}

interface Following {
  readonly depth: number;
  /** The functions being read on the way here, which a call back into one of them doesn't follow. */
  readonly open: IdSet<GoNode>;
}

/**
 * What a path remembers passing: a status set, a response sent where the
 * path goes on, or a hand-off to code suss didn't read. A helper can set
 * more than one status, so a status mark has the first one it set and
 * the last, and a terminal takes the one its library keeps.
 */
type Mark =
  | {
      readonly kind: "status";
      readonly first: StatusCode;
      readonly last: StatusCode;
    }
  | { readonly kind: "responded" }
  | { readonly kind: "unread"; readonly call: GoNode };

type StatusMark = Extract<Mark, { kind: "status" }>;

/** A node a path can pass, and what passing it means. */
interface Marked {
  readonly node: GoNode;
  readonly mark: Mark;
}

/** One path to a place that hasn't sent a response yet, and the marks it passed on the way. */
interface PathAt {
  readonly conditions: RawCondition[];
  readonly passed: Mark[];
}

/** What a call that passes the response object to a function does, read in that function. */
interface HandedOn {
  readonly call: GoNode;
  /** The helper's paths, when it responds on some of them. */
  readonly handOff: HandOffCall<GoNode> | null;
  readonly marks: readonly Mark[];
}

/** The paths to one place, and the marks each passed, at the same index. */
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

function readBody(scope: GoResponseScope, following: Following): BodyRead {
  const { fn } = scope;
  askAboutCallsOf(scope.run, scope.file, fn);
  const terminals = firstPerStatement(terminalCallsIn(scope));
  const writes = statusWritesIn(scope);
  const reserved = new IdSet([
    ...terminals.flatMap((one) => [one.call, one.matched]),
    ...writes.map((one) => one.call),
  ]);
  const exits = goExitsOf(fn, scope.names);
  const handedOn = ownCalls(fn)
    .filter((call) => !reserved.has(call))
    .flatMap((call) => handedOnAt(call, scope, following) ?? []);
  const handOffs = handedOn.flatMap((one) =>
    one.handOff === null ? [] : [one.handOff],
  );
  const marked: Marked[] = [
    ...writes.map((write) => ({
      node: write.call,
      mark: {
        kind: "status",
        first: write.status,
        last: write.status,
      } as const,
    })),
    ...terminals
      .filter((one) => !endsItsPath(one))
      .map((one) => ({ node: one.call, mark: { kind: "responded" } as const })),
    ...handedOn.flatMap((one) =>
      one.marks.map((mark) => ({ node: one.call, mark })),
    ),
    ...escapesIn(scope).map((node) => ({
      node,
      mark: { kind: "unread", call: node } as const,
    })),
  ];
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
    marks: marked.map((one) => one.node),
    lower: (asked) => lowerGoBody(fn, { terminals: asked, endsByCall }),
  });
  const marksAt = new IdMap<GoNode, Mark[]>();
  marked.forEach((one, index) => {
    const key = enumerated.markKeys[index];
    if (key !== undefined) {
      marksAt.set(key, [...(marksAt.get(key) ?? []), one.mark]);
    }
  });
  const unfollowed = unfollowedFlow(enumerated.lowered);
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
  const unitCondition = conditionReaderOf(scope.run);
  const placed = (node: GoNode | null): Pick<RawBranch, "loopAround"> => {
    const loopAround =
      node === null ? undefined : enumerated.placement.get(node)?.loopAround;
    return loopAround === undefined ? {} : { loopAround };
  };
  // A path that sent a response earlier sends nothing more. The marks a
  // terminal's own statement makes count as passed, so its own is left out.
  const onPaths = (at: GoNode | null): PathAt[] => {
    const { paths, marks } = pathsTo(at);
    return paths.flatMap((path, index) => {
      const passed = (marks[index] ?? []).flatMap((key) =>
        (marksAt.get(key) ?? []).filter(
          (mark) => key.id !== at?.id || mark.kind !== "responded",
        ),
      );
      return passed.some((mark) => mark.kind === "responded")
        ? []
        : [{ conditions: path.map(unitCondition), passed }];
    });
  };

  const sendingAt = idMapOf(terminals.map((one) => [one.statement, one]));
  const exitAt = idMapOf(exits.map((exit) => [exit.statement, exit]));
  const own: RawBranch[] = [];
  const returnedAt = (statement: GoNode | null, at: GoNode): Returned[] =>
    onPaths(statement).map(({ conditions, passed }) => ({
      branch: {
        ...branchOf(conditions, bareTerminal("return", at), at),
        ...placed(statement),
      },
      ending: { statement, at, passed },
    }));
  const returned: Returned[] = [];
  for (const statement of ownStatements) {
    const sends = sendingAt.get(statement);
    const exit = exitAt.get(statement);
    if (sends !== undefined) {
      own.push(
        ...onPaths(statement).map(({ conditions, passed }) => ({
          ...branchOf(
            conditions,
            terminalOf(
              sends.pattern,
              sends.call,
              sends,
              writtenFor(sends.pattern, passed),
            ),
            sends.call,
          ),
          ...placed(statement),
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
          ...placed(statement),
        })),
      );
    }
  }
  returned.push(...returnedAt(null, fn));

  const reaching = handOffs.flatMap(({ site }, index) => {
    const key = enumerated.keys[index];
    return key === undefined
      ? []
      : pathsTo(key).paths.map(
          (path): RawBranch => ({
            conditions: path.map(unitCondition),
            ...reachingEnd(site),
            effects: [],
            ...placed(key),
            isDefault: false,
          }),
        );
  });
  const sites = handOffs.map((one, index) => {
    const key = enumerated.keys[index];
    return {
      ...one.site,
      preconditions: sharedGatingConditions(
        key === undefined ? [] : pathsTo(key).paths,
        (expression) => predicateOf(expression, scope.run.db),
      ),
    };
  });
  const endings = new Map(returned.map((one) => [one.branch.terminal, one]));
  const split = splitAtHandOffs(
    [...own, ...returned.map((one) => one.branch), ...reaching],
    sites,
  );
  return {
    ended: split.filter((branch) => !endings.has(branch.terminal)),
    returned: split.flatMap((branch) => {
      const one = endings.get(branch.terminal);
      return one === undefined ? [] : [{ branch, ending: one.ending }];
    }),
  };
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

function firstUnread(passed: readonly Mark[]): GoNode | null {
  const found = passed.find((mark) => mark.kind === "unread");
  return found?.kind === "unread" ? found.call : null;
}

/** The status the path's earlier writes give a terminal of the pattern, or null when the pattern sends only its own status or its default. */
function writtenFor(
  pattern: TerminalPattern,
  passed: readonly Mark[],
): WrittenStatus | null {
  const rule = writtenStatusRule(pattern);
  return rule === null ? null : writtenOnPath(passed, rule);
}

/**
 * The status set by the write the library keeps, or the rule's own where
 * the path wrote none. A hand-off to code suss didn't read puts that
 * status in doubt where a status the code set would be the one sent:
 * before the kept write when the library keeps the first, after it when
 * it keeps the last, and anywhere when the path wrote none.
 */
function writtenOnPath(
  passed: readonly Mark[],
  rule: WrittenStatusRule,
): WrittenStatus {
  const writes = passed.flatMap((mark, index) =>
    mark.kind === "status" ? [{ mark, index }] : [],
  );
  const kept = rule.keeps === "first" ? writes[0] : writes.at(-1);
  const status = kept === undefined ? rule.otherwise : kept.mark[rule.keeps];
  const outranksKept = (index: number) =>
    kept === undefined ||
    (rule.keeps === "first" ? index < kept.index : index > kept.index);
  const handed = passed.find(
    (mark, index) => mark.kind === "unread" && outranksKept(index),
  );
  return status?.type === "literal" && handed?.kind === "unread"
    ? { status, doubt: statusDoubtOf(handed.call) }
    : { status };
}

function idMapOf<V>(entries: readonly [GoNode, V][]): IdMap<GoNode, V> {
  const map = new IdMap<GoNode, V>();
  for (const [node, value] of entries) {
    map.set(node, value);
  }
  return map;
}

/**
 * What a call that passes the response object on does with it. A call to
 * one function of the run is read there. Any other call, and one past
 * the depth or back into a function being read, may send a response
 * suss didn't read.
 */
function handedOnAt(
  call: GoNode,
  scope: GoResponseScope,
  following: Following,
): HandedOn | null {
  const closure = closureCalled(call, scope);
  const handed = argumentsOf(call).flatMap((argument, position) => {
    const object = objectReferredTo(argument, scope);
    return object === null ? [] : [{ position, object }];
  });
  if (closure === null && handed.length === 0) {
    return null;
  }
  const unread: HandedOn = {
    call,
    handOff: null,
    marks: [{ kind: "unread", call }],
  };
  const helper = closure ?? helperScope(call, handed, scope);
  if (
    helper === null ||
    following.depth >= MAX_HELPER_DEPTH ||
    following.open.has(helper.fn)
  ) {
    return unread;
  }
  const read = readBody(helper, {
    depth: following.depth + 1,
    open: new IdSet([...following.open, helper.fn]),
  });
  if (read.ended.length + read.returned.length > MAX_HELPER_PATHS) {
    return unread;
  }
  const marks = returnedMarks(read, call);
  if (read.ended.length === 0) {
    return marks.length === 0 ? null : { call, handOff: null, marks };
  }
  const statement = pathKeyOf(call) ?? call;
  const found = handOffAt(
    call,
    { line: statement.startPosition.row + 1 },
    [...read.ended, ...read.returned.map((one) => one.branch)],
    linesOf(call),
  );
  return {
    call,
    handOff: { ...found, site: { ...found.site, writesResponse: true } },
    marks,
  };
}

/**
 * What the helper's paths that return leave for the caller: a hand-off
 * to code suss didn't read on any of them, and the first and last status
 * they set, which the caller sends from the call on. Paths that set
 * different statuses, or that don't all set one, leave a status suss
 * can't name.
 */
function returnedMarks(read: BodyRead, call: GoNode): Mark[] {
  const passed = read.returned.map((one) => one.ending.passed);
  const unread: Mark[] = passed.some((marks) => firstUnread(marks) !== null)
    ? [{ kind: "unread", call }]
    : [];
  const writes = passed.map((marks) =>
    marks.filter((mark): mark is StatusMark => mark.kind === "status"),
  );
  if (writes.every((one) => one.length === 0)) {
    return unread;
  }
  const agreed = (
    pick: (marks: readonly StatusMark[]) => StatusCode | undefined,
  ): StatusCode => {
    const each = writes.map(pick);
    const [one] = each;
    return new Set(each.map((status) => JSON.stringify(status))).size === 1 &&
      one !== undefined
      ? one
      : { type: "dynamic", sourceText: call.text };
  };
  return [
    ...unread,
    {
      kind: "status",
      first: agreed((marks) => marks[0]?.first),
      last: agreed((marks) => marks.at(-1)?.last),
    },
  ];
}

/**
 * The scope a helper is read in: the one function of the run the call
 * goes to, with the response object at each parameter it was passed to.
 * A parameter written without a name can't be used, so nothing is there.
 */
function helperScope(
  call: GoNode,
  handed: readonly { position: number; object: string }[],
  scope: GoResponseScope,
): GoResponseScope | null {
  const [only, ...more] = scope.functionsOf(call);
  const file = only?.names.path;
  const reading = file === undefined ? null : bodyReadingIn(scope.run, file);
  if (
    only === undefined ||
    more.length > 0 ||
    file === undefined ||
    reading?.functionsOf === undefined
  ) {
    return null;
  }
  const passedArguments = argumentsOf(call);
  const slots = parameterSlots(only.fn);
  const objects = new Map<string, string>();
  for (const { position, object } of handed) {
    const inHelper = parameterKey(file, only.fn, slots[position] ?? null);
    for (const [address, key] of scope.objects) {
      if (key === object && inHelper !== null) {
        objects.set(address, inHelper);
      }
    }
  }
  return {
    ...scope,
    fn: only.fn,
    file,
    names: reading.names,
    functionsOf: reading.functionsOf,
    objects,
    passed: argumentsPassed(only.fn, file, passedArguments, scope),
  };
}

/** Each named parameter of `fn`, with the argument the call passed for it. A variadic argument passes nothing at a position. */
function argumentsPassed(
  fn: GoNode,
  file: string,
  passedArguments: readonly GoNode[],
  scope: GoResponseScope,
): Map<string, PassedArgument> {
  const passed = new Map<string, PassedArgument>();
  parameterSlots(fn).forEach((name, position) => {
    const key = parameterKey(file, fn, name);
    const node = passedArguments[position];
    if (
      key !== null &&
      node !== undefined &&
      node.type !== "variadic_argument"
    ) {
      passed.set(key, { node, scope });
    }
  });
  return passed;
}

/**
 * A call of a helper's parameter that its caller passed a function
 * literal for, as `withID(c, func(id uint) { c.JSON(200, x) })` calls
 * `f(id)`. The literal is read where it was written, so the response
 * object it closes over is the caller's.
 */
function closureCalled(
  call: GoNode,
  scope: GoResponseScope,
): GoResponseScope | null {
  const callee = call.childForFieldName("function");
  const passed = callee === null ? null : passedFor(callee, scope);
  if (passed === null || passed.node.type !== "func_literal") {
    return null;
  }
  const written = passed.scope;
  return {
    ...written,
    fn: passed.node,
    passed: new Map([
      ...written.passed,
      ...argumentsPassed(passed.node, written.file, argumentsOf(call), scope),
    ]),
  };
}
