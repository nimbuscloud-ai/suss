/**
 * Whether suss is ever sure of a value that a run of the program
 * contradicts, when several functions share names and objects.
 *
 * What is still wrong has a list. A failure that isn't on it fails the
 * test, and so does an entry that no longer fails.
 */

import { describe, expect, it } from "vitest";

import { CASES } from "./cases.js";
import {
  compare,
  compareCallerClaims,
  compareDirectRuns,
  isFailure,
  RUNS,
} from "./compare.js";
import { fixedPrograms } from "./fixed.js";
import { randomProgram } from "./generate.js";
import {
  FAILURE_CAUSES,
  KNOWN_FAILURES,
  RANDOM_PROGRAMS,
} from "./knownFailures.js";
import { isInstalled, LANGUAGES, type LanguageName, run } from "./languages.js";
import { failureReport } from "./report.js";
import { STATUS_CASES } from "./statusCases.js";
import { compareStatuses, compareStatusRuns } from "./statusCompare.js";
import { randomStatusProgram } from "./statusGenerate.js";
import {
  KNOWN_STATUS_FAILURES,
  STATUS_FAILURE_CAUSES,
  STATUS_RANDOM_PROGRAMS,
} from "./statusKnownFailures.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** Below this, a comparison that finds nothing wrong hasn't compared much. */
const SMALLEST_RIGHT_SHARE = 0.3;

