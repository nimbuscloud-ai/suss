/**
 * Whether suss is ever sure of a value that a run of the program
 * contradicts, when several functions share names and objects.
 *
 * What is still wrong has a list. A failure that isn't on it fails the
 * test, and so does an entry that no longer fails.
 */

import { describe, expect, it } from "vitest";

import { CASES } from "./cases.js";
import { compare, compareCallerClaims, isFailure, RUNS } from "./compare.js";
import { fixedPrograms } from "./fixed.js";
import { randomProgram } from "./generate.js";
import {
  FAILURE_CAUSES,
  KNOWN_FAILURES,
  RANDOM_PROGRAMS,
} from "./knownFailures.js";
import { isInstalled, LANGUAGES, type LanguageName, run } from "./languages.js";
import { failureReport } from "./report.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** Below this, a comparison that finds nothing wrong hasn't compared much. */
const SMALLEST_RIGHT_SHARE = 0.3;

describe("known failure causes", () => {
  it("gives each cause one valid small program and lists no duplicates", () => {
    const validTitles = new Set(
      fixedPrograms("javascript").map(({ title }) => title),
    );
    const ids = new Set<string>();
    const seenCases = new Map<LanguageName, Set<string>>();
    const seenSeeds = new Map<LanguageName, Set<number>>();

    for (const cause of FAILURE_CAUSES) {
      expect(ids.has(cause.id), `duplicate cause id: ${cause.id}`).toBe(false);
      ids.add(cause.id);
      expect(
        validTitles.has(cause.example),
        `unknown example program for ${cause.id}: ${cause.example}`,
      ).toBe(true);

      let exampleListed = false;
      for (const [lang, entry] of Object.entries(cause.byLanguage)) {
        const language = lang as LanguageName;
        const cases = seenCases.get(language) ?? new Set<string>();
        seenCases.set(language, cases);
        const seeds = seenSeeds.get(language) ?? new Set<number>();
        seenSeeds.set(language, seeds);

        for (const title of entry?.cases ?? []) {
          expect(
            validTitles.has(title),
            `unknown case in ${cause.id}/${language}: ${title}`,
          ).toBe(true);
          expect(
            cases.has(title),
            `duplicate case for ${language}: ${title}`,
          ).toBe(false);
          cases.add(title);
          if (title === cause.example) {
            exampleListed = true;
          }
        }

        for (const seed of entry?.seeds ?? []) {
          expect(seed).toBeGreaterThanOrEqual(1);
          expect(seed).toBeLessThanOrEqual(RANDOM_PROGRAMS);
          expect(
            seeds.has(seed),
            `duplicate seed for ${language}: ${seed}`,
          ).toBe(false);
          seeds.add(seed);
        }
      }

      expect(
        exampleListed,
        `example for ${cause.id} is not listed in its failing cases: ${cause.example}`,
      ).toBe(true);
    }
  });
});

describe("caller claims (derivedFromWrapper)", () => {
  function wrapperSummary(opts: {
    name: string;
    start: number;
    end: number;
    method: string;
    path: string | null;
    confidence: "high" | "low";
  }): BehavioralSummary {
    return {
      kind: "client",
      location: {
        file: "/src/main.ts",
        range: { start: opts.start, end: opts.end },
      },
      identity: {
        id: `test::/src/main.ts::${opts.name}`,
        name: opts.name,
        exportPath: [opts.name],
        boundaryBinding: {
          protocol: "http",
          role: "consumer",
          semantics: {
            name: "rest",
            transport: "http",
            method: opts.method,
            path: opts.path,
            recognition: "@suss/client-web",
          },
        },
      },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "inferred_static", level: opts.confidence },
      metadata: {
        derivedFromWrapper: { file: "/src/main.ts", name: "load" },
      },
    } as unknown as BehavioralSummary;
  }

  it("grades high-confidence caller claims as right, misses, or wrong against what that caller sent", () => {
    const callerSeen = new Map<string, ReadonlySet<string>>([
      ["main:10", new Set(["GET /orders"])],
      ["main:15", new Set(["GET /users", "GET /admin"])],
    ]);

    const ok = compareCallerClaims(callerSeen, [
      wrapperSummary({
        name: "orders",
        start: 8,
        end: 12,
        method: "GET",
        path: "/orders",
        confidence: "high",
      }),
    ]);
    expect(ok).toHaveLength(1);
    expect(ok[0]?.verdict).toBe("right");

    const wrong = compareCallerClaims(callerSeen, [
      wrapperSummary({
        name: "orders",
        start: 8,
        end: 12,
        method: "GET",
        path: "/users",
        confidence: "high",
      }),
    ]);
    expect(wrong[0]?.verdict).toBe("wrong");

    const misses = compareCallerClaims(callerSeen, [
      wrapperSummary({
        name: "users",
        start: 13,
        end: 18,
        method: "GET",
        path: "/users",
        confidence: "high",
      }),
    ]);
    expect(misses[0]?.verdict).toBe("misses");

    const wrongMethod = compareCallerClaims(callerSeen, [
      wrapperSummary({
        name: "orders",
        start: 8,
        end: 12,
        method: "POST",
        path: "/orders",
        confidence: "high",
      }),
    ]);
    expect(wrongMethod[0]?.verdict).toBe("wrong");

    const low = compareCallerClaims(callerSeen, [
      wrapperSummary({
        name: "orders",
        start: 8,
        end: 12,
        method: "GET",
        path: "/users",
        confidence: "low",
      }),
    ]);
    expect(low[0]?.verdict).toBe("in doubt");

    const anotherCallers = compareCallerClaims(callerSeen, [
      wrapperSummary({
        name: "orders",
        start: 8,
        end: 12,
        method: "GET",
        path: "/orders",
        confidence: "high",
      }),
      wrapperSummary({
        name: "orders",
        start: 8,
        end: 12,
        method: "GET",
        path: "/users",
        confidence: "high",
      }),
    ]);
    const firstAnother = anotherCallers[0];
    expect(firstAnother?.verdict).toBe("another caller's");
    expect(firstAnother !== undefined && isFailure(firstAnother)).toBe(true);

    const unsentBranch = compareCallerClaims(callerSeen, [
      wrapperSummary({
        name: "orders",
        start: 8,
        end: 12,
        method: "GET",
        path: "/orders",
        confidence: "high",
      }),
      wrapperSummary({
        name: "orders",
        start: 8,
        end: 12,
        method: "GET",
        path: "/never-sent",
        confidence: "high",
      }),
    ]);
    expect(unsentBranch[0]?.verdict).toBe("right");
  });
});

