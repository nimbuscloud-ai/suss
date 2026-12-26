/**
 * Which texts in a literal suss read under the name of a secret.
 *
 * An adapter writes the value of `API_TOKEN` where the source has only its
 * name, and it folds `f"v1:{API_TOKEN}"` or `TOKENS[0]` to one text. That
 * text doesn't say where it's from. So the literal has a list of the
 * secrets in it until `hideSecrets` replaces them and takes the list off.
 * The list goes with the one value it's about, so another text that
 * happens to be the same, such as a route's path, stays as it is.
 */

import { isSecret, nameIn, SECRETS_KEY } from "./hiddenRules.js";
import {
  HIDDEN_VALUE,
  isTelling,
  looksLikeSecret,
  splitWords,
} from "./hiddenValues.js";

const NONE: readonly string[] = [];

/** Whether a value read under this name can be a secret. An evaluator asks this for every name it reads. */
export const namesSecret = (name: string): boolean =>
  isSecret(nameIn.text(name));

/**
 * `checkPassword` and `resetToken` return what became of the secret, such as
 * `"TOO_SHORT"`, where `apiKey` and `getPassword` return the secret itself.
 */
const DOES_SOMETHING_WITH_IT = new Set([
  "assert",
  "authenticate",
  "can",
  "change",
  "check",
  "clear",
  "compare",
  "confirm",
  "delete",
  "ensure",
  "expire",
  "forgot",
  "handle",
  "has",
  "invalidate",
  "is",
  "match",
  "on",
  "redact",
  "remove",
  "require",
  "reset",
  "revoke",
  "rotate",
  "save",
  "send",
  "set",
  "should",
  "store",
  "test",
  "update",
  "use",
  "validate",
  "verify",
]);

/** Whether a function with this name can return a secret. */
export const returnsSecret = (functionName: string): boolean =>
  namesSecret(functionName) &&
  !DOES_SOMETHING_WITH_IT.has(splitWords(functionName)[0] ?? "");

/** The ones of these texts that suss hides when they're beside this name. */
export function secretsUnder(
  name: string,
  texts: readonly string[],
): readonly string[] {
  return namesSecret(name)
    ? texts.filter((text) => looksLikeSecret(text, name))
    : NONE;
}

/** The literal, with the secrets in its text. */
export function withSecrets<const Literal extends object>(
  literal: Literal,
  secrets: readonly string[],
): Literal {
  return secrets.length === 0
    ? literal
    : { ...literal, [SECRETS_KEY]: secrets };
}

/**
 * The text with each secret in it replaced. All of it is hidden when a
 * short one is part of it, because replacing `admin` in `admin-administrator`
 * would say what it was.
 */
export function withoutSecrets(
  text: string,
  secrets: readonly string[],
): string {
  const longestFirst = [...secrets].sort((a, b) => b.length - a.length);
  const left = longestFirst
    .filter(isTelling)
    .reduce((rest, secret) => rest.replaceAll(secret, HIDDEN_VALUE), text);
  const readable = secrets.some((secret) => left.includes(secret));
  return left === text || readable ? HIDDEN_VALUE : left;
}
