/**
 * Made-up handlers that test what a helper gave back, where the helper
 * responds on some of its paths. Every run of each one is worked out, so
 * these find a response that no run sends as well as one suss missed.
 * `SUSS_FUZZ_RUNS` makes ten times that many of each kind.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  mistakeIn,
  neverListed,
  neverTaken,
} from "./__fixtures__/branchJudge.js";
import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import {
  handlerStart,
  outcomesOf,
  ownText,
  sourceOf,
} from "./__fixtures__/randomHandlers.js";
import { FROM_NEXT, resultsProgram } from "./__fixtures__/randomResults.js";
import {
  branchesOf,
  middlewareBranchesOf,
  NET_HTTP_TO_THE_END,
  sent,
  WRITER,
} from "./__fixtures__/responseUnits.js";

import type { RawBranch } from "@suss/extractor";
import type { Program } from "./__fixtures__/randomHandlers.js";

const SEEDS = (Number(process.env.SUSS_FUZZ_RUNS) || 20) * 10;

const FIRST_SEED = Number(process.env.SUSS_FUZZ_SEED) || 1;

interface Made {
  readonly seed: number;
  readonly folder: string;
  readonly program: Program;
  readonly branches: readonly RawBranch[];
}

/** A path that hands the request on, as a response with the status the next handler sends in these programs. */
function sentByNext(branch: RawBranch): RawBranch {
  const { terminal } = branch;
  return terminal.kind === "delegate"
    ? {
        ...branch,
        terminal: {
          ...terminal,
          kind: "response",
          statusCode: { type: "literal", value: FROM_NEXT },
        },
      }
    : branch;
}

async function madeWith(
  kind: Parameters<typeof resultsProgram>[1],
): Promise<Made[]> {
  const drawn = Array.from({ length: SEEDS }, (_, at) => FIRST_SEED + at)
    .map((seed) => ({
      seed,
      folder: `p${seed}`,
      program: resultsProgram(seed, kind),
    }))
    .flatMap(({ program, ...one }) =>
      program === null ? [] : [{ ...one, program }],
    );
  const project = await packProject(
    Object.fromEntries(
      drawn.map(({ folder, program }) => [
        `${folder}/${folder}.go`,
        sourceOf(program, folder),
      ]),
    ),
  );
  const made: Made[] = [];
  for (const one of drawn) {
    const file = `${one.folder}/${one.folder}.go`;
    const start = handlerStart(one.program);
    const branches = kind.isMiddleware
      ? await middlewareBranchesOf(project, file, start, NET_HTTP_TO_THE_END)
      : await branchesOf(project, file, start, NET_HTTP_TO_THE_END, WRITER);
    made.push({ ...one, branches: branches.map(sentByNext) });
  }
  return made;
}

const shown = ({ seed, folder, program, branches }: Made): string =>
  [`seed ${seed}`, ...sent(branches), sourceOf(program, folder)].join("\n");

const isWrong = ({ program, branches }: Made): boolean =>
  mistakeIn(branches, outcomesOf(program)) !== null ||
  neverListed(branches, outcomesOf(program)).length > 0;

const listsTooMuch = ({ program, branches }: Made): boolean =>
  neverTaken(branches, outcomesOf(program), ownText(program)).length > 0;

afterAll(removePackProjects);

describe.each([
  ["handlers", false],
  ["middleware", true],
])("made-up %s that test what a helper gave back", (_, isMiddleware) => {
  let plain: Made[] = [];
  let uncertain: Made[] = [];

  beforeAll(async () => {
    plain = await madeWith({ isPlain: true, isMiddleware });
    uncertain = await madeWith({ isPlain: false, isMiddleware });
  }, SEEDS * 1000);

  it("get the status of every run, whether or not the result is certain", () => {
    expect(plain.length).toBeGreaterThan(SEEDS / 4);
    expect([...plain, ...uncertain].filter(isWrong).map(shown)).toEqual([]);
  });

  it("list no response that never happens, where every result is certain", () => {
    expect(plain.filter(listsTooMuch).map(shown)).toEqual([]);
  });
});
