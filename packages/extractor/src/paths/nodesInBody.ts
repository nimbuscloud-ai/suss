/**
 * The paths to nodes of the source, in a body that `statementsOfPaths` read.
 *
 * The engine finds the paths to ends. A place where the body ends is one by
 * itself. For a call or a mark it's the statement that it's in, so ten calls
 * in one statement cost the path budget as much as one.
 */

import {
  degradedPaths,
  enumerateCallStatements,
  enumerateOrDegrade,
  reasonToDegrade,
  UnmodeledFlow,
} from "./enumeratePaths.js";
import { type StatementSites, sitesFrom } from "./statementSites.js";
import {
  type PathStatements,
  terminalsByStatement,
} from "./statementsOfPaths.js";

import type {
  KeepsArms,
  PathsOrReason,
  StructuredPathConditionsInput,
} from "./enumeratePaths.js";
import type { Span } from "./statementPlaces.js";
import type {
  StatementBlock,
  StructuredStatement,
} from "./structuredStatement.js";

/** How an adapter reads one body of its language. */
export interface BodyWithNodes<Node, Cond> {
  /** The statements, where these places are what somebody looks for. */
  readonly read: (asked: readonly Span[]) => PathStatements<Cond>;
  readonly spanOf: (node: Node) => Span;
  /** The line of an offset, counting from one. */
  readonly lineOf: (offset: number) => number;
}

/** Statements for the engine, with the ends that somebody asks about in them. */
export interface StatementsWithEnds<Node, Cond> {
  readonly statements: StatementBlock<Cond>;
  readonly terminalsByStmt: ReadonlyMap<
    StructuredStatement<Cond>,
    readonly Node[]
  >;
}

/** Throws `UnmodeledFlow` for an end that isn't in any of the statements. */
export const statementsWithEnds = <Node, Cond>(
  { statements, homeOf }: PathStatements<Cond>,
  ends: readonly Node[],
  spanOf: (node: Node) => Span,
): StatementsWithEnds<Node, Cond> => ({
  statements,
  terminalsByStmt: terminalsByStatement(ends, (end) => homeOf(spanOf(end)))
    .terminalsByStmt,
});

/** What the engine gives paths to: one of the caller's own ends, or the statement a call or a mark is in. */
export type PathTarget<Node, Cond> = Node | StructuredStatement<Cond>;

export interface NodesInBody<Node, Cond> {
  /** Where the body ends, as far as the caller asks. */
  readonly ends: readonly Node[];
  /** Calls to find the paths to as well. */
  readonly calls?: readonly Node[];
  /** Nodes that a path remembers passing, such as a status set on the response before it's sent. */
  readonly marks?: readonly Node[];
  readonly keepsArms?: KeepsArms<Cond> | undefined;
}

export interface PathsToNodes<Node, Cond>
  extends PathsOrReason<Cond, PathTarget<Node, Cond>> {
  /** For each of the calls what its paths are under, or null for one in no statement. */
  readonly callEnds: readonly (PathTarget<Node, Cond> | null)[];
  /** For each of the marks what a path has in its `marks` when it passed it. */
  readonly markEnds: readonly (PathTarget<Node, Cond> | null)[];
}

/** The paths to these ends and calls, in one walk of the body. */
export function pathsToNodes<Node, Cond>(
  body: BodyWithNodes<Node, Cond>,
  { ends, calls = [], marks = [], keepsArms }: NodesInBody<Node, Cond>,
): PathsToNodes<Node, Cond> {
  try {
    const read = body.read([...ends, ...calls, ...marks].map(body.spanOf));
    const homeOf = (node: Node) =>
      read.homeOf(body.spanOf(node))?.statement ?? null;
    const callEnds = calls.map(homeOf);
    const markEnds = marks.map(homeOf);
    const results = new Set<PathTarget<Node, Cond>>(ends);
    const paths = enumerateOrDegrade<Cond, PathTarget<Node, Cond>>(
      {
        statements: read.statements,
        terminalsByStmt: endsByStatement(ends, callEnds, homeOf, body.spanOf),
        marksByStmt: byItself(markEnds),
        // A `finally` that returns replaces an end, and a call has run by then.
        isResult: (end) => results.has(end),
        ...(keepsArms === undefined ? {} : { keepsArms }),
      },
      [...ends, ...callEnds.filter((end) => end !== null)],
    );
    return { ...paths, callEnds, markEnds };
  } catch (error) {
    const reason = reasonToDegrade(error);
    if (reason === null) {
      throw error;
    }
    // There are no statements, so a call is under itself here.
    return {
      ...degradedPaths<Cond, PathTarget<Node, Cond>>(reason, [
        ...ends,
        ...calls,
      ]),
      callEnds: calls,
      markEnds: marks,
    };
  }
}

