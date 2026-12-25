/**
 * Runs route-status programs through limited framework stubs and compares the
 * observed per-run statuses against what suss extracts for Express, FastAPI,
 * and Rails routes.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { extractPythonProject } from "@suss/adapter-python";
import { extractRubyProject } from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { expressFramework } from "@suss/framework-express";
import { fastapiFramework } from "@suss/framework-fastapi";
import { railsFramework } from "@suss/framework-rails";
import { createTestProject } from "@suss/test-project";

import { DEFAULT_RUBY } from "../interpreters.js";
import { DEFAULT_PYTHON } from "../python/pythonObserve.js";
import { STATUS_RUNNERS } from "./statusRunners.js";

import type { BehavioralSummary, Output } from "@suss/behavioral-ir";
import type { Compared, Verdict } from "./compare.js";
import type { LanguageName } from "./languages.js";
import type { Files } from "./writer.js";

export interface StatusRunEvent {
  readonly route: string;
  readonly status: number;
}

export type StatusRunRecord = readonly StatusRunEvent[];

export interface StatusSaid {
  readonly statuses: ReadonlySet<number>;
  readonly isInDoubt: boolean;
}

interface StatusLanguage {
  readonly runner: string;
  readonly command: readonly string[];
  readonly summaries: (files: Files) => Promise<readonly BehavioralSummary[]>;
}

async function onDisk<T>(
  files: Files,
  work: (root: string, paths: string[]) => Promise<T>,
): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-status-calls-"));
  try {
    const paths = Object.entries(files).map(([name, source]) => {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
      return file;
    });
    return await work(root, paths);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export const STATUS_LANGUAGES: Readonly<Record<LanguageName, StatusLanguage>> =
  {
    javascript: {
      runner: STATUS_RUNNERS.javascript,
      command: [process.execPath],
      summaries: async (files) => {
        const project = createTestProject();
        for (const [name, source] of Object.entries(files)) {
          project.createSourceFile(`/src/${name}`, source);
        }
        return createTypeScriptAdapter({
          project,
          frameworks: [expressFramework()],
        }).extractAll();
      },
    },
    python: {
      runner: STATUS_RUNNERS.python,
      command: [DEFAULT_PYTHON],
      summaries: (files) =>
        onDisk(files, async (root, paths) => {
          const { summaries } = await extractPythonProject({
            files: paths,
            packs: [fastapiFramework()],
            roots: [root],
            cacheDir: null,
          });
          return summaries;
        }),
    },
    ruby: {
      runner: STATUS_RUNNERS.ruby,
      command: [DEFAULT_RUBY, "-W0"],
      summaries: (files) =>
        onDisk(files, async (root, paths) => {
          const controllerPaths = paths.filter((file) =>
            file.includes(`${path.sep}controllers${path.sep}`),
          );
          const { summaries } = await extractRubyProject({
            files: controllerPaths,
            packs: [
              railsFramework({
                root: path.join(root, "app"),
                routesFile: path.join(root, "config", "routes.rb"),
              }),
            ],
            cacheDir: null,
          });
          return summaries;
        }),
    },
  };

type RawStatusEvent = readonly [string, number];

interface StatusRan {
  readonly runs: Record<string, readonly (readonly RawStatusEvent[])[]>;
  readonly strange: Record<string, string>;
}

/** Runs each route-status program `runs` times using its limited framework stub. */
export function runStatusPrograms(
  programs: readonly Files[],
  runs: number,
  language: LanguageName,
): {
  runs: (readonly StatusRunRecord[])[];
  strange: ReadonlyMap<number, string>;
} {
  const { command, runner } = STATUS_LANGUAGES[language];
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "suss-status-run-"));
  try {
    programs.forEach((files, i) => {
      const dir = path.join(folder, `p${i}`);
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, source] of Object.entries(files)) {
        const file = path.join(dir, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, source);
      }
    });
    const started = path.join(folder, "runner");
    fs.writeFileSync(started, runner);
    const [program = "", ...args] = command;
    const ran = spawnSync(program, [...args, started, folder, String(runs)], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      timeout: 200_000,
    });
    if (ran.status !== 0) {
      throw new Error(
        `${program} could not run status programs: ${ran.error?.message ?? ran.stderr}`,
      );
    }

    const printed = JSON.parse(ran.stdout.trimEnd()) as StatusRan;
    const parsedRuns: (readonly StatusRunRecord[])[] = programs.map((_, i) =>
      (printed.runs[`p${i}`] ?? []).map((oneRun) =>
        oneRun.map(([route, status]) => ({ route, status })),
      ),
    );
    return {
      runs: parsedRuns,
      strange: new Map(
        Object.entries(printed.strange).map(([name, said]) => [
          Number(name.slice(1)),
          said,
        ]),
      ),
    };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

