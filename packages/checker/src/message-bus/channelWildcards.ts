/**
 * Whether a send reaches a handler whose channel has a wildcard, such as
 * `@MessagePattern("math.*")`.
 *
 * What a wildcard matches differs from broker to broker, so the pack that
 * read the handler records the rules and this module applies them. A pack
 * that can't tell which broker a project uses records the rules of each
 * one it may be. A send that one of them matches is then only a possible
 * match, and so is a send whose channel suss read in part.
 */

import { hasNameHole } from "@suss/ir-core";

import type { MessageBusMetadata } from "@suss/behavioral-ir";
import type { PatternMatch } from "./eventPatternMatch.js";

export type ChannelWildcards = NonNullable<MessageBusMetadata["wildcards"]>;

type WildcardRule = ChannelWildcards["rules"][number];

/** Null when the send can't reach a handler on this channel. */
export function wildcardMatch(
  handled: string,
  { rules, transportUnknown }: ChannelWildcards,
  sent: string,
): PatternMatch | null {
  if (!rules.some((rule) => reaches(sent, handled, rule))) {
    return null;
  }

  return transportUnknown === true || hasNameHole(sent)
    ? "possible"
    : "certain";
}

/** How many words of a channel each kind of wildcard takes. */
const TAKES: Record<
  WildcardRule["matches"][string],
  { least: number; most: number }
> = {
  word: { least: 1, most: 1 },
  rest: { least: 1, most: Number.POSITIVE_INFINITY },
  anything: { least: 0, most: Number.POSITIVE_INFINITY },
};

function reaches(sent: string, handled: string, rule: WildcardRule): boolean {
  const words = sent.split(rule.separator);
  // How many words of the send the pattern can have taken so far.
  let taken = new Set([0]);
  for (const part of subscribedWords(handled, rule)) {
    taken = new Set(
      [...taken].flatMap((count) => takenAfter(part, words, count, rule)),
    );
  }
  return taken.has(words.length);
}

function takenAfter(
  part: string,
  words: readonly string[],
  count: number,
  { matches }: WildcardRule,
): number[] {
  if (!Object.hasOwn(matches, part)) {
    return words[count] === part ? [count + 1] : [];
  }

  const { least, most } = TAKES[matches[part]];
  const choices = Math.min(words.length - count, most) - least + 1;
  return Array.from(
    { length: Math.max(choices, 0) },
    (_, more) => count + least + more,
  );
}

/** The channel's words without the group that shares it: `orders`, `#` for `$share/workers/orders/#`. */
function subscribedWords(
  channel: string,
  { separator, sharedPrefix }: WildcardRule,
): string[] {
  const words = channel.split(separator);
  return sharedPrefix !== undefined && words[0] === sharedPrefix
    ? words.slice(2)
    : words;
}
