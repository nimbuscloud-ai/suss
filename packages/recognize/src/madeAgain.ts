/**
 * Whether one call builds several routers, as `chi.NewRouter()` does in
 *
 *     func build() chi.Router { return chi.NewRouter() }
 *     a, b := build(), build()
 *     a.Get("/items", list)
 *
 * The facts say `a` and `b` are both what that call built, so the route
 * would be listed on both. What `build` registers itself is on every
 * router it makes, and only what is written outside it is in doubt. A
 * function that two separate programs call makes one router in each.
 */

import { spanOfKey } from "@suss/resolution";

import { bodyRunIn, encloses } from "./runOrder.js";

import type { CallOps, ProgramStarts, ValueOps } from "@suss/extractor";

export interface MadeAgainSources {
  /** The calls that reach a function, by its site. */
  readonly callersOf: (fn: string) => readonly CallOps[];
  readonly starts: ProgramStarts;
  /** The site of the loop a call is written in, inside its own function. */
  readonly loopAround: (site: string) => string | null;
}

/** Whether what `built` makes may be another router than the one `used` is written on. */
export type MadeAgain = (built: CallOps, used: CallOps) => boolean;

export function madeAgain(sources: MadeAgainSources): MadeAgain {
  const { starts, loopAround } = sources;
  return (built, used) => {
    const passed = new Set<string>();
    const pending = [built];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      const loop = loopAround(at.site?.() ?? "");
      if (loop !== null && !contains(loop, used.site?.() ?? "")) {
        return true;
      }

      const body = bodyRunIn(at);
      const site = body?.site?.() ?? "";
      if (body === null || passed.has(site) || isWrittenIn(used, body)) {
        continue;
      }

      passed.add(site);
      const callers = sources
        .callersOf(site)
        .filter((call) => !starts.isTest(call.file?.() ?? ""));
      if (anyInOneProgram(callers, sources)) {
        return true;
      }

      pending.push(...callers);
    }
    return false;
  };
}

function isWrittenIn(call: CallOps, fn: ValueOps): boolean {
  const body = call.enclosingBody?.() ?? null;
  return body !== null && encloses(fn, body);
}

function contains(outer: string, inner: string): boolean {
  const around = spanOfKey(outer);
  const within = spanOfKey(inner);
  return (
    around !== null &&
    within !== null &&
    around.file === within.file &&
    around.start <= within.start &&
    within.end <= around.end
  );
}

/** Whether one program runs two of the calls. */
function anyInOneProgram(
  calls: readonly CallOps[],
  sources: MadeAgainSources,
): boolean {
  if (calls.length < 2) {
    return false;
  }

  const seen = new Set<string>();
  for (const call of calls) {
    const programs = programsRunning(call, sources);
    // Code that no `main` is seen to run may be part of any program.
    if (programs === null || [...programs].some((one) => seen.has(one))) {
      return true;
    }

    for (const program of programs) {
      seen.add(program);
    }
  }
  return false;
}

/** The sites of the functions that start a program and run a call, or null when something else runs it too. */
function programsRunning(
  call: CallOps,
  { callersOf, starts }: MadeAgainSources,
): ReadonlySet<string> | null {
  const programs = new Set<string>();
  const bodies = new Set<string | null>([siteRunIn(call)]);
  for (const body of bodies) {
    if (body === null) {
      return null;
    }

    if (starts.startOf(body) === "program") {
      programs.add(body);
      continue;
    }

    const callers = callersOf(body);
    if (callers.length === 0) {
      return null;
    }

    for (const caller of callers) {
      bodies.add(siteRunIn(caller));
    }
  }
  return programs;
}

function siteRunIn(call: CallOps): string | null {
  return bodyRunIn(call)?.site?.() ?? null;
}
