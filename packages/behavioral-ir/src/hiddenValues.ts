/**
 * Decides whether a literal text looks like a password, token or key,
 * and replaces only the secret parts of a URL or connection string
 * while keeping paths and non-secret fields untouched.
 *
 * Names are compared without looking at case, `_` or `-`. Roots match
 * at word boundaries (apart from plural `s`), and metadata suffixes
 * such as `tokenType`, `passwordField` and `tokenCount` stay readable.
 */

import {
  COMPOUND_SUFFIX_ROOTS,
  mayHaveName,
  TWO_WORD_ROOT_PREFIXES,
  WHOLE_WORD_ROOTS,
} from "./mayHaveSecret.js";

export const HIDDEN_VALUE = "<hidden>";

const ONE_PIECE_ALLOWED_TAILS = new Set([
  "",
  "data",
  "dev",
  "hash",
  "hashes",
  "key",
  "keys",
  "live",
  "prod",
  "str",
  "string",
  "test",
  "val",
  "value",
  "values",
]);

/** `authorizationCode` is a secret too, one that works once. */
const AFTER_AUTHORIZATION: ReadonlySet<string> = new Set([
  ...ONE_PIECE_ALLOWED_TAILS,
  "code",
]);

const STORAGE_KEY_PREDECESSORS = new Set([
  "credential",
  "credentials",
  "pass",
  "passphrase",
  "passwd",
  "password",
  "passwords",
  "pwd",
  "token",
  "tokens",
]);

const FETCH_CREDENTIALS_VALUES = new Set(["include", "omit", "same-origin"]);

/** Validators, schemas and encoders write these beside a name, as in `check("token", "string")`. */
const TYPE_WORDS = new Set([
  "any",
  "array",
  "ascii",
  "base64",
  "base64url",
  "bool",
  "boolean",
  "false",
  "hex",
  "int",
  "integer",
  "latin1",
  "md5",
  "none",
  "null",
  "number",
  "object",
  "optional",
  "required",
  "sha1",
  "sha256",
  "sha512",
  "str",
  "string",
  "text",
  "true",
  "undefined",
  "utf8",
  "utf-8",
]);

/** The start that every key of a kind has, such as `abc_`, which a generator puts before a key. */
const PREFIX_OF_KEYS = /^[A-Za-z]{1,8}[_-]$/;

const SELF_NAMED_SECRET_WORDS = new Set(["pass", "passwd", "password", "pwd"]);

/**
 * The last word of a name for something about a secret and not the secret:
 * what kind it is, where it's kept, or what's done with it. A name for a
 * table or a queue has to stay readable, because checks pair on it.
 */
const NON_SECRET_SUFFIXES = new Set([
  "action",
  "age",
  "alg",
  "algorithm",
  "arn",
  "audience",
  "bucket",
  "button",
  "channel",
  "claim",
  "claims",
  "class",
  "collection",
  "column",
  "complexity",
  "cookie",
  "count",
  "database",
  "db",
  "description",
  "dir",
  "domain",
  "enabled",
  "endpoint",
  "err",
  "error",
  "event",
  "expiration",
  "expires",
  "expiry",
  "field",
  "file",
  "filename",
  "folder",
  "format",
  "group",
  "header",
  "hint",
  "host",
  "hostname",
  "id",
  "index",
  "input",
  "interval",
  "issuer",
  "job",
  "kind",
  "label",
  "len",
  "length",
  "lifetime",
  "limit",
  "link",
  "location",
  "max",
  "message",
  "method",
  "min",
  "mode",
  "model",
  "msg",
  "name",
  "page",
  "param",
  "parameter",
  "path",
  "pattern",
  "permission",
  "placeholder",
  "policy",
  "port",
  "prefix",
  "present",
  "prompt",
  "provider",
  "purpose",
  "purposes",
  "query",
  "queue",
  "regex",
  "region",
  "required",
  "reset",
  "role",
  "route",
  "rule",
  "rules",
  "schema",
  "scheme",
  "scope",
  "scopes",
  "service",
  "size",
  "source",
  "state",
  "status",
  "store",
  "strategy",
  "stream",
  "table",
  "template",
  "text",
  "timeout",
  "title",
  "topic",
  "ttl",
  "type",
  "uri",
  "url",
  "valid",
  "validity",
  "verified",
  "version",
]);

