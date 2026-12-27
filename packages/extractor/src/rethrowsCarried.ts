/**
 * A handler that throws again what it caught, `catch (e) { throw e }`,
 * throws the value a throw in its `try` threw, on each path where the
 * handler caught that throw. Such a rethrow gets that throw's class and
 * status there.
 *
 * The throw's own branches then go when a handler surely caught it and a
 * rethrow threw it again. Every path to the throw went into that handler,
 * so the handler's paths already record what the throw does, and keeping
 * the throw as well would show its condition twice. A throw whose catch
 * is uncertain keeps its branches, as does one that no rethrow threw
 * again, such as one a handler rejects a promise with.
 */

import { catchMatch, classLibrariesOf, raiseLeaves } from "./caughtOnTheWay.js";

import type { CaughtClasses, RaisedClass } from "@suss/behavioral-ir";
import type { RawBranch } from "./index.js";
import type { CaughtThrow } from "./paths/enumeratePaths.js";

/** A branch, the caller's handle for its terminal, and the throws a handler caught on its path. */
export interface BranchOnPath<Terminal> {
  readonly branch: RawBranch;
  readonly terminal: Terminal;
  /**
   * The branches read from one path share this array, and no two paths
   * share one that has a caught throw in it. A rethrow is carried once
   * for each array.
   */
  readonly caughtThrows: readonly CaughtThrow<Terminal>[];
}

/**
 * The branches with each rethrow throwing what its handler caught.
 * `rethrowOf` gives, for a terminal that throws the value a handler
 * caught, the `site` of that handler's try, and undefined for any other
 * terminal.
 */
export function carryRethrows<Terminal>(
  placed: readonly BranchOnPath<Terminal>[],
  rethrowOf: (terminal: Terminal) => unknown,
): RawBranch[] {
  if (placed.every(({ caughtThrows }) => caughtThrows.length === 0)) {
    return placed.map(({ branch }) => branch);
  }
  const own = raisesOf(placed);
  const thrownAgain = new Set<Terminal>();
  const carried = new Map<Terminal, Set<readonly CaughtThrow<Terminal>[]>>();
  const out = placed.map(({ branch, terminal, caughtThrows }) => {
    const from = firstThrowOf(terminal, caughtThrows, rethrowOf);
    if (from === undefined) {
      return branch;
    }
    const original = from.thrown
      .map((thrown) => own.get(thrown))
      .find((one) => one !== undefined);
    if (original === undefined) {
      return branch;
    }
    // A rethrow read once per class its handler narrowed the error to is
    // carried once per path, and not at all past a test the original fails.
    const paths = carried.get(terminal) ?? new Set();
    carried.set(terminal, paths);
    if (
      paths.has(caughtThrows) ||
      excludes(branch.raised, original.raised) ||
      raiseLeaves(original) === "no"
    ) {
      return null;
    }
    paths.add(caughtThrows);
    for (const step of from.through) {
      for (const thrown of step.thrown) {
        thrownAgain.add(thrown);
      }
    }
    return withRaiseOf(branch, original);
  });
  return out.filter((branch, at): branch is RawBranch => {
    const terminal = placed[at]?.terminal;
    return (
      branch !== null && (terminal === undefined || !thrownAgain.has(terminal))
    );
  });
}

/**
 * Whether what a rethrow was read as raising, the class its handler's
 * test narrowed the caught error to or any class under it, surely leaves
 * out the class the original throw raised.
 */
function excludes(
  rethrown: RaisedClass | undefined,
  original: RaisedClass | undefined,
): boolean {
  if (rethrown?.mayBeSubclass === undefined || original === undefined) {
    return false;
  }
  const classes = [rethrown, ...(rethrown.orClasses ?? [])];
  const under: CaughtClasses = {
    catches: classes.map((one) => one.exceptionType),
    catchesAncestry: Object.fromEntries(
      classes.map((one) => [
        one.exceptionType,
        {
          ancestors: [...(one.exceptionAncestors ?? [])],
          ...(one.ancestryIncomplete === true ? { incomplete: true } : {}),
          ...classLibrariesOf(one),
        },
      ]),
    ),
  };
  return catchMatch(under, original) === "no";
}

