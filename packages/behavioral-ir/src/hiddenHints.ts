/**
 * Finds where a summary can have something to hide, so the walk leaves out
 * the rest.
 *
 * A value is hidden for its own text, or for a name that is in the summary
 * near it. So the search asks `canHide` about every key and every text, and
 * gives back all objects on the way to one that can. It doesn't know which
 * name belongs to which value, so it's one short loop. The walk has all the
 * rules, and sees about one object in seventy.
 *
 * The search also remembers the lists of transitions, the type definitions
 * and the objects under `metadata` that it has been through. Many summaries
 * share one, and a run comes back to all of them when it writes them.
 */

import {
  canHide,
  isTypeUnder,
  type KeyRule,
  type Part,
  ruleOf,
} from "./hiddenRules.js";

type Node = Record<string, unknown>;

/** What a walk gave back for an object, and the texts it found there under the name of a secret. */
export interface Walked {
  hidden: unknown;
  byName: ReadonlySet<string>;
}

const NONE: ReadonlySet<never> = new Set<never>();

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

/** The walk gives any other value back as it is, whatever the key above it says. */
export const canHaveText = (value: unknown): value is string | object =>
  typeof value === "string" || isObject(value);

/**
 * What was searched and walked already. Nothing may change one of these
 * objects in place and put in a value from the source, because nothing
 * looks inside again. A summary isn't in here itself, since commands do set
 * fields of one after it was composed.
 */
export class Marks {
  readonly walked = new WeakMap<object, Walked>();
  readonly hints = new WeakMap<object, ReadonlySet<unknown>>();
  private readonly originals = new WeakMap<object, object>();

  copied(copy: unknown, original: unknown): void {
    if (isObject(copy) && isObject(original)) {
      this.originals.set(copy, original);
    }
  }

  /** What an earlier search found in the object. A copy is searched itself when its original has something to hide. */
  hintsFor(part: object): ReadonlySet<unknown> | undefined {
    const original = this.originals.get(part);
    const nothing =
      original !== undefined && this.hints.get(original)?.size === 0;
    return this.hints.get(part) ?? (nothing ? NONE : undefined);
  }

  /** Says that nothing in the object is left to hide. */
  hidden(part: unknown): void {
    if (isObject(part)) {
      this.walked.set(part, { hidden: part, byName: NONE });
      this.hints.set(part, NONE);
    }
  }
}

const TYPE_MARKS = new Marks();
const VALUE_MARKS = new Marks();

/** A type and a value go by different rules, so an object walked as one of them can still have something to hide as the other. */
export const marksFor = (inType: boolean): Marks =>
  inType ? TYPE_MARKS : VALUE_MARKS;

/** The search doesn't know what else an object can be, so the walk goes into any other one. */
function isPlain(node: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(node);
  return (
    prototype === Object.prototype ||
    prototype === Array.prototype ||
    prototype === null
  );
}

class Search {
  found = new Set<unknown>();
  /** Every transition repeats the effects and conditions before it, as the same objects. */
  private readonly nothingIn = new Set<unknown>();

  /** Where the walk uses marks. In a type a field can have the same key, and there the walk has none. */
  private readonly parts: Partial<Record<Part, (value: object) => boolean>> = {
    definitions: (value) =>
      this.once(value, true, () => this.eachOnce(value, true)),
    metadata: (value) => this.eachOnce(value, false),
    shared: (value) => this.shared(value),
    transitions: (value) =>
      this.once(value, false, () => this.in(value, false)),
  };

  /** Whether something in the object can be hidden, or be the reason to hide something. */
  in(node: object, inType: boolean): boolean {
    let any = !isPlain(node);
    if (Array.isArray(node)) {
      for (let at = 0; at < node.length; at++) {
        any = this.at(node[at], inType) || any;
      }
      return this.noted(node, any);
    }

    for (const key in node) {
      const value = (node as Node)[key];
      if (canHaveText(value)) {
        any = this.under(ruleOf(key), node, value, inType) || any;
      }
    }
    return this.noted(node, any);
  }

