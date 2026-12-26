import { hideSecretsInText } from "@suss/behavioral-ir";

const LONGEST = 40;

/**
 * The start of an expression's source, for a sentence that quotes it.
 * Passwords, tokens and keys are hidden before the text is cut, because
 * half of a quoted value doesn't look like one any more.
 */
export function sourceExcerpt(source: string): string {
  const [line = ""] = hideSecretsInText(source).split("\n");
  const text = line.trim();
  return text.length > LONGEST ? `${text.slice(0, LONGEST)}...` : text;
}
