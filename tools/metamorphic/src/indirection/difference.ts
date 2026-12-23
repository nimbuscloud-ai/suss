/**
 * How bad a difference is. A run that leaves something out is less useful
 * than the direct one. A run that states something the direct one doesn't,
 * such as another route, sends the reader the wrong way, so it's worse.
 *
 * Some entries say that there is a value or a condition and not which
 * one. Python conditions are kept as source text, for example, and a
 * rewrite changes the text. Two of those are taken as the same.
 */

import { stable } from "../extract.js";

/** What the run on a rewrite says differently from the run on the direct program. */
export interface Difference {
  /** In a few words, such as "no route". */
  readonly what: string;
  /** Whether the run states something that isn't so. Otherwise it leaves something out. */
  readonly isWrong: boolean;
}

export function missing(what: string): Difference {
  return { what, isWrong: false };
}

export function wrong(what: string): Difference {
  return { what, isWrong: true };
}

type Entry = Readonly<Record<string, unknown>>;

/** The types of an entry that only says there is something there. */
const LEFT_OPEN = new Set([
  "unresolved",
  "opaque",
  "unknown",
  "dependency",
  "state",
]);

/** For the types that are about other entries, the ones they are about. */
const ABOUT: Readonly<Record<string, (entry: Entry) => unknown>> = {
  derived: ({ from }) => [from],
  negation: ({ operand }) => [operand],
  truthinessCheck: ({ subject }) => [subject],
  nullCheck: ({ subject }) => [subject],
  compound: ({ operands }) => operands,
  call: ({ args }) => args,
};

function isEntry(value: unknown): value is Entry {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isLeftOpen(value: unknown): boolean {
  if (!isEntry(value)) {
    return value === null || value === undefined;
  }

  const type = String(value.type);
  const about = ABOUT[type]?.(value);
  return Array.isArray(about) ? about.every(isLeftOpen) : LEFT_OPEN.has(type);
}

/** Whether `one` says everything `other` says. */
function covers(one: unknown, other: unknown): boolean {
  if (isLeftOpen(other)) {
    return true;
  }

  if (Array.isArray(other)) {
    return (
      Array.isArray(one) &&
      other.every((part) => one.some((own) => covers(own, part)))
    );
  }

  return isEntry(other)
    ? isEntry(one) &&
        !isLeftOpen(one) &&
        Object.entries(other).every(([key, part]) => covers(one[key], part))
    : one === other;
}

/** Whether nothing `one` says is different in `other`, although either can say less. */
function agrees(one: unknown, other: unknown): boolean {
  if (isLeftOpen(one) || isLeftOpen(other)) {
    return true;
  }

  if (Array.isArray(one)) {
    return (
      Array.isArray(other) &&
      one.every((part) => other.some((own) => agrees(part, own)))
    );
  }

  return isEntry(one)
    ? isEntry(other) &&
        Object.entries(one).every(([key, part]) => agrees(part, other[key]))
    : one === other;
}

/** The entries without lines and names, which a rewrite is free to change. */
function comparable(entries: readonly unknown[]): unknown[] {
  return entries.map((entry): unknown => JSON.parse(stable(entry)));
}

/** What the run on a rewrite does with the entries of the direct run. */
export type Change = "none" | "says less" | "says another";

export function changeBetween(
  directEntries: readonly unknown[],
  rewrittenEntries: readonly unknown[],
): Change {
  const before = comparable(directEntries);
  const after = comparable(rewrittenEntries);
  if (after.some((one) => !before.some((other) => agrees(one, other)))) {
    return "says another";
  }

  return before.every((one) => after.some((other) => covers(other, one)))
    ? "none"
    : "says less";
}