/** Before `token` these say that it's a place in a list, as in `next_page_token`. */
const PAGE_WORDS = new Set([
  "continuation",
  "cursor",
  "next",
  "page",
  "pagination",
  "prev",
  "previous",
]);

/** Some apps have an access token in `PAGE_TOKEN`, and that's longer than this. */
const LONGEST_PAGE_TOKEN = 32;

/** `4096` under `max_tokens` is how many tokens a model may write. */
const COUNT_PATTERN = /^\d{1,7}$/;

/** A password can be a phrase. A key or a token has no spaces. */
const PASSWORD_NAME = /pass|pwd/i;

const SHORTEST_PHRASE = 3;

const HOLE_OR_TAG = /[<>{}$%]/;

const WORD_ABOUT_SECRETS = /pass|pwd|secret|token|credential/i;

/**
 * Labels and messages have at least one of these words in it, as in `must
 * contain a number`. A phrase with one of them stays readable too, and so
 * does a password of two words.
 */
const PLAIN_WORDS = new Set([
  "a",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "can't",
  "cannot",
  "characters",
  "contain",
  "contains",
  "do",
  "does",
  "doesn't",
  "don't",
  "enter",
  "field",
  "for",
  "from",
  "has",
  "have",
  "if",
  "in",
  "incorrect",
  "invalid",
  "is",
  "isn't",
  "it",
  "key",
  "least",
  "length",
  "login",
  "match",
  "may",
  "minimum",
  "missing",
  "must",
  "new",
  "no",
  "not",
  "of",
  "on",
  "one",
  "or",
  "please",
  "required",
  "reset",
  "should",
  "sign",
  "than",
  "that",
  "the",
  "this",
  "to",
  "too",
  "use",
  "was",
  "weak",
  "will",
  "with",
  "wrong",
  "you",
  "your",
]);

const KEY_PREFIX_PATTERNS: readonly RegExp[] = [
  /^(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]{8,}$/,
  /^sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}$/,
  /^gh[pousr]_[A-Za-z0-9_]{10,}$/,
  /^github_pat_[A-Za-z0-9_]{10,}$/,
  /^glpat-[A-Za-z0-9_-]{16,}$/,
  /^npm_[A-Za-z0-9]{20,}$/,
  /^(?:AKIA|ASIA)[0-9A-Z]{16}$/,
  /^AIza[0-9A-Za-z_-]{30,}$/,
  /^SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}$/,
  /^whsec_[A-Za-z0-9_]{16,}$/,
  /^hf_[A-Za-z0-9]{20,}$/,
  /^xox[baprs]-[A-Za-z0-9-]{8,}$/,
  /^xapp-\d-[A-Za-z0-9-]{8,}$/,
  /^shpat_[A-Za-z0-9_]{16,}$/,
  /^dckr_pat_[A-Za-z0-9_-]{16,}$/,
  // Every token of the package index starts with these letters, and `pypi-publish-action` doesn't.
  /^pypi-AgE[A-Za-z0-9_-]{16,}$/,
];

const JWT_PATTERN =
  /^eyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*$/;

const PEM_PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;

/** A credential after its scheme. `Bearer realm="..."` is what a server asks for one with. */
const AUTH_SCHEME_PATTERN =
  /^(?:Bearer|Basic)\s+(?!(?:realm|scope|error|resource)\w*=)(\S+)$/i;

/** `Token abc1` is a credential in an Authorization header. Without that name beside it, it can be a sentence. */
const OTHER_SCHEME_PATTERN = /^(?:Token|Api-?Key|Bot|JWT)\s+(\S+)$/i;

/** `Basic information` and `Bearer authentication` are words, and a credential has more than small letters. */
const CREDENTIAL_PATTERN = /[\d_=+/~]|\.\S|[a-z][A-Z]/;

