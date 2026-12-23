/**
 * editRuns.ts: whether a run that uses the cache agrees with one that
 * doesn't, after an edit and again once it is undone.
 *
 * Two runs are compared with an uncached one each time. One starts a new
 * adapter over the cache on disk, as the command line does. The other
 * keeps its adapter from before the edit, as the MCP server does.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";

import { EDIT_PROGRAMS, type EditProgram } from "./editPrograms.js";
import {
  type AppliedEdit,
  type EditDraw,
  editPicked,
  type Files,
} from "./statementEdits.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** An edit after which a run that reused something said something else. */
export interface StaleRun {
  readonly draw: EditDraw;
  readonly program: string;
  readonly edit: AppliedEdit;
  readonly when: "made" | "undone";
  readonly run: "on the cache" | "in a kept adapter";
  readonly difference: string;
}

export interface EditRuns {
  /** The edits made, leaving out draws that found nothing to edit. */
  readonly made: number;
  /** The edits that changed what an uncached run says. */
  readonly changed: number;
  readonly stale: readonly StaleRun[];
}

const EXPRESS = path.dirname(
  createRequire(import.meta.url).resolve("express/package.json"),
);

/** Make each edit drawn in its program, undo it, and compare after both. */
export async function runEdits(draws: readonly EditDraw[]): Promise<EditRuns> {
  const byProgram = new Map<EditProgram, EditDraw[]>();
  for (const draw of draws) {
    const program = EDIT_PROGRAMS[
      draw.program % EDIT_PROGRAMS.length
    ] as EditProgram;
    byProgram.set(program, [...(byProgram.get(program) ?? []), draw]);
  }

  const found = { made: 0, changed: 0, stale: [] as StaleRun[] };
  for (const [program, itsDraws] of byProgram) {
    let project = await openProject(program);
    try {
      for (const draw of itsDraws) {
        const result = await project.check(draw);
        found.made += result.made;
        found.changed += result.changed;
        found.stale.push(...result.stale);
        // A wrong answer stays in the cache, and later edits would find it.
        if (result.stale.length > 0) {
          project.close();
          project = await openProject(program);
        }
      }
    } finally {
      project.close();
    }
  }
  return found;
}

/** One line for each stale run, then the edit and what differed. */
export function describeStale(one: StaleRun): string {
  const { draw, edit } = one;
  return [
    `${one.program}, ${edit.file}: ${edit.kind}, when ${one.when}, ${one.run}`,
    `draw ${JSON.stringify(draw)}`,
    edit.touched,
    one.difference,
  ].join("\n");
}

async function openProject(program: EditProgram): Promise<{
  check(draw: EditDraw): Promise<EditRuns>;
  close(): void;
}> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-edits-")),
  );
  const shop = path.join(root, "shop");
  writeInto(shop, program.files);
  fs.mkdirSync(path.join(shop, "node_modules"));
  fs.symlinkSync(EXPRESS, path.join(shop, "node_modules", "express"));

  const adapterFor = (cacheDir: string | null) =>
    createTypeScriptAdapter({
      tsConfigFilePath: path.join(shop, "tsconfig.json"),
      frameworks: program.packs(),
      cacheDir,
    });
  const cacheDir = path.join(root, "cache");
  const uncached = () => adapterFor(null).extractAll();
  const reusing = () => adapterFor(cacheDir).extractAll();
  const kept = adapterFor(path.join(root, "kept"));

  const before = await uncached();
  await reusing();
  await kept.extractAll();

  const compare = async (
    expected: Said,
    about: Pick<StaleRun, "draw" | "edit" | "when">,
  ): Promise<StaleRun[]> => {
    const runs = [
      ["on the cache", await orThrown(reusing)],
      ["in a kept adapter", await orThrown(() => kept.extractAll())],
    ] as const;
    return runs.flatMap(([run, summaries]) => {
      const difference = firstDifference(summaries, expected, shop);
      return difference === null
        ? []
        : [{ ...about, program: program.name, run, difference }];
    });
  };

  return {
    check: async (draw) => {
      const edit = editPicked(program.files, draw);
      if (edit === null) {
        return { made: 0, changed: 0, stale: [] };
      }

      writeInto(shop, edit.after);
      const after = await orThrown(uncached);
      const made = await compare(after, { draw, edit, when: "made" });
      writeInto(shop, program.files);
      const undone = await compare(before, { draw, edit, when: "undone" });
      return {
        made: 1,
        changed: firstDifference(after, before, shop) === null ? 0 : 1,
        stale: [...made, ...undone],
      };
    },
    close: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function writeInto(root: string, files: Files): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    if (text === null) {
      fs.rmSync(file, { force: true });
      continue;
    }
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) {
      continue;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

/** A run's summaries, or the error it threw on code that doesn't parse. */
type Said = readonly BehavioralSummary[] | Error;

async function orThrown(
  run: () => Promise<BehavioralSummary[]>,
): Promise<Said> {
  try {
    return await run();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** The first place two runs disagree, or null when they say the same in the same order. */
function firstDifference(
  found: Said,
  expected: Said,
  root: string,
): string | null {
  if (found instanceof Error || expected instanceof Error) {
    const [reused, empty] = [found, expected].map((one) =>
      one instanceof Error ? one.message : "summaries",
    );
    return reused === empty ? null : `reused: ${reused}\nempty:  ${empty}`;
  }
  if (JSON.stringify(found) === JSON.stringify(expected)) {
    return null;
  }
  const say = (one: unknown): string =>
    (JSON.stringify(one) ?? "nothing").replaceAll(`${root}/`, "").slice(0, 300);
  const unitOf = (one: BehavioralSummary | undefined): string =>
    one === undefined
      ? "nothing"
      : `${one.kind} ${one.identity.name} at ${path.relative(root, one.location.file)}:${one.location.range.start}`;
  const at = expected.findIndex(
    (one, i) => JSON.stringify(one) !== JSON.stringify(found[i]),
  );
  const [wrong, right] =
    at === -1 ? [found[expected.length], undefined] : [found[at], expected[at]];
  if (unitOf(wrong) !== unitOf(right)) {
    return `reused: ${unitOf(wrong)}\nempty:  ${unitOf(right)}`;
  }
  const inside = innermostDifference(wrong, right);
  return `${unitOf(right)}, ${inside.at.join(".")}\nreused: ${say(inside.wrong)}\nempty:  ${say(inside.right)}`;
}

/** Follows the first field that differs down to the smallest value that does. */
function innermostDifference(
  wrong: unknown,
  right: unknown,
  at: readonly string[] = [],
): { wrong: unknown; right: unknown; at: readonly string[] } {
  if (!isRecord(wrong) || !isRecord(right)) {
    return { wrong, right, at };
  }
  const key = [...new Set([...Object.keys(right), ...Object.keys(wrong)])].find(
    (one) => JSON.stringify(right[one]) !== JSON.stringify(wrong[one]),
  );
  return key === undefined
    ? { wrong, right, at }
    : innermostDifference(wrong[key], right[key], [...at, key]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
