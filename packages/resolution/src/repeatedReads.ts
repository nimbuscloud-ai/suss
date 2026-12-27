/**
 * Reads that are made again for everybody who takes an answer from a memo.
 *
 * A cache charges a read to the work that is going on. Work that takes an
 * answer somebody else worked out depends on the same reads, so they are
 * made again for it. Nobody has to while nothing observes the database.
 */

import { isObserved } from "./program.js";

import type { Database } from "@suss/datalog";

type Reads = Map<string, () => unknown>;

export class RepeatedReads {
  /** What each answer that is being worked out has read so far, by an id, so one read is only made again once. */
  private readonly noting: Reads[] = [];

  constructor(private readonly db: Database) {}

  make<T>(id: string, read: () => T): T {
    for (const reads of this.noting) {
      reads.set(id, read);
    }
    return read();
  }

  /** Works out an answer, and returns a function that makes its reads again and gives the answer. */
  keep<T>(ask: () => T): () => T {
    if (!isObserved(this.db)) {
      const value = ask();
      return () => value;
    }
    const reads: Reads = new Map();
    this.noting.push(reads);
    try {
      const value = ask();
      return () => {
        for (const [id, read] of reads) {
          this.make(id, read);
        }
        return value;
      };
    } finally {
      this.noting.pop();
    }
  }
}
