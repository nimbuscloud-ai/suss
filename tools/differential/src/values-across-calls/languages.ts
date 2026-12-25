/**
 * The three languages: how each writes a program, runs it, and what suss
 * says about it. Both sides give their answer per request, as the file and
 * the line it is on.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { extractPythonProject } from "@suss/adapter-python";
import { extractRubyProject } from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { faradayClient } from "@suss/client-faraday";
import { httpxClient } from "@suss/client-httpx";
import { webFetchPack } from "@suss/client-web";
import { createTestProject } from "@suss/test-project";

import { DEFAULT_RUBY } from "../interpreters.js";
import { DEFAULT_PYTHON } from "../python/pythonObserve.js";
import { inJavaScript } from "./javascript.js";
import { inPython } from "./python.js";
import { inRuby } from "./ruby.js";
import { RUNNERS } from "./runners.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Program } from "./program.js";
import type { Files } from "./writer.js";

/** One request observed during a single run of a program. */
export interface RunRequest {
  /** The file and line where the HTTP library call ran, e.g. `main:12`. */
  readonly at: string;
  readonly method: string;
  readonly path: string;
  /** Caller frames above `at` in that call stack, cut off at `runKept`. */
  readonly callers: readonly string[];
}

/** Requests sent during one run of a program. */
export type RunRecord = readonly RunRequest[];

/** The paths each request had, by `main:12`. */
export type Seen = ReadonlyMap<string, ReadonlySet<string>>;

/** Requests sent through a call at `main:12`, each spelled `GET /a`. */
export type CallerSeen = ReadonlyMap<string, ReadonlySet<string>>;

/** What suss says about one request. */
export interface Said {
  readonly paths: ReadonlySet<string>;
  /** Whether suss says that a value is missing from the list. */
  readonly isInDoubt: boolean;
}

/** All wrapper-derived requests that suss says one caller sends through helpers. */
export interface CallerClaimGroup {
  readonly at: string;
  readonly file: string;
  readonly start: number;
  readonly end: number;
  readonly said: Said;
}

export interface Language {
  readonly write: (program: Program) => Files;
  readonly runner: string;
  readonly command: readonly string[];
  /** Arguments that make the interpreter fail when it's too old. */
  readonly probe: readonly string[];
  readonly summaries: (files: Files) => Promise<readonly BehavioralSummary[]>;
}

