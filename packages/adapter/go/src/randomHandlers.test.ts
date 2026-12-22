/**
 * Reads made-up handlers and compares what suss says each one sends with
 * what running it sends. Each program is worked out for several inputs,
 * and for libraries that do and don't touch what they are handed.
 *
 * A certain status has to be the one the handler sends on every run that
 * takes its branch, and every run has to have a branch. A status in doubt
 * or left unread is no mistake, so the last test keeps suss from passing by
 * doubting everything.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import {
  isSettled,
  knowableIn,
  mistakeIn,
  outcomesOf,
  randomProgram,
  sourceOf,
} from "./__fixtures__/randomHandlers.js";
import {
  branchesOf,
  NET_HTTP,
  sent,
  WRITER,
} from "./__fixtures__/responseUnits.js";

import type { RawBranch } from "@suss/extractor";
import type { GoResponsePatterns } from "./terminals.js";

const PROGRAMS = 400;

const FIRST_SEED = 1;

const PATTERNS: GoResponsePatterns = {
  ...NET_HTTP,
  neverSends: [
    { functionName: "SetCookie", requiresImport: ["net/http"] },
    { functionName: "MaxBytesReader", requiresImport: ["net/http"] },
    {
      functionName: "NewResponseController",
      requiresImport: ["net/http"],
      returnsResponse: true,
    },
  ],
};

const programs = Array.from({ length: PROGRAMS }, (_, at) => ({
  seed: FIRST_SEED + at,
  folder: `p${at}`,
  program: randomProgram(FIRST_SEED + at),
}));

const branchesBySeed = new Map<number, RawBranch[]>();

beforeAll(async () => {
  const project = await packProject(
    Object.fromEntries(
      programs.map(({ folder, program }) => [
        `${folder}/${folder}.go`,
        sourceOf(program, folder),
      ]),
    ),
  );
  for (const { seed, folder } of programs) {
    branchesBySeed.set(
      seed,
      await branchesOf(
        project,
        `${folder}/${folder}.go`,
        "func handle(",
        PATTERNS,
        WRITER,
      ),
    );
  }
}, 60_000);

afterAll(removePackProjects);

describe("made-up handlers", () => {
  it("never get a certain status they don't send, and have a branch for every run", () => {
    const mistakes = programs.flatMap(({ seed, folder, program }) => {
      const branches = branchesBySeed.get(seed) ?? [];
      const mistake = mistakeIn(branches, outcomesOf(program));
      return mistake === null
        ? []
        : [
            [
              `${mistake.kind}, seed ${seed}: with n=${mistake.outcome.n} it sends ${mistake.outcome.sent}, and suss says`,
              ...sent(branches),
              sourceOf(program, folder),
            ].join("\n"),
          ];
    });

    expect(mistakes).toEqual([]);
  });

  it("get one certain status for more than 40% of the runs that no library decides", () => {
    const runs = programs.flatMap(({ seed, program }) =>
      knowableIn(outcomesOf(program)).map((outcome) =>
        isSettled(branchesBySeed.get(seed) ?? [], outcome),
      ),
    );

    expect(runs.filter((isOne) => isOne).length / runs.length).toBeGreaterThan(
      0.4,
    );
  });
});