/** Where a template takes a value when it runs, in the spellings the languages and deployment templates have. */
const HOLE_PATTERN =
  /[$#]\{|\{\{|^\{[A-Za-z0-9_.-]*\}$|^<[^<>]*>$|^%\(?\w*\)?s$|^\$\w+$|^:\w+$/;

const SCHEME_AUTHORITY_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

const VALID_HOST_START_PATTERN =
  /^(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9a-fA-F:]+\])(?::\d{1,5})?(?:[/?#]|$)/;

const PORT_NUMBER_PATTERN = /^\d{1,5}$/;

/** A generated file can have a word of a megabyte. Reading that as a name would take minutes. */
const LONGEST_NAME = 200;

export function splitWords(name: string): string[] {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return spaced
    .split(/[^a-zA-Z0-9]+/)
    .map((part) => part.toLowerCase())
    .filter((part) => part.length > 0);
}

function stripTrailingDigits(word: string): string {
  return word.replace(/\d+$/, "");
}

function singularize(word: string): string {
  return word.endsWith("s") && word.length > 1 ? word.slice(0, -1) : word;
}

function lastMeaningfulWord(words: readonly string[]): string {
  for (let i = words.length - 1; i >= 0; i -= 1) {
    const stripped = stripTrailingDigits(words[i] ?? "");
    if (stripped.length > 0) {
      return stripped;
    }
  }
  return "";
}

function wordMatchesSecretRoot(word: string): boolean {
  const base = stripTrailingDigits(word);
  if (base.length === 0) {
    return false;
  }

  if (WHOLE_WORD_ROOTS.has(base) || WHOLE_WORD_ROOTS.has(singularize(base))) {
    return true;
  }

  for (const root of COMPOUND_SUFFIX_ROOTS) {
    const index = base.lastIndexOf(root);
    if (index === -1) {
      continue;
    }
    const tail = base.slice(index + root.length);
    const tailWithoutPlural =
      tail.startsWith("s") && tail.length > 1 ? tail.slice(1) : tail;
    if (
      tail === "" ||
      tail === "s" ||
      ONE_PIECE_ALLOWED_TAILS.has(tail) ||
      ONE_PIECE_ALLOWED_TAILS.has(tailWithoutPlural)
    ) {
      return true;
    }
  }

  return false;
}

function isStorageKeyName(words: readonly string[]): boolean {
  if (words.length >= 2) {
    const last = stripTrailingDigits(words.at(-1) ?? "");
    const prev = stripTrailingDigits(words.at(-2) ?? "");
    return last === "key" && STORAGE_KEY_PREDECESSORS.has(prev);
  }

  const single = stripTrailingDigits(words[0] ?? "");
  if (!single.endsWith("key")) {
    return false;
  }

  const beforeKey = single.slice(0, -3);
  for (const prefix of STORAGE_KEY_PREDECESSORS) {
    if (beforeKey === prefix || beforeKey.endsWith(prefix)) {
      return true;
    }
  }
  return false;
}

/** `Authorization` is a header with a credential, and `AuthorizationError` or `authorizationSurface` is about who may do what. */
const isAboutPermissions = (word: string, next: string | undefined): boolean =>
  next !== undefined &&
  word.endsWith("authorization") &&
  !AFTER_AUTHORIZATION.has(next);

/**
 * Whether a field, parameter, header, constant or query-parameter name
 * names a secret value, comparing without case, `_` or `-`.
 */
export function isSecretName(name: string): boolean {
  if (name.length > LONGEST_NAME || !mayHaveName(name)) {
    return false;
  }

  const words = splitWords(name);
  if (words.length === 0) {
    return false;
  }

  const tail = lastMeaningfulWord(words);
  if (tail.length > 0 && NON_SECRET_SUFFIXES.has(tail)) {
    return false;
  }

  for (let i = 0; i < words.length; i += 1) {
    const current = words[i] ?? "";
    const next = words[i + 1];
    if (wordMatchesSecretRoot(current) && !isAboutPermissions(current, next)) {
      return true;
    }

    if (next !== undefined) {
      const a = stripTrailingDigits(current);
      const b = singularize(stripTrailingDigits(next));
      if (b === "key" && TWO_WORD_ROOT_PREFIXES.has(a)) {
        return true;
      }
    }
  }

  return false;
}

interface ParsedUrlParts {
  schemeEnd: number;
  authorityEnd: number;
  passwordSpan: { start: number; end: number } | null;
}

/**
 * Finds the end of a URL's authority and, if present, the character span
 * of its userinfo password. Handles unencoded `/`, `#` or `?` inside a
 * password (such as `postgres://app:p#ss/1@db/orders`) while keeping
 * `https://host:8080/@name` as host+port followed by a path.
 */
function parseUrlAuthority(url: string): ParsedUrlParts | null {
  const schemeMatch = SCHEME_AUTHORITY_PATTERN.exec(url);
  if (schemeMatch === null) {
    return null;
  }

  const schemeEnd = schemeMatch[0].length;
  const firstDelimiter = findFirstUrlDelimiter(url, schemeEnd);
  const normalAuthority = url.slice(schemeEnd, firstDelimiter);
  const normalAt = normalAuthority.lastIndexOf("@");

  if (normalAt !== -1) {
    return {
      schemeEnd,
      authorityEnd: firstDelimiter,
      passwordSpan: passwordInUserinfo(url, schemeEnd, schemeEnd + normalAt),
    };
  }

  // Check for unencoded `/`, `?` or `#` inside a password before `@host`.
  const firstColon = normalAuthority.indexOf(":");
  if (firstColon !== -1 && firstDelimiter < url.length) {
    const afterColonBeforeDelim = normalAuthority.slice(firstColon + 1);
    const looksLikePort =
      PORT_NUMBER_PATTERN.test(afterColonBeforeDelim) &&
      url[firstDelimiter] === "/";

    if (!looksLikePort) {
      let searchFrom = firstDelimiter;
      while (searchFrom < url.length) {
        const atIndex = url.indexOf("@", searchFrom);
        if (atIndex === -1) {
          break;
        }
        const afterAt = url.slice(atIndex + 1);
        if (VALID_HOST_START_PATTERN.test(afterAt)) {
          const authorityEnd = findFirstUrlDelimiter(url, atIndex + 1);
          return {
            schemeEnd,
            authorityEnd,
            passwordSpan: passwordInUserinfo(url, schemeEnd, atIndex),
          };
        }
        searchFrom = atIndex + 1;
      }
    }
  }

  return {
    schemeEnd,
    authorityEnd: firstDelimiter,
    passwordSpan: null,
  };
}

function findFirstUrlDelimiter(url: string, from: number): number {
  let end = url.length;
  for (const ch of ["/", "?", "#"]) {
    const idx = url.indexOf(ch, from);
    if (idx !== -1 && idx < end) {
      end = idx;
    }
  }
  return end;
}

function passwordInUserinfo(
  url: string,
  userinfoStart: number,
  atIndex: number,
): { start: number; end: number } | null {
  const userinfo = url.slice(userinfoStart, atIndex);
  const colonIndex = userinfo.indexOf(":");
  if (colonIndex === -1) {
    return null;
  }

  const password = userinfo.slice(colonIndex + 1);
  if (password.length === 0 || password === HIDDEN_VALUE || hasHole(password)) {
    return null;
  }

  return {
    start: userinfoStart + colonIndex + 1,
    end: atIndex,
  };
}

const PAIR_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9 _.-]*$/;

const QUOTED_VALUE_PATTERN = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/;

/** The key and the value of `Password = x`, and where the value starts. */
function pairIn(
  part: string,
): { key: string; value: string; start: number } | null {
  const equals = part.indexOf("=");
  const key = part.slice(0, equals).trim();
  const value = part.slice(equals + 1).trim();
  const endsInside = value.includes(";") && !QUOTED_VALUE_PATTERN.test(value);
  if (equals === -1 || !PAIR_KEY_PATTERN.test(key) || endsInside) {
    return null;
  }
  return { key, value, start: part.indexOf(value, equals + 1) };
}

const SPACE_TOKEN_PATTERN =
  /^([A-Za-z][A-Za-z0-9_.-]*)(=)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S+)$/;

