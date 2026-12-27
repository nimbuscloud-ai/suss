/**
 * Counts whether a value needs a parameter that a chain of calls leaves
 * open, so a reader knows if asking for more callers could change it.
 *
 * The statements before an expression read parameters too, and so do the
 * other arguments of a call. None of those say anything about the value,
 * so the engine works each of them out apart, and the values they leave
 * behind count again when something uses them.
 */

import type { Kept, ReadCounter } from "./reads.js";

/** What was read for something kept, and whether an open parameter was among it. */
export interface OpenReads {
  readonly others: unknown;
  readonly open: boolean;
}

export class OpenReadCounter implements ReadCounter<OpenReads> {
  /** Whether what the engine is working out has used an open parameter so far. */
  open = false;

  constructor(private readonly others: ReadCounter) {}

  noted<T>(work: () => T): Kept<T, OpenReads> {
    const { value: result, reads } = this.others.noted(() => this.apart(work));
    this.open ||= result.open;
    return {
      value: result.value,
      reads: { others: reads, open: result.open },
    };
  }

  again({ others, open }: OpenReads): void {
    this.others.again(others);
    this.open ||= open;
  }

  /** Runs `work` and says whether it used an open parameter, without counting that for anything around it. */
  apart<T>(work: () => T): { readonly value: T; readonly open: boolean } {
    const before = this.open;
    this.open = false;
    const value = work();
    const { open } = this;
    this.open = before;
    return { value, open };
  }
}
