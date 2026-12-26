import { type Visitor, visitStep } from "./visit.js";

import type { Steps, Try } from "./body.js";

/** The `try` that's written at a place, wherever it is in some steps, or null when no step was made for it. */
export function tryAt(
  steps: Steps,
  place: { readonly start: number; readonly end: number },
): Try | null {
  let found: Try | null = null;
  const visitor: Visitor = {
    step: (one) => {
      if (one.start > place.start || one.end < place.end) {
        return;
      }

      const isThere = one.start === place.start && one.end === place.end;
      if (one.kind === "try" && isThere) {
        found = one;
        return;
      }
      visitStep(one, visitor);
    },
    expression: () => {},
    target: () => {},
    test: () => {},
    fragment: () => {},
  };
  for (const step of steps) {
    visitor.step(step);
  }
  return found;
}