  private under(
    rule: KeyRule,
    node: object,
    value: string | object,
    inType: boolean,
  ): boolean {
    const search =
      inType || rule.part === null ? undefined : this.parts[rule.part];
    const inside =
      search !== undefined && isObject(value)
        ? search(value)
        : this.at(value, inType || isTypeUnder(rule, node));
    return inside || rule.canHide;
  }

  private at(value: unknown, inType: boolean): boolean {
    if (typeof value === "string") {
      return canHide(value);
    }
    return isObject(value) && this.in(value, inType);
  }

  private noted(node: object, any: boolean): boolean {
    if (any) {
      this.found.add(node);
    }
    return any;
  }

  private shared(items: object): boolean {
    if (!Array.isArray(items)) {
      return this.in(items, false);
    }

    let any = false;
    for (const item of items) {
      if (this.nothingIn.has(item)) {
        continue;
      }

      if (this.found.has(item) || this.at(item, false)) {
        any = true;
        continue;
      }
      this.nothingIn.add(item);
    }
    return this.noted(items, any);
  }

  private once(value: object, inType: boolean, search: () => void): boolean {
    const marks = marksFor(inType);
    let inside = marks.hintsFor(value);
    if (inside === undefined) {
      const around = this.found;
      this.found = new Set();
      search();
      inside = this.found;
      this.found = around;
      marks.hints.set(value, inside);
    }

    for (const node of inside) {
      this.found.add(node);
    }
    return inside.size > 0;
  }

  private eachOnce(values: object, inType: boolean): boolean {
    let any = !isPlain(values);
    for (const key in values) {
      const value = (values as Node)[key];
      if (!canHaveText(value)) {
        continue;
      }

      const rule = ruleOf(key);
      const asType = inType || isTypeUnder(rule, values);
      const inside =
        rule.alone && isObject(value)
          ? this.once(value, asType, () => this.in(value, asType))
          : this.under(rule, values, value, inType);
      any = inside || rule.canHide || any;
    }
    return this.noted(values, any);
  }
}

/** The parts of the records that a cache read, whose values were hidden when it wrote them. */
const FROM_CACHE = new WeakSet<object>();

/**
 * The fields of a record, the items of its lists and the fields of those.
 * An edit puts some of these into a new record for a file that didn't change.
 */
const partsOf = (record: object): object[] =>
  Object.values(record).flatMap((part) => {
    const items = Array.isArray(part) ? part.filter(isObject) : [];
    return isObject(part)
      ? [part, ...items, ...items.flatMap(Object.values).filter(isObject)]
      : [];
  });

/** Remembers the parts of a record that a cache read, and gives them back. */
export function partsFromCache(record: unknown): readonly object[] {
  const parts = isObject(record) ? partsOf(record) : [];
  for (const part of parts) {
    FROM_CACHE.add(part);
  }
  return parts;
}

const withoutCached = (value: unknown, levels: number): unknown => {
  if (!isObject(value)) {
    return value;
  }

  if (FROM_CACHE.has(value)) {
    return null;
  }

  if (levels === 0) {
    return value;
  }

  const inside = (one: unknown) => withoutCached(one, levels - 1);
  return Array.isArray(value)
    ? value.map(inside)
    : Object.fromEntries(
        Object.entries(value).map(([key, one]) => [key, inside(one)]),
      );
};

/** The record with null for each part that a cache read, or null when it has no such part. */
export const newPartsOf = (record: object): unknown =>
  partsOf(record).some((part) => FROM_CACHE.has(part))
    ? withoutCached(record, 3)
    : null;

/** Every object and list in `item` that the walk has to go into, `item` too. */
export function hintsIn(item: unknown): ReadonlySet<unknown> {
  const search = new Search();
  if (isObject(item)) {
    search.in(item, false);
  }
  return search.found;
}
