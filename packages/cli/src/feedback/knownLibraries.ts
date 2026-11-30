/**
 * The library and pack names suss already knows, the only names a
 * feedback link may contain.
 *
 * A dependency's name can be a private package, so a name reaches a link
 * only when suss's own code already has it: a built-in pack's name, or a
 * library a built-in pack declares it reads. Names are matched without
 * case, and the link shows suss's spelling, never the caller's.
 */

import type { Language } from "../language.js";

export interface KnownLibrary {
  /** As suss spells it. */
  name: string;
  language: Language | null;
}

/** Keyed by the lowercased name. */
export type KnownLibraries = ReadonlyMap<string, KnownLibrary>;

/** What a caller that never loaded the list gets: every library name is left out of the link. */
export const NO_KNOWN_LIBRARIES: KnownLibraries = new Map();

let loaded: Promise<KnownLibraries> | null = null;

/**
 * Loads every built-in pack's declaration once per process. The packs are
 * imported only here, so a crash report, which has no library in it,
 * never waits on them.
 */
export function loadKnownLibraries(): Promise<KnownLibraries> {
  loaded ??= readKnownLibraries();
  return loaded;
}

async function readKnownLibraries(): Promise<KnownLibraries> {
  const { BUILTIN_FRAMEWORKS, builtinDeclarations, languageOfPack } =
    await import("../extract.js");
  const known = new Map<string, KnownLibrary>();
  const add = (name: string, language: Language): void => {
    const key = name.toLowerCase();
    if (!known.has(key)) {
      known.set(key, { name, language });
    }
  };

  for (const pack of Object.keys(BUILTIN_FRAMEWORKS)) {
    add(pack, languageOfPack(pack));
  }
  for (const { name, declares } of await builtinDeclarations()) {
    for (const dependency of declares.dependencies) {
      add(dependency.name, languageOfPack(name));
    }
  }
  return known;
}
