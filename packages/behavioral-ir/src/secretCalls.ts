/**
 * What a call says about the texts it's made with, for source text and for
 * the arguments in a summary.
 *
 * The call's own name can say that a text is a secret, as in
 * `basic_auth("app", "...")`. The text before it can say so too, as in
 * `headers.set("x-api-key", "...")` or `query([("api_key", "...")])`.
 */

import {
  HIDDEN_VALUE,
  hasHole,
  isSecretName,
  looksLikeSecret,
  splitWords,
} from "./hiddenValues.js";

const OF_A_WORD = /[\w$-]/;

/** Calls that take a name and its value, or a name and its default. */
const READS_OR_SETS =
  /(?:^|[.:_])(?:fetch|get|getenv|pop|put|store|write|append|header|default|env|(?:set|add)\w*)$|config|setting|cookie/i;

/** A chain of calls can be a whole file long, and only its end says what the last one does. */
const LONGEST_CALLEE = 200;

const ONLY_WORDS = /^[A-Za-z]+(?:[_-][A-Za-z]+)*$/;

/** What the last argument of `bearer_auth` or `basic_auth` is, and how many come before it. */
const SECRET_OF_AUTH: ReadonlyMap<string, { name: string; after: number }> =
  new Map([
    ["basic", { name: "password", after: 1 }],
    ["bearer", { name: "token", after: 0 }],
    ["digest", { name: "password", after: 1 }],
  ]);

const SETS = new Set(["set", "with"]);

/** Calls that only pass on the text they get, as in `Some("...")` or `new String("...")`. */
const WRAPPING =
  "(?:new\\s+)?(?:Some|String(?:::from|\\.valueOf)?|str|Secret(?:Str(?:ing)?)?(?:::(?:from|new))?|Optional\\.of|Buffer\\.from|\\[\\]byte)";

const WRAPPING_CALLEE = new RegExp(`^${WRAPPING}$`);

/** The pattern for what can be between a value's place and its quote, a wrapping call or the `b` of `b"..."`. */
export const BEFORE_QUOTE = `(?:${WRAPPING}\\(\\s*)?&?[bBrRuU]{0,2}`;

export const isWrapping = (callee: unknown): boolean =>
  typeof callee === "string" &&
  callee.length < LONGEST_CALLEE &&
  WRAPPING_CALLEE.test(callee);

/** Enough for the start of an indented line. Without a limit, a line of a megabyte of spaces takes minutes. */
const SPACES = "\\s{0,60}";

/** An argument with the comma after it, as long as it isn't a call with texts of its own. */
const ARGUMENT = `(?:${BEFORE_QUOTE}(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*')\\)?|[^\\s"'\`(),][^"'\`(),\\n]{0,60}(?:\\([^()"'\`\\n]{0,60}\\))?)${SPACES},${SPACES}`;

/** A call, what's between its name and a text, and the text in its quotes. Ruby leaves out the parentheses. */
const CALL_WITH_TEXT = new RegExp(
  `(?<![\\w$])([\\w$]+)((?:\\(${SPACES}|[ \\t]{1,4})(?:${ARGUMENT}){0,3}${BEFORE_QUOTE})(["'\`])((?:\\\\.|(?!\\3)[^\\\\])*)\\3`,
  "g",
);

/** The end of the arguments, or an object with options after the text. */
const END_OF_ARGUMENTS = /^(?:\s*\.\w+\(\))*\s*(?:,\s*)?(?:[)};{\n]|$)/;

const LONGEST_END = 60;

const ENDS_WRAPPED = new RegExp(`${WRAPPING}\\(\\s*&?[bBrRuU]{0,2}$`);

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

/**
 * The name of a secret for the last argument of a call, when the call's own
 * name says that it's one. In `basic_auth("app", None)` the only text is the
 * user's name, so `before` has to say how many arguments come first.
 */
export function secretOfLast(callee: string, before: number): string | null {
  const own = nameAtEndOf(callee.slice(-LONGEST_CALLEE));
  if (own === null) {
    return null;
  }

  const words = splitWords(own);
  if (words.at(-1) === "auth") {
    const auth = SECRET_OF_AUTH.get(words.at(-2) ?? "");
    return auth !== undefined && before >= auth.after ? auth.name : null;
  }

  return SETS.has(words[0] ?? "") && isSecretName(own) ? own : null;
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

/** Source text with the last argument hidden in each call whose own name says that it's a secret. */
export function hideLastArguments(source: string): string {
  return source.replace(
    CALL_WITH_TEXT,
    (written, callee, between, quote, text, at: number) => {
      const name = secretOfLast(callee, between.includes(",") ? 1 : 0);
      if (name === null || hasHole(text) || !looksLikeSecret(text, name)) {
        return written;
      }

      const end = at + written.length;
      const after = source.slice(end, end + LONGEST_END);
      const rest = ENDS_WRAPPED.test(between)
        ? after.replace(/^\s*\)/, "")
        : after;
      return END_OF_ARGUMENTS.test(rest)
        ? `${callee}${between}${quote}${HIDDEN_VALUE}${quote}`
        : written;
    },
  );
}

/** Whether the second text of a list can be the value of the first. `["password1", "password2"]` is two names. */
export const canBeValue = (second: string): boolean =>
  !ONLY_WORDS.test(second) && !isSecretName(second);
