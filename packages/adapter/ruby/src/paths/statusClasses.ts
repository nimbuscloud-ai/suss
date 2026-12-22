/**
 * The response classes a library gives a range of statuses each, as
 * Net::HTTP does. `r.is_a?(Net::HTTPSuccess)` then tests the status of
 * `r`. The packs list the classes, and a run binds them to its facts so
 * the predicate reader finds them.
 */

import { statusWithin } from "@suss/behavioral-ir";

import type { Predicate, StatusBounds, ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { RubyPack } from "../pack.js";

/** The statuses each class of response has, and the member that gives the number. */
export interface ResponseClasses {
  readonly statusMember: string;
  readonly statuses: Readonly<Record<string, StatusBounds>>;
}

interface ResponseClass {
  readonly statusMember: string;
  readonly bounds: StatusBounds;
}

const classesByDb = new WeakMap<Database, ReadonlyMap<string, ResponseClass>>();

/** Say which response classes the run's packs list, for conditions read through `db`. */
export function bindResponseClasses(
  db: Database,
  packs: readonly RubyPack[],
): void {
  const classes = new Map<string, ResponseClass>();
  for (const { responseClasses } of packs) {
    for (const [name, bounds] of Object.entries(
      responseClasses?.statuses ?? {},
    )) {
      if (responseClasses !== undefined) {
        const { statusMember } = responseClasses;
        classes.set(name, { statusMember, bounds });
      }
    }
  }
  classesByDb.set(db, classes);
}

/** The test on the status of `response` that being an instance of this class comes to, or null for a class no pack lists. */
export function statusOfClass(
  response: ValueRef | null,
  className: string,
  db: Database | undefined,
): Predicate | null {
  const listed =
    db === undefined
      ? undefined
      : classesByDb.get(db)?.get(className.replace(/^::/, ""));
  if (listed === undefined || response?.type !== "dependency") {
    return null;
  }
  const accessChain = [...response.accessChain, listed.statusMember];
  return statusWithin({ ...response, accessChain }, listed.bounds);
}
