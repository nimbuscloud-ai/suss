/**
 * What decides which values in a summary are hidden, for the search that
 * finds where one can be and for the walk that hides it.
 *
 * Both take every name through `nameIn`. The walk uses the one reading
 * that fits the place it is in, and the search tries all of them on every
 * key and text. So the search can only find too much, and a reading added
 * here is one that both know. The types make sure of it: `isSecret` takes
 * a `NameRead`, and nothing else makes one.
 */

import { hideSecretValue } from "./hiddenText.js";
import { isSecretName } from "./hiddenValues.js";
import { mayHaveSecret } from "./mayHaveSecret.js";
import { BEFORE_QUOTE, nameAtEndOf, secretOfLast } from "./secretCalls.js";

declare const read: unique symbol;

/** A name that `nameIn` took from a key or a text of a summary. */
export type NameRead = string & { readonly [read]: true };

const QUOTED = new RegExp(
  `^(${BEFORE_QUOTE})(["'\`])([\\s\\S]*)(\\2\\s*\\)?)$`,
);

/** What's before, inside and after the quotes, when the source is one quoted text or a call such as `Some("...")` around one. */
export function quotedText(
  source: string,
): { before: string; inside: string; after: string } | null {
  const [, call = "", quote = "", inside, after = ""] =
    QUOTED.exec(source) ?? [];
  return inside === undefined
    ? null
    : { before: `${call}${quote}`, inside, after };
}

/** Each way to read a name from a key or a text. */
export const nameIn = {
  /** A key, or a text such as the header in `headers.set("x-api-key", ...)`. */
  text: (text: string) => text as NameRead,
  /** An argument in source text, `"x-api-key"` with its quotes. */
  quotes: (source: string) =>
    (quotedText(source)?.inside ?? null) as NameRead | null,
  /** The end of an expression such as `headers.token`. One with a space, such as `typeof token`, isn't the value itself. */
  expression: (source: string) =>
    (/\s/.test(source) ? null : nameAtEndOf(source)) as NameRead | null,
  /** The name of a call that takes a secret, as in `basic_auth("app", "...")`, given how many arguments are before the last. */
  callee: (source: string, before = 1) =>
    secretOfLast(source, before) as NameRead | null,
};

/** How many texts to remember before starting over, so a server that runs for days stays small. */
const TEXTS_REMEMBERED = 100_000;

/** Summaries repeat most of their texts, so each different one is looked at once. */
function remembered<T>(look: (text: string) => T): (text: string) => T {
  const known = new Map<string, T>();
  return (text) => {
    const before = known.get(text);
    if (before !== undefined) {
      return before;
    }

    if (known.size >= TEXTS_REMEMBERED) {
      known.clear();
    }
    const seen = look(text);
    known.set(text, seen);
    return seen;
  };
}

export const isSecret: (name: NameRead) => boolean = remembered(isSecretName);

/** A text with no name beside it, with the secrets in it hidden. */
export const hiddenInText = remembered((text) => hideSecretValue(text, null));

const canHideText = (text: string): boolean =>
  mayHaveSecret(text) &&
  (hiddenInText(text) !== text ||
    Object.values(nameIn).some((reading) => {
      const name = reading(text);
      return name !== null && isSecretName(name);
    }));

const canHideShortText = remembered(canHideText);

/** A longer text is nearly always a cache's digest. Those are all different, so remembering one saves nothing. */
const LONGEST_REMEMBERED = 200;

/** Whether a key or a text can be the reason that something is hidden, itself or a value near it. */
export const canHide = (text: string): boolean =>
  text.length > LONGEST_REMEMBERED ? canHideText(text) : canHideShortText(text);

/** Under these keys a literal is part of a type, and elsewhere it's a value. */
const TYPE_KEYS: ReadonlySet<string> = new Set([
  "body",
  "definitions",
  "expectedInput",
  "payload",
  "reads",
  "responseShape",
  "returnType",
  "shape",
  "type",
  "unreachable",
]);

/** What's under these keys has the name of what they belong to. */
const SAME_NAME_KEYS: ReadonlySet<string> = new Set([
  "default",
  "fallback",
  "from",
  "items",
  "newValue",
  "shape",
  "value",
  "values",
  "variants",
]);

/** A part of a summary that says more about its values than the key above them. */
export type Part =
  | "arguments"
  | "attributes"
  | "definitions"
  | "metadata"
  | "shared"
  | "tested"
  | "transitions"
  | "unnamed";

const PARTS: ReadonlyMap<string, Part> = new Map([
  ["args", "arguments"],
  ["argsSummary", "unnamed"],
  ["attrs", "attributes"],
  ["conditions", "shared"],
  ["containerByConstruction", "unnamed"],
  ["definitions", "definitions"],
  ["effects", "shared"],
  ["envVarSources", "unnamed"],
  ["equals", "tested"],
  ["leaves", "unnamed"],
  ["matches", "unnamed"],
  ["metadata", "metadata"],
  ["transitions", "transitions"],
]);

/** Under this key a literal has the secrets suss read in its text. The walk takes the list off. */
export const SECRETS_KEY = "secrets";

/** What a key says about the value under it. */
export interface KeyRule {
  secret: boolean;
  sameName: boolean;
  type: boolean;
  typeInReturn: boolean;
  part: Part | null;
  /** Whether nothing about the value depends on the key or on what's beside it. */
  alone: boolean;
  /** Whether the walk has to look at an object with this key. */
  canHide: boolean;
}

function ruleFor(key: string): KeyRule {
  const secret = isSecretName(key);
  const sameName = SAME_NAME_KEYS.has(key);
  const part = PARTS.get(key) ?? null;
  return {
    secret,
    sameName,
    type: TYPE_KEYS.has(key),
    typeInReturn: key === "value",
    part,
    alone: !secret && !sameName && part === null,
    canHide: key === SECRETS_KEY || canHide(key),
  };
}

export const ruleOf = remembered(ruleFor);

/** Whether a type is under the key. `return` is the one output with its type under `value`. */
export const isTypeUnder = (rule: KeyRule, node: { type?: unknown }): boolean =>
  rule.type || (rule.typeInReturn && node.type === "return");
