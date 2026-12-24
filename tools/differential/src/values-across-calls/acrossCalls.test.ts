/**
 * Whether suss is ever sure of a value that a run of the program
 * contradicts, when several functions share names and objects.
 *
 * What is still wrong has a list. A failure that isn't on it fails the
 * test, and so does an entry that no longer fails.
 */

import { describe, expect, it } from "vitest";

import { compare, isFailure, RUNS } from "./compare.js";
import { fixedPrograms } from "./fixed.js";
import { randomProgram } from "./generate.js";
import { KNOWN_FAILURES, RANDOM_PROGRAMS } from "./knownFailures.js";
import { isInstalled, LANGUAGES, type LanguageName } from "./languages.js";
import { failureReport } from "./report.js";

/** Below this, a comparison that finds nothing wrong hasn't compared much. */
const SMALLEST_RIGHT_SHARE = 0.3;

describe.each(Object.entries(LANGUAGES))(
  "values across calls in %s",
  (name, language) => {
    // CI has every interpreter, so there a missing one fails the run.
    const canRun = process.env.CI !== undefined || isInstalled(language);
    const known = KNOWN_FAILURES[name as LanguageName];

    it.skipIf(!canRun)("fixed programs", async () => {
      const programs = fixedPrograms(name as LanguageName);
      const { results, strange } = await compare(
        programs.map(({ files }) => files),
        RUNS,
        language,
      );
      expect([...strange.values()]).toEqual([]);

      const failing: string[] = [];
      const reports: string[] = [];
      for (const [i, { title, sends, files }] of programs.entries()) {
        const result = results[i] ?? [];
        const sent = result.flatMap((one) => one.sent);
        expect(sent.length, title).toBeGreaterThan(0);
        if (sends !== null) {
          expect(sent, title).toContain(sends);
        }

        if (result.some(isFailure)) {
          failing.push(title);
          if (!known.cases.includes(title)) {
            reports.push(`${title}\n${failureReport(files, result)}`);
          }
        }
      }
      expect(failing.sort(), reports.join("\n\n")).toEqual(
        [...known.cases].sort(),
      );
    });

    it.skipIf(!canRun)("random programs", async () => {
      const programs = Array.from({ length: RANDOM_PROGRAMS }, (_, i) =>
        language.write(randomProgram(i + 1)),
      );
      const { results, strange } = await compare(programs, RUNS, language);
      expect([...strange.values()]).toEqual([]);

      const requests = results.flatMap((one) => one ?? []);
      const right = requests.filter(({ verdict }) => verdict === "right");
      expect(right.length / requests.length).toBeGreaterThan(
        SMALLEST_RIGHT_SHARE,
      );

      const failing = programs.flatMap((_, i) =>
        results[i]?.some(isFailure) ? [i + 1] : [],
      );
      const reports = failing
        .filter((seed) => !known.seeds.includes(seed))
        .map(
          (seed) =>
            `seed ${seed}\n${failureReport(programs[seed - 1] ?? {}, results[seed - 1] ?? [])}`,
        );
      expect(failing, reports.join("\n\n")).toEqual(known.seeds);
    });
  },
);
