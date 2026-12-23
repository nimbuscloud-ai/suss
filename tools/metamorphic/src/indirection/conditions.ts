import type { Transition } from "@suss/behavioral-ir";

/** The conditions of one ending, in the form the comparison takes. */
export interface Guarded {
  readonly conditions: Transition["conditions"];
  /**
   * An ending that lost its last condition says it always happens, which
   * is another statement, and not only a shorter one.
   */
  readonly isGuarded: boolean;
}

export function guarded(conditions: Transition["conditions"]): Guarded {
  return { conditions, isGuarded: conditions.length > 0 };
}
