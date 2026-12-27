import { markCopy } from "@suss/behavioral-ir";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/**
 * A copy of the summary, for a cache that keeps it as it is before the
 * later steps change the original. The type definitions are the same
 * objects in both. No step changes one, and on an app with many models
 * they're a third of what there is to copy.
 */
export function copyOfSummary(summary: BehavioralSummary): BehavioralSummary {
  const { definitions: _, ...changing } = summary;
  return markCopy({ ...summary, ...structuredClone(changing) }, summary);
}
