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

import type { EffectSite } from "../effectGuards.js";
import type { RawCondition } from "../index.js";
import type {
  KeepsArms,
  StructuredPathConditionsInput,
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
  const attached = new IdSet<N>([...lowered.terminalsByStmt.values()].flat());
  const keys = enclosing.map((chain) =>
    chain.find((node) => attached.has(node)),
  );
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
  /** The body lowered with these nodes as its terminals. */
  lower: (terminals: readonly N[]) => L & Lowered<N, Cond>;
  keepsArms?: KeepsArms<Cond> | undefined;
}

/**
 * The paths to the caller's own terminals and to each call, in one walk
 * of the body. `keys[i]` is the node the paths to `calls[i]` are filed
 * under, and is undefined for a call the lowering took nothing around.
 * `lowered` is what `lower` gave, for anything else the lowering says.
 */
export function enumerateWithCalls<
  N extends Identified & { readonly parent: N | null },
  Cond,
  L extends Lowered<N, Cond> = Lowered<N, Cond>,
>(
  read: CallsInBody<N, Cond, L>,
): ReturnType<typeof enumerateOrDegrade<Cond, N>> & {
  keys: readonly (N | undefined)[];
  lowered: L;
} {
  const enclosing = read.calls.map((call) => nodesAround(call, read.body));
  const lowered = read.lower([
    ...(read.asked ?? read.own),
    ...enclosing.flat(),
  ]);
  const keyed = keyedOnLowering(lowered, read.own, enclosing);
  const enumerated = enumerateOrDegrade(
    {
      ...keyed.lowered,
      ...(read.keepsArms === undefined ? {} : { keepsArms: read.keepsArms }),
    },
    [
      ...read.own,
      ...keyed.keys.flatMap((key) => (key === undefined ? [] : [key])),
    ],
  );
  return { ...enumerated, keys: keyed.keys, lowered };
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
  /** The site for an effect at the node, with the guards every path to its statement passes. */
  plainSiteOf: (node: N) => EffectSite;
}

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
  const enumerated = enumerateCallStatements(keyed.lowered, [...statements]);

  const pathsTo = (node: N): readonly ConditionInfo<Cond>[][] | undefined => {
    const statement = statementOfNode.get(node);
    return statement === undefined
      ? undefined
      : enumerated.byTerminal.get(statement);
  };
  const siteOf = (
    node: N,
    preconditions: readonly RawCondition[],
  ): EffectSite => {
    const statement = statementOfNode.get(node);
    const placement =
      statement === undefined ? undefined : enumerated.placement.get(statement);
    return {
      line: reading.firstLine(statement ?? node),
      preconditions,
      cleansUpFrom: placement?.cleansUpFrom,
      otherClauses: placement?.otherClauses,
    };
  };
  return {
    pathsTo,
    siteOf,
    plainSiteOf: (node) => siteOf(node, sharedGatingConditions(pathsTo(node))),
  };
}