type StatusCodeExpr = Extract<Output, { type: "response" }>["statusCode"];

function numericStatusOf(expr: StatusCodeExpr): number | null {
  if (
    expr !== null &&
    expr.type === "literal" &&
    typeof expr.value === "number"
  ) {
    return expr.value;
  }
  return null;
}

/**
 * Extracts what suss says about one REST route (`"GET /orders"`), or undefined
 * if suss produced no handler summary for that route.
 */
export function routeStatusesOf(
  route: string,
  summaries: readonly BehavioralSummary[],
): StatusSaid | undefined {
  const space = route.indexOf(" ");
  const method = space === -1 ? "" : route.slice(0, space).toUpperCase();
  const routePath = space === -1 ? route : route.slice(space + 1);

  const matching = summaries.filter((summary) => {
    const semantics = summary.identity.boundaryBinding?.semantics;
    return (
      summary.kind === "handler" &&
      semantics?.name === "rest" &&
      (semantics.method?.toUpperCase() ?? "") === method &&
      semantics.path === routePath
    );
  });
  if (matching.length === 0) {
    return undefined;
  }

  const statuses = new Set<number>();
  let isInDoubt = false;
  let sawResponse = false;

  for (const summary of matching) {
    for (const transition of summary.transitions) {
      if (transition.output.type !== "response") {
        continue;
      }
      sawResponse = true;
      const code = numericStatusOf(transition.output.statusCode);
      if (code === null) {
        isInDoubt = true;
      } else {
        statuses.add(code);
      }
    }
    for (const gap of summary.gaps) {
      if (gap.type === "unreadOutcome") {
        isInDoubt = true;
      }
    }
  }

  if (!sawResponse && !isInDoubt) {
    return undefined;
  }
  return { statuses, isInDoubt };
}

/**
 * Compares per-run observed route statuses against suss's route summaries.
 */
export function compareStatusRuns(
  programRuns: readonly StatusRunRecord[],
  summaries: readonly BehavioralSummary[],
): Compared[] {
  const observedByRoute = new Map<string, Set<number>>();
  const allStatuses = new Set<number>();
  for (const oneRun of programRuns) {
    for (const { route, status } of oneRun) {
      const set = observedByRoute.get(route) ?? new Set<number>();
      set.add(status);
      observedByRoute.set(route, set);
      allStatuses.add(status);
    }
  }

  const compared: Compared[] = [];
  for (const [route, sent] of observedByRoute) {
    const said = routeStatusesOf(route, summaries);
    let verdict: Verdict;
    if (said === undefined) {
      verdict = "silent";
    } else if (said.isInDoubt) {
      verdict = "in doubt";
    } else {
      const known = [...sent].filter((code) => said.statuses.has(code));
      if (known.length === sent.size) {
        const otherStatuses = [...allStatuses].filter((c) => !sent.has(c));
        const hasAnotherRoutes = [...said.statuses].some(
          (code) => !sent.has(code) && otherStatuses.includes(code),
        );
        verdict = hasAnotherRoutes ? "another caller's" : "right";
      } else {
        verdict = known.length === 0 ? "wrong" : "misses";
      }
    }
    compared.push({
      at: route,
      verdict,
      sent: [...sent].sort((a, b) => a - b).map(String),
      said: [...(said?.statuses ?? [])].sort((a, b) => a - b).map(String),
    });
  }
  return compared;
}

export async function compareStatuses(
  programs: readonly Files[],
  runs: number,
  language: LanguageName,
): Promise<{
  results: (readonly Compared[] | null)[];
  strange: ReadonlyMap<number, string>;
}> {
  const { runs: allRuns, strange } = runStatusPrograms(
    programs,
    runs,
    language,
  );
  const results: (readonly Compared[] | null)[] = [];
  const { summaries: extract } = STATUS_LANGUAGES[language];
  for (const [i, files] of programs.entries()) {
    if (strange.has(i)) {
      results.push(null);
      continue;
    }
    const summaries = await extract(files);
    results.push(compareStatusRuns(allRuns[i] ?? [], summaries));
  }
  return { results, strange };
}
