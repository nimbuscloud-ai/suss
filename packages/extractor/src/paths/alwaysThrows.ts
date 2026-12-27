/**
 * The functions whose every path ends in an error.
 *
 *   export function refuse(error: RestError): never {
 *     throw new HttpException(error.message, error.statusCode);
 *   }
 *
 * Nothing after a call of one runs, so the call ends the caller's path the
 * way a `throw` there does. The path engine reads the function's own paths
 * for this, so a handler around the error, an early return or a loop counts
 * here as it does everywhere else.
 */

import { reasonToDegrade, throwsOnEveryPath } from "./enumeratePaths.js";

import type { StatementBlock } from "./structuredStatement.js";

export interface AlwaysThrowsQuestions<Fn> {
  /** The same text for one function, whichever way somebody got to it. */
  keyOf(fn: Fn): string;
  /**
   * The statements of a function, where a call ends the path when
   * `throws` says so for the function it runs. Null when a call of the
   * function doesn't run its statements, as for a generator.
   */
  statementsOf(
    fn: Fn,
    throws: (called: Fn) => boolean,
  ): StatementBlock<unknown> | null;
  /** Works something out once. A language with a cache counts what was read for it again on each later use. */
  keep?<T>(ask: () => T): () => T;
}

const keepValue = <T>(ask: () => T): (() => T) => {
  const value = ask();
  return () => value;
};

/** A function that throws if another one does, which is still being read. */
interface Waiting {
  readonly answer: () => boolean;
  /** The place in `open` of the first function it relies on. */
  readonly reliesOn: number;
}

const ON_NOBODY = Number.POSITIVE_INFINITY;

/**
 * A function that calls itself comes back only if one of its paths comes
 * back without that call, so the call is taken to throw while the answer is
 * being worked out. Functions that call each other in a ring wait for the
 * first of them that somebody asked about. If it throws they all do, and if
 * it comes back they are read again.
 */
export class AlwaysThrows<Fn> {
  private readonly known = new Map<string, () => boolean>();
  /** The functions being read, each with its place in the order they were asked about. */
  private readonly open = new Map<string, number>();
  private readonly waiting = new Map<string, Waiting>();
  /** The first open function that the reading at hand has relied on so far. */
  private reliesOn = ON_NOBODY;

  constructor(private readonly questions: AlwaysThrowsQuestions<Fn>) {}

  has(fn: Fn): boolean {
    const key = this.questions.keyOf(fn);
    const known = this.known.get(key);
    if (known !== undefined) {
      return known();
    }

    const place = this.open.get(key);
    if (place !== undefined) {
      this.rely(place);
      return true;
    }

    const waiting = this.waiting.get(key);
    if (waiting !== undefined) {
      this.rely(waiting.reliesOn);
      return waiting.answer();
    }
    return this.work(fn, key);
  }

  private rely(place: number): void {
    this.reliesOn = Math.min(this.reliesOn, place);
  }

  private work(fn: Fn, key: string): boolean {
    const before = this.reliesOn;
    const waitedBefore = this.waiting.size;
    const place = this.open.size;
    this.reliesOn = ON_NOBODY;
    this.open.set(key, place);
    try {
      const keep = this.questions.keep ?? keepValue;
      const answer = keep(() => this.read(fn));
      const throws = answer();
      if (throws && this.reliesOn < place) {
        this.waiting.set(key, { answer, reliesOn: this.reliesOn });
      } else {
        this.settle(key, answer, throws, waitedBefore);
        this.reliesOn = ON_NOBODY;
      }
      return throws;
    } finally {
      this.open.delete(key);
      this.rely(before);
    }
  }

  /** Each one that waits here relied on this function, directly or through others, so it needs what was read for this one. */
  private settle(
    key: string,
    answer: () => boolean,
    throws: boolean,
    waitedBefore: number,
  ): void {
    this.known.set(key, answer);
    for (const one of [...this.waiting.keys()].slice(waitedBefore)) {
      this.waiting.delete(one);
      if (throws) {
        this.known.set(one, answer);
      }
    }
  }

  private read(fn: Fn): boolean {
    try {
      const statements = this.questions.statementsOf(fn, (called) =>
        this.has(called),
      );
      return statements !== null && throwsOnEveryPath(statements);
    } catch (error) {
      if (reasonToDegrade(error) === null) {
        throw error;
      }
      return false;
    }
  }
}

/** A function by its last statement: it can only throw on every path if some function of each of these names does. */
export interface MayThrow {
  readonly name: string;
  readonly ifThrows: readonly string[];
}

/**
 * The names a function that always throws can have in a project. An adapter
 * lists each function whose last statement may throw, which takes one look
 * at the syntax, and then asks what a call runs only for these names.
 */
export function namesThatMayThrow(
  functions: readonly MayThrow[],
): ReadonlySet<string> {
  const names = new Set(functions.map(({ name }) => name));
  const left = functions.filter(({ ifThrows }) =>
    ifThrows.every((one) => names.has(one)),
  );
  return left.length === functions.length ? names : namesThatMayThrow(left);
}