function unquote(value: string): { quote: string; inner: string } {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return { quote: value[0] ?? "", inner: value.slice(1, -1) };
  }
  return { quote: "", inner: value };
}

function splitUnquoted(
  text: string,
  mode: "semicolon" | "space",
): Array<{
  part: string;
  sep: string;
}> {
  const result: Array<{ part: string; sep: string }> = [];
  let quote = "";
  let escaped = false;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote !== "") {
      if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (mode === "semicolon" && ch === ";") {
      result.push({ part: text.slice(start, i), sep: ";" });
      start = i + 1;
      continue;
    }

    if (mode === "space" && /\s/.test(ch)) {
      let end = i + 1;
      while (end < text.length && /\s/.test(text[end] ?? "")) {
        end += 1;
      }
      result.push({ part: text.slice(start, i), sep: text.slice(i, end) });
      start = end;
      i = end - 1;
    }
  }

  result.push({ part: text.slice(start), sep: "" });
  return result;
}

function hidePairValue(key: string, rawVal: string): string | null {
  const { quote, inner } = unquote(rawVal);
  if (inner.length === 0 || hasHole(inner)) {
    return null;
  }

  if (!isSecretName(key) && !looksLikeSecretByForm(inner)) {
    return null;
  }

  return `${quote}${HIDDEN_VALUE}${quote}`;
}

