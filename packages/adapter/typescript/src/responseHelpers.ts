/**
 * Reads a project function a handler hands its response object to, so
 * what the function sends is what the handler sends.
 *
 *   if (!req.query.id) { sendError(res, 400); return; }
 *
 * The function is read with the handler's response patterns and status
 * writes, moved to the parameter the call passes the object to, with
 * each parameter replaced by what the call passed. A path on which it
 * sends ends the handler at the call, and one on which it returns goes
 * on in the handler. A function that never sends leaves the handler as
 * it was. A call suss can't follow is listed, so a path through it that
 * ends without a send gets a response suss didn't read.
 */

import { Node } from "ts-morph";

import { handOffAt, MAX_HELPER_PATHS } from "@suss/extractor";

import { declarationsOfNamesIn } from "./discovery/shared.js";
import { namesTakenAgainIn } from "./helperArguments.js";
import { endLineOf, lineRangeOf } from "./lines.js";
import { inCallerTerms } from "./responseHandOff.js";
import { resolveSubject } from "./subjects.js";
import {
  bindArguments,
  projectFunctionCalled,
} from "./terminals/helperResolution.js";
import { movedToHelper, patternsInHelper } from "./terminals/returnedHelper.js";
import { argumentsPassing, isOnParameter } from "./terminals/shared.js";
import { callsContinuation } from "./unreadSends.js";

import type { ValueRef } from "@suss/behavioral-ir";
import type {
  EffectSite,
  HandOffCall,
  LineRange,
  RawBranch,
  StatusWritePattern,
  TerminalPattern,
} from "@suss/extractor";
import type { Block, CallExpression, CatchClause, Expression } from "ts-morph";
import type { FunctionRoot } from "./conditions.js";
import type { InvocationEffectLocation } from "./resolve/invocationEffects.js";
import type { ResolveCallee } from "./terminals/helperResolution.js";
import type { HelperCall } from "./terminals/returnedHelper.js";

/** How many helpers deep a call that hands on the response is followed. */
const MAX_HELPER_DEPTH = 4;

