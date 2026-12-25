/**
 * Which libraries some source files use, judged by their text.
 *
 * `init` asks this about code it has no manifest for, and a read asks it
 * about the files it leaves out. Neither has parsed those files. A file
 * uses a library when it imports it, or in Ruby, where Bundler loads every
 * gem, when it writes the gem's constant.
 *
 * A file that serves HTTP requests is a narrower question, because a
 * check goes by it: an operation may be served by code suss didn't read
 * only when some of that code serves requests. A pack whose server files
 * don't import its library, or whose library runs in the browser too,
 * says what such a file looks like (`servesWhen`).
 */

import { packSides } from "@suss/ir-core";

import { languageOfEcosystem } from "./language.js";
import { MATCH_FILES, sourceText } from "./projectSource.js";

import type { PackDeclaration } from "@suss/ir-core";
import type { Language } from "./language.js";

export interface NamedPack {
  name: string;
  declares: PackDeclaration;
}

/** A file that serves HTTP requests, and the pack that would read it. */
export interface ServingFile {
  pack: string;
  file: string;
}

const IMPORT_OF: Record<Language, (library: string) => RegExp> = {
  // JSDoc takes a type from a library with `import("express")`.
  typescript: (library) =>
    new RegExp(
      `^(?!\\s*(?://|/?\\*)).*?(?:\\bfrom|\\brequire\\s*\\(|\\bimport\\s*\\(?)\\s*["'\`]${inPattern(library)}(?:/[^"'\`]*)?["'\`]`,
      "m",
    ),
  python: (library) =>
    new RegExp(
      `^\\s*(?:from|import)\\s+${library.split("-").map(inPattern).join("[._]")}\\b`,
      "m",
    ),
  ruby: (library) => {
    const words = library.split(/[-_]/);
    const required = words.map(inPattern).join("[-_/]");
    const constant = words.map(asConstant).join("(?:::)?");
    return new RegExp(
      `\\brequire\\s*\\(?\\s*["']${required}(?:/[^"']*)?["']|\\b${constant}(?:::|\\.)`,
    );
  },
};

/** The names of the packs whose library one of `files` uses. */
export function packsUsedIn(
  files: readonly string[],
  language: Language,
  packs: readonly NamedPack[],
): Set<string> {
  const used = new Set<string>();
  const imports = packs.map((pack) => ({
    name: pack.name,
    patterns: importsOf(pack, language),
  }));
  for (const file of files.slice(0, MATCH_FILES)) {
    const left = imports.filter(({ name }) => !used.has(name));
    if (left.length === 0) {
      return used;
    }

    const text = sourceText(file);
    for (const { name, patterns } of left) {
      if (patterns.some((pattern) => pattern.test(text))) {
        used.add(name);
      }
    }
  }
  return used;
}

/** The first of `files` that serves HTTP requests through one of `packs`, or null when none shows that it does. */
export function firstServingFile(
  files: readonly string[],
  language: Language,
  packs: readonly NamedPack[],
): ServingFile | null {
  const serving = packs.filter(servesHttp).map((pack) => ({
    pack: pack.name,
    patterns:
      pack.declares.servesWhen === undefined
        ? importsOf(pack, language)
        : [pack.declares.servesWhen],
  }));
  if (serving.length === 0) {
    return null;
  }

  for (const file of files.slice(0, MATCH_FILES)) {
    const text = sourceText(file);
    const found = serving.find(({ patterns }) =>
      patterns.some((pattern) => pattern.test(text)),
    );
    if (found !== undefined) {
      return { pack: found.pack, file };
    }
  }
  return null;
}

function servesHttp({ declares }: NamedPack): boolean {
  return packSides(declares).some(
    (side) => side.semantics === "rest" && side.role === "provider",
  );
}

function importsOf({ declares }: NamedPack, language: Language): RegExp[] {
  return declares.dependencies
    .filter((one) => languageOfEcosystem(one.ecosystem) === language)
    .map((one) => IMPORT_OF[language](one.name));
}

/** A gem spells its constant its own way, as `httparty` is `HTTParty`, so only the capital at the front is fixed. */
function asConstant(word: string): string {
  return [...word]
    .map((letter, at) => {
      const capital = letter.toUpperCase();
      return at === 0 || capital === letter ? capital : `[${letter}${capital}]`;
    })
    .join("");
}

function inPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
