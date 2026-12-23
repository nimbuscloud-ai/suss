/**
 * Answers a run works out once and gives to every file that asks.
 *
 * The cache reads a file again when a file its summaries came from
 * changes, so whoever asks second depends on the same files as whoever
 * asked first. A plain `Map` or `??=` forgets them, and the second file
 * keeps a summary that is out of date. Anything that outlives one
 * question goes through here, unless its answer comes only from the
 * syntax of a file the question has already read.
 */

import { recordReads, withReadsNoted } from "./depTracking.js";

import type { ReadCounter } from "@suss/values";
import type { Reads } from "./reads.js";

/** Notes the files behind work that is kept, and records them again on each later use. */
export const fileReads: ReadCounter<Reads> = {
  noted: withReadsNoted,
  again: recordReads,
};

/** A function that calls `ask` the first time and gives back the same answer after that. */
export function readOnce<T>(ask: () => T): () => T {
  let kept: ReturnType<typeof fileReads.noted<T>> | undefined;
  return () => {
    if (kept === undefined) {
      kept = fileReads.noted(ask);
    } else {
      fileReads.again(kept.reads);
    }
    return kept.value;
  };
}

interface Answers<K, V> {
  get(key: K): (() => V) | undefined;
  set(key: K, answer: () => V): unknown;
}

/** The answer kept under `key`, from `ask` when nobody has asked for it yet. */
export function askedOnce<K, V>(
  answers: Answers<K, V>,
  key: K,
  ask: () => V,
): V {
  const known = answers.get(key);
  if (known !== undefined) {
    return known();
  }

  const answer = readOnce(ask);
  answers.set(key, answer);
  return answer();
}

export interface AnswersPerRun<K extends object, V> {
  /** The answer for `key`, asked at most once for each store. */
  of(store: object, key: K, ask: () => V): V;
}

/** Answers kept for as long as the resolution store they were asked of, which is one run. */
export function createAnswersPerRun<K extends object, V>(): AnswersPerRun<
  K,
  V
> {
  const byStore = new WeakMap<object, WeakMap<K, () => V>>();
  return {
    of(store, key, ask) {
      const answers = byStore.get(store) ?? new WeakMap<K, () => V>();
      byStore.set(store, answers);
      return askedOnce(answers, key, ask);
    },
  };
}
