/**
 * A function another file registers, as in `app.use(requireUser)`, is
 * described as that file's unit. Without the registration it is described
 * as a function its own file reaches.
 *
 * So an edit to `app.ts` changes what `auth.ts` has to add to the run,
 * and `auth.ts` may come from the cache. These find the summaries that a
 * unit now replaces, and the cached files with a body left undescribed.
 */

import { plainKeyOf } from "@suss/resolution";

import { bodiesLeadingTo } from "./closureRecords.js";
import { servedSummariesByKey } from "./parameterGaps.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { UnitRecord } from "@suss/extractor";
import type { SourceFileLookup } from "../bootstrap/sourceFileLookup.js";
import type { ScanRecord } from "./closureRecords.js";

export interface ServedRun {
  /** The summaries the cache serves. */
  readonly summaries: readonly BehavioralSummary[];
  /** The bodies each served file's units start at. */
  readonly starts: ReadonlyMap<string, readonly string[]>;
  /** The bodies those reach. */
  readonly bodies: readonly UnitRecord<ScanRecord>[];
}

/** The served summaries of functions that this run read as units. */
export function replacedByUnits(
  { summaries }: ServedRun,
  unitKeys: ReadonlySet<string>,
  lookup: SourceFileLookup,
  isReached: (summary: BehavioralSummary) => boolean,
): ReadonlySet<BehavioralSummary> {
  const reached = summaries.filter(isReached);
  return new Set(
    [...servedSummariesByKey(reached, unitKeys, lookup).values()].flat(),
  );
}

/** The starts of each served file that reaches a body no unit and no served summary describes. */
export function startsLeftUndescribed(
  { summaries, starts, bodies }: ServedRun,
  unitKeys: ReadonlySet<string>,
  lookup: SourceFileLookup,
): ReadonlyMap<string, readonly string[]> {
  // A method on a subclass has a summary only when it differs there.
  const reached = new Set(
    bodies.map(({ key }) => key).filter((key) => plainKeyOf(key) === key),
  );
  const described = servedSummariesByKey(summaries, reached, lookup);
  const undescribed = [...reached].filter(
    (key) => !described.has(key) && !unitKeys.has(key),
  );
  if (undescribed.length === 0) {
    return new Map();
  }

  const leading = bodiesLeadingTo(undescribed, bodies);
  return new Map(
    [...starts].filter(([, keys]) => keys.some((key) => leading.has(key))),
  );
}
