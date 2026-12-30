/**
 * Where each of a body's calls is written, in the terms the branch test
 * reads: the paths to the statement the call is in, the line that
 * statement starts on, and the try whose cleanup body it is in.
 *
 * The Python and the Ruby adapter ask here once per body. The engine
 * treats each call as a terminal at the innermost node around it that
 * the lowering reads, which for `log() if verbose` is the call inside
 * the arm and not the statement around it. One enumeration covers every
 * call in the body. Nodes are matched by id.
 */

import {
  enumerateCallStatements,
  enumerateOrDegrade,
} from "./enumeratePaths.js";
import { sharedGatingConditions } from "./gatingConditions.js";
import { IdMap, IdSet } from "./nodeIdentity.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { EffectSite } from "../effectGuards.js";
import type { RawCondition } from "../index.js";
import type { ReadsPlace } from "../sameTest.js";
import type {
  KeepsArms,
  StructuredPathConditionsInput,
  StructuredPathConditionsResult,
} from "./enumeratePaths.js";
import type { Identified } from "./nodeIdentity.js";
import type {
  ConditionInfo,
  StructuredStatement,
} from "./structuredStatement.js";

/** A node and each node around it, innermost first, up to `body` and not including it. */
export function nodesAround<
  N extends Identified & { readonly parent: N | null },
>(node: N, body: N | null): N[] {
  const found: N[] = [];
  for (
    let current: N | null = node;
    current !== null && current.id !== body?.id;
    current = current.parent
  ) {
    found.push(current);
  }
  return found;
}

type Lowered<N, Cond> = Pick<
  StructuredPathConditionsInput<Cond, N>,
  "statements" | "terminalsByStmt"
>;

/**
 * Keys each node on the innermost node around it that the lowering took
 * as a terminal: the statement it is in, the test of the `if` it is
 * written in, or a block the lowering does not walk into. The caller
 * lowers with its own terminals and every node of `enclosing`, which
 * lists each node and the nodes around it, innermost first. What the
 * engine then walks keeps the caller's own terminals and one key per
 * node, so the others cost nothing from its path budget.
 */
export function keyedOnLowering<N extends Identified, Cond>(
  lowered: Lowered<N, Cond>,
  own: readonly N[],
  enclosing: readonly (readonly N[])[],
): { lowered: Lowered<N, Cond>; keys: readonly (N | undefined)[] } {
  const keys = keysOnLowering(lowered, enclosing);
  const kept = new IdSet<N>([
    ...own,
    ...keys.flatMap((key) => (key === undefined ? [] : [key])),
  ]);
  const terminalsByStmt = new Map<StructuredStatement<Cond>, readonly N[]>();
  for (const [statement, found] of lowered.terminalsByStmt) {
    const keep = found.filter((node) => kept.has(node));
    if (keep.length > 0) {
      terminalsByStmt.set(statement, keep);
    }
  }
  return { lowered: { statements: lowered.statements, terminalsByStmt }, keys };
}

/** For each chain, the innermost node in it that the lowering took as a terminal. */
function keysOnLowering<N extends Identified, Cond>(
  lowered: Lowered<N, Cond>,
  enclosing: readonly (readonly N[])[],
): (N | undefined)[] {
  const attached = new IdSet<N>([...lowered.terminalsByStmt.values()].flat());
  return enclosing.map((chain) => chain.find((node) => attached.has(node)));
}

/** The statements the lowering filed these keys under, each with its own keys. */
function marksOnLowering<N extends Identified, Cond>(
  lowered: Lowered<N, Cond>,
  keys: readonly (N | undefined)[],
): Map<StructuredStatement<Cond>, readonly N[]> {
  const wanted = new IdSet<N>(
    keys.flatMap((key) => (key === undefined ? [] : [key])),
  );
  const marksByStmt = new Map<StructuredStatement<Cond>, readonly N[]>();
  for (const [statement, found] of lowered.terminalsByStmt) {
    const seen = new IdSet<N>([]);
    const marks = found.filter((node) => {
      const first = wanted.has(node) && !seen.has(node);
      seen.add(node);
      return first;
    });
    if (marks.length > 0) {
      marksByStmt.set(statement, marks);
    }
  }
  return marksByStmt;
}

/** What `enumerateWithCalls` reads a body with. */
export interface CallsInBody<
  N,
  Cond,
  L extends Lowered<N, Cond> = Lowered<N, Cond>,
> {
  body: N | null;
  /** The caller's own terminals. */
  own: readonly N[];
  /**
   * What the lowering is asked about besides the calls, when that differs
   * from `own`: a terminal the lowering finds by itself, such as a call it
   * was told ends a path, is left out so it is not filed twice.
   */
  asked?: readonly N[];
  /** The calls to find the paths to as well. */
  calls: readonly N[];
  /**
   * Nodes a path remembers passing, without ending there: a status set
   * on the response before it is sent. The result says which ones each
   * path to a terminal passed.
   */
  marks?: readonly N[];
  /**
   * Those of `own` that respond where they are written, as Rails'
   * `render` does. A cleanup that leaves afterwards doesn't undo one, and
   * replaces every other terminal at a return or a throw.
   */
  sent?: readonly N[];
  /** The body lowered with these nodes as its terminals. */
  lower: (terminals: readonly N[]) => L & Lowered<N, Cond>;
  keepsArms?: KeepsArms<Cond> | undefined;
}

/**
 * The paths to the caller's own terminals and to each call, in one walk
 * of the body. `keys[i]` is the node the paths to `calls[i]` are filed
 * under, and is undefined for a call the lowering took nothing around.
 * `markKeys[i]` is the node `marks[i]` is recorded as in `marks`, and two
 * marks in one statement share one. `lowered` is what `lower` gave, for
 * anything else the lowering says.
 */
