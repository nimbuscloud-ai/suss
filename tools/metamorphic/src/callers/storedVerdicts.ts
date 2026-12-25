/**
 * Executes each stored-function program to record who called what at run
 * time, extracts it with suss, asks `what calls <target>`, and grades
 * suss against the runtime ground truth.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { answerQuestion, loadedSummaries } from "@suss/cli";

import { GAPS } from "../indirection/knownGaps.js";
import {
  pythonReader,
  rubyReader,
  typescriptReader,
} from "../indirection/readers.js";
import { storedProgram } from "./storedPrograms.js";
import {
  STORED_LANGUAGES,
  STORED_SEEDS,
  STORED_WAY_KEYS,
  STORED_WAYS,
  storedColumnName,
} from "./storedWays.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { AnswerJson, LoadedSummaries } from "@suss/cli";
import type { DeclaredDiscoveryPattern, PatternPack } from "@suss/extractor";
import type { Cell } from "../indirection/knownGaps.js";
import type { Outcome } from "../indirection/verdicts.js";
import type { StoredProgram } from "./storedPrograms.js";
import type { StoredLanguage } from "./storedWays.js";

const TS_ENTRY_PACK: PatternPack = {
  name: "stored-callers-entry",
  protocol: "in-process",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "namedExport",
        names: [
          "directCaller",
          "indirectCaller",
          "noiseCaller",
          "decoyDirectCaller",
        ],
      },
      requiresImport: [],
    },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: {
    type: "positionalParams",
    params: [],
  },
};

const PY_RB_ENTRY_NAMES = [
  "direct_caller",
  "indirect_caller",
  "noise_caller",
  "decoy_direct_caller",
] as const;

const PY_RB_DISCOVERY: DeclaredDiscoveryPattern[] = [
  {
    kind: "handler",
    match: {
      type: "manifest",
      entries: (file) =>
        /entry\.(?:py|rb)$/.test(file)
          ? PY_RB_ENTRY_NAMES.map((name) => ({
              path: [name],
              units: [{ kind: "handler", name }],
            }))
          : [],
    },
  },
];

const PY_RB_ENTRY_PACK = {
  name: "stored-callers-entry",
  protocol: "in-process",
  discovery: [],
  declaredDiscovery: PY_RB_DISCOVERY,
};

const READERS: Record<
  StoredLanguage,
  (files: Record<string, string>) => Promise<BehavioralSummary[]>
> = {
  typescript: typescriptReader(() => [TS_ENTRY_PACK]),
  python: pythonReader(() => [PY_RB_ENTRY_PACK]),
  ruby: rubyReader(() => [PY_RB_ENTRY_PACK]),
};

const ORACLE_COMMANDS: Record<
  StoredLanguage,
  (runnerFull: string) => { bin: string; args: string[] }
> = {
  typescript: (runnerFull) => ({
    bin: process.execPath,
    args: ["--import", import.meta.resolve("tsx"), runnerFull],
  }),
  python: (runnerFull) => ({ bin: "python3", args: [runnerFull] }),
  ruby: (runnerFull) => ({ bin: "ruby", args: [runnerFull] }),
};

/** Executes the generated program and returns the runtime caller set per target. */
export function runProgramOracle(
  program: StoredProgram,
): ReadonlyMap<string, ReadonlySet<string>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-stored-callers-"));
  try {
    for (const [rel, content] of Object.entries(program.files)) {
      const normalized = rel.startsWith("/app/") ? rel.slice(5) : rel;
      const full = path.join(dir, normalized);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    const runnerRel = program.runnerFile.startsWith("/app/")
      ? program.runnerFile.slice(5)
      : program.runnerFile;
    const runnerFull = path.join(dir, runnerRel);
    fs.writeFileSync(runnerFull, program.runnerSource);

    if (program.lang === "typescript") {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ type: "module" }),
      );
    }

    const command = ORACLE_COMMANDS[program.lang](runnerFull);

    const result = spawnSync(command.bin, command.args, {
      cwd: dir,
      encoding: "utf8",
      timeout: 30_000,
    });
    if (result.status !== 0) {
      throw new Error(
        `Runtime oracle failed for ${program.lang}/${program.way} (seed ${program.seed}):\n${result.stderr}${result.stdout}`,
      );
    }

    const edges = JSON.parse(result.stdout.trim()) as Array<[string, string]>;
    const byTarget = new Map<string, Set<string>>();
    for (const [caller, target] of edges) {
      let set = byTarget.get(target);
      if (set === undefined) {
        set = new Set();
        byTarget.set(target, set);
      }
      set.add(caller);
    }
    return byTarget;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export interface StoredVerdict {
  readonly outcome: Exclude<Outcome, "not read directly">;
  readonly what: string;
}

const SAME: StoredVerdict = { outcome: "same", what: "" };