describe("known failure causes", () => {
  it("gives each cause one valid small program and lists no duplicates", () => {
    const validTitles = new Set(
      Object.keys(LANGUAGES).flatMap((name) =>
        fixedPrograms(name as LanguageName).map(({ title }) => title),
      ),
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

  it("marks method/path pairs that never occurred together in any run as wrong", () => {
    const callerSeen = new Map<string, ReadonlySet<string>>([
      ["main:10", new Set(["GET /orders"])],
      ["main:15", new Set(["POST /users"])],
    ]);

    // Mixing orders's method (GET) with users's path (/users): neither caller sent GET /users.
    const crossedCaller = compareCallerClaims(callerSeen, [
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
    expect(crossedCaller[0]?.verdict).toBe("wrong");

    // Direct helper site sent GET /orders and POST /users across runs, never GET /users.
    const helperFiles = {
      "main.ts": [
        "async function send(method, path) {",
        "  await fetch(path, { method });",
        "}",
      ].join("\n"),
    };
    const runs = [
      [{ at: "main:2", method: "GET", path: "/orders", callers: ["main:6"] }],
      [{ at: "main:2", method: "POST", path: "/users", callers: ["main:10"] }],
    ];
    const directSummary = (
      method: string,
      reqPath: string,
      confidence: "high" | "low",
    ): BehavioralSummary =>
      ({
        kind: "client",
        location: {
          file: "/src/main.ts",
          range: { start: 1, end: 3 },
        },
        identity: {
          id: `test::/src/main.ts::send::${method}::${reqPath}`,
          name: "send",
          exportPath: ["send"],
          boundaryBinding: {
            protocol: "http",
            role: "consumer",
            semantics: {
              name: "rest",
              transport: "http",
              method,
              path: reqPath,
              recognition: "@suss/client-web",
            },
          },
        },
        inputs: [],
        transitions: [],
        gaps: [],
        confidence: { source: "inferred_static", level: confidence },
      }) as unknown as BehavioralSummary;

    const exactPairs = compareDirectRuns(runs, helperFiles, [
      directSummary("GET", "/orders", "high"),
      directSummary("POST", "/users", "high"),
    ]);
    expect(exactPairs[0]?.verdict).toBe("right");

    const cartesianMix = compareDirectRuns(runs, helperFiles, [
      directSummary("GET", "/orders", "high"),
      directSummary("POST", "/users", "high"),
      directSummary("GET", "/users", "high"),
      directSummary("POST", "/orders", "high"),
    ]);
    expect(cartesianMix[0]?.verdict).toBe("wrong");

    const lowConfidenceMix = compareDirectRuns(runs, helperFiles, [
      directSummary("GET", "/orders", "high"),
      directSummary("POST", "/users", "high"),
      directSummary("GET", "/users", "low"),
    ]);
    expect(lowConfidenceMix[0]?.verdict).toBe("in doubt");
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
          expect(
            sent.some((item) => item === sends || item.endsWith(` ${sends}`)),
            title,
          ).toBe(true);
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

describe("status known failure causes", () => {
  it("gives each status cause one valid small program and lists no duplicates", () => {
    const validTitles = new Set(Object.keys(STATUS_CASES));
    const ids = new Set<string>();
    const seenCases = new Map<LanguageName, Set<string>>();
    const seenSeeds = new Map<LanguageName, Set<number>>();

    for (const cause of STATUS_FAILURE_CAUSES) {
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
          expect(seed).toBeLessThanOrEqual(STATUS_RANDOM_PROGRAMS);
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

  it("grades route status summaries for right, wrong, misses, silent, in doubt, and another route's status", () => {
    const handlerSummary = (
      routePath: string,
      statuses: readonly (number | null)[],
    ): BehavioralSummary =>
      ({
        kind: "handler",
        location: { file: "/src/main.ts", range: { start: 1, end: 5 } },
        identity: {
          id: `test::${routePath}`,
          name: "get",
          exportPath: ["get"],
          boundaryBinding: {
            protocol: "http",
            role: "provider",
            semantics: {
              name: "rest",
              transport: "http",
              method: "GET",
              path: routePath,
              recognition: "@suss/framework-express",
            },
          },
        },
        inputs: [],
        transitions: statuses.map((code) => ({
          conditions: [],
          output: {
            type: "response",
            statusCode: code === null ? null : { type: "literal", value: code },
            body: null,
          },
          effects: [],
        })),
        gaps: [],
        confidence: { source: "inferred_static", level: "high" },
      }) as unknown as BehavioralSummary;

    const runs = [
      [
        { route: "GET /orders", status: 201 },
        { route: "GET /users", status: 409 },
      ],
    ];

    const ok = compareStatusRuns(runs, [
      handlerSummary("/orders", [201]),
      handlerSummary("/users", [409]),
    ]);
    expect(ok.map((r) => r.verdict)).toEqual(["right", "right"]);

    const leaked = compareStatusRuns(runs, [
      handlerSummary("/orders", [201, 409]),
      handlerSummary("/users", [409]),
    ]);
    expect(leaked[0]?.verdict).toBe("another caller's");

    const wrong = compareStatusRuns(runs, [
      handlerSummary("/orders", [200]),
      handlerSummary("/users", [409]),
    ]);
    expect(wrong[0]?.verdict).toBe("wrong");

    const silent = compareStatusRuns(runs, [handlerSummary("/users", [409])]);
    expect(silent[0]?.verdict).toBe("silent");

    const inDoubt = compareStatusRuns(runs, [
      handlerSummary("/orders", [200, null]),
      handlerSummary("/users", [409]),
    ]);
    expect(inDoubt[0]?.verdict).toBe("in doubt");
  });
});

describe.each(Object.entries(LANGUAGES))(
  "statuses across calls in %s",
  (name, language) => {
    const canRun = process.env.CI !== undefined || isInstalled(language);
    const known = KNOWN_STATUS_FAILURES[name as LanguageName];

    it.skipIf(!canRun)("fixed status programs", async () => {
      const entries = Object.entries(STATUS_CASES);
      const { results, strange } = await compareStatuses(
        entries.map(([, c]) => c.files[name as LanguageName]),
        RUNS,
        name as LanguageName,
      );
      expect([...strange.values()]).toEqual([]);

      const failing: string[] = [];
      const reports: string[] = [];
      for (const [i, [title, fixedCase]] of entries.entries()) {
        const result = results[i] ?? [];
        const observed = result.flatMap((one) =>
          one.sent.map((status) => `${one.at} ${status}`),
        );
        expect(observed, title).toContain(fixedCase.observes);

        if (result.some(isFailure)) {
          failing.push(title);
          if (!known.cases.includes(title)) {
            reports.push(
              `${title}\n${failureReport(fixedCase.files[name as LanguageName], result)}`,
            );
          }
        }
      }
      expect(failing.sort(), reports.join("\n\n")).toEqual(
        [...known.cases].sort(),
      );
    });

    it.skipIf(!canRun)("random status programs", async () => {
      const programs = Array.from({ length: STATUS_RANDOM_PROGRAMS }, (_, i) =>
        randomStatusProgram(i + 1, name as LanguageName),
      );
      const { results, strange } = await compareStatuses(
        programs,
        RUNS,
        name as LanguageName,
      );
      expect([...strange.values()]).toEqual([]);

      const failing = programs.flatMap((_, i) =>
        results[i]?.some(isFailure) ? [i + 1] : [],
      );
      if (process.env.SUSS_ACROSS_CALLS_STATUS_RUNS === undefined) {
        const reports = failing
          .filter((seed) => !known.seeds.includes(seed))
          .map(
            (seed) =>
              `seed ${seed}\n${failureReport(programs[seed - 1] ?? {}, results[seed - 1] ?? [])}`,
          );
        expect(failing, reports.join("\n\n")).toEqual(known.seeds);
      }
    });
  },
);
