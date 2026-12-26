/**
 * What the code does when a field it reads off a response isn't there,
 * as the expression around the read says, worked out the same way for
 * every adapter:
 *
 *   throw new Error(body.message ?? body.error);  // takes the other one
 *   return body.items ? body.items.length : 0;    // asks first
 *
 * The adapter says how its language writes a fallback and a test. This
 * looks at one read alone. What an earlier test has shown, as in
 * `if (body.message)`, takes all the reads together.
 */

import type { WhenMissing } from "./responseReads.js";

/** `a ?? b`: the value taken first, and the one taken when that is missing. */
export interface Fallback<N> {
  /** Null when the node is itself the read, as `body.get("a", b)` is in Python. */
  readonly first: N | null;
  readonly otherwise: N;
  /** Set when `otherwise` runs whether or not the first value is missing, as an argument does. */
  readonly alwaysRuns?: true;
}

/** What only the adapter can say about the expressions around a read. */
export interface FallbackReading<N> {
  /** The same key for every handle on one node. */
  idOf(node: N): string | number;
  /** The expression this one is written in, or null at the statement around it. */
  around(node: N): N | null;
  /** The value inside parentheses and the like, or the node itself. */
  peeled(node: N): N;
  /** Null for an expression that isn't a fallback. */
  fallbackAt(node: N): Fallback<N> | null;
  /** What the node tests before it goes on, as a ternary does, or null. */
  testedBy(node: N): N | null;
  /** Whether the read itself throws when the value is missing, as `body["a"]` does in Python. */
  throwsWhenMissing(read: N): boolean;
}

/** What finding the names in a default also takes. */
export interface DefaultNamesReading<N> extends FallbackReading<N> {
  childrenOf(node: N): readonly N[];
  isName(node: N): boolean;
  /** The value a field read is read off, `body` for `body["a"]`, or null for any other node. */
  readOff(node: N): N | null;
}

/**
 * The names written in a default, for an adapter whose reads are key
 * reads and never names. The default in `body.get("items") or body` is
 * the whole body, which the choice takes when there are no items. The
 * `body` of a read that is one of the choice's own values is left out.
 */
export function namesInDefaults<N>(
  within: N,
  reading: DefaultNamesReading<N>,
): N[] {
  const names: N[] = [];
  const seen = new Set<string | number>();
  const visit = (node: N, inDefault: boolean): void => {
    const id = reading.idOf(node);
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    if (inDefault && reading.isName(node)) {
      names.push(node);
      return;
    }

    const base = reading.readOff(node);
    if (base !== null && whenMissingAt(node, reading)?.is === "another") {
      seen.add(reading.idOf(base));
    }
    // Before the children, since a node is only visited once.
    const otherwise = reading.fallbackAt(node)?.otherwise;
    if (otherwise !== undefined) {
      visit(otherwise, true);
    }
    for (const child of reading.childrenOf(node)) {
      visit(child, inDefault);
    }
  };
  visit(within, false);
  return names;
}

/** Null for a read that needs the value. */
export function whenMissingAt<N>(
  read: N,
  reading: FallbackReading<N>,
): WhenMissing | null {
  if (reading.fallbackAt(read) !== null) {
    return anotherOf(read, reading);
  }
  const survives = !reading.throwsWhenMissing(read);
  const same = (a: N | null, b: N): boolean =>
    a !== null && reading.idOf(reading.peeled(a)) === reading.idOf(b);

  // `direct` until the climb leaves the value for something built from
  // it: `String(body.message) ?? "failed"` never takes the fallback.
  let inside = read;
  let direct = true;
  let around = reading.around(inside);
  while (around !== null) {
    const fallback = reading.fallbackAt(around);
    const takenInstead =
      same(fallback?.otherwise ?? null, inside) &&
      (survives || fallback?.alwaysRuns !== true);
    if (
      takenInstead ||
      (direct && survives && same(fallback?.first ?? null, inside))
    ) {
      return anotherOf(around, reading);
    }
    if (survives && same(reading.testedBy(around), inside)) {
      return { is: "tested" };
    }
    if (reading.idOf(reading.peeled(around)) !== reading.idOf(inside)) {
      direct = false;
      inside = around;
    }
    around = reading.around(around);
  }
  return null;
}

function anotherOf<N>(fallback: N, reading: FallbackReading<N>): WhenMissing {
  const whole = wholeFallback(fallback, reading);
  return {
    is: "another",
    of: reading.idOf(whole),
    among: valuesIn(whole, reading),
  };
}

/** The whole chain a fallback is part of: `a ?? b ?? c`, given `a ?? b`. */
function wholeFallback<N>(fallback: N, reading: FallbackReading<N>): N {
  let whole = fallback;
  let around = reading.around(whole);
  while (around !== null) {
    if (reading.fallbackAt(around) !== null) {
      whole = around;
    } else if (reading.idOf(reading.peeled(around)) !== reading.idOf(whole)) {
      break;
    }
    around = reading.around(around);
  }
  return whole;
}

/** How many values a chain picks between: three for `a ?? b ?? c`. */
function valuesIn<N>(value: N, reading: FallbackReading<N>): number {
  const fallback = reading.fallbackAt(reading.peeled(value));
  if (fallback === null) {
    return 1;
  }
  const first = fallback.first === null ? 1 : valuesIn(fallback.first, reading);
  return first + valuesIn(fallback.otherwise, reading);
}
