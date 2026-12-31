/**
 * What suss says a rewritten name can have at each read, against what the
 * language gives it when the program runs.
 *
 * SUSS_FUZZ_SEED sets the first program and SUSS_FUZZ_NAME_PROGRAMS how
 * many there are.
 */

import { describe, expect, it } from "vitest";

import { pythonLinesListed, rubyLinesListed } from "./listedLines.js";
import {
  canRun,
  type LinesSeen,
  linesSeenIn,
  MAX_INTERPRETER_CRASHES,
  type NameLanguage,
  randomNameProgram,
} from "./nameProgram.js";
import { pythonNames } from "./pythonNames.js";
import { rubyNames } from "./rubyNames.js";

const SEED = (Number(process.env.SUSS_FUZZ_SEED) || 20261224) % 1_000_000;
const PROGRAMS = Number(process.env.SUSS_FUZZ_NAME_PROGRAMS) || 300;

interface Subject {
  readonly language: NameLanguage;
  /** Arguments that make the interpreter fail when it's too old for the programs. */
  readonly probe: readonly string[];
  readonly listed: (source: string) => Promise<LinesSeen>;
}

const SUBJECTS: Record<string, Subject> = {
  python: {
    language: pythonNames,
    probe: ["-c", "import sys; sys.exit(sys.version_info < (3, 11))"],
    listed: pythonLinesListed,
  },
  ruby: {
    language: rubyNames,
    probe: [
      "-e",
      'exit(Gem::Version.new(RUBY_VERSION) >= Gem::Version.new("3.1"))',
    ],
    listed: rubyLinesListed,
  },
};

const numbered = (source: string): string =>
  source
    .split("\n")
    .map((line, i) => `${String(i + 1).padStart(3)} ${line}`)
    .join("\n");

describe.each(Object.entries(SUBJECTS))("names in %s", (_, subject) => {
  const { language, probe, listed } = subject;
  // CI has every interpreter, so there a missing one fails the run.
  const isInstalled =
    process.env.CI !== undefined || canRun(language.command, probe);

  it.skipIf(!isInstalled)("lists every line a run gave a read", async () => {
    const random = Array.from({ length: PROGRAMS }, (_unused, i) =>
      randomNameProgram(SEED + i, language),
    );
    const sources = [...random, ...language.fixed];
    const titleOf = (i: number): string =>
      i < PROGRAMS ? `program ${SEED + i}` : `fixed program ${i - PROGRAMS}`;
    const { seen, strange, crashed } = linesSeenIn(sources, 60, language, {
      maxCrashes: MAX_INTERPRETER_CRASHES,
      titleOf,
    });
    for (const { index, detail } of crashed) {
      process.stderr.write(
        `${language.command} crashed on ${titleOf(index)} (${detail}):\n${numbered(sources[index] ?? "")}\n`,
      );
    }
    expect(
      crashed.length,
      `${language.command} crashed on more than ${MAX_INTERPRETER_CRASHES} programs: ${crashed.map(({ index, detail }) => `${titleOf(index)} (${detail})`).join("; ")}`,
    ).toBeLessThanOrEqual(MAX_INTERPRETER_CRASHES);
    expect(strange).toEqual({});

    const crashedIndices = new Set(crashed.map(({ index }) => index));
    let compared = 0;
    for (const [i, source] of sources.entries()) {
      if (crashedIndices.has(i)) {
        continue;
      }
      const lines = await listed(source);
      const title = titleOf(i);
      for (const [read, got] of seen[i] ?? []) {
        const known = lines.get(read);
        if (known === undefined) {
          continue;
        }
        compared++;
        const missed = [...got].filter((line) => !known.has(line));
        expect(missed, `${read} in ${title}\n${numbered(source)}`).toEqual([]);
      }
    }
    expect(compared).toBeGreaterThan(PROGRAMS);
  });
});
