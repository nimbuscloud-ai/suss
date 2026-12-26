/**
 * What a method takes and gives back, as far as the adapter states it,
 * and whether one method can stand in for another. A type an adapter
 * can't tell apart from another is not stated, and is not compared, so
 * two methods fit unless something stated about them differs.
 */

import type { Database } from "@suss/datalog";

export interface MethodSignature {
  /** How many parameters it takes. */
  readonly parameters: string;
  /** How many results it gives back, or null when that is not stated. */
  readonly results: string | null;
  /** The type at each position that has one stated, a parameter's or a result's. */
  readonly types: ReadonlyMap<string, string>;
}

/** The signature of a method in the run, or null when its parameter count is not stated. */
export function signatureOf(
  db: Database,
  method: string,
): MethodSignature | null {
  const [parameters] = db.lookup("paramCount", 0, method);
  if (parameters === undefined) {
    return null;
  }
  const [results] = db.lookup("resultCount", 0, method);
  return {
    parameters: String(parameters[1]),
    results: results === undefined ? null : String(results[1]),
    types: new Map(
      db
        .lookup("methodType", 0, method)
        .map((row) => [String(row[1]), String(row[2])]),
    ),
  };
}

/** The signature of a library method, which states only how many parameters it takes. */
export function signatureTaking(parameters: string): MethodSignature {
  return { parameters, results: null, types: new Map() };
}

/**
 * Whether two signatures fit with every type compared. A parameter or a
 * result with no type stated on one side may be of another type. A
 * library method states no results, and those are taken to agree.
 */
export function surelyFit(
  one: MethodSignature,
  other: MethodSignature,
): boolean {
  const results = other.results === null ? null : one.results;
  return (
    signaturesFit(one, other) &&
    [
      ...positions("", one.parameters),
      ...positions("result ", results ?? "0"),
    ].every((at) => one.types.has(at) && other.types.has(at))
  );
}

/** Where `methodType` puts each of `count` types: `0` is the first parameter, and `result 0` the first result. */
function positions(prefix: string, count: string): string[] {
  return Array.from({ length: Number(count) }, (_, at) => `${prefix}${at}`);
}

export function signaturesFit(
  one: MethodSignature,
  other: MethodSignature,
): boolean {
  const sameResults =
    one.results === null ||
    other.results === null ||
    one.results === other.results;
  return (
    one.parameters === other.parameters &&
    sameResults &&
    [...one.types].every(
      ([position, type]) => (other.types.get(position) ?? type) === type,
    )
  );
}
