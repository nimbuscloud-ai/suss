/**
 * A cached run compares what it knows about a file with what the last run
 * wrote down. When the two write the same thing in another order, the
 * file is read again on every run. The summaries are right, so only the
 * number of files read shows it. Each pack's sample is run twice here,
 * with a file that nothing in the sample uses removed in between.
 */

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";

import { packagesSettled } from "./__fixtures__/packagesSettled.js";
import { ADAPTER_SAMPLES, PACK_SAMPLES } from "./__fixtures__/packSamples.js";
import {
  inTemporaryDirectory,
  specOf,
  writeSample,
} from "./__fixtures__/writtenSample.js";
import {
  languageOfPack,
  resolveFramework,
  resolvePythonPack,
  resolveRubyPack,
} from "./extract.js";
import { parseLanguage } from "./language.js";

import type { CacheDiagnostic } from "@suss/extractor";
import type { PackSample } from "./__fixtures__/packSamples.js";
import type { Language } from "./language.js";

const FIXTURES = path.resolve(__dirname, "../../../fixtures");

interface RunOver {
  readonly root: string;
  readonly specs: readonly string[];
  readonly cacheDir: string;
  readonly onCacheDiagnostic: (one: CacheDiagnostic) => void;
}

interface LanguageRun {
  readonly run: (over: RunOver) => Promise<unknown>;
  readonly unrelated: { file: string; text: string };
}

/** Null for a language suss reads without a cache. */
const LANGUAGES: Record<Language, LanguageRun | null> = {
  typescript: {
    run: async ({ root, specs, ...cache }) =>
      createTypeScriptAdapter({
        tsConfigFilePath: path.join(root, "tsconfig.json"),
        frameworks: await Promise.all(
          specs.map((spec) => resolveFramework(spec, undefined, root)),
        ),
        ...cache,
      }).extractAll(),
    unrelated: {
      file: "unrelated.ts",
      text: "export function unrelated() {\n  return 1;\n}\n",
    },
  },
  python: {
    run: async ({ root, specs, ...cache }) =>
      extractPythonProject({
        files: findPythonFiles(root),
        packs: await Promise.all(
          specs.map((spec) => resolvePythonPack(spec, undefined, root)),
        ),
        projectRoot: root,
        ...cache,
      }),
    unrelated: {
      file: "unrelated.py",
      text: "def unrelated():\n    return 1\n",
    },
  },
  ruby: {
    run: async ({ root, specs, ...cache }) =>
      extractRubyProject({
        files: findRubyFiles(root),
        packs: await Promise.all(
          specs.map((spec) => resolveRubyPack(spec, undefined, root)),
        ),
        projectRoot: root,
        ...cache,
      }),
    unrelated: {
      file: "unrelated.rb",
      text: "def unrelated\n  1\nend\n",
    },
  },
  go: null,
  rust: null,
};

function languageRunOf(pack: string): LanguageRun | null {
  const language = parseLanguage(languageOfPack(pack));
  if (language === null) {
    throw new Error(`The CLI doesn't run ${pack}`);
  }
  return LANGUAGES[language];
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "ES2022",
    moduleResolution: "bundler",
    jsx: "preserve",
    allowJs: true,
    strict: true,
    experimentalDecorators: true,
    emitDecoratorMetadata: true,
    types: [],
  },
  include: ["**/*"],
});

/** One entry for each folder a sample has, and one for the files it writes out. */
const samples = [
  ...Object.entries(PACK_SAMPLES).map(([pack, sample]) => ({ pack, sample })),
  ...Object.values(ADAPTER_SAMPLES),
].flatMap(({ pack, sample }) => {
  if (languageRunOf(pack) === null) {
    return [];
  }
  const { folders = [], ...written } = sample;
  return [
    ...folders.map((folder) => ({
      name: `${pack} over ${folder}`,
      pack,
      sample: { ...written, files: {} },
      folder,
    })),
    ...(written.files === undefined
      ? []
      : [{ name: pack, pack, sample: written, folder: null }]),
  ];
});

/** How many files the second run read again, apart from those an adapter never keeps. */
async function readAgain(
  language: LanguageRun,
  pack: string,
  sample: PackSample,
  root: string,
): Promise<number | undefined> {
  const { file, text } = language.unrelated;
  const diagnostics: CacheDiagnostic[] = [];
  const over: RunOver = {
    root,
    specs: [specOf(pack, sample, root), ...(sample.beside ?? [])],
    cacheDir: path.join(root, ".suss", "cache"),
    onCacheDiagnostic: (one) => diagnostics.push(one),
  };
  fs.writeFileSync(path.join(root, file), text);
  await packagesSettled();
  await language.run(over);
  fs.rmSync(path.join(root, file));
  await language.run(over);

  const second = diagnostics.at(-1)?.partial;
  return second && second.rootsReextracted - second.rootsDeclined;
}

describe("a cached run after a file nothing uses is removed", () => {
  it.each(samples)(
    "reads no other file again: $name",
    async ({ pack, sample, folder }) => {
      const language = languageRunOf(pack);
      if (language === null) {
        throw new Error(`suss reads ${pack}'s language without a cache`);
      }

      await inTemporaryDirectory(async (root) => {
        if (folder !== null) {
          fs.cpSync(path.join(FIXTURES, folder), root, { recursive: true });
        }
        if (language === LANGUAGES.typescript) {
          fs.writeFileSync(path.join(root, "tsconfig.json"), TSCONFIG);
        }
        writeSample(root, sample);

        expect(await readAgain(language, pack, sample, root)).toBe(0);
      });
    },
  );
});
