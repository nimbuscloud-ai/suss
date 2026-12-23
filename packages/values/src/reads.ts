/**
 * What a value was read from, for a language whose results depend on it.
 *
 * The engine keeps values and states it has worked out and gives them to
 * later questions. A cache that reads a file again when one of the files
 * behind its summary changes has to know those files for every question,
 * the later ones included. So whatever the engine keeps, it keeps with
 * what was read for it, and counts that again on each use.
 */

/** Something worked out once, with what was read for it, which only the language looks into. */
export interface Kept<T, Reads = unknown> {
  readonly value: T;
  readonly reads: Reads;
}

export interface ReadCounter<Reads = unknown> {
  /** Runs `work` and gives back what it read along with its result. */
  noted<T>(work: () => T): Kept<T, Reads>;
  /** Counts these again, for a question that uses something kept. */
  again(reads: Reads): void;
}

/** For a language that counts what it reads some other way, or not at all. */
export const COUNTS_NOTHING: ReadCounter = {
  noted: (work) => ({ value: work(), reads: undefined }),
  again: () => undefined,
};