/**
 * Replaces the secret field values inside a semicolon- or space-delimited
 * connection string (such as `Server=db;User Id=app;Password=x;` or
 * `host=db password=x`), leaving the rest of the string untouched.
 */
export function hideConnectionSecrets(text: string): string {
  if (!text.includes("=") || SCHEME_AUTHORITY_PATTERN.test(text.trim())) {
    return text;
  }

  if (text.includes(";")) {
    const chunks = splitUnquoted(text, "semicolon");
    let pairCount = 0;
    const rebuilt: string[] = [];

    for (const { part, sep } of chunks) {
      if (part.trim().length === 0) {
        rebuilt.push(part, sep);
        continue;
      }
      const pair = pairIn(part);
      if (pair === null) {
        return text;
      }
      pairCount += 1;
      const { key, value, start } = pair;
      const hidden = hidePairValue(key, value);
      const after = part.slice(start + value.length);
      rebuilt.push(
        hidden === null ? part : `${part.slice(0, start)}${hidden}${after}`,
        sep,
      );
    }

    return pairCount >= 2 ? rebuilt.join("") : text;
  }

  if (/\s/.test(text)) {
    const chunks = splitUnquoted(text, "space");
    let pairCount = 0;
    const rebuilt: string[] = [];

    for (const { part, sep } of chunks) {
      if (part.length === 0) {
        rebuilt.push(part, sep);
        continue;
      }
      const match = SPACE_TOKEN_PATTERN.exec(part);
      if (match === null) {
        return text;
      }
      pairCount += 1;
      const [, rawKey = "", eq = "", rawVal = ""] = match;
      const hidden = hidePairValue(rawKey, rawVal);
      rebuilt.push(hidden === null ? part : `${rawKey}${eq}${hidden}`, sep);
    }

    return pairCount >= 2 ? rebuilt.join("") : text;
  }

  return text;
}

function hasConnectionStringSecret(text: string): boolean {
  return hideConnectionSecrets(text) !== text;
}

/** What comes after `Bearer` or `Basic` when that's all the text says, or null. */
function credentialAfterScheme(text: string): string | null {
  const credential = AUTH_SCHEME_PATTERN.exec(text)?.[1];
  return credential === undefined || hasHole(credential) ? null : credential;
}

/** Whether a text takes part of its value from somewhere else when it runs. */
export function hasHole(text: string): boolean {
  return HOLE_PATTERN.test(text);
}

/** Whether the whole text is a secret by its form, such as a key with a known prefix. */
export function isSecretForm(text: string): boolean {
  const trimmed = text.trim();
  const credential = credentialAfterScheme(trimmed);
  if (credential !== null) {
    return CREDENTIAL_PATTERN.test(credential);
  }

  return (
    PEM_PRIVATE_KEY_PATTERN.test(trimmed) ||
    JWT_PATTERN.test(trimmed) ||
    KEY_PREFIX_PATTERNS.some((pattern) => pattern.test(trimmed))
  );
}

function looksLikeSecretByForm(text: string): boolean {
  const trimmed = text.trim();
  const passwordSpan = parseUrlAuthority(trimmed)?.passwordSpan ?? null;
  return (
    isSecretForm(trimmed) ||
    passwordSpan !== null ||
    hasConnectionStringSecret(trimmed)
  );
}

/** Whether a text under a password's name is a password of several words, and not a label or a message. */
function isPhrase(text: string, name: string): boolean {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .filter((word) => word.length > 0);
  return (
    PASSWORD_NAME.test(name) &&
    words.length >= SHORTEST_PHRASE &&
    !HOLE_OR_TAG.test(text) &&
    !WORD_ABOUT_SECRETS.test(text) &&
    !words.some((word) => PLAIN_WORDS.has(word))
  );
}

