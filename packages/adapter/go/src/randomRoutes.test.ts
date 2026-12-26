/**
 * Random programs, read by suss and run by an interpreter that shares
 * nothing with it but the parser. No route the app serves may come out
 * wrong, and none may be left out without suss saying it couldn't read
 * something.
 *
 * To look for new failures, raise PROGRAMS or move FIRST_SEED. A failure
 * prints the program's seed and its source.
 */

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { removePackProjects } from "./__fixtures__/packProject.js";
import { compare } from "./__fixtures__/random/compare.js";
import { withImports } from "./__fixtures__/random/imports.js";
import { Invalid, Unsupported } from "./__fixtures__/random/interpreter.js";
import { programFrom } from "./__fixtures__/random/programs.js";
import { preloadGoGrammar } from "./parser.js";

import type { Finding, Verdict } from "./__fixtures__/random/compare.js";
import type { RouteLibrary } from "./__fixtures__/routePacks.js";

const FIRST_SEED = 1;
const PROGRAMS = 120;
/** Each library takes about two seconds alone, and ten times that on a machine running a full build. */
const TIMEOUT_MS = 120_000;
const LIBRARIES: readonly RouteLibrary[] = ["gin", "chi", "mux"];

beforeAll(preloadGoGrammar);
afterEach(removePackProjects);

/** What suss gets wrong in a program, or null for one that doesn't compile, panics while it starts or can't be interpreted. */
async function verdictOn(
  files: Record<string, string>,
  library: RouteLibrary,
): Promise<Verdict | null> {
  try {
    return await compare(files, library);
  } catch (error) {
    if (error instanceof Invalid || error instanceof Unsupported) {
      return null;
    }
    throw error;
  }
}

function shown(
  seed: number,
  files: Record<string, string>,
  findings: readonly Finding[],
): string {
  return [
    `seed ${seed}`,
    ...findings.map(
      ({ kind, said, served }) => `${kind}\n  suss ${said}\n  app  ${served}`,
    ),
    ...Object.entries(files).map(([path, text]) => `// ${path}\n${text}`),
  ].join("\n");
}

describe("the routes suss reads in a random program", () => {
  it.each(LIBRARIES)(
    "are the ones a %s app serves",
    async (library) => {
      const failures: string[] = [];
      let ran = 0;
      let right = 0;
      const last = FIRST_SEED + PROGRAMS * 6;
      for (let seed = FIRST_SEED; ran < PROGRAMS && seed < last; seed += 1) {
        const files = withImports(programFrom(seed, { lib: library }).files);
        const verdict = await verdictOn(files, library);
        if (verdict === null) {
          continue;
        }
        ran += 1;
        right += verdict.counts.right ?? 0;
        if (verdict.findings.length > 0) {
          failures.push(shown(seed, files, verdict.findings));
        }
      }
      expect(failures).toEqual([]);
      expect(ran).toBe(PROGRAMS);
      // An adapter that said every route was unread would pass the checks above.
      expect(right).toBeGreaterThan(PROGRAMS);
    },
    TIMEOUT_MS,
  );
});
