/** Reads every program of a seed and compares it with the direct one. */

import { FORMS } from "./forms.js";
import { notesIn } from "./notes.js";
import { neededFor, programFor, SECOND } from "./program.js";
import { EVERYTHING } from "./seed.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Language } from "./language.js";
import type { Change } from "./program.js";
import type { ProgramSeed } from "./seed.js";

/**
 * What the run on a rewrite does, from bad to good.
 *
 * - wrong: it states something that isn't so.
 * - missing: it leaves something out, and nothing in it says so.
 * - noted: it leaves something out, and says there is something it
 *   couldn't read.
 * - same: it says the same as the run on the direct program.
 *
 * When the direct program doesn't show the object either, a rewrite of it
 * can't be judged.
 */
export type Outcome =
  | "wrong"
  | "missing"
  | "noted"
  | "same"
  | "not read directly";

export interface Verdict {
  readonly outcome: Outcome;
  /** What differs, in a few words. Empty when nothing does. */
  readonly what: string;
}

const LANGUAGE_WORDS: Record<Language["name"], string> = {
  typescript: "",
  commonjs: ", require",
  python: "",
  ruby: "",
};

export function seedName({ pack, parts }: ProgramSeed): string {
  return `${pack}${LANGUAGE_WORDS[parts.language.name]}`;
}

/** Every change that can be written for the seed. */
export function changesOf({ parts }: ProgramSeed): Change[] {
  return Object.keys(parts.objects)
    .flatMap((object) => FORMS.map((form) => ({ object, form })))
    .filter((change) => programFor(parts, change) !== null);
}

/** The runs a seed's rewrites are compared with. An object the program usually leaves out has one of its own. */
export class DirectRuns {
  private readonly byObject = new Map<
    string | undefined,
    Promise<BehavioralSummary[]>
  >();

  constructor(private readonly seed: ProgramSeed) {}

  /** The run on the direct program, with an object in it that `neededFor` gave. */
  having(object?: string): Promise<BehavioralSummary[]> {
    const run =
      this.byObject.get(object) ??
      this.seed.read(written(this.seed, null, object));
    this.byObject.set(object, run);
    return run;
  }
}

function written(seed: ProgramSeed, change: Change | null, having?: string) {
  const program = programFor(seed.parts, change, having);
  if (program === null) {
    throw new Error(`${seedName(seed)} has no program for this.`);
  }

  return program;
}

/** What the run on the direct program leaves out that this change would show up in. */
function unreadPart(
  { missingDirectly, shownBy }: ProgramSeed,
  { object }: Change,
  direct: readonly BehavioralSummary[],
): string | undefined {
  return missingDirectly(direct).find(
    (one) => one === EVERYTHING || one === shownBy?.[object],
  );
}

async function verdictOn(
  seed: ProgramSeed,
  change: Change,
  runs: DirectRuns,
): Promise<Verdict> {
  const needed = neededFor(seed.parts, change);
  const direct = await runs.having(needed);
  const unread =
    needed === SECOND && seed.compare(await runs.having(), direct) === null
      ? "the second caller"
      : unreadPart(seed, change, direct);
  if (unread !== undefined) {
    return { outcome: "not read directly", what: unread };
  }

  const rewritten = await seed.read(written(seed, change));
  const difference = seed.compare(direct, rewritten);
  if (difference === null) {
    return { outcome: "same", what: "" };
  }

  const { what, isWrong } = difference;
  if (isWrong) {
    return { outcome: "wrong", what };
  }

  const isNoted = notesIn(rewritten) > notesIn(direct);
  return { outcome: isNoted ? "noted" : "missing", what };
}

/** Reads a seed's direct programs and the given rewrites of them, or every rewrite. */
export async function verdictsOn(
  seed: ProgramSeed,
  changes: readonly Change[] = changesOf(seed),
): Promise<{
  readonly missingDirectly: readonly string[];
  readonly verdicts: ReadonlyArray<{ change: Change; verdict: Verdict }>;
}> {
  const runs = new DirectRuns(seed);
  const verdicts: Array<{ change: Change; verdict: Verdict }> = [];
  for (const change of changes) {
    verdicts.push({ change, verdict: await verdictOn(seed, change, runs) });
  }
  return { missingDirectly: await missingFromDirect(seed, runs), verdicts };
}

/** What the direct program lacks, and what it lacks only once it has an object it usually leaves out. */
async function missingFromDirect(
  seed: ProgramSeed,
  runs: DirectRuns,
): Promise<string[]> {
  const missing = [...seed.missingDirectly(await runs.having())];
  for (const object of Object.keys(seed.parts.usesWith ?? {})) {
    const also = seed.missingDirectly(await runs.having(object));
    missing.push(
      ...also
        .filter((one) => !missing.includes(one))
        .map((one) => `${one}, with a ${object}`),
    );
  }
  return missing;
}
