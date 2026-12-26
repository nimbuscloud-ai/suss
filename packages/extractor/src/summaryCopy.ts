import { markCopy } from "@suss/behavioral-ir";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";

/**
 * A copy of the summary, for a cache that keeps it as it is before the
 * later steps change the original. Those steps set fields of the summary,
 * of its identity, its location and its calls, and add gaps. Only these are
 * new objects here. Both summaries share the rest, so a step that wants to
 * change anything deeper has to put a new object in its place.
 */
export function copyOfSummary(summary: BehavioralSummary): BehavioralSummary {
  const effects = new Map<Effect, Effect>();
  // Transitions repeat each other's effects as the same objects, and a call is placed once for all of them.
  const copyOfEffect = (effect: Effect): Effect => {
    const known = effects.get(effect);
    if (known !== undefined) {
      return known;
    }

    const copy = { ...effect };
    effects.set(effect, copy);
    return copy;
  };

  const copy = {
    ...summary,
    identity: { ...summary.identity },
    location: { ...summary.location },
    gaps: [...summary.gaps],
    transitions: summary.transitions.map((transition) => ({
      ...transition,
      effects: transition.effects.map(copyOfEffect),
    })),
  };
  return markCopy(copy, summary);
}
