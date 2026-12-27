/**
 * Hides the secrets inside a longer text, such as the source of an
 * expression that a summary quotes, a URL or a GraphQL document.
 *
 * A quoted literal is hidden when the name written beside it is one of a
 * secret, as in `password: "..."` or `headers["x-token"] === "..."`. A
 * known form, such as a key's prefix, is hidden wherever it is. All the
 * text around it stays, the quotes included, so a reader can still parse
 * the text.
 */

import {
  HIDDEN_VALUE,
  hasHole,
  hideConnectionSecrets,
  hideUrlSecrets,
  isSecretForm,
  isSecretName,
  looksLikeSecret,
} from "./hiddenValues.js";
import { mayHaveForm, mayHaveName, mayHaveSecret } from "./mayHaveSecret.js";
import { hideInsertedLiterals, hideRolePasswords } from "./sqlText.js";

const QUOTE = /["'`]/;

const KEY_ANYWHERE =
  /(?<![A-Za-z0-9])(?:[sr]k_(?:live|test)_|sk-|gh[pousr]_|github_pat_|glpat-|npm_|AKIA|ASIA|AIza|SG\.|whsec_|hf_|xox[baprs]-|xapp-|shpat_|dckr_pat_|pypi-|eyJ)[A-Za-z0-9_.-]+/g;

const PRIVATE_KEY_ANYWHERE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;

const AUTH_ANYWHERE =
  /\b(?:Bearer|Basic)\s+(?!(?:realm|scope|error|resource)\w*=)[^\s"'`<>,;)]+/gi;

const URL_ANYWHERE = /[A-Za-z][A-Za-z0-9+.-]{0,30}:\/\/[^\s"'`<>]+/g;

/**
 * Slack, Discord and Telegram have the token in the path, after the ids it
 * belongs to. A client's summary has the path without the host, so the path is
 * enough when its ids look like that service's. The ids stay, so the path has
 * as many parts as before and pairs with the same routes.
 */
const WEBHOOKS_ANYWHERE: readonly RegExp[] = [
  // Nothing may follow but a last slash, or `B0/<hidden>` would lose its `B0` the second time.
  /(\bhooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/(?:[^\s"'`<>?#/]+\/){0,4})([^\s"'`<>?#/]+)(?![^\s"'`<>?#/]|\/[^\s"'`>?#])/gi,
  /(\/(?:services\/T[A-Z0-9]+\/B[A-Z0-9]+|workflows\/T[A-Z0-9]+\/A[A-Z0-9]+\/\d+|triggers\/[TE][A-Z0-9]+\/\d+)\/)([\w-]+)/g,
  /(\bdiscord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/)([\w-]+)/gi,
  /(\/api\/(?:v\d+\/)?webhooks\/\d{15,}\/)([\w-]+)/g,
  /(\/bot\d{6,}:)([\w-]{8,})/g,
];

/** A part of a path that's filled in when the program runs, as in `/services/{team}` or `/services/:team`. */
const FILLED_IN = /[{}:%$]/;

/** A query parameter, and not the `&&token==null` of a condition. */
const PARAMETER_ANYWHERE = /(?<!&)([?&])([\w.%[\]-]+)=(?!=)([^&#\s"'`<>]+)/g;

/** A name, what's between it and the literal, and the literal in its quotes. */
const NAMED_LITERAL =
  /(?<![\w$-])([\w$-]+)(["'`\])?!]*\s*(?:[=!]==?|=>|:=|[:=,]|\?\?|\|\||\bor\b)\s*)(["'`])((?:\\.|(?!\3)[^\\])*)\3/g;

const LITERAL_COMPARED =
  /(["'`])((?:\\.|(?!\1)[^\\])*)\1(\s*[=!]==?\s*)([\w$.@[\]"'`():?!-]+)/g;

const OF_A_WORD = /[\w$-]/;

const CALLEE_AT_END = /([\w$.:]+)\(\s*["'`]$/;

const CHOICE_AT_END = /\?\s*["'`]$/;

const ONLY_COMMA = /^["'`]\s*,\s*$/;

/** Calls that take a name and its value, or a name and its default. */
const READS_OR_SETS =
  /(?:^|[.:_])(?:fetch|get|getenv|pop|put|store|write|append|header|default|env|(?:set|add)\w*)$|config|setting|cookie/i;

/** A chain of calls can be a whole file long, and only its end says what the last one does. */
const LONGEST_CALLEE = 200;

const ONLY_WORDS = /^[A-Za-z]+(?:[_-][A-Za-z]+)*$/;

/** A page that quotes source by line number needs the lines after a key to stay where they are. */
function hiddenLines(text: string): string {
  return `${HIDDEN_VALUE}${text.replace(/[^\n]+/g, "")}`;
}

function hideWebhooks(text: string): string {
  return WEBHOOKS_ANYWHERE.reduce(
    (rest, webhook) =>
      rest.replace(webhook, (written, before, secret) =>
        FILLED_IN.test(secret) ? written : `${before}${HIDDEN_VALUE}`,
      ),
    text,
  );
}

function hideForms(text: string): string {
  return hideWebhooks(text)
    .replace(PRIVATE_KEY_ANYWHERE, hiddenLines)
    .replace(KEY_ANYWHERE, (key) => (isSecretForm(key) ? HIDDEN_VALUE : key))
    .replace(AUTH_ANYWHERE, (written) =>
      isSecretForm(written) ? written.replace(/\S+$/, HIDDEN_VALUE) : written,
    )
    .replace(URL_ANYWHERE, (url) => hideUrlSecrets(url))
    .replace(PARAMETER_ANYWHERE, (written, mark, name, value) =>
      looksLikeSecret(value, name) ? `${mark}${name}=${HIDDEN_VALUE}` : written,
    );
}

/**
 * Whether the second argument of a call is the value of the first, as in
 * `ENV.fetch("API_KEY", "...")`. In `params.permit("token", "locale")` both
 * are names, so another call has to pass a text that isn't only words.
 */
export function givesValue(callee: string, second: string | null): boolean {
  return (
    READS_OR_SETS.test(callee.slice(-LONGEST_CALLEE)) ||
    (second !== null && !ONLY_WORDS.test(second))
  );
}

/** Whether a literal belongs to the name before it, given the source around them. */
function belongsTo(before: string, between: string, literal: string): boolean {
  if (between.includes(",")) {
    const callee = CALLEE_AT_END.exec(before)?.[1];
    return (
      callee !== undefined &&
      ONLY_COMMA.test(between) &&
      givesValue(callee, literal)
    );
  }

  // In `passed ? "PASS" : "FAIL"` the first text isn't the name of the second.
  return !(between.includes(":") && CHOICE_AT_END.test(before));
}

function hideNamedLiterals(text: string): string {
  const pattern = new RegExp(NAMED_LITERAL);
  let done = "";
  let at = 0;
  for (let found = pattern.exec(text); found; found = pattern.exec(text)) {
    const [, name = "", between = "", quote = "", literal = ""] = found;
    const before = text.slice(Math.max(0, found.index - 60), found.index);
    const hides =
      belongsTo(before, between, literal) &&
      !hasHole(literal) &&
      looksLikeSecret(literal, name);
    if (!hides) {
      // In `ok, "token": "..."` the literal is the name of the next value.
      pattern.lastIndex = found.index + name.length;
      continue;
    }

    done += `${text.slice(at, found.index)}${name}${between}${quote}${HIDDEN_VALUE}${quote}`;
    at = pattern.lastIndex;
  }
  return `${done}${text.slice(at)}`;
}

function hideComparedLiterals(text: string): string {
  return text.replace(
    LITERAL_COMPARED,
    (written, quote, literal, operator, other) =>
      hasHole(literal) || !looksLikeSecret(literal, nameAtEndOf(other))
        ? written
        : `${quote}${HIDDEN_VALUE}${quote}${operator}${other}`,
  );
}

/** The last name in an expression, `x-token` for `headers["x-token"]`. */
export function nameAtEndOf(expression: string): string | null {
  let end = expression.length;
  while (end > 0 && !OF_A_WORD.test(expression.charAt(end - 1))) {
    end -= 1;
  }

  let start = end;
  while (start > 0 && OF_A_WORD.test(expression.charAt(start - 1))) {
    start -= 1;
  }
  return start === end ? null : expression.slice(start, end);
}

/** The text with every secret suss finds in it replaced, or the same text. */
export function hideSecretsInText(text: string): string {
  if (!mayHaveSecret(text)) {
    return text;
  }

  const formless = hideForms(hideConnectionSecrets(text));
  if (!QUOTE.test(formless)) {
    return formless;
  }

  const roleless = hideRolePasswords(formless);
  return mayHaveName(roleless)
    ? hideComparedLiterals(hideNamedLiterals(hideInsertedLiterals(roleless)))
    : roleless;
}

/**
 * A value as a summary may write it, given the name beside it. It's all
 * hidden when the value itself is the secret, and only the part that is
 * one in a URL or a connection string.
 */
export function hideSecretValue(text: string, name: string | null): string {
  if (mayHaveForm(text) && isSecretForm(text)) {
    return HIDDEN_VALUE;
  }

  if (name !== null && isSecretName(name) && looksLikeSecret(text, name)) {
    return HIDDEN_VALUE;
  }

  return hideSecretsInText(text);
}
