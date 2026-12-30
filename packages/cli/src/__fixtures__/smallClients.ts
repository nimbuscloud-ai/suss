/** Reads small clients of a FastAPI server, written in the test that uses them. */

import fs from "node:fs";
import path from "node:path";

import { type CachedLanguage, RUN_IN_LANGUAGE } from "./languageRuns.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const TSCONFIG = JSON.stringify({
  compilerOptions: { target: "ES2022", lib: ["ES2022", "DOM"], strict: true },
  include: ["*.ts"],
});

export const SMALL_CLIENT_LANGUAGES: readonly CachedLanguage[] = [
  "typescript",
  "python",
  "ruby",
];

export const indented = (body: string, by: string): string =>
  body
    .split("\n")
    .map((line) => by + line)
    .join("\n");

export interface SmallProject {
  readonly language: CachedLanguage;
  readonly packs: readonly string[];
  readonly file: string;
  readonly source: string;
}

/** Writes the one file into a folder of its own under `root` and reads it. */
export function readSmallProject(
  root: string,
  { language, packs, file, source }: SmallProject,
): Promise<BehavioralSummary[]> {
  const folder = fs.mkdtempSync(path.join(root, `${language}-`));
  fs.writeFileSync(path.join(folder, file), source);
  fs.writeFileSync(path.join(folder, "tsconfig.json"), TSCONFIG);
  return RUN_IN_LANGUAGE[language]({
    root: folder,
    specs: packs,
    cacheDir: null,
  });
}

/** The function a finding is about, for a client written as one function. */
export const functionOf = (summary: string): string =>
  summary.split(/::|[.#]/).at(-1) ?? "";
