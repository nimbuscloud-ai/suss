import { composeCalleeThrows } from "./composeCalleeThrows.js";
import { composeWrappers } from "./composeWrappers.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ComposeOptions } from "./composeWrappers.js";

/**
 * Every summary with what runs on each unit's behalf folded into it: the
 * throws of the helpers it calls, then the code registered around it,
 * which settles those throws against the unit's error handlers.
 */
export function composeUnits(
  summaries: readonly BehavioralSummary[],
  options: ComposeOptions = {},
): BehavioralSummary[] {
  return composeWrappers(composeCalleeThrows(summaries, options), options);
}
