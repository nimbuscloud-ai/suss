/**
 * What to call each language, keyed by how its adapter spells it. A note
 * or a summary from a newer suss can be about a language that is not
 * here, and `languageLabel` prints such a language as it is spelled.
 */

import type { PackLanguage } from "./packDeclaration.js";

export const LANGUAGE_LABEL: Readonly<Record<PackLanguage, string>> = {
  typescript: "TypeScript",
  python: "Python",
  ruby: "Ruby",
  rust: "Rust",
  go: "Go",
};

const LABELS: Readonly<Record<string, string>> = LANGUAGE_LABEL;

export function languageLabel(language: string): string {
  return LABELS[language] ?? language;
}
