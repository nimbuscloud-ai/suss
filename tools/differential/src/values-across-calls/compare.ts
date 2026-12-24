/**
 * Compares what suss says about each request with what the runs sent.
 *
 * suss may be in doubt, and it may list a path that no run sent, because
 * the runs don't try everything. It's a failure when suss is sure and a
 * run sent something else.
 */

import { run, saidAt } from "./languages.js";

import type { Language, Said } from "./languages.js";
import type { Files } from "./writer.js";

/**
 * `wrong` is a list without a single path that a run sent, and `misses`
 * one with some of them. For `silent` suss doesn't list the request at all.
 */
export type Verdict = "right" | "in doubt" | "silent" | "misses" | "wrong";

export interface Compared {
  /** The file and the line of the request, `main:12`. */
  readonly at: string;
  readonly verdict: Verdict;
  readonly sent: readonly string[];
  readonly said: readonly string[];
}

/** How often each program runs, every time with other random choices. */
export const RUNS = 60;

export const isFailure = ({ verdict }: Compared): boolean =>
  verdict === "silent" || verdict === "misses" || verdict === "wrong";

/**
 * suss writes a path with several possible pieces as `(/a|/b)/x`, and one
 * that it knows in part as `/{id}/x`, which fits whatever is in the gap.
 */
const fits = (path: string, listed: ReadonlySet<string>): boolean =>
  [...listed].some((one) =>
    new RegExp(`^${one.replace(/\{[^}]*\}/g, ".*")}$`).test(path),
  );

function verdictOn(sent: ReadonlySet<string>, said: Said | undefined): Verdict {
  if (said === undefined) {
    return "silent";
  }

  if (said.isInDoubt) {
    return "in doubt";
  }

  const known = [...sent].filter((path) => fits(path, said.paths));
  if (known.length === sent.size) {
    return "right";
  }

  return known.length === 0 ? "wrong" : "misses";
}

/** What came of each program, or null for one that isn't valid. */
export async function compare(
  programs: readonly Files[],
  runs: number,
  language: Language,
): Promise<{
  results: (readonly Compared[] | null)[];
  strange: ReadonlyMap<number, string>;
}> {
  const { seen, strange } = run(programs, runs, language);
  const results: (readonly Compared[] | null)[] = [];
  for (const [i, files] of programs.entries()) {
    if (strange.has(i)) {
      results.push(null);
      continue;
    }

    const summaries = await language.summaries(files);
    results.push(
      [...(seen[i] ?? [])].map(([at, sent]) => {
        const said = saidAt(at, files, summaries);
        return {
          at,
          verdict: verdictOn(sent, said),
          sent: [...sent],
          said: [...(said?.paths ?? [])],
        };
      }),
    );
  }
  return { results, strange };
}
