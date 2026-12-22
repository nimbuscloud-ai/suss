/**
 * Reads made-up handlers and compares what suss says each one sends with
 * what running it sends. Each program is worked out for several inputs,
 * and for libraries that do and don't touch what they are handed.
 *
 * A certain status has to be the one the handler sends on every run that
 * takes its branch, and every run has to have a branch. A status in doubt
 * or left unread is no mistake, so the other tests keep suss from passing by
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
import type { HandsOn } from "./__fixtures__/randomHandlers.js";
import type { GoResponsePatterns } from "./terminals.js";

/** How many programs there are of each kind. Many calls in the last kind have to leave a status in doubt, so the settled share leaves it out. */
const PROGRAMS: Readonly<Record<HandsOn, number>> = {
  nothing: 400,
  "to be left alone": 200,
  "to anything": 200,
};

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

const KINDS = Object.keys(PROGRAMS) as HandsOn[];

const programs = KINDS.flatMap((kind) =>
  Array.from({ length: PROGRAMS[kind] }, (_, at) => ({
    kind,
    seed: FIRST_SEED + at,
    folder: `p${KINDS.indexOf(kind)}x${at}`,
    program: randomProgram(FIRST_SEED + at, kind),
  })),
);

const branchesByFolder = new Map<string, RawBranch[]>();

beforeAll(async () => {
  const project = await packProject(
    Object.fromEntries(
      programs.map(({ folder, program }) => [
        `${folder}/${folder}.go`,
        sourceOf(program, folder),
      ]),
    ),
  );
  for (const { folder } of programs) {
    branchesByFolder.set(
      folder,
      await branchesOf(
        project,
        `${folder}/${folder}.go`,
        "func handle(",
        PATTERNS,
        WRITER,
      ),
    );
  }
}, 120_000);

afterAll(removePackProjects);

/** Each run that no library decides, in the first programs of a kind, and whether it gets one certain status. */
function runsOf(
  kind: HandsOn,
  count: number,
): { seed: number; n: number; settled: boolean }[] {
  return programs
    .filter((one) => one.kind === kind)
    .slice(0, count)
    .flatMap(({ seed, folder, program }) =>
      knowableIn(outcomesOf(program)).map((outcome) => ({
        seed,
        n: outcome.n,
        settled: isSettled(branchesByFolder.get(folder) ?? [], outcome),
      })),
    );
}

describe("made-up handlers", () => {
  it("never get a certain status they don't send, and have a branch for every run", () => {
    const mistakes = programs.flatMap(({ seed, folder, program }) => {
      const branches = branchesByFolder.get(folder) ?? [];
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
    const runs = runsOf("nothing", PROGRAMS.nothing);

    expect(
      runs.filter(({ settled }) => settled).length / runs.length,
    ).toBeGreaterThan(0.4);
  });

  it("get the same ones after they hand their context to functions that can't respond", () => {
    const count = PROGRAMS["to be left alone"];
    const handed = runsOf("to be left alone", count);

    expect(handed.some(({ settled }) => settled)).toBe(true);
    expect(handed).toEqual(runsOf("nothing", count));
  });
});