describe.each(Object.entries(LANGUAGES))(
  "values across calls in %s",
  (name, language) => {
    // CI has every interpreter, so there a missing one fails the run.
    const canRun = process.env.CI !== undefined || isInstalled(language);
    const known = KNOWN_FAILURES[name as LanguageName];

    it.skipIf(!canRun)(
      "does not blame check() callers for kept callbacks",
      () => {
        const keptCase =
          CASES[
            "callback kept by library, run during another function's check"
          ];
        if (keptCase === undefined) {
          throw new Error("missing kept-callback case");
        }
        const files = keptCase.files[name as LanguageName];
        const source = Object.values(files)[0] ?? "";
        const mainLines = source.split("\n");
        const checkLine =
          mainLines.findIndex((line) => /\bcheck\b/.test(line)) + 1;
        expect(checkLine).toBeGreaterThan(0);

        const { callers, strange } = run([files], RUNS, language);
        expect([...strange.values()]).toEqual([]);
        const atCheck = callers[0]?.get(`main:${checkLine}`);
        expect(atCheck?.has("GET /a") ?? false).toBe(false);
      },
    );

    it.skipIf(!canRun)("fixed programs", async () => {
      const programs = fixedPrograms(name as LanguageName);
      const { results, callerCoverage, strange } = await compare(
        programs.map(({ files }) => files),
        RUNS,
        language,
      );
      console.log(
        `[values-across-calls] ${name} (fixed): ${callerCoverage.claimedBySuss}/${callerCoverage.sentThroughHelper} helper-calling sites listed by suss`,
      );
      expect([...strange.values()]).toEqual([]);

      const failing: string[] = [];
      const reports: string[] = [];
      for (const [i, { title, sends, files }] of programs.entries()) {
        const result = results[i] ?? [];
        const sent = result.flatMap((one) => one.sent);
        expect(sent.length, title).toBeGreaterThan(0);
        if (sends !== null) {
          expect(sent, title).toContain(sends);
        }

        if (result.some(isFailure)) {
          failing.push(title);
          if (!known.cases.includes(title)) {
            reports.push(`${title}\n${failureReport(files, result)}`);
          }
        }
      }
      expect(failing.sort(), reports.join("\n\n")).toEqual(
        [...known.cases].sort(),
      );
    });

    it.skipIf(!canRun)("random programs", async () => {
      const programs = Array.from({ length: RANDOM_PROGRAMS }, (_, i) =>
        language.write(randomProgram(i + 1)),
      );
      const { results, callerCoverage, strange } = await compare(
        programs,
        RUNS,
        language,
      );
      console.log(
        `[values-across-calls] ${name} (random): ${callerCoverage.claimedBySuss}/${callerCoverage.sentThroughHelper} helper-calling sites listed by suss`,
      );
      expect([...strange.values()]).toEqual([]);

      const requests = results.flatMap((one) => one ?? []);
      const right = requests.filter(({ verdict }) => verdict === "right");
      expect(right.length / requests.length).toBeGreaterThan(
        SMALLEST_RIGHT_SHARE,
      );

      const failing = programs.flatMap((_, i) =>
        results[i]?.some(isFailure) ? [i + 1] : [],
      );
      const reports = failing
        .filter((seed) => !known.seeds.includes(seed))
        .map(
          (seed) =>
            `seed ${seed}\n${failureReport(programs[seed - 1] ?? {}, results[seed - 1] ?? [])}`,
        );
      expect(failing, reports.join("\n\n")).toEqual(known.seeds);
    });
  },
);