async function onDisk<T>(
  files: Files,
  work: (root: string, paths: string[]) => Promise<T>,
): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-across-calls-"));
  try {
    const paths = Object.entries(files).map(([name, source]) => {
      const file = path.join(root, name);
      fs.writeFileSync(file, source);
      return file;
    });
    return await work(root, paths);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export const LANGUAGES = {
  javascript: {
    write: inJavaScript,
    runner: RUNNERS.javascript,
    command: [process.execPath],
    probe: ["-e", "0"],
    summaries: async (files) => {
      const project = createTestProject();
      for (const [name, source] of Object.entries(files)) {
        project.createSourceFile(`/src/${name}`, source);
      }
      return createTypeScriptAdapter({
        project,
        frameworks: [webFetchPack()],
      }).extractAll();
    },
  },
  python: {
    write: inPython,
    runner: RUNNERS.python,
    command: [DEFAULT_PYTHON],
    probe: ["-c", "import sys; sys.exit(sys.version_info < (3, 10))"],
    summaries: (files) =>
      onDisk(files, async (root, paths) => {
        const { summaries } = await extractPythonProject({
          files: paths,
          packs: [httpxClient()],
          roots: [root],
          cacheDir: null,
        });
        return summaries;
      }),
  },
  ruby: {
    write: inRuby,
    runner: RUNNERS.ruby,
    command: [DEFAULT_RUBY, "-W0"],
    probe: [
      "-e",
      'exit(Gem::Version.new(RUBY_VERSION) >= Gem::Version.new("3.1"))',
    ],
    summaries: (files) =>
      onDisk(files, async (_root, paths) => {
        const { summaries } = await extractRubyProject({
          files: paths,
          packs: [faradayClient()],
          cacheDir: null,
        });
        return summaries;
      }),
  },
} satisfies Record<string, Language>;

export type LanguageName = keyof typeof LANGUAGES;

export const isInstalled = ({ command, probe }: Language): boolean => {
  const [program = "", ...args] = command;
  return (
    spawnSync(program, [...args, ...probe], { stdio: "ignore" }).status === 0
  );
};

type RawRunRequest = readonly [string, string, string, readonly string[]];

interface Ran {
  readonly runs: Record<string, readonly (readonly RawRunRequest[])[]>;
  /** What stopped a program, by the program, when that isn't one of its own failures. */
  readonly strange: Record<string, string>;
}

/** Runs each program `runs` times, returning one record per run plus aggregated views. */
export function run(
  programs: readonly Files[],
  runs: number,
  { command, runner }: Language,
): {
  runs: (readonly RunRecord[])[];
  seen: Seen[];
  callers: CallerSeen[];
  strange: ReadonlyMap<number, string>;
} {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "suss-across-calls-"));
  try {
    programs.forEach((files, i) => {
      fs.mkdirSync(path.join(folder, `p${i}`));
      for (const [name, source] of Object.entries(files)) {
        fs.writeFileSync(path.join(folder, `p${i}`, name), source);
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
        `${program} could not run the programs: ${ran.error?.message ?? ran.stderr}`,
      );
    }

    const printed = JSON.parse(ran.stdout.trimEnd()) as Ran;
    const parsedRuns: (readonly RunRecord[])[] = programs.map((_, i) =>
      (printed.runs[`p${i}`] ?? []).map((oneRun) =>
        oneRun.map(([at, method, reqPath, callerFrames]) => ({
          at,
          method,
          path: reqPath,
          callers: callerFrames,
        })),
      ),
    );
    const seen: Seen[] = parsedRuns.map((programRuns) => {
      const byAt = new Map<string, Set<string>>();
      for (const oneRun of programRuns) {
        for (const req of oneRun) {
          const paths = byAt.get(req.at) ?? new Set<string>();
          paths.add(req.path);
          byAt.set(req.at, paths);
        }
      }
      return byAt;
    });
    const callers: CallerSeen[] = parsedRuns.map((programRuns) => {
      const byCaller = new Map<string, Set<string>>();
      for (const oneRun of programRuns) {
        for (const req of oneRun) {
          const label = `${req.method} ${req.path}`;
          for (const callerAt of req.callers) {
            const reqs = byCaller.get(callerAt) ?? new Set<string>();
            reqs.add(label);
            byCaller.set(callerAt, reqs);
          }
        }
      }
      return byCaller;
    });
    return {
      runs: parsedRuns,
      seen,
      callers,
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

/** One request that suss says a function sends. */
interface Claim {
  readonly unit: string;
  readonly file: string;
  readonly start: number;
  readonly end: number;
  readonly method: string | null;
  readonly path: string | null;
  readonly fromWrapper: boolean;
}

function claimsOf(summary: BehavioralSummary): Claim[] {
  const semantics = summary.identity.boundaryBinding?.semantics;
  if (summary.kind !== "client" || semantics?.name !== "rest") {
    return [];
  }

  const isSure = summary.confidence.level === "high";
  return [
    {
      unit: summary.identity.name,
      file: path.parse(summary.location.file).name,
      start: summary.location.range.start,
      end: summary.location.range.end,
      method: semantics.method === null ? null : semantics.method.toUpperCase(),
      path: isSure ? semantics.path : null,
      fromWrapper: summary.metadata?.derivedFromWrapper !== undefined,
    },
  ];
}

const STATIC_VERB =
  /(?:httpx|Faraday)\.(get|post|put|delete|patch|head)\(|method:\s*"(\w+)"/;
const FETCH_ONE_ARG = /\bfetch\([^,)]+\)/;

function staticMethodOnLine(lineText: string): string | null {
  const written = STATIC_VERB.exec(lineText);
  if (written !== null) {
    return (written[1] ?? written[2] ?? "get").toUpperCase();
  }
  return FETCH_ONE_ARG.test(lineText) ? "GET" : null;
}

function directClaimsAt(
  at: string,
  files: Files,
  summaries: readonly BehavioralSummary[],
): Claim[] {
  const [file = "", number = "0"] = at.split(":");
  const line = Number(number);
  const source =
    Object.entries(files).find(
      ([name]) => path.parse(name).name === file,
    )?.[1] ?? "";
  const method = staticMethodOnLine(source.split("\n")[line - 1] ?? "");
  const around = summaries
    .flatMap(claimsOf)
    .filter(
      (one) =>
        !one.fromWrapper &&
        one.file === file &&
        one.start <= line &&
        one.end >= line &&
        (method === null || one.method === null || one.method === method),
    );
  if (around.length === 0) {
    return [];
  }
  const smallest = Math.min(...around.map(({ start, end }) => end - start));
  return around.filter(({ start, end }) => end - start === smallest);
}

/**
 * What suss says about the request at a place like `main:12`, or undefined
 * when it lists none there. Only the innermost function around the line
 * counts, since the ones outside it send requests of their own.
 */
export function saidAt(
  at: string,
  files: Files,
  summaries: readonly BehavioralSummary[],
): Said | undefined {
  const claims = directClaimsAt(at, files, summaries);
  if (claims.length === 0) {
    return undefined;
  }

  const paths = claims.flatMap((one) => (one.path === null ? [] : [one.path]));
  return {
    paths: new Set(paths),
    isInDoubt: paths.length < claims.length,
  };
}

/**
 * What suss says about the `(method, path)` pairs sent at a place like
 * `main:12`, each formatted as `METHOD /path` (or `* /path` when the method is
 * unread).
 */
export function saidRequestsAt(
  at: string,
  files: Files,
  summaries: readonly BehavioralSummary[],
): Said | undefined {
  const claims = directClaimsAt(at, files, summaries);
  if (claims.length === 0) {
    return undefined;
  }

  const requests = claims.flatMap((one) =>
    one.path === null ? [] : [`${one.method ?? "*"} ${one.path}`],
  );
  return {
    paths: new Set(requests),
    isInDoubt: requests.length < claims.length,
  };
}

/**
 * Groups caller-side (`derivedFromWrapper`) client claims by caller span so
 * each caller's claims can be checked against what that caller actually sent
 * through helper calls (including HTTP method mismatches).
 */
export function callerClaimsOf(
  summaries: readonly BehavioralSummary[],
): CallerClaimGroup[] {
  const byGroup = new Map<string, Claim[]>();
  for (const claim of summaries.flatMap(claimsOf)) {
    if (!claim.fromWrapper) {
      continue;
    }
    const key = `${claim.file}:${claim.start}-${claim.end}`;
    const list = byGroup.get(key) ?? [];
    list.push(claim);
    byGroup.set(key, list);
  }

  const groups: CallerClaimGroup[] = [];
  for (const claims of byGroup.values()) {
    const first = claims[0];
    if (first === undefined) {
      continue;
    }
    const requests = claims.flatMap((one) =>
      one.path === null ? [] : [`${one.method ?? "*"} ${one.path}`],
    );
    groups.push({
      at: `${first.file}:${first.start}-${first.end} (${first.unit} via helper)`,
      file: first.file,
      start: first.start,
      end: first.end,
      said: {
        paths: new Set(requests),
        isInDoubt: requests.length < claims.length,
      },
    });
  }
  return groups;
}