/** Whether the text says which page comes next or how many tokens there are, given the words of its name. */
function isPageOrCount(text: string, words: readonly string[]): boolean {
  const isPage =
    words.at(-1) === "token" &&
    PAGE_WORDS.has(words.at(-2) ?? "") &&
    text.length <= LONGEST_PAGE_TOKEN;
  return isPage || (words.includes("tokens") && COUNT_PATTERN.test(text));
}

/**
 * Whether a secret's text gives it away wherever it is. A plain word such
 * as `development` can be a password in one place and a mode in another.
 */
export const isTelling = (secret: string): boolean =>
  secret.length >= 8 && /[^a-z]/.test(secret) && !isSecretName(secret);

/**
 * Whether `text` looks like a secret, either by its own form or by the
 * `name` of the field, parameter, header, constant or comparison beside it.
 */
export function looksLikeSecret(text: string, name?: string | null): boolean {
  if (text.trim().length === 0 || text === HIDDEN_VALUE) {
    return false;
  }

  if (looksLikeSecretByForm(text)) {
    return true;
  }

  if (name === undefined || name === null || !isSecretName(name)) {
    return false;
  }

  if (credentialAfterScheme(text.trim()) !== null) {
    return true;
  }

  const [, credential = ""] = OTHER_SCHEME_PATTERN.exec(text.trim()) ?? [];
  if (CREDENTIAL_PATTERN.test(credential) && !hasHole(credential)) {
    return true;
  }

  // An ARN says which secret it is, and a store that has it pairs on that.
  if (hasHole(text) || text.startsWith("arn:")) {
    return false;
  }

  if (/\s/.test(text)) {
    return isPhrase(text, name);
  }

  if (TYPE_WORDS.has(text.toLowerCase()) || PREFIX_OF_KEYS.test(text)) {
    return false;
  }

  const words = splitWords(name);
  if (isPageOrCount(text, words)) {
    return false;
  }

  if (
    words.length === 1 &&
    (words[0] === "credentials" || words[0] === "credential") &&
    FETCH_CREDENTIALS_VALUES.has(text.toLowerCase())
  ) {
    return false;
  }

  if (isStorageKeyName(words) && isSecretName(text)) {
    return false;
  }

  const normalizedName = name.toLowerCase().replace(/[_-]+/g, "");
  const normalizedText = text.toLowerCase().replace(/[_-]+/g, "");
  if (
    normalizedName === normalizedText &&
    !SELF_NAMED_SECRET_WORDS.has(normalizedName)
  ) {
    return false;
  }

  return true;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/**
 * Replaces the password in a URL's userinfo and any secret query
 * parameter values with `<hidden>`, leaving the path and the rest of
 * the URL untouched.
 */
export function hideUrlSecrets(url: string): string {
  const parsed = parseUrlAuthority(url);
  const tailStart = parsed === null ? 0 : parsed.authorityEnd;

  const headWithHiddenPassword =
    parsed === null || parsed.passwordSpan === null
      ? url.slice(0, tailStart)
      : `${url.slice(0, parsed.passwordSpan.start)}${HIDDEN_VALUE}${url.slice(parsed.passwordSpan.end, tailStart)}`;

  const rest = url.slice(tailStart);
  const hashIndex = rest.indexOf("#");
  const beforeHash = hashIndex === -1 ? rest : rest.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? "" : rest.slice(hashIndex);

  const queryIndex = beforeHash.indexOf("?");
  const pathPart =
    queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
  const query = queryIndex === -1 ? null : beforeHash.slice(queryIndex + 1);

  if (query === null) {
    return `${headWithHiddenPassword}${pathPart}${fragment}`;
  }

  const safeQuery = query
    .split("&")
    .map((part) => {
      const eqIndex = part.indexOf("=");
      if (eqIndex === -1) {
        return part;
      }

      const rawKey = part.slice(0, eqIndex);
      const rawVal = part.slice(eqIndex + 1);
      if (rawVal.length === 0 || rawVal === HIDDEN_VALUE) {
        return part;
      }

      const key = safeDecode(rawKey);
      const val = safeDecode(rawVal);
      if (looksLikeSecret(val, key)) {
        return `${rawKey}=${HIDDEN_VALUE}`;
      }

      return part;
    })
    .join("&");

  return `${headWithHiddenPassword}${pathPart}?${safeQuery}${fragment}`;
}
