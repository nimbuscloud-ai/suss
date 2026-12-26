/**
 * Which variables of the bodies around it each body of a file uses. An
 * adapter says so for every read and write in its first pass over the file,
 * so `reads` and `writes` of a function are known before its steps are made.
 */

import type { Body, Captures, Variable } from "./body.js";

export class CapturesInFile {
  private readonly byBody = new Map<
    Body,
    Record<keyof Captures, Set<Variable>>
  >();

  readIn(body: Body, variable: Variable): void {
    this.use("reads", variable, body);
  }

  writtenIn(body: Body, variable: Variable): void {
    this.use("writes", variable, body);
  }

  /** Counts for the body, and for every one between it and the body that declares the variable. */
  private use(how: keyof Captures, variable: Variable, usedIn: Body): void {
    const { declaredBy } = variable;
    if (typeof declaredBy === "string") {
      return;
    }
    for (
      let body: Body | null = usedIn;
      body !== null && body !== declaredBy;
      body = body.around
    ) {
      let captures = this.byBody.get(body);
      if (captures === undefined) {
        captures = { reads: new Set(), writes: new Set() };
        this.byBody.set(body, captures);
      }
      captures[how].add(variable);
    }
  }

  of(body: Body): Captures {
    const captures = this.byBody.get(body);
    return {
      reads: [...(captures?.reads ?? [])],
      writes: [...(captures?.writes ?? [])],
    };
  }
}
