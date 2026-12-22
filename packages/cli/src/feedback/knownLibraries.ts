/**
 * The library and pack names suss already knows, the only names a
 * feedback link may contain.
 *
 * A dependency's name can be a private package, so a name reaches a link
 * only when suss's own code already has it: a built-in pack's name, or a
 * library a built-in pack declares it reads. Names are matched without
 * case, and the link shows suss's spelling, never the caller's.
 */

import { recognizedWithoutPackEntries } from "../init.js";
import { parseLanguage } from "../language.js";

import type { Language } from "../language.js";

export interface KnownLibrary {
  /** As suss spells it. */
  name: string;
  /** Null for a library in a language the CLI doesn't run yet. */
  language: Language | null;
}

/** Keyed by the lowercased name. */
export type KnownLibraries = ReadonlyMap<string, KnownLibrary>;

/** What a caller that never loaded the list gets: every library name is left out of the link. */
export const NO_KNOWN_LIBRARIES: KnownLibraries = new Map();

let withoutPack: KnownLibraries | null = null;
let loaded: Promise<KnownLibraries> | null = null;

/**
 * The libraries `init` recognizes as having no pack yet. Available
 * synchronously so `ask` and `check` can offer support requests for
 * them without importing every built-in pack.
 */
export function knownLibrariesWithoutPack(): KnownLibraries {
  if (withoutPack !== null) {
    return withoutPack;
  }
  const known = new Map<string, KnownLibrary>();
  for (const entry of recognizedWithoutPackEntries()) {
    const value: KnownLibrary = { name: entry.name, language: entry.language };
    known.set(entry.dependency.toLowerCase(), value);
    known.set(entry.name.toLowerCase(), value);
  }
  withoutPack = known;
  return known;
}

/**
 * Loads every built-in pack's declaration once per process, together
 * with the libraries `init` recognizes as having no pack yet. The packs
 * are imported only here, so a crash report, which has no library in it,
 * never waits on them.
 */
export function loadKnownLibraries(): Promise<KnownLibraries> {
  loaded ??= readKnownLibraries();
  return loaded;
}

async function readKnownLibraries(): Promise<KnownLibraries> {
  const { BUILTIN_FRAMEWORKS, builtinDeclarations, languageOfPack } =
    await import("../extract.js");
  const known = new Map<string, KnownLibrary>(knownLibrariesWithoutPack());
  const add = (name: string, pack: string): void => {
    const key = name.toLowerCase();
    if (!known.has(key)) {
      known.set(key, { name, language: parseLanguage(languageOfPack(pack)) });
    }
  };

  for (const pack of Object.keys(BUILTIN_FRAMEWORKS)) {
    add(pack, pack);
  }
  for (const { name, declares } of await builtinDeclarations()) {
    for (const dependency of declares.dependencies) {
      add(dependency.name, name);
    }
  }
  return known;
}