function unitShortName(unit: string): string {
  const afterFile = unit.includes("::")
    ? unit.slice(unit.indexOf("::") + 2)
    : unit;
  return afterFile.split(/[#.:]/).at(-1) ?? afterFile;
}

function askCalls(target: string, loaded: LoadedSummaries): AnswerJson | null {
  return answerQuestion({
    question: `what calls ${target}`,
    loaded,
    json: true,
    output: "/dev/null",
  }).answer;
}

function hasIncompletenessNote(answer: AnswerJson): boolean {
  return answer.caveats.some((caveat) =>
    /hide a caller|couldn't follow|could not follow|may still call|unfollowed/i.test(
      caveat,
    ),
  );
}

function unitsFromAnswer(answer: AnswerJson): string[] {
  const units: string[] = [];
  for (const item of answer.items) {
    const raw = item as Record<string, unknown>;
    const unit =
      typeof raw.unit === "string"
        ? raw.unit
        : typeof (raw.data as Record<string, unknown> | undefined)?.unit ===
            "string"
          ? ((raw.data as Record<string, unknown>).unit as string)
          : null;
    if (unit !== null) {
      units.push(unit);
    }
  }
  return units;
}

/**
 * Resolves which top-level entry callers (`direct`, `indirect`, `noise`,
 * `decoyDirect`) reach the callers suss listed for `target`.
 */
function sussCallersFor(
  answer: AnswerJson,
  loaded: LoadedSummaries,
  entryNames: ReadonlySet<string>,
): { callers: Set<string>; noted: boolean } {
  const callers = new Set<string>();
  const seen = new Set<string>();
  const queue = unitsFromAnswer(answer);
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || seen.has(current)) {
      continue;
    }
    seen.add(current);
    const short = unitShortName(current);
    if (entryNames.has(short)) {
      callers.add(short);
      continue;
    }

    const upstream = askCalls(current, loaded);
    if (upstream !== null) {
      for (const parent of unitsFromAnswer(upstream)) {
        if (!seen.has(parent)) {
          queue.push(parent);
        }
      }
    }
  }

  return { callers, noted: hasIncompletenessNote(answer) };
}

export async function gradeStoredProgram(
  program: StoredProgram,
): Promise<StoredVerdict> {
  const runtime = runProgramOracle(program);
  const hitRuntime = runtime.get(program.targetHit) ?? new Set<string>();
  const decoyRuntime = runtime.get(program.decoyTarget) ?? new Set<string>();

  if (
    !hitRuntime.has(program.callers.direct) ||
    !hitRuntime.has(program.callers.indirect) ||
    hitRuntime.has(program.callers.noise) ||
    !decoyRuntime.has(program.callers.decoyDirect) ||
    decoyRuntime.has(program.callers.indirect)
  ) {
    throw new Error(
      `Generated program ${program.lang}/${program.way} (seed ${program.seed}) did not match expected runtime call trace: hit=${JSON.stringify([...hitRuntime])}, decoy=${JSON.stringify([...decoyRuntime])}`,
    );
  }

  const summaries = await READERS[program.lang]({ ...program.files });
  const loaded = loadedSummaries(summaries);
  const entryNames = new Set(Object.values(program.callers));

  const hitAnswer = askCalls(program.targetHit, loaded);
  const decoyAnswer = askCalls(program.decoyTarget, loaded);

  if (hitAnswer === null || !hitAnswer.found) {
    return { outcome: "missing", what: `${program.targetHit} not found` };
  }

  const hitSuss = sussCallersFor(hitAnswer, loaded, entryNames);
  const decoySuss = decoyAnswer?.found
    ? sussCallersFor(decoyAnswer, loaded, entryNames)
    : { callers: new Set<string>(), noted: false };

  const wrongHit = [...hitSuss.callers].filter((c) => !hitRuntime.has(c));
  const wrongDecoy = [...decoySuss.callers].filter(
    (c) =>
      !decoyRuntime.has(c) &&
      !(program.way === "unreadableBetween" && c === program.callers.indirect),
  );
  if (wrongHit.length > 0 || wrongDecoy.length > 0) {
    const parts = [
      ...(wrongHit.length > 0
        ? [`wrong caller ${wrongHit.join(", ")} for ${program.targetHit}`]
        : []),
      ...(wrongDecoy.length > 0
        ? [`wrong caller ${wrongDecoy.join(", ")} for ${program.decoyTarget}`]
        : []),
    ];
    return { outcome: "wrong", what: parts.join("; ") };
  }

  const missedHit = [...hitRuntime].filter((c) => !hitSuss.callers.has(c));
  if (missedHit.length === 0) {
    return SAME;
  }

  if (program.way === "unreadableBetween") {
    return hitSuss.noted
      ? SAME
      : {
          outcome: "missing",
          what: `missed ${missedHit.join(", ")} without note`,
        };
  }

  return hitSuss.noted
    ? { outcome: "noted", what: `missed ${missedHit.join(", ")} (noted)` }
    : {
        outcome: "missing",
        what: `missed ${missedHit.join(", ")} without note`,
      };
}

function worstOf(verdicts: readonly StoredVerdict[]): StoredVerdict {
  for (const gap of GAPS) {
    const hit = verdicts.find((v) => v.outcome === gap);
    if (hit !== undefined) {
      return hit;
    }
  }
  return SAME;
}

export type StoredCell = Cell & StoredVerdict;

export async function storedCellsOf(
  lang: StoredLanguage,
): Promise<StoredCell[]> {
  const cells: StoredCell[] = [];
  for (const way of STORED_WAY_KEYS) {
    const programs = STORED_SEEDS.map((seed) =>
      storedProgram(lang, way, seed),
    ).filter((p): p is StoredProgram => p !== null);
    if (programs.length === 0) {
      continue;
    }
    const verdicts: StoredVerdict[] = [];
    for (const program of programs) {
      verdicts.push(await gradeStoredProgram(program));
    }
    cells.push({
      column: storedColumnName(lang),
      row: STORED_WAYS[way],
      ...worstOf(verdicts),
    });
  }
  return cells;
}

export async function allStoredCells(): Promise<StoredCell[]> {
  const all: StoredCell[] = [];
  for (const lang of STORED_LANGUAGES) {
    all.push(...(await storedCellsOf(lang)));
  }
  return all;
}
