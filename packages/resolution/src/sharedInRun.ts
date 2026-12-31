/**
 * Work that several units of a run need, such as reading a helper that
 * many callers share, done once.
 *
 * A cache keeps what each unit depended on. So a unit that gets a result
 * somebody else worked out is charged for it too, or a later run would
 * keep the unit after the helper changed.
 */

import { type Dependencies, noDependencies } from "./dependencyLedger.js";
import { observerOf } from "./program.js";

import type { Database } from "@suss/datalog";

interface SharedResult {
  readonly value: unknown;
  readonly charged: Dependencies;
}

const sharedByDb = new WeakMap<Database, Map<string, SharedResult>>();

/**
 * What `work` gives for `key`, which has to say everything the work
 * depends on besides `db`. Every caller gets the same object, so nobody
 * may write into it.
 */
export function sharedInRun<T>(db: Database, key: string, work: () => T): T {
  const shared = sharedByDb.get(db) ?? new Map<string, SharedResult>();
  sharedByDb.set(db, shared);
  const observer = observerOf(db);
  const known = shared.get(key);
  if (known !== undefined) {
    observer?.chargeAgain(known.charged);
    return known.value as T;
  }

  const charged = noDependencies();
  const value =
    observer === undefined ? work() : observer.charging(charged, work);
  shared.set(key, { value, charged });
  return value;
}
