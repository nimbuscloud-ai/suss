/**
 * The packs a why question's sessions load. A why answer re-reads the
 * source, and a step only a pack declares, such as a finder giving back
 * one of its model, is explained only when that pack is loaded. So the
 * sessions load the packs an extraction of the project loads when it is
 * not told which: the ones `suss.json` lists, or the ones `suss init`
 * would pick. Each is loaded through the same resolver, stub overlay and
 * project root as in `suss extract`.
 *
 * A pack that cannot be loaded is left out, and the answer says so in a
 * caveat, since a thinner answer with no reason given looks like the
 * code's own doing.
 */

import {
  builtinDeclarations,
  packSpecFrom,
  resolveFramework,
  resolvePythonPack,
  resolveRubyPack,
} from "./extract.js";
import { withoutIncludedPacks } from "./includedPacks.js";
import { LANGUAGE_LABEL, LANGUAGES } from "./language.js";
import { splitSpec } from "./packSpec.js";
import { declaredReads, extractEntryFor } from "./projectRead.js";
import { loadStubs, stubOverlayOf } from "./stubs.js";

import type { PackResolver } from "./extract.js";
import type { Language } from "./language.js";

/** What loads a pack for a why session. Null for a language suss can't explain yet, since no question needs its packs. */
const PACK_RESOLVERS = {
  typescript: resolveFramework,
  python: resolvePythonPack,
  ruby: resolveRubyPack,
  go: null,
  rust: null,
} satisfies Record<Language, PackResolver<unknown> | null>;

type PackOf<L extends Language> =
  (typeof PACK_RESOLVERS)[L] extends PackResolver<infer P> ? P : never;

/** A value for each language suss can explain, and null for each it can't. */
export type ForEachExplained<T> = {
  readonly [L in Language]: [PackOf<L>] extends [never] ? null : T;
};

/** A pack a why session should have loaded and did not. */
export interface UnloadedPack {
  readonly language: Language;
  readonly spec: string;
  readonly reason: string;
}

type PacksByLanguage = { readonly [L in Language]?: readonly PackOf<L>[] };

export interface WhyPacks {
  /** A language with none has no entry. */
  readonly packs: PacksByLanguage;
  readonly unloaded: readonly UnloadedPack[];
}

export const NO_WHY_PACKS: WhyPacks = { packs: {}, unloaded: [] };

/** The packs an extraction of `root` loads when the command line gives none. */
export async function whyPacksFor(root: string): Promise<WhyPacks> {
  const { reads } = await declaredReads(root);
  const declarations = await builtinDeclarations();
  const overlay = await stubOverlayOf(loadStubs(root));
  const unloaded: UnloadedPack[] = [];
  const load = async (
    language: Language,
    resolvePack: PackResolver<unknown>,
  ): Promise<unknown[]> => {
    const loaded: Array<{ spec: string; pack: unknown }> = [];
    for (const spec of extractEntryFor(reads, language)?.packs ?? []) {
      try {
        const pack = await resolvePack(packSpecFrom(root, spec), overlay, root);
        loaded.push({ spec, pack });
      } catch (error) {
        unloaded.push({ language, spec, reason: firstLineOf(error) });
      }
    }
    return withoutIncludedPacks(
      loaded,
      (one) => splitSpec(one.spec).name,
      declarations,
    ).map((one) => one.pack);
  };
  const packs: Array<[Language, unknown[]]> = [];
  for (const language of LANGUAGES) {
    const resolvePack = PACK_RESOLVERS[language];
    if (resolvePack !== null) {
      packs.push([language, await load(language, resolvePack)]);
    }
  }
  // Each language's packs came from the resolver its type is read from.
  return { packs: Object.fromEntries(packs) as PacksByLanguage, unloaded };
}

/** One caveat for each pack in these languages that did not load. */
export function unloadedPackCaveats(
  whyPacks: WhyPacks,
  languages: ReadonlySet<Language>,
): string[] {
  return whyPacks.unloaded
    .filter((one) => languages.has(one.language))
    .map(
      (one) =>
        `A ${LANGUAGE_LABEL[one.language]} step only ${one.spec} declares is left out, because that pack did not load. ${one.reason}`,
    );
}

function firstLineOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0] ?? message;
}