/** The helper's paths that end without sending, along which the handler goes on past the call. */
const PASSES_BACK: readonly TerminalPattern[] = [
  { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  { kind: "return", match: { type: "functionFallthrough" }, extraction: {} },
];

/** What reading a helper gives: its paths, and the calls in it that hand on the response to code suss can't follow. */
export interface HelperRead {
  branches: RawBranch[];
  unfollowed: readonly Node[];
}

export interface ResponseHelperReading {
  patterns: TerminalPattern[];
  statusWrites: readonly StatusWritePattern[];
  resolveCallee: ResolveCallee | undefined;
  /** Set when the function being read is itself a helper read for a caller. */
  within: HelperCall | undefined;
  /** The positions of the function's parameters that are continuations. */
  continuations: readonly number[];
  /** The helper's paths, read with these patterns and status writes. */
  readHelper: (
    helper: FunctionRoot,
    patterns: TerminalPattern[],
    statusWrites: StatusWritePattern[],
    within: HelperCall,
  ) => HelperRead;
  siteOf: (invocation: InvocationEffectLocation) => EffectSite;
}

export interface ResponseHelperCalls {
  /** Each call to a project function that sends on some path. */
  handOffs: HandOffCall<Node>[];
  /** Each call that hands the response object to code suss can't follow, the kinds the terminals README lists. */
  unfollowed: Node[];
}

/** The calls in `func` that pass the response object to a function, sorted by whether suss can follow them. */
export function responseHelperCalls(
  func: FunctionRoot,
  invocations: readonly InvocationEffectLocation[],
  sends: ReadonlySet<Node>,
  reading: ResponseHelperReading,
): ResponseHelperCalls {
  const depth = reading.within?.reading ?? [];
  const onResponse = reading.patterns.flatMap(({ kind, match }) =>
    kind === "response" &&
    isOnParameter(match) &&
    match.parameterPosition !== undefined
      ? [match.parameterPosition]
      : [],
  );
  const found: ResponseHelperCalls = { handOffs: [], unfollowed: [] };
  if (onResponse.length === 0) {
    return found;
  }
  const reads = reading.within?.reads ?? new Map<string, HelperRead>();
  for (const invocation of invocations) {
    const call = invocation.node;
    // A call to the continuation settles the path, and a wrapper's call to
    // the handler it wraps is a delegate terminal, so it's in `sends`.
    if (
      !Node.isCallExpression(call) ||
      sends.has(call) ||
      callsContinuation(call, func, reading.continuations) ||
      !onResponse.some(
        (position) => argumentsPassing(call, func, position).length > 0,
      )
    ) {
      continue;
    }
    const helper = projectFunctionCalled(call, reading.resolveCallee);
    if (
      helper === null ||
      helper === func ||
      depth.includes(helper) ||
      depth.length >= MAX_HELPER_DEPTH
    ) {
      found.unfollowed.push(call);
      continue;
    }
    const patterns = [
      ...patternsInHelper(reading.patterns, call, func),
      ...PASSES_BACK,
    ];
    const writes = reading.statusWrites.flatMap((write) =>
      movedToHelper(write, call, func),
    );
    const within: HelperCall = {
      substitutions: bindArguments(
        call.getArguments() as Expression[],
        helper,
        reading.within?.substitutions,
      ),
      reading: [...depth, func],
      reads,
    };
    const read = readOnce(
      reads,
      readKey(helper, patterns, writes, within),
      () => reading.readHelper(helper, patterns, writes, within),
    );
    const helperSends = read.branches.some(
      (branch) => branch.terminal.kind === "response",
    );
    const tooMany = helperSends && tooManyToSplice(read.branches);
    if (read.unfollowed.length > 0 || tooMany) {
      found.unfollowed.push(call);
    }
    if (helperSends && !tooMany) {
      found.handOffs.push(
        handedTo(helper, call, func, read.branches, reading.siteOf(invocation)),
      );
    }
  }
  return found;
}

/**
 * Whether a function that sends on some paths and returns on others has
 * more paths than a caller takes on, as a client's or a Ruby caller's
 * helper can. Every path that returns is a copy of the caller's paths.
 */
function tooManyToSplice(read: readonly RawBranch[]): boolean {
  return (
    read.length > MAX_HELPER_PATHS &&
    read.some((branch) => branch.terminal.kind !== "response")
  );
}

/**
 * The read an earlier call in the unit made of the same function with the
 * same patterns, status writes and arguments, which comes out the same, or
 * a new read.
 */
function readOnce(
  reads: Map<string, HelperRead>,
  key: string,
  read: () => HelperRead,
): HelperRead {
  const known = reads.get(key);
  if (known !== undefined) {
    return known;
  }
  const made = read();
  reads.set(key, made);
  return made;
}

function readKey(
  helper: FunctionRoot,
  patterns: readonly TerminalPattern[],
  writes: readonly StatusWritePattern[],
  within: HelperCall,
): string {
  return JSON.stringify([
    [helper, ...within.reading].map(placeOf),
    patterns,
    writes,
    [...within.substitutions.byParameter].map(([name, value]) => [
      name,
      value.getText(),
      declarationsOfNamesIn(value).map(placeOf),
    ]),
  ]);
}

const placeOf = (node: Node): string =>
  `${node.getSourceFile().getFilePath()}:${node.getStart()}`;

function handedTo(
  helper: FunctionRoot,
  call: CallExpression,
  func: FunctionRoot,
  read: readonly RawBranch[],
  site: EffectSite,
): HandOffCall<Node> {
  const passed = parametersPassed(helper, call, func);
  const takenAgain = namesTakenAgainIn(helper);
  const handed = handOffAt(
    call,
    inItsCatches(site, call, func),
    withoutReturnsThatSend(read).map((branch) =>
      inCallerTerms(branch, passed, takenAgain),
    ),
    lineRangeOf(call),
  );
  return { ...handed, site: { ...handed.site, writesResponse: true } };
}

/**
 * The site with what the catches around the call say about the paths
 * through it, since the split fills in `catch` on a path that doesn't
 * test it. A path that reaches the lines after a try whose catch ends in
 * a return skipped that catch. A path that ends in the innermost catch
 * went through it, even one a throw in the try sent there.
 */
function inItsCatches(
  site: EffectSite,
  call: Node,
  func: FunctionRoot,
): EffectSite {
  const catches = catchesAround(call, func);
  const past = catches
    .filter((caught) => endsInReturn(caught.getBlock()))
    .map((caught) => linesAfterTry(caught, func));
  const innermost = catches[0];
  return {
    ...site,
    ...(past.length === 0
      ? {}
      : { otherClauses: [...(site.otherClauses ?? []), ...past] }),
    ...(innermost === undefined ? {} : { catchLines: lineRangeOf(innermost) }),
  };
}

/** The catch clauses the call is written in, innermost first. */
function catchesAround(call: Node, func: FunctionRoot): CatchClause[] {
  const ancestors = call.getAncestors();
  return ancestors
    .slice(0, ancestors.indexOf(func))
    .filter((ancestor): ancestor is CatchClause =>
      Node.isCatchClause(ancestor),
    );
}

function linesAfterTry(caught: CatchClause, func: FunctionRoot): LineRange {
  return {
    start: endLineOf(caught.getParentOrThrow()) + 1,
    end: endLineOf(func),
  };
}

/** A throw can land in a catch further out and go on past the try, so only a return counts. */
function endsInReturn(block: Block): boolean {
  const last = block.getStatements().at(-1);
  return last !== undefined && Node.isReturnStatement(last);
}

/**
 * The helper's paths without the return of `return res.json(body)`, whose
 * path sent already and so doesn't go on in the handler.
 */
function withoutReturnsThatSend(read: readonly RawBranch[]): RawBranch[] {
  const pathOf = (branch: RawBranch) =>
    branch.conditions.map((c) => `${c.polarity}:${c.sourceText}`).join(";");
  const sent = read.filter(({ terminal }) => terminal.kind === "response");
  return read.filter(
    (branch) =>
      branch.terminal.kind !== "return" ||
      !sent.some(
        (send) =>
          pathOf(send) === pathOf(branch) &&
          send.location.start >= branch.location.start &&
          send.location.end <= branch.location.end,
      ),
  );
}

/** Each of the helper's named parameters, to the caller's value for the argument written at its position. */
function parametersPassed(
  helper: FunctionRoot,
  call: CallExpression,
  func: FunctionRoot,
): Map<string, ValueRef> {
  const args = call.getArguments();
  return new Map(
    helper.getParameters().flatMap((parameter, position) => {
      const name = parameter.getNameNode();
      const argument = args[position];
      return Node.isIdentifier(name) &&
        argument !== undefined &&
        Node.isExpression(argument)
        ? [[name.getText(), resolveSubject(argument, func)] as const]
        : [];
    }),
  );
}