/**
 * One branch for each throw a handler caught on some path, to read what
 * it raises from. A throw whose branches raise different things, such as
 * the two arms of `throw cond ? a : b`, is left out.
 */
function raisesOf<Terminal>(
  placed: readonly BranchOnPath<Terminal>[],
): Map<Terminal, RawBranch> {
  const caught = new Set(
    placed.flatMap(({ caughtThrows }) =>
      caughtThrows.flatMap((one) => one.thrown),
    ),
  );
  const seen = new Map<Terminal, { branch: RawBranch; raise: string }>();
  const mixed = new Set<Terminal>();
  for (const { terminal, branch } of placed) {
    if (!caught.has(terminal)) {
      continue;
    }
    const raise = raiseKey(branch);
    const first = seen.get(terminal);
    if (first === undefined) {
      seen.set(terminal, { branch, raise });
    } else if (first.raise !== raise) {
      mixed.add(terminal);
    }
  }
  const own = new Map<Terminal, RawBranch>();
  for (const [terminal, { branch }] of seen) {
    if (!mixed.has(terminal)) {
      own.set(terminal, branch);
    }
  }
  return own;
}

function raiseKey(branch: RawBranch): string {
  const { location: _location, ...terminal } = branch.terminal;
  return JSON.stringify([
    terminal,
    branch.raised,
    branch.raisedAtCalls,
    branch.statusCodeReading,
  ]);
}

/**
 * The throw whose value a rethrow throws on this path, following a rethrow
 * of a rethrow back to the first throw, and the caught throws on the way
 * that a handler surely caught.
 */
function firstThrowOf<Terminal>(
  terminal: Terminal,
  caughtThrows: readonly CaughtThrow<Terminal>[],
  rethrowOf: (terminal: Terminal) => unknown,
):
  | { thrown: readonly Terminal[]; through: CaughtThrow<Terminal>[] }
  | undefined {
  const through: CaughtThrow<Terminal>[] = [];
  let current: readonly Terminal[] = [terminal];
  let before = caughtThrows.length;
  for (;;) {
    const site = current
      .map(rethrowOf)
      .find((one) => one !== undefined && one !== null);
    const at =
      site === undefined ? -1 : lastIndexAt(caughtThrows, site, before);
    const step = caughtThrows[at];
    if (step === undefined) {
      break;
    }
    if (step.surely) {
      through.push(step);
    }
    current = step.thrown;
    before = at;
  }
  return current[0] === terminal && current.length === 1
    ? undefined
    : { thrown: current, through };
}

function lastIndexAt<Terminal>(
  caughtThrows: readonly CaughtThrow<Terminal>[],
  site: unknown,
  before: number,
): number {
  for (let at = before - 1; at >= 0; at--) {
    if (caughtThrows[at]?.site === site) {
      return at;
    }
  }
  return -1;
}

/** The rethrow's branch, throwing what the original throws. */
function withRaiseOf(branch: RawBranch, original: RawBranch): RawBranch {
  const {
    raised: _raised,
    raisedAtCalls: _atCalls,
    statusCodeReading: _reading,
    ...rest
  } = branch;
  return {
    ...rest,
    terminal: { ...original.terminal, location: branch.terminal.location },
    ...(original.raised === undefined ? {} : { raised: original.raised }),
    ...(original.raisedAtCalls === true ? { raisedAtCalls: true } : {}),
    ...(original.endedBy === undefined ? {} : { endedBy: original.endedBy }),
    ...(original.statusCodeReading === undefined
      ? {}
      : { statusCodeReading: original.statusCodeReading }),
  };
}
