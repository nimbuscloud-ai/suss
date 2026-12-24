/** A program and what came of its requests, as text for a person. */

import { isFailure } from "./compare.js";

import type { Compared } from "./compare.js";
import type { Files } from "./writer.js";

const numbered = (files: Files): string[] =>
  Object.entries(files).flatMap(([name, source]) => [
    `  ${name}`,
    ...source
      .trimEnd()
      .split("\n")
      .map((line, i) => `${String(i + 1).padStart(4)}  ${line}`),
  ]);

const listed = (paths: readonly string[]): string =>
  paths.length === 0 ? "nothing" : paths.join(", ");

export const described = ({ at, verdict, sent, said }: Compared): string =>
  `  ${at} ${verdict}: the runs sent ${listed(sent)}, and suss says ${listed(said)}`;

/** The program with its line numbers, then the requests suss is wrong about. */
export const failureReport = (
  files: Files,
  results: readonly Compared[],
): string =>
  [...numbered(files), ...results.filter(isFailure).map(described)].join("\n");
