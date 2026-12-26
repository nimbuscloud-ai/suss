/**
 * Works out which language a directory is written in.
 *
 * suss has one adapter per language behind a single interface, so running
 * `suss extract` on a Python project only requires knowing that the
 * directory is a Python project. The user can say so with --lang, but
 * usually does not need to. A project's top level usually contains a
 * manifest such as `pyproject.toml`, and failing that, its source files
 * have a language's suffix. The detection only looks near the top of the
 * tree, because the walk has not read anything deeper at this point.
 */

import fs from "node:fs";
import path from "node:path";

import {
  isSkippedDirectory,
  PROJECT_FILES,
  SOURCE_SUFFIXES,
} from "@suss/adapter-typescript/project-files";
import { LANGUAGE_LABEL } from "@suss/ir-core";

import { sentenceList } from "./sentenceList.js";

import type { Ecosystem, PackLanguage } from "@suss/ir-core";

/**
 * Every language the CLI runs an adapter for. A pack can be listed in one
 * it doesn't run yet, which is what `PackLanguage` covers.
 *
 * Adding one here fails the typecheck or a test wherever a list in the CLI
 * leaves it out. Nothing checks code with one language in it, such as
 * `?? "typescript"`, or other packages, so look for those by hand.
 */
export const LANGUAGES = [
  "typescript",
  "python",
  "ruby",
  "go",
  "rust",
] as const satisfies readonly PackLanguage[];

export type Language = (typeof LANGUAGES)[number];

export function parseLanguage(value: string): Language | null {
  const found = LANGUAGES.find((language) => language === value);
  return found ?? null;
}

/** The registry a language's libraries come from. */
const ECOSYSTEM_OF: Record<Language, Ecosystem> = {
  typescript: "npm",
  python: "pypi",
  ruby: "rubygems",
  go: "go",
  rust: "crates",
};

/** The language that uses a registry's libraries, or null when the CLI doesn't run an adapter for it yet. */
export function languageOfEcosystem(ecosystem: Ecosystem): Language | null {
  const found = LANGUAGES.find(
    (language) => ECOSYSTEM_OF[language] === ecosystem,
  );
  return found ?? null;
}

export { LANGUAGE_LABEL };

/** The TypeScript extract skips the same folders, so detection and extraction agree on what counts as source. */
export { isSkippedDirectory };

interface LanguageMarkers {
  /** Relative to the project root. */
  projectFiles: readonly string[];
  sourceSuffixes: readonly string[];
}

const MARKERS: Record<Language, LanguageMarkers> = {
  typescript: {
    projectFiles: PROJECT_FILES,
    sourceSuffixes: SOURCE_SUFFIXES,
  },
  python: {
    projectFiles: [
      "pyproject.toml",
      "requirements.txt",
      "requirements.in",
      "requirements-dev.txt",
      "requirements-test.txt",
      "setup.py",
      "setup.cfg",
      "Pipfile",
      "uv.lock",
      "environment.yml",
      "environment.yaml",
    ],
    sourceSuffixes: [".py"],
  },
  ruby: {
    // A Rails app that vendors its gems has no lock file at the top level,
    // so config/application.rb marks it instead.
    projectFiles: ["Gemfile", "Gemfile.lock", "config/application.rb"],
    sourceSuffixes: [".rb"],
  },
  go: {
    projectFiles: ["go.mod", "go.work"],
    sourceSuffixes: [".go"],
  },
  rust: {
    projectFiles: ["Cargo.toml"],
    sourceSuffixes: [".rs"],
  },
};

/** The language of a source file, judged by its suffix, or null when no adapter reads that suffix. */
export function languageOfFile(file: string): Language | null {
  const found = LANGUAGES.find((language) =>
    MARKERS[language].sourceSuffixes.some((suffix) => file.endsWith(suffix)),
  );
  return found ?? null;
}

/** The names of the files that make a folder a project in `language`, such as `package.json`. */
export function projectFileNames(language: Language): readonly string[] {
  return MARKERS[language].projectFiles;
}

export function projectFilesOf(root: string, language: Language): string[] {
  return projectFileNames(language).filter((name) =>
    fs.existsSync(path.join(root, name)),
  );
}

export function detectLanguages(root: string): Language[] {
  return LANGUAGES.filter(
    (language) =>
      projectFilesOf(root, language).length > 0 ||
      hasSourceFile(root, MARKERS[language].sourceSuffixes, DETECTION_DEPTH),
  );
}

/**
 * Whether any file under `root` is in a language suss reads. A project
 * file such as `package.json` does not count, because a repository of
 * SQL can have one for its formatter.
 */
export function hasReadableSource(root: string): boolean {
  return hasSourceFile(
    root,
    LANGUAGES.flatMap((language) => MARKERS[language].sourceSuffixes),
    COVERAGE_DEPTH,
  );
}

/** Language detection stops three levels down, because a project nearly always has source files nearer the top than that. */
const DETECTION_DEPTH = 3;

/** Deciding that suss reads nothing in a repository looks as deep as `init` does, since being wrong passes the run. */
const COVERAGE_DEPTH = 10;

export interface ProjectLanguageContext {
  /** Whether a tsconfig above this directory covers it. */
  coveredByTsconfig?: boolean;
}

/**
 * A manifest in the directory itself decides the language first. Next
 * comes a tsconfig in a parent directory that covers it, and last the
 * source files. When more than one language matches at the same step,
 * TypeScript comes first.
 */
export function languageOfProject(
  root: string,
  context: ProjectLanguageContext = {},
): { language: Language } | { cannotTell: string } {
  const found = detectLanguages(root);
  const declared = found.find(
    (language) => projectFilesOf(root, language).length > 0,
  );
  if (declared !== undefined) {
    return { language: declared };
  }

  if (context.coveredByTsconfig === true) {
    return { language: "typescript" };
  }

  const first = found[0];
  if (first === undefined) {
    return {
      cannotTell: `suss could not tell what language ${root} is written in: there is no project file there, and no ${sentenceList(
        LANGUAGES.map((language) => LANGUAGE_LABEL[language]),
        "or",
      )} source. Pass --lang to say which it is.`,
    };
  }
  return { language: first };
}

function hasSourceFile(
  root: string,
  suffixes: readonly string[],
  maxDepth: number,
  depth = 0,
): boolean {
  if (depth > maxDepth) {
    return false;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return false;
  }

  const directories: string[] = [];
  for (const entry of entries) {
    if (isSkippedDirectory(entry.name)) {
      continue;
    }

    if (entry.isDirectory()) {
      directories.push(path.join(root, entry.name));
      continue;
    }

    if (suffixes.some((suffix) => entry.name.endsWith(suffix))) {
      return true;
    }
  }

  return directories.some((directory) =>
    hasSourceFile(directory, suffixes, maxDepth, depth + 1),
  );
}
