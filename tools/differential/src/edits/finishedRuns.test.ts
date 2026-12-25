/**
 * Random changes to small projects, some of them to the packs of the run
 * and some to files that no source imports. An unchanged project gets the
 * summaries file of the last run, and no other project may get it.
 */

import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EDIT_PROGRAMS } from "./editPrograms.js";
import { arbStep, finishedRuns } from "./finishedRuns.js";

const SEED = 21;
const STEPS = 40;

describe("the summaries file of the last run", () => {
  // Every run says so again when a program doesn't use one of the packs.
  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["typescript", "python", "ruby"] as const)(
    "is only given back when nothing changed, in %s",
    async (language) => {
      const steps = fc.sample(arbStep, { numRuns: STEPS, seed: SEED });
      const { runs, changed, givenBack, wrong } = await finishedRuns(
        language,
        EDIT_PROGRAMS[language],
        steps,
      );
      expect(wrong).toEqual([]);
      // Steps that change nothing would pass with any file.
      expect(changed).toBeGreaterThan(STEPS / 3);
      // The second run after each step finds nothing changed.
      expect(givenBack).toBeGreaterThanOrEqual(runs / 2);
    },
  );
});
