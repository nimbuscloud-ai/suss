/**
 * Compares what suss says about each request with what the runs sent.
 *
 * suss may be in doubt, and it may list a path that no run sent, because
 * the runs don't try everything. It's a failure when suss is sure and a
 * run sent something else.
 */

import { callerClaimsOf, run, saidAt } from "./languages.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  CallerClaimGroup,
  CallerSeen,
  Language,
  Said,
} from "./languages.js";
import type { Files } from "./writer.js";

/**
 * `wrong` is a list without a single path that a run sent, `misses` one with
 * some of them, `silent` leaves the request out, and `another caller's` gives
 * a caller a request that only another caller of the same program sent.
 */
export type Verdict =
  | "right"
  | "in doubt"
  | "silent"
  | "misses"
  | "wrong"
  | "another caller's";

export interface CallerCoverage {
  /** Caller call sites that sent at least one request through a helper. */
  readonly sentThroughHelper: number;
  /** Those call sites enclosed by at least one `derivedFromWrapper` claim. */
  readonly claimedBySuss: number;
}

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
  verdict === "silent" ||
  verdict === "misses" ||
  verdict === "wrong" ||
  verdict === "another caller's";

const fitsPattern = (path: string, pattern: string): boolean =>
  new RegExp(`^${pattern.replace(/\{[^}]*\}/g, ".*")}$`).test(path);

/**
 * suss writes a path with several possible pieces as `(/a|/b)/x`, and one
 * that it knows in part as `/{id}/x`, which fits whatever is in the gap.
 */
const fits = (path: string, listed: ReadonlySet<string>): boolean =>
  [...listed].some((one) => fitsPattern(path, one));

const fitsSingleRequest = (request: string, claimed: string): boolean => {
  const space = request.indexOf(" ");
  if (space === -1) {
    return fitsPattern(request, claimed);
  }
  const method = request.slice(0, space);
  const reqPath = request.slice(space + 1);
  const claimedSpace = claimed.indexOf(" ");
  if (claimedSpace === -1) {
    return fitsPattern(reqPath, claimed);
  }
  const claimedMethod = claimed.slice(0, claimedSpace);
  const claimedPath = claimed.slice(claimedSpace + 1);
  return (
    (claimedMethod === "*" || claimedMethod === method) &&
    fitsPattern(reqPath, claimedPath)
  );
};

const fitsRequest = (request: string, listed: ReadonlySet<string>): boolean =>
  [...listed].some((one) => fitsSingleRequest(request, one));

function verdictOn(
  sent: ReadonlySet<string>,
  said: Said | undefined,
  matcher: (value: string, listed: ReadonlySet<string>) => boolean = fits,
): Verdict {
  if (said === undefined) {
    return "silent";
  }

  if (said.isInDoubt) {
    return "in doubt";
  }

  const known = [...sent].filter((item) => matcher(item, said.paths));
  if (known.length === sent.size) {
    return "right";
  }

  return known.length === 0 ? "wrong" : "misses";
}

/**
 * Counts how many runtime caller call sites sent a request through a helper,
 * and how many of those sites suss listed with a `derivedFromWrapper` claim.
 */
export function callerCoverageOf(
  callerSeen: CallerSeen,
  summaries: readonly BehavioralSummary[],
): CallerCoverage {
  const groups = callerClaimsOf(summaries);
  let sentThroughHelper = 0;
  let claimedBySuss = 0;
  for (const [callerAt, reqs] of callerSeen) {
    if (reqs.size === 0) {
      continue;
    }
    sentThroughHelper += 1;
    const [file = "", number = "0"] = callerAt.split(":");
    const line = Number(number);
    if (
      groups.some(
        (group) =>
          group.file === file && group.start <= line && group.end >= line,
      )
    ) {
      claimedBySuss += 1;
    }
  }
  return { sentThroughHelper, claimedBySuss };
}

/**
 * Compares caller-side (`derivedFromWrapper`) client claims against what each
 * caller actually sent through helper calls at runtime.
 */
export function compareCallerClaims(
  callerSeen: CallerSeen,
  summaries: readonly BehavioralSummary[],
): Compared[] {
  const groups = callerClaimsOf(summaries);
  if (groups.length === 0) {
    return [];
  }

  const allCallerRequests = new Set<string>();
  for (const reqs of callerSeen.values()) {
    for (const req of reqs) {
      allCallerRequests.add(req);
    }
  }

  // Assign each runtime caller frame to the tightest enclosing claim span for
  // that file, so an outer function does not absorb an inner one's helper calls.
  const sentByGroup = new Map<CallerClaimGroup, Set<string>>();
  for (const [callerAt, reqs] of callerSeen) {
    const [file = "", number = "0"] = callerAt.split(":");
    const line = Number(number);
    const enclosing = groups.filter(
      (group) =>
        group.file === file && group.start <= line && group.end >= line,
    );
    if (enclosing.length === 0) {
      continue;
    }
    const smallest = Math.min(
      ...enclosing.map(({ start, end }) => end - start),
    );
    for (const group of enclosing) {
      if (group.end - group.start !== smallest) {
        continue;
      }
      const observed = sentByGroup.get(group) ?? new Set<string>();
      for (const req of reqs) {
        observed.add(req);
      }
      sentByGroup.set(group, observed);
    }
  }

  const compared: Compared[] = [];
  for (const group of groups) {
    const sent = sentByGroup.get(group);
    if (sent === undefined || sent.size === 0) {
      continue;
    }
    let verdict = verdictOn(sent, group.said, fitsRequest);
    if (verdict === "right" && !group.said.isInDoubt) {
      const otherSent = [...allCallerRequests].filter((req) => !sent.has(req));
      const takesAnotherCallers = [...group.said.paths].some(
        (claimed) =>
          ![...sent].some((req) => fitsSingleRequest(req, claimed)) &&
          otherSent.some((req) => fitsSingleRequest(req, claimed)),
      );
      if (takesAnotherCallers) {
        verdict = "another caller's";
      }
    }
    compared.push({
      at: group.at,
      verdict,
      sent: [...sent].sort(),
      said: [...group.said.paths].sort(),
    });
  }
  return compared;
}

/** What came of each program, or null for one that isn't valid. */
export async function compare(
  programs: readonly Files[],
  runs: number,
  language: Language,
): Promise<{
  results: (readonly Compared[] | null)[];
  callerCoverage: CallerCoverage;
  strange: ReadonlyMap<number, string>;
}> {
  const { seen, callers, strange } = run(programs, runs, language);
  const results: (readonly Compared[] | null)[] = [];
  let sentThroughHelper = 0;
  let claimedBySuss = 0;
  for (const [i, files] of programs.entries()) {
    if (strange.has(i)) {
      results.push(null);
      continue;
    }

    const summaries = await language.summaries(files);
    const direct = [...(seen[i] ?? [])].map(([at, sent]) => {
      const said = saidAt(at, files, summaries);
      return {
        at,
        verdict: verdictOn(sent, said),
        sent: [...sent],
        said: [...(said?.paths ?? [])],
      };
    });
    const callerSeen = callers[i] ?? new Map<string, ReadonlySet<string>>();
    const viaCallers = compareCallerClaims(callerSeen, summaries);
    const coverage = callerCoverageOf(callerSeen, summaries);
    sentThroughHelper += coverage.sentThroughHelper;
    claimedBySuss += coverage.claimedBySuss;
    results.push([...direct, ...viaCallers]);
  }
  return {
    results,
    callerCoverage: { sentThroughHelper, claimedBySuss },
    strange,
  };
}
