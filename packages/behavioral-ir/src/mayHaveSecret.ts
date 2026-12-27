/**
 * Quick checks that rule out most texts before the rules for passwords,
 * tokens and keys look at them. A check may only say no when the rules
 * would find nothing in the text. A test switches all of them off and
 * compares what the rules say about random texts with and without them.
 */

/** Names of secrets, as whole words. */
export const WHOLE_WORD_ROOTS: ReadonlySet<string> = new Set([
  "authorization",
  "credential",
  "pass",
  "passphrase",
  "passwd",
  "password",
  "pepper",
  "pwd",
  "secret",
  "token",
]);

/** Names of secrets that a longer word can end with, as in `dbpassword`. */
export const COMPOUND_SUFFIX_ROOTS: readonly string[] = [
  "authorization",
  "encryptionkey",
  "privatekey",
  "passphrase",
  "credential",
  "licensekey",
  "signingkey",
  "accesskey",
  "password",
  "apikey",
  "passwd",
  "secret",
  "token",
  "pwd",
];

/** With `key` as the next word these are the name of a secret, as in `api_key`. */
export const TWO_WORD_ROOT_PREFIXES: ReadonlySet<string> = new Set([
  "access",
  "api",
  "encryption",
  "license",
  "private",
  "signing",
]);

/** `basic_auth("app", "...")` says that its last text is a secret, without the name of one. */
const AUTH_CALL = "(?:basic|bearer|digest)[^a-z]?auth";

const ROOT_ANYWHERE = anyRoot();

/** Every key, header and URL that is a secret by its form has one of these in it. */
const PIECE_OF_FORM =
  /[sr]k_(?:live|test)_|sk-|gh[pousr]_|github_pat_|glpat-|npm_|AKIA|ASIA|AIza|SG\.|whsec_|hf_|xox[baprs]-|xapp-|shpat_|dckr_pat_|pypi-|eyJ|PRIVATE KEY|:\/\/|hooks\.slack|\/services\/t|\/workflows\/t|\/triggers\/[te]|\/webhooks\/\d|\/bot\d|bearer\s|basic\s|identified\s/i;

/** A cache has megabytes of digests, and none of the names and forms can be spelled in hex. */
const MORE_THAN_HEX = /[^0-9a-f]/;

function anyRoot(): RegExp {
  const twoWords = `(?:${[...TWO_WORD_ROOT_PREFIXES].join("|")})[^a-z]*key`;
  const roots = [...new Set([...WHOLE_WORD_ROOTS, ...COMPOUND_SUFFIX_ROOTS])];
  const shortest = roots.filter(
    (root) =>
      !new RegExp(twoWords).test(root) &&
      !roots.some((other) => other !== root && root.includes(other)),
  );
  return new RegExp([...shortest, twoWords, AUTH_CALL].join("|"), "i");
}

/** Whether the text can be the name of a secret, or have one in it, or the name of a call that takes one. */
export const mayHaveName = (text: string): boolean => ROOT_ANYWHERE.test(text);

/** Whether the text can have something in it that is a secret by its form, whatever its name. */
export const mayHaveForm = (text: string): boolean => PIECE_OF_FORM.test(text);

/** Whether the text can have anything to hide in it, or be the reason to hide something near it. */
export const mayHaveSecret = (text: string): boolean =>
  MORE_THAN_HEX.test(text) && (mayHaveName(text) || mayHaveForm(text));
