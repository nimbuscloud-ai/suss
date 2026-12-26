/**
 * Work that several units of a run need, done for the first one that asks.
 *
 * A read of a unit leaves more behind than its value: which files it
 * read, for the cache, and which named types it mentioned, for the
 * unit's own table. Every unit that gets the value gets both, as if it
 * had done the work itself. The value is one object that all of them
 * have, so nobody may write into it.
 */

import {
  definitionsInProgress,
  withMentionsHeld,
  writeNotedDefinitions,
} from "./shapes/definitions.js";

import type { ResolutionStore } from "./facts/store.js";

/** What `work` gives for `key`, which has to say everything it depends on besides the store. */
export function sharedByUnits<T>(
  store: ResolutionStore,
  key: string,
  work: () => T,
): T {
  // Without a table, a type is spelled out where it is met, so the value differs.
  const table = definitionsInProgress() === null ? "spelled out" : "named";
  const { value, held } = store.rememberedWork(`${table}|${key}`, () =>
    withMentionsHeld(work),
  );
  writeNotedDefinitions(held);
  return value;
}