/** The paths to the statement each of these nodes is in, and where an effect at a node belongs. */
export function sitesOfNodes<Node, Cond>(
  body: BodyWithNodes<Node, Cond>,
  nodes: readonly Node[],
): StatementSites<Node, Cond> {
  const lineOfNode = (node: Node) => body.lineOf(body.spanOf(node).start);
  try {
    const read = body.read(nodes.map(body.spanOf));
    const homes = new Map<Node, StructuredStatement<Cond>>();
    for (const node of nodes) {
      const home = read.homeOf(body.spanOf(node));
      if (home !== null) {
        homes.set(node, home.statement);
      }
    }
    const terminalsByStmt = byItself([...homes.values()]);
    return sitesFrom<Node, StructuredStatement<Cond>, Cond>({
      ...enumerateCallStatements(
        { statements: read.statements, terminalsByStmt },
        terminalsByStmt.keys(),
      ),
      keyOf: (node) => homes.get(node),
      firstLine: (node, home) => {
        const start = home === undefined ? null : read.startOf(home);
        return start === null ? lineOfNode(node) : body.lineOf(start);
      },
    });
  } catch (error) {
    const reason = reasonToDegrade(error);
    if (reason === null) {
      throw error;
    }
    return sitesFrom<Node, Node, Cond>({
      ...degradedPaths<Cond, Node>(reason, nodes),
      keyOf: (node) => node,
      firstLine: lineOfNode,
    });
  }
}

type EndsByStatement<Node, Cond> = StructuredPathConditionsInput<
  Cond,
  PathTarget<Node, Cond>
>["terminalsByStmt"];

function endsByStatement<Node, Cond>(
  ends: readonly Node[],
  callEnds: readonly (StructuredStatement<Cond> | null)[],
  homeOf: (node: Node) => StructuredStatement<Cond> | null,
  spanOf: (node: Node) => Span,
): EndsByStatement<Node, Cond> {
  const endsIn = new Map<StructuredStatement<Cond>, Node[]>();
  for (const end of new Set(ends)) {
    const home = homeOf(end);
    if (home === null) {
      throw new UnmodeledFlow("terminal outside the statement flow");
    }
    endsIn.set(home, [...(endsIn.get(home) ?? []), end]);
  }

  const found = new Map<StructuredStatement<Cond>, PathTarget<Node, Cond>[]>(
    byItself(callEnds),
  );
  for (const [home, all] of endsIn) {
    const reached = home.kind === "exit" ? firstToFinish(all, spanOf) : all;
    found.set(home, [...(found.get(home) ?? []), ...reached]);
  }
  return found;
}

/** A path leaves only once, so `return abort(404)` never returns. */
function firstToFinish<Node>(
  ends: readonly Node[],
  spanOf: (node: Node) => Span,
): Node[] {
  const inOrder = ends
    .map((end) => ({ end, span: spanOf(end) }))
    .sort(
      (one, other) =>
        one.span.end - other.span.end || other.span.start - one.span.start,
    );
  return inOrder.slice(0, 1).map(({ end }) => end);
}

const byItself = <Cond>(
  statements: readonly (StructuredStatement<Cond> | null)[],
): Map<StructuredStatement<Cond>, StructuredStatement<Cond>[]> =>
  new Map(
    statements.flatMap((one) => (one === null ? [] : [[one, [one]] as const])),
  );
