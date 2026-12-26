/**
 * Reads made-up handlers and compares what suss says each one sends with
 * what running it sends. Each program is worked out for several inputs,
 * for libraries that do and don't touch what they are handed, and for
 * encoders that fail.
 *
 * A certain status has to be the one the handler sends on every run that
 * takes its branch, and every run has to have a branch. A status in doubt
 * or left unread is no mistake, so the other tests keep suss from passing by
 * doubting everything, or by listing responses that contradict themselves.
 * After a change to the response reader, run this with `SUSS_FUZZ_RUNS=200`,
 * which makes that many programs of each kind and takes a minute or two.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  isSettled,
  knowableIn,
  mistakeIn,
  neverTaken,
} from "./__fixtures__/branchJudge.js";
import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import {
  failingOutcomesOf,
  handlerStart,
  lateOutcomesOf,
  outcomesOf,
  ownText,
  randomProgram,
  sourceOf,
  USUAL_RUNS,
} from "./__fixtures__/randomHandlers.js";
import {
  branchesOf,
  MAKES_ERROR,
  NET_HTTP,
  NET_HTTP_TO_THE_END,
  sent,
  WRITER,
} from "./__fixtures__/responseUnits.js";

import type { RawBranch } from "@suss/extractor";
import type { Adds, Outcome, Program } from "./__fixtures__/randomHandlers.js";
import type { GoResponsePatterns } from "./terminals.js";

/** How many programs there are with each addition in a normal run. */
const PROGRAMS: Readonly<Record<Adds, number>> = {
  nothing: 60,
  "contexts left alone": 20,
  "contexts for anything": 20,
  "other fields": 50,
  "wrappers and failures": 25,
  "services in the receiver": 15,
  "any service in the receiver": 15,
  "errors it returns": 25,
  "results of helpers": 60,
};

/** How many programs of each kind a longer run makes, or 0 for a normal run. */
const OF_EACH = Number(process.env.SUSS_FUZZ_RUNS) || 0;

const FIRST_SEED = Number(process.env.SUSS_FUZZ_SEED) || 1;

/** A framework that sends the error a handler returns has no response of its own for a `return`. */
const patternsFor = (kind: Adds): GoResponsePatterns => ({
  ...NET_HTTP,
  terminals: [
    ...(kind === "errors it returns" ? NET_HTTP : NET_HTTP_TO_THE_END)
      .terminals,
    MAKES_ERROR,
  ],
  neverSends: [
    { functionName: "SetCookie", requiresImport: ["net/http"] },
    { functionName: "MaxBytesReader", requiresImport: ["net/http"] },
    {
      functionName: "NewResponseController",
      requiresImport: ["net/http"],
      returnsResponse: true,
    },
  ],
});

interface Made {
  readonly kind: Adds;
  readonly seed: number;
  readonly folder: string;
  readonly program: Program;
}

const KINDS = Object.keys(PROGRAMS) as Adds[];

const programs: readonly Made[] = KINDS.flatMap((kind) =>
  Array.from({ length: OF_EACH || PROGRAMS[kind] }, (_, at) => ({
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
  for (const { kind, folder, program } of programs) {
    branchesByFolder.set(
      folder,
      await branchesOf(
        project,
        `${folder}/${folder}.go`,
        handlerStart(program),
        patternsFor(kind),
        WRITER,
      ),
    );
  }
}, programs.length * 1000);

afterAll(removePackProjects);

const ofKind = (kind: Adds): Made[] =>
  programs.filter((one) => one.kind === kind);

const branchesFor = ({ folder }: Made): RawBranch[] =>
  branchesByFolder.get(folder) ?? [];

const everyOutcomeOf = (program: Program): Outcome[] => [
  ...outcomesOf(program),
  ...lateOutcomesOf(program),
  ...failingOutcomesOf(program),
];

/** What suss got wrong about each program, with the program. */
function mistakesIn(some: readonly Made[]): string[] {
  return some.flatMap((made) => {
    const { kind, seed, folder, program } = made;
    const branches = branchesFor(made);
    const mistake = mistakeIn(branches, everyOutcomeOf(program));
    return mistake === null
      ? []
      : [
          [
            `${mistake.kind}, ${kind}, seed ${seed}: with n=${mistake.outcome.n} it sends ${mistake.outcome.sent}, and suss says`,
            ...sent(branches),
            sourceOf(program, folder),
          ].join("\n"),
        ];
  });
}

/** Each run that no library decides, in the programs with these seeds, and whether it gets one certain status. */
function runsOf(
  kind: Adds,
  seeds: ReadonlySet<number>,
): { seed: number; n: number; settled: boolean }[] {
  return ofKind(kind)
    .filter(({ seed }) => seeds.has(seed))
    .flatMap((made) =>
      knowableIn(outcomesOf(made.program)).map((outcome) => ({
        seed: made.seed,
        n: outcome.n,
        settled: isSettled(branchesFor(made), outcome),
      })),
    );
}

const seedsOf = (some: readonly Made[]): ReadonlySet<number> =>
  new Set(some.map(({ seed }) => seed));

const EXPECTED_TO_FAIL: Adds = "any service in the receiver";

describe("made-up handlers", () => {
  it("never get a certain status they don't send, and have a branch for every run", () => {
    const judged = programs.filter(({ kind }) => kind !== EXPECTED_TO_FAIL);

    expect(mistakesIn(judged)).toEqual([]);
  });

  // Suss doesn't look up which types a field with an interface type can have.
  it.fails(`don't get one with ${EXPECTED_TO_FAIL} either`, () => {
    expect(mistakesIn(ofKind(EXPECTED_TO_FAIL))).toEqual([]);
  });

  it("get one certain status for more than 40% of the runs that no library decides", () => {
    const runs = runsOf("nothing", seedsOf(ofKind("nothing")));

    expect(
      runs.filter(({ settled }) => settled).length / runs.length,
    ).toBeGreaterThan(0.4);
  });

  it.each(["contexts left alone", "other fields"] as const)(
    "get the same ones with what can't change a status added: %s",
    (kind) => {
      // Suss loses track of a builder whose name is given another one, and then its other fields count too.
      const seeds = seedsOf(
        ofKind(kind).filter(
          ({ program }) => kind !== "other fields" || !program.rewritesBuilder,
        ),
      );
      const settledWith = (adds: Adds) =>
        runsOf(adds, seeds).filter(({ settled }) => settled);
      const added = settledWith(kind);

      expect(added).not.toEqual([]);
      expect(added).toEqual(settledWith("nothing"));
    },
  );

  it.each([
    ["nothing", 0.03],
    ["wrappers and failures", 0.1],
  ] as const)(
    "have few responses that contradict themselves, with this added: %s",
    (kind, most) => {
      const whole = ofKind(kind).filter(
        ({ program }) => outcomesOf(program).length === USUAL_RUNS,
      );
      const listed = whole.flatMap(branchesFor);
      const never = whole.flatMap((made) =>
        neverTaken(
          branchesFor(made),
          everyOutcomeOf(made.program),
          ownText(made.program),
        ),
      );

      expect(never.length / listed.length).toBeLessThan(most);
    },
  );
});
