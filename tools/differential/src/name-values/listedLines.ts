/**
 * The lines suss lists for each read of a rewritten name, in the form a
 * run of the program gives them. A parameter counts as line 0, since no
 * line of the program wrote what the caller passes.
 */

import { nodeId, parsePython, rewrittenNamesOf } from "@suss/adapter-python";
import {
  parseRuby,
  nodeId as rubyNodeId,
  rewrittenNamesOf as rubyRewrittenNamesOf,
} from "@suss/adapter-ruby";

import type { LinesSeen } from "./nameProgram.js";

/** What one language's adapter says about the names of a file. */
interface NamesRead {
  readonly points: {
    readonly reads: ReadonlyMap<string, string | null>;
    readonly joins: ReadonlyMap<string, readonly string[]>;
  };
  /** The keys of the parameters among the points. */
  readonly parameters: ReadonlySet<string>;
}

/** Keys end in where the node starts and ends, `program.py:31-32`. */
const spanOf = (key: string): [number, number] => {
  const [start = 0, end = 0] = key
    .slice(key.lastIndexOf(":") + 1)
    .split("-")
    .map(Number);
  return [start, end];
};

function linesListed(
  source: string,
  { points, parameters }: NamesRead,
): LinesSeen {
  const lineAt = (offset: number): number =>
    source.slice(0, offset).split("\n").length;
  const listed = new Map<string, Set<number>>();
  for (const [read, point] of points.reads) {
    const [start, end] = spanOf(read);
    const key = `${lineAt(start)} ${source.slice(start, end)}`;
    const lines = listed.get(key) ?? new Set();
    listed.set(key, lines);
    const found = new Set(point === null ? [] : [point]);
    for (const one of found) {
      const inputs = points.joins.get(one);
      if (inputs === undefined) {
        lines.add(parameters.has(one) ? 0 : lineAt(spanOf(one)[0]));
      }
      inputs?.forEach((input) => found.add(input));
    }
  }
  return listed;
}

const PYTHON_FILE = "program.py";

export async function pythonLinesListed(source: string): Promise<LinesSeen> {
  const tree = await parsePython(source);
  const rewritten = rewrittenNamesOf(PYTHON_FILE, tree);
  if (rewritten === null) {
    return new Map();
  }
  const parameters = [...rewritten.names.values()].flatMap(({ parameter }) =>
    parameter === null ? [] : [nodeId(PYTHON_FILE, parameter)],
  );
  return linesListed(source, {
    points: rewritten.points,
    parameters: new Set(parameters),
  });
}

const RUBY_FILE = "program.rb";

/** The Ruby adapter reads each method by itself, and the file's own statements too. */
export async function rubyLinesListed(source: string): Promise<LinesSeen> {
  const tree = await parseRuby(source);
  const reads = new Map<string, string | null>();
  const joins = new Map<string, readonly string[]>();
  const parameters = new Set<string>();
  for (const scope of [null, ...tree.rootNode.descendantsOfType("method")]) {
    const rewritten = rubyRewrittenNamesOf(RUBY_FILE, tree, scope);
    rewritten?.points.reads.forEach((point, read) => reads.set(read, point));
    rewritten?.points.joins.forEach((inputs, join) => joins.set(join, inputs));
    for (const { owner, writes } of rewritten?.names.values() ?? []) {
      for (const { fromParameter, target } of writes) {
        if (fromParameter && scope !== null && owner?.id === scope.id) {
          parameters.add(rubyNodeId(RUBY_FILE, target));
        }
      }
    }
  }
  return linesListed(source, { points: { reads, joins }, parameters });
}
