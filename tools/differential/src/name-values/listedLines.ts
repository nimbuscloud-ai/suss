/**
 * The lines suss lists for each read of a rewritten name, in the form a
 * run of the program gives them. A parameter counts as line 0, since no
 * line of the program wrote what the caller passes.
 */

import { parsePython, rewrittenNamesOf } from "@suss/adapter-python";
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
  const parameters = [...rewritten.names.values()].flatMap(
    ({ key, parameter }) => (parameter === null ? [] : [key]),
  );
  return linesListed(source, {
    points: rewritten.reads.points,
    parameters: new Set(parameters),
  });
}

const RUBY_FILE = "program.rb";

/** What a block gets is from the line with the block, so only a method's parameters count as line 0. */
export async function rubyLinesListed(source: string): Promise<LinesSeen> {
  const tree = await parseRuby(source);
  const rewritten = rubyRewrittenNamesOf(RUBY_FILE, tree);
  if (rewritten === null) {
    return new Map();
  }
  const { points } = rewritten.reads;
  const { given } = rewritten.variables();
  const parameters = new Set<string>();
  const placeOf = (point: string): string => {
    const write = given.get(point)?.write;
    if (write?.fromParameter !== true) {
      return point;
    }
    const place = rubyNodeId(RUBY_FILE, write.target);
    const isOfMethod = write.at.parent?.type === "method_parameters";
    if (isOfMethod) {
      parameters.add(place);
    }
    return place;
  };
  const reads = [...points.reads].map(
    ([read, point]) => [read, point === null ? null : placeOf(point)] as const,
  );
  const joins = [...points.joins].map(
    ([join, inputs]) => [join, inputs.map(placeOf)] as const,
  );
  return linesListed(source, {
    points: { reads: new Map(reads), joins: new Map(joins) },
    parameters,
  });
}
