/** Every fixed program in one language: the written cases and the ones that random runs found. */

import { CASES } from "./cases.js";
import { FOUND } from "./found.js";
import { INNER_NAMES, type InnerNameCase } from "./innerNames.js";
import { LANGUAGES, type LanguageName } from "./languages.js";

import type { Files } from "./writer.js";

export interface FixedProgram {
  readonly title: string;
  readonly files: Files;
  /** What a run has to send, or null when any request will do. */
  readonly sends: string | null;
}

export function fixedPrograms(name: LanguageName): FixedProgram[] {
  const written = Object.entries<InnerNameCase>({
    ...CASES,
    ...INNER_NAMES,
  }).flatMap(([title, { sends, files }]) => {
    const own = files[name];
    return own === undefined ? [] : [{ title, sends, files: own }];
  });
  const found = Object.entries(FOUND).map(([title, program]) => ({
    title,
    sends: null,
    files: LANGUAGES[name].write(program),
  }));
  return [...written, ...found];
}
