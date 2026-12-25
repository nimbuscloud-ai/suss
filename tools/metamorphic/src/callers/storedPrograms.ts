/**
 * Dispatches runnable stored-function caller program generation by language.
 */

import { pythonStoredProgram } from "./stored/python.js";
import { rubyStoredProgram } from "./stored/ruby.js";
import { typescriptStoredProgram } from "./stored/typescript.js";

import type { StoredProgram } from "./stored/types.js";
import type { StoredLanguage, StoredWay } from "./storedWays.js";

export type { StoredProgram } from "./stored/types.js";

const BUILDERS: Record<
  StoredLanguage,
  (way: StoredWay, seed: number) => StoredProgram | null
> = {
  typescript: typescriptStoredProgram,
  python: pythonStoredProgram,
  ruby: rubyStoredProgram,
};

export function storedProgram(
  lang: StoredLanguage,
  way: StoredWay,
  seed: number,
): StoredProgram | null {
  return BUILDERS[lang](way, seed);
}