export function enumerateWithCalls<
  N extends Identified & { readonly parent: N | null },
  Cond,
  L extends Lowered<N, Cond> = Lowered<N, Cond>,
>(
  read: CallsInBody<N, Cond, L>,
): ReturnType<typeof enumerateOrDegrade<Cond, N>> & {
  keys: readonly (N | undefined)[];
  markKeys: readonly (N | undefined)[];
  lowered: L;
} {
  const enclosing = read.calls.map((call) => nodesAround(call, read.body));
  const aroundMarks = (read.marks ?? []).map((mark) =>
    nodesAround(mark, read.body),
  );
  const lowered = read.lower([
    ...(read.asked ?? read.own),
    ...enclosing.flat(),
    ...aroundMarks.flat(),
  ]);
  const keyed = keyedOnLowering(lowered, read.own, enclosing);
  const markKeys = keysOnLowering(lowered, aroundMarks);
  const own = new IdSet<N>(read.own);
  const sent = new IdSet<N>(read.sent ?? []);
  const enumerated = enumerateOrDegrade(
    {
      ...keyed.lowered,
      // Any terminal beside the caller's own is a call, which has run.
      isResult: (node) => own.has(node) && !sent.has(node),
      sendsResponse: (node) => sent.has(node),
      ...(read.keepsArms === undefined ? {} : { keepsArms: read.keepsArms }),
      ...(markKeys.length === 0
        ? {}
        : { marksByStmt: marksOnLowering(lowered, markKeys) }),
    },
    [
      ...read.own,
      ...keyed.keys.flatMap((key) => (key === undefined ? [] : [key])),
    ],
  );
  return { ...enumerated, keys: keyed.keys, markKeys, lowered };
}

/** What an adapter says about its own language for `statementSites`. */
export interface StatementReading<N extends Identified, Cond> {
  /** The body the nodes are written in. */
  body: N | null;
  /** The body lowered with these nodes as its terminals. */
  lower: (terminals: readonly N[]) => Lowered<N, Cond>;
  /** The one-based line a node starts on. */
  firstLine: (node: N) => number;
}

/** The paths to each node's statement, and the site an effect at the node has. */
export interface StatementSites<N, Cond> {
  pathsTo: (node: N) => readonly ConditionInfo<Cond>[][] | undefined;
  /** The site for an effect at the node, with the guards the caller read for it. */
  siteOf: (node: N, preconditions: readonly RawCondition[]) => EffectSite;
  /**
   * The site for an effect at the node, with the guards every path to its
   * statement passes. `readGuard` gives a predicate for the ones the
   * caller can read, and null for the others.
   */
  plainSiteOf: (
    node: N,
    readGuard?: GuardReader<Cond>,
    readsPlace?: ReadsPlace<Cond>,
  ) => EffectSite;
}

/** What a caller makes of a guard's expression, or null when it can't read it. */
export type GuardReader<Cond> = (expression: Cond) => Predicate | null;

export function statementSites<
  N extends Identified & { readonly parent: N | null },
  Cond,
>(
  nodes: readonly N[],
  reading: StatementReading<N, Cond>,
): StatementSites<N, Cond> {
  const enclosing = nodes.map((node) => nodesAround(node, reading.body));
  const keyed = keyedOnLowering(reading.lower(enclosing.flat()), [], enclosing);
  // Two calls in one statement are asked about through the same node,
  // the one the lowering filed the statement's paths under.
  const statementOfNode = new IdMap<N, N>();
  const statements = new IdSet<N>();
  nodes.forEach((node, index) => {
    const key = keyed.keys[index];
    if (key !== undefined) {
      statementOfNode.set(node, statements.get(key) ?? key);
      statements.add(statements.get(key) ?? key);
    }
  });
  return sitesFrom<N, N, Cond>({
    ...enumerateCallStatements(keyed.lowered, [...statements]),
    keyOf: (node) => statementOfNode.get(node),
    firstLine: (node, statement) => reading.firstLine(statement ?? node),
  });
}

/** What the engine found, with the key it knows each node's statement by. */
interface FoundStatements<N, Key, Cond>
  extends Pick<
    StructuredPathConditionsResult<Cond, Key>,
    "byTerminal" | "placement"
  > {
  /** Undefined for a node that isn't in any statement. */
  keyOf: (node: N) => Key | undefined;
  /** The one-based line that the statement starts on, or else the node. */
  firstLine: (node: N, key: Key | undefined) => number;
}

export function sitesFrom<N, Key, Cond>({
  byTerminal,
  placement,
  keyOf,
  firstLine,
}: FoundStatements<N, Key, Cond>): StatementSites<N, Cond> {
  const pathsTo = (node: N): readonly ConditionInfo<Cond>[][] | undefined => {
    const key = keyOf(node);
    return key === undefined ? undefined : byTerminal.get(key);
  };
  const siteOf = (
    node: N,
    preconditions: readonly RawCondition[],
  ): EffectSite => {
    const key = keyOf(node);
    const placed = key === undefined ? undefined : placement.get(key);
    return {
      line: firstLine(node, key),
      preconditions,
      cleansUpFrom: placed?.cleansUpFrom,
      otherClauses: placed?.otherClauses,
      triedIn: placed?.triedIn,
    };
  };
  return {
    pathsTo,
    siteOf,
    plainSiteOf: (node, readGuard, readsPlace) =>
      siteOf(
        node,
        sharedGatingConditions(pathsTo(node), readsPlace ?? null, readGuard),
      ),
  };
}
