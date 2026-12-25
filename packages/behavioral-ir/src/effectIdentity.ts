/**
 * When two effects are the same effect, and how repeats are folded.
 *
 * A transition lists each effect once, so a schema validator called
 * thirteen times on one path is one effect with `count: 13`. The count
 * is the only place that multiplicity is kept, and a reader that needs
 * it reads the field rather than counting entries.
 *
 * Four fields stay out of the key. `groupId`, `location` and `caughtBy`
 * say which site produced an effect rather than what the effect is, and
 * `count` is the result of the fold. The folded effect keeps the first
 * site's `location`, and the handlers around every site. Only the top
 * level is filtered, since an argument may have a field called `count`.
 */

import type { Effect } from "./index.js";

const NOT_IN_KEY: ReadonlySet<string> = new Set([
  "groupId",
  "count",
  "location",
  "caughtBy",
]);

/**
 * A callee's text with its whitespace normalized. A callee is the call
 * expression as it was written, so a chain broken across lines keeps
 * its newlines and indentation, and the same call written on one line
 * elsewhere is a different string. Code that matches an effect by its
 * callee text should normalize it here first.
 */
export function normalizeCalleeText(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/ ?(\??\.) ?/g, "$1")
    .trim();
}

/** JSON with object keys in a fixed order, so two equal values agree. */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
    .join(",")}}`;
}

/** Two effects with the same key are the same effect. */
export function effectKey(effect: Effect): string {
  const identifying = Object.fromEntries(
    Object.entries(effect).filter(([field]) => !NOT_IN_KEY.has(field)),
  );
  return stableJson(identifying);
}

/**
 * One entry per effect, in the order they first appeared, with `count`
 * set on any that turned up more than once.
 */
export function foldRepeatedEffects(
  effects: readonly Effect[],
  keyOf: (effect: Effect, at: number) => string = effectKey,
): Effect[] {
  const kept: Effect[] = [];
  const firstAt = new Map<string, number>();

  for (const [index, effect] of effects.entries()) {
    const key = keyOf(effect, index);
    const at = firstAt.get(key);
    if (at === undefined) {
      firstAt.set(key, kept.length);
      kept.push(effect);
      continue;
    }

    const first = kept[at] as Effect;
    kept[at] = withHandlersOf(
      { ...first, count: (first.count ?? 1) + 1 },
      effect,
    );
  }

  return kept;
}

/** The folded call with what is around another of its sites. A site without a handler leaves it without one. */
function withHandlersOf(folded: Effect, other: Effect): Effect {
  if (folded.type !== "invocation" || folded.caughtBy === undefined) {
    return folded;
  }
  const around = other.type === "invocation" ? other.caughtBy : undefined;
  if (around === undefined) {
    const { caughtBy: _, ...rest } = folded;
    return rest;
  }
  const known = new Set(folded.caughtBy.map(stableJson));
  const added = around.filter((one) => !known.has(stableJson(one)));
  return added.length === 0
    ? folded
    : { ...folded, caughtBy: [...folded.caughtBy, ...added] };
}
