/**
 * What a cache keeps of the names in one file, so that the next run
 * doesn't read the bodies of a file whose text is the same.
 *
 * Which write each read got its value from depends on that text alone.
 * What the value is can depend on other files, so it isn't kept here.
 */

import type { NamePoints } from "./points.js";
import type { AskedVariable } from "./readsOfNames.js";

/** What the bodies of a file say about its names. */
export interface NamesRead {
  readonly variables: readonly AskedVariable[];
  readonly points: NamePoints;
  /** The variable behind each read, also behind one that no path gets to. */
  readonly variableOf: ReadonlyMap<string, AskedVariable>;
}

/** Keys are without the path of the file, which every one of them starts with. */
export interface StoredNames {
  readonly variables: readonly (readonly [id: string, key: string])[];
  /** The writes and joins that `reads` and `joins` give by position. */
  readonly points: readonly string[];
  /**
   * Each read with its variable and its point, in the order of the bodies.
   * The point is null when no write comes before the read, and is left out
   * when no path gets there.
   */
  readonly reads: readonly (readonly [
    read: string,
    variable: number,
    point?: number | null,
  ])[];
  /** The points each join brings together, after the join. */
  readonly joins: readonly (readonly number[])[];
}

export function toStoredNames(
  { variables, points: { reads, joins }, variableOf }: NamesRead,
  path: string,
): StoredNames {
  const short = (key: string): string => key.slice(path.length);
  const variableAt = new Map(variables.map((one, at) => [one, at]));
  const pointAt = new Map<string, number>();
  const atPoint = (point: string): number => {
    const at = pointAt.get(point) ?? pointAt.size;
    pointAt.set(point, at);
    return at;
  };
  const reached: StoredNames["reads"][number][] = [];
  const unreached: StoredNames["reads"][number][] = [];
  for (const [read, point] of reads) {
    const at = variableAt.get(variableOf.get(read) as AskedVariable) as number;
    reached.push([short(read), at, point === null ? null : atPoint(point)]);
  }
  for (const [read, variable] of variableOf) {
    if (!reads.has(read)) {
      unreached.push([short(read), variableAt.get(variable) as number]);
    }
  }
  return {
    variables: variables.map(({ id, key }) => [short(id), short(key)]),
    reads: [...reached, ...unreached],
    joins: [...joins].map(([join, inputs]) => [join, ...inputs].map(atPoint)),
    points: [...pointAt.keys()].map(short),
  };
}

export function fromStoredNames(stored: StoredNames, path: string): NamesRead {
  const variables = stored.variables.map(([id, key]) => ({
    id: path + id,
    key: path + key,
  }));
  const points = stored.points.map((point) => path + point);
  const reads = new Map<string, string | null>();
  const variableOf = new Map<string, AskedVariable>();
  for (const [short, variable, point] of stored.reads) {
    const read = path + short;
    variableOf.set(read, variables[variable] as AskedVariable);
    if (point !== undefined) {
      reads.set(read, point === null ? null : (points[point] as string));
    }
  }
  const joins = stored.joins.map((all): [string, string[]] => {
    const [join, ...inputs] = all.map((one) => points[one] as string);
    return [join as string, inputs];
  });
  return { variables, points: { reads, joins: new Map(joins) }, variableOf };
}
