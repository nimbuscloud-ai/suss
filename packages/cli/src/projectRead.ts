/**
 * Reads a project when the caller has not said which packs to use.
 *
 * `suss.json` lists a project's packs and artifacts. When the file is
 * missing, the same detection `suss init` runs picks them from the
 * dependency manifests and the files on disk. The command prints a line
 * saying so, and the user can run `init` to write the file. The CLI and
 * the MCP server both read a project through this module, so a bare
 * `suss inspect` and an agent's question describe the same code.
 */

import fs from "node:fs";
import path from "node:path";

import { readTsconfigFileList } from "@suss/adapter-typescript/project-files";
import { isSameOrUnder, projectNameOf } from "@suss/behavioral-ir/files";
import { repeatCacheIsOff } from "@suss/extractor";
import { ADAPTER_SIDES } from "@suss/ir-core";

import { contract } from "./contract.js";
import {
  builtinDeclarations,
  cachePlaceOf,
  extractToOutput,
  incompletenessPathFor,
  packSidesByName,
  packSpecFrom,
} from "./extract.js";
import { withoutIncludedPacks } from "./includedPacks.js";
import { readerFoundNothing, valuesFor } from "./init.js";
import { findInitTargets } from "./initTargets.js";
import { javascriptReadLineIn } from "./javascriptLeftOut.js";
import { splitSpec } from "./packSpec.js";
import {
  PROJECT_FILE,
  projectFileFor,
  readEntryIndex,
  readNoteIndex,
  readOutputName,
  readProjectFile,
} from "./projectFile.js";
import { setupReads } from "./projectSetup.js";
import { extractSourceMb, hasFileIn } from "./projectSource.js";
import { projectUnreadParts } from "./projectUnread.js";
import { errorLineOf, readInChild } from "./readInChild.js";
import { durationText, limitsForReads } from "./readLimits.js";
import { limitsForSecondTry, OUT_OF_MEMORY } from "./readOutOfMemory.js";
import { unreadRecordIn } from "./summaryFolder.js";
import {
  contractReaderSides,
  contractUnreadPart,
  PROJECT_NOTE,
  placeNoteUnder,
  readFailedPart,
  sidesOfRead,
  writeUnreadNote,
} from "./unreadNotes.js";

import type { UnreadPart, UnreadRecord } from "@suss/behavioral-ir";
import type { ContractSource } from "./contract.js";
import type { InitReport } from "./init.js";
import type { InitTarget } from "./initTargets.js";
import type { KeptAdapters } from "./keptAdapters.js";
import type { Language } from "./language.js";
import type {
  ContractEntry,
  ExtractEntry,
  ReadFailure,
} from "./projectFile.js";
import type { ChildReadEnd } from "./readInChild.js";
import type { ReadLimitChoices, ReadLimits } from "./readLimits.js";
import type { ReadPlace } from "./unreadNotes.js";

export type ReadEntry = ExtractEntry | ContractEntry;

/** The entries to read for a project, and whether they came from `suss.json`. */
export interface DeclaredReads {
  readonly reads: readonly ReadEntry[];
  /** True when `suss.json` listed the entries, false when detection picked them. */
  readonly declared: boolean;
  /** How many entries `suss.json` gave without the folder they read, which this read found for them. */
  readonly foldersFound?: number;
  /** What `init` found, when detection picked the entries, so the read doesn't look again. */
  readonly targets?: readonly InitTarget[];
}

export interface ProjectReadReport {
  readonly summaryDir: string;
  /** The command line of each entry that ran. */
  readonly ran: string[];
  /** How many summaries each entry in `ran` wrote, in the same order. */
  readonly counts: number[];
  /** One line per entry that threw, with its error message. */
  readonly failed: string[];
  /**
   * The command line of each extract that ran and didn't write a summary.
   * Whether that fails the run is up to the command that asked for the
   * read, so the extract itself is told to allow it.
   */
  readonly empty: string[];
  readonly declared: boolean;
  /** Every part of the run that was not read, from the notes the reads and the project read wrote. */
  readonly unread: UnreadRecord;
}

/**
 * The entries `suss.json` lists, or the ones `init` would pick when there
 * is no file. `reads` is empty for a project that no pack matches.
 */
export async function declaredReads(root: string): Promise<DeclaredReads> {
  const file = readProjectFile(root);
  if (file !== null) {
    const reads = file.read.map((entry) => withFolderOfTsconfig(root, entry));
    return { ...(await withTheirFolders(root, reads)), declared: true };
  }
  const targets = await findInitTargets(root);
  return { reads: detectedReads(targets), declared: false, targets };
}

/**
 * The entry with its tsconfig's folder as `dir`, when it doesn't give one
 * and the tsconfig is outside the root and doesn't include any file in it.
 * Reading the root through such a tsconfig finds nothing, so the entry can
 * only mean the project the tsconfig is for. With a file in the root it
 * reads the root, like every entry without a `dir`.
 */
export function withFolderOfTsconfig(
  root: string,
  entry: ReadEntry,
): ReadEntry {
  if (
    entry.kind !== "extract" ||
    entry.language !== "typescript" ||
    entry.dir !== undefined ||
    entry.project === undefined
  ) {
    return entry;
  }

  const tsconfig = path.resolve(root, entry.project);
  const folder = path.dirname(tsconfig);
  const readsRoot =
    isSameOrUnder(folder, root) ||
    !fs.existsSync(tsconfig) ||
    hasFileIn(readTsconfigFileList(tsconfig), root);
  return readsRoot ? entry : { ...entry, dir: path.relative(root, folder) };
}

/**
 * The reads `suss init` finds: in a workspace, one for each package.
 * Reading the root as one project instead puts every package into a
 * single TypeScript program, without their own tsconfig settings, which
 * on a large monorepo runs for half an hour. A pack that needs a config
 * file nobody wrote stays in, unlike in the `suss.json` init writes, so
 * the check reports it as a `packNeedsConfig` finding.
 */
function detectedReads(targets: readonly InitTarget[]): readonly ReadEntry[] {
  return targets.flatMap((target) =>
    (projectFileFor(target.report, target.directory)?.read ?? []).map((entry) =>
      withSettledConfig(entry, target.report),
    ),
  );
}

/**
 * The entry with each pack that has no config file given the values
 * `suss init` works out for it on its own, such as the database
 * `config/database.yml` gives, written in the spec. Without them a pack
 * that needs a value reads nothing, though init would have written the
 * file.
 */
function withSettledConfig(entry: ReadEntry, report: InitReport): ReadEntry {
  if (entry.kind !== "extract") {
    return entry;
  }
  return {
    ...entry,
    packs: entry.packs.map((spec) => {
      const suggestion = report.suggestions.find((one) => one.name === spec);
      const values =
        suggestion?.configuration === undefined
          ? null
          : valuesFor(
              suggestion.configuration,
              report.root,
              suggestion.language,
              suggestion.listedIn,
            );
      return values === null ? spec : `${spec}=${JSON.stringify(values)}`;
    }),
  };
}

/**
 * suss 0.34.0 wrote a monorepo's `suss.json` with no `dir` on any entry
 * and each tsconfig path relative to its own package. Every read then ran
 * at the root, and a TypeScript read pointed at a tsconfig that is not
 * there, or at the root's own. Each such entry gets the folder of the
 * project `suss init` finds with the same language and packs, taken in
 * the order init lists them. An entry that matches no project is read as
 * it is written.
 */
async function withTheirFolders(
  root: string,
  reads: readonly ReadEntry[],
): Promise<Omit<DeclaredReads, "declared">> {
  const unplaced = new Set(
    reads.filter((entry) => lacksItsFolder(root, entry, reads)),
  );
  if (unplaced.size === 0) {
    return { reads, foldersFound: 0 };
  }

  const targets = await findInitTargets(root);
  const candidates = setupReads(targets).filter(
    (entry): entry is ExtractEntry => entry.kind === "extract",
  );
  const declarations = await builtinDeclarations();
  const taken = new Set<ExtractEntry>();
  const placed = reads.map((entry) => {
    if (entry.kind !== "extract" || !unplaced.has(entry)) {
      return entry;
    }

    // A file written before init left an included pack out lists both.
    const packs = withoutIncludedPacks(
      entry.packs,
      (spec) => splitSpec(spec).name,
      declarations,
    );
    const match = candidates.find(
      (candidate) =>
        !taken.has(candidate) &&
        candidate.language === entry.language &&
        samePacks(candidate.packs, packs),
    );
    if (match === undefined) {
      return entry;
    }

    taken.add(match);
    return match.dir === undefined ? entry : inFolder(entry, match.dir);
  });
  return {
    reads: placed,
    foldersFound: placed.filter((entry, index) => entry !== reads[index])
      .length,
    targets,
  };
}

/**
 * An entry is missing its folder when it has no `dir` and its tsconfig is
 * not at the root, or when several entries in one language have no `dir`,
 * since only one of them can be the root's own.
 */
function lacksItsFolder(
  root: string,
  entry: ReadEntry,
  reads: readonly ReadEntry[],
): boolean {
  if (entry.kind !== "extract" || entry.dir !== undefined) {
    return false;
  }

  if (entry.project === undefined) {
    return reads.some(
      (other) => other !== entry && isFolderlessIn(other, entry.language),
    );
  }

  if (!fs.existsSync(path.resolve(root, entry.project))) {
    return true;
  }

  // A tsconfig path written from the root already says which folder it is in.
  return (
    path.dirname(entry.project) === "." &&
    reads.some(
      (other) => other !== entry && isFolderlessIn(other, entry.language),
    )
  );
}

function isFolderlessIn(entry: ReadEntry, language: string): boolean {
  return (
    entry.kind === "extract" &&
    entry.language === language &&
    entry.dir === undefined
  );
}

/** The entry as init writes it now, with the folder and a tsconfig path from the root. */
function inFolder(entry: ExtractEntry, dir: string): ExtractEntry {
  return {
    ...entry,
    dir,
    ...(entry.project === undefined
      ? {}
      : { project: path.join(dir, entry.project) }),
  };
}

/** Compares pack names only, since init writes a pack's config path only once the file exists. */
function samePacks(a: readonly string[], b: readonly string[]): boolean {
  const names = (specs: readonly string[]): string =>
    specs
      .map((spec) => splitSpec(spec).name)
      .sort()
      .join(",");
  return names(a) === names(b);
}

/** The extract entry for one language, or undefined when there is none. */
export function extractEntryFor(
  reads: readonly ReadEntry[],
  language: string,
): ExtractEntry | undefined {
  const inLanguage = reads.filter(
    (entry): entry is ExtractEntry =>
      entry.kind === "extract" && entry.language === language,
  );
  // A command run at the root reads the root's own entry before one for
  // a project in a folder below it.
  return inLanguage.find((entry) => entry.dir === undefined) ?? inLanguage[0];
}

/**
 * The entry's packs as `extract` takes them. `suss.json` gives a config
 * path relative to the project root, where the file is.
 */
export function packSpecsOf(entry: ExtractEntry, root: string): string[] {
  return entry.packs.map((spec) => packSpecFrom(root, spec));
}

export function extractLanguagesOf(reads: readonly ReadEntry[]): string[] {
  return reads
    .filter((entry): entry is ExtractEntry => entry.kind === "extract")
    .map((entry) => entry.language);
}

/** The command a user would type to read this entry. */
export function commandFor(entry: ReadEntry): string {
  if (entry.kind === "contract") {
    return `suss contract --from ${entry.from} ${entry.file}`;
  }
  const dir = entry.dir === undefined ? "" : ` --dir ${entry.dir}`;
  const project = entry.project === undefined ? "" : ` -p ${entry.project}`;
  return `suss extract --lang ${entry.language}${dir}${project} ${packFlags(entry.packs)}`;
}

export function packFlags(packs: readonly string[]): string {
  return packs.map((pack) => `-f ${pack}`).join(" ");
}

/**
 * The line a command prints before it reads a project, so the user knows
 * whether the packs came from `suss.json` or from detection.
 */
export function whereReadsCameFrom(
  root: string,
  declared: boolean,
  foldersFound = 0,
): string {
  if (declared && foldersFound > 0) {
    const reads = foldersFound === 1 ? "1 read" : `${foldersFound} reads`;
    return `Reading what ${PROJECT_FILE} says. It gives ${reads} without a folder, the way suss 0.34.0 wrote a monorepo, so each reads the folder \`suss init\` finds with the same packs. Run \`suss init --write --overwrite\` to write the folders into ${PROJECT_FILE}.`;
  }

  if (declared) {
    return `Reading what ${PROJECT_FILE} says.`;
  }
  return `No ${PROJECT_FILE} in ${root}, so this reads what \`suss init\` would pick. Run \`suss init\` to write that down.`;
}

export interface ReadProjectOptions {
  /**
   * A process that reads the project after every edit passes this, so
   * each entry reuses the adapter the last read of it left. Those reads
   * run one after another in this process.
   */
  kept?: KeptAdapters;
  /** Stops each entry printing the temporary file it wrote. */
  quiet?: boolean;
  /**
   * Runs each extract in its own process, this many at once, each
   * stopped at the time and heap limit given.
   */
  limits?: ReadLimits;
  /** Hears about each read as it starts and as it ends. */
  onProgress?: (event: ReadProgress) => void;
}

/** One read starting or ending, for a command that prints progress. */
export type ReadProgress =
  | { kind: "started"; command: string }
  /** The read ran out of memory beside others and runs again by itself at the end. */
  | { kind: "again"; command: string; reason: string }
  | {
      kind: "ended";
      command: string;
      /** How many reads have ended, this one included, and how many there are. */
      done: number;
      total: number;
      ms: number;
      /** The summary count, or why the read failed. */
      result: { summaries: number } | { failure: Failure };
      /** What the read printed, when it ran in its own process. */
      output?: string;
    };

type Failure = Omit<ReadFailure, "command">;

/** How one read went. */
type EntryResult =
  | { summaries: number; output?: string }
  | {
      failure: Failure;
      output?: string;
      /** The limits to run it again with, by itself, when that may help. */
      secondTry?: ReadLimits;
    };

/**
 * Runs every entry and writes each one's summaries to its own file in
 * `summaryDir`. An entry that fails loses only its own file, so a project
 * with one unreadable spec still gets summaries for the rest, and a note
 * beside the missing file says which read failed and why, which `check`
 * reports as a `readFailed` run finding. Once every entry has ended,
 * `project.incomplete.json` lists what no single read can see.
 */
export async function readProjectInto(
  root: string,
  summaryDir: string,
  reads: DeclaredReads,
  options: ReadProjectOptions = {},
): Promise<ProjectReadReport> {
  fs.mkdirSync(summaryDir, { recursive: true });
  options.kept?.startRead();
  const results: EntryResult[] = new Array(reads.reads.length);
  const { limits } = options;
  const jobs = limits?.jobs ?? 1;
  const overlaps = new Overlaps();
  const secondTries = new Map<number, ReadLimits>();
  let next = 0;
  let done = 0;

  const readOne = async (
    index: number,
    under: ReadLimits | undefined,
  ): Promise<void> => {
    const entry = reads.reads[index] as ReadEntry;
    const command = commandFor(entry);
    const out = path.join(summaryDir, readOutputName(index, entry));
    options.onProgress?.({ kind: "started", command });
    const started = performance.now();
    const result = await readEntry(entry, root, out, options, under, overlaps);
    if ("failure" in result) {
      fs.rmSync(out, { force: true });
    }

    if ("failure" in result && result.secondTry !== undefined) {
      secondTries.set(index, result.secondTry);
      const { reason } = result.failure;
      options.onProgress?.({ kind: "again", command, reason });
      return;
    }
    await settleNote(entry, root, out, result);
    results[index] = result;
    done++;
    options.onProgress?.({
      kind: "ended",
      command,
      done,
      total: reads.reads.length,
      ms: performance.now() - started,
      result:
        "failure" in result
          ? { failure: result.failure }
          : { summaries: result.summaries },
      ...(result.output === undefined ? {} : { output: result.output }),
    });
  };

  const worker = async (): Promise<void> => {
    for (let index = next++; index < reads.reads.length; index = next++) {
      await readOne(index, limits);
    }
  };
  const reading = Promise.all(
    Array.from({ length: Math.min(jobs, reads.reads.length) }, worker),
  );
  // The parts don't depend on how the reads went, and a read in a child
  // process leaves this one waiting, so the two overlap.
  const projectParts = projectPartsOf(root, reads);
  await reading;
  for (const [index, alone] of secondTries) {
    await readOne(index, alone);
  }
  writeUnreadNote(
    path.join(summaryDir, PROJECT_NOTE),
    null,
    await projectParts,
  );

  return reportOf(summaryDir, reads, results);
}

/** Which reads had another one running at some point while they ran. */
class Overlaps {
  private readonly running = new Set<{ overlapped: boolean }>();

  /** Runs a read, and says whether another one ran beside it. */
  async during<T>(
    read: () => Promise<T>,
  ): Promise<{ result: T; besideOthers: boolean }> {
    const mine = { overlapped: this.running.size > 0 };
    for (const other of this.running) {
      other.overlapped = true;
    }
    this.running.add(mine);
    try {
      const result = await read();
      return { result, besideOthers: mine.overlapped };
    } finally {
      this.running.delete(mine);
    }
  }
}

/**
 * Writes what the read itself couldn't say: that it failed, or that a
 * contract had nothing in it. A note an extract wrote moves under the
 * entry's folder, with the command that ran it.
 */
async function settleNote(
  entry: ReadEntry,
  root: string,
  out: string,
  result: EntryResult,
): Promise<void> {
  const note = incompletenessPathFor(out);
  const read = { command: commandFor(entry), directory: folderOf(entry) };
  if ("failure" in result) {
    const place = await placeOf(entry, root);
    writeUnreadNote(note, read, [
      readFailedPart({ command: read.command, ...result.failure }, place),
    ]);
    return;
  }

  if (entry.kind === "contract") {
    const from = entry.from as ContractSource;
    const nothing = contractUnreadPart(
      from,
      entry.file,
      readerFoundNothing(from),
    );
    writeUnreadNote(note, read, result.summaries === 0 ? [nothing] : []);
    return;
  }

  placeNoteUnder(note, read);
}

function folderOf(entry: ReadEntry): string {
  return entry.kind === "contract"
    ? path.posix.dirname(entry.file)
    : (entry.dir ?? ".");
}

/** Where a read that failed is, and what its packs would have read. */
async function placeOf(entry: ReadEntry, root: string): Promise<ReadPlace> {
  if (entry.kind === "contract") {
    return {
      directory: folderOf(entry),
      sides: contractReaderSides(entry.from as ContractSource),
    };
  }

  const language = entry.language as Language;
  const packs = entry.packs.map((spec) => splitSpec(spec).name);
  const workspace =
    language === "typescript"
      ? projectNameOf(path.resolve(root, folderOf(entry)))
      : null;
  return {
    ...(workspace === null ? {} : { workspace }),
    directory: folderOf(entry),
    language,
    sides: sidesOfRead(ADAPTER_SIDES[language], packs, await packSidesByName()),
  };
}

/**
 * What no single read can see. A read `suss.json` picked asks `init`'s
 * helpers here, and one detection picked takes what they found then.
 */
async function projectPartsOf(
  root: string,
  reads: DeclaredReads,
): Promise<UnreadPart[]> {
  try {
    return await projectUnreadParts(
      root,
      projectReadsOf(reads.reads),
      reads.targets ?? (await findInitTargets(root)),
      await packSidesByName(),
    );
  } catch (error) {
    process.stderr.write(
      `suss couldn't work out what these reads leave out, so the list of what wasn't read may be short: ${messageOf(error)}\n`,
    );
    return [];
  }
}

function projectReadsOf(
  reads: readonly ReadEntry[],
): Parameters<typeof projectUnreadParts>[1] {
  return {
    extracts: reads.flatMap((entry) =>
      entry.kind === "extract"
        ? [{ directory: entry.dir ?? ".", language: entry.language }]
        : [],
    ),
    contracts: reads.flatMap((entry) =>
      entry.kind === "contract"
        ? [{ reader: entry.from, file: entry.file }]
        : [],
    ),
  };
}

function reportOf(
  summaryDir: string,
  reads: DeclaredReads,
  results: readonly EntryResult[],
): ProjectReadReport {
  const report: ProjectReadReport = {
    summaryDir,
    ran: [],
    counts: [],
    failed: [],
    empty: [],
    declared: reads.declared,
    unread: unreadRecordIn(summaryDir),
  };
  for (const [index, entry] of reads.reads.entries()) {
    const result = results[index] as EntryResult;
    const command = commandFor(entry);
    if ("failure" in result) {
      report.failed.push(`${command}: ${failureText(result.failure)}`);
      continue;
    }

    report.ran.push(command);
    report.counts.push(result.summaries);
    if (entry.kind === "extract" && result.summaries === 0) {
      report.empty.push(command);
    }
  }
  return report;
}

/**
 * An extract runs in its own process when there are limits to keep it
 * to. A contract always runs here: it reads one spec file, and the
 * readers find the project root the same way they do for a user's
 * `suss contract`.
 */
async function readEntry(
  entry: ReadEntry,
  root: string,
  out: string,
  options: ReadProjectOptions,
  limits: ReadLimits | undefined,
  overlaps: Overlaps,
): Promise<EntryResult> {
  if (entry.kind === "extract" && limits !== undefined) {
    return readInItsOwnProcess(entry, root, out, limits, overlaps);
  }

  try {
    const summaries = await runEntry(
      entry,
      root,
      out,
      options.kept,
      options.quiet ?? false,
    );
    return { summaries };
  } catch (error) {
    return { failure: { reason: `stopped on an error: ${messageOf(error)}` } };
  }
}

/** A failure as one line: what happened, then what to do. */
function failureText(failure: Failure): string {
  return failure.remedy === undefined
    ? failure.reason
    : `${failure.reason}. ${failure.remedy}`;
}

async function readInItsOwnProcess(
  entry: ExtractEntry,
  root: string,
  out: string,
  limits: ReadLimits,
  overlaps: Overlaps,
): Promise<EntryResult> {
  const cachePlace = cachePlaceOf(entry.language, sourceOf(entry, root));
  const { result, besideOthers } = await overlaps.during(() =>
    readInChild(entry, root, out, limits, cachePlace),
  );
  const { end, output } = result;
  if (end.kind === "finished") {
    return { summaries: summaryCountIn(out), output };
  }
  const secondTry =
    end.kind === "outOfMemory" && besideOthers
      ? limitsForSecondTry(end.cause, limits)
      : null;
  return {
    failure: childFailure(end, output, limits),
    output,
    ...(secondTry === null ? {} : { secondTry }),
  };
}

function childFailure(
  end: ChildFailure,
  output: string,
  limits: ReadLimits,
): Failure {
  return (
    CHILD_FAILURE[end.kind] as (
      end: ChildFailure,
      output: string,
      limits: ReadLimits,
    ) => Failure
  )(end, output, limits);
}

type ChildFailure = Exclude<ChildReadEnd, { kind: "finished" }>;

const CHILD_FAILURE: {
  [K in ChildFailure["kind"]]: (
    end: Extract<ChildFailure, { kind: K }>,
    output: string,
    limits: ReadLimits,
  ) => Failure;
} = {
  timedOut: (_end, _output, limits) => ({
    reason: `was stopped after ${durationText(limits.timeoutMs)}, the time limit for one read`,
    remedy:
      "Pass --read-timeout with more minutes to give it longer, or 0 for no limit.",
  }),
  outOfMemory: (end, _output, limits) => OUT_OF_MEMORY[end.cause](limits),
  failed: (end, output) => {
    const how =
      end.signal === null
        ? `exited with code ${end.exitCode ?? "unknown"}`
        : `was stopped by ${end.signal}`;
    const last = errorLineOf(output);
    return { reason: last === null ? how : `${how}: ${last}` };
  },
};

/** The summaries an extract wrote, or 0 when it wrote no file. */
function summaryCountIn(file: string): number {
  if (!fs.existsSync(file)) {
    return 0;
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  return Array.isArray(parsed) ? parsed.length : 0;
}

/**
 * Reads the project at `root` into `dir`, saying on stderr which reads
 * run, how each one ends, and how long it took. Null when no pack
 * matched, and the caller says so. With `choices`, each extract runs in
 * its own process, at limits that fit how much source the reads load. A
 * read that is not quiet also prints its extract's output, once it ends.
 */
export async function readProjectSaying(
  root: string,
  dir: string,
  quiet: boolean,
  choices?: ReadLimitChoices,
): Promise<ProjectReadReport | null> {
  const reads = await declaredReads(root);
  if (reads.reads.length === 0) {
    return null;
  }
  const limits =
    choices === undefined
      ? undefined
      : limitsForReads(choices, sourceSizesOf(reads.reads, root));
  process.stderr.write(
    [
      whereReadsCameFrom(root, reads.declared, reads.foldersFound),
      howReadsRun(reads.reads.length, limits),
      ...(quiet ? [] : reads.reads.map((entry) => `  ${commandFor(entry)}`)),
      "",
    ].join("\n"),
  );

  return await readProjectInto(root, dir, reads, {
    quiet,
    ...(limits === undefined ? {} : { limits }),
    onProgress: (event) => {
      if (quiet && event.kind === "ended") {
        repeatCacheIsOff(event.output ?? "");
      }
      process.stderr.write(progressLine(event, quiet));
    },
  });
}

/** The megabytes of source each extract loads. A contract reads one spec, in this process, so it isn't counted. */
function sourceSizesOf(reads: readonly ReadEntry[], root: string): number[] {
  return reads
    .filter((entry) => entry.kind === "extract")
    .map((entry) =>
      extractSourceMb(
        path.resolve(root, entry.dir ?? "."),
        entry.language as Language,
        entry.project === undefined
          ? undefined
          : path.resolve(root, entry.project),
      ),
    );
}

function howReadsRun(count: number, limits: ReadLimits | undefined): string {
  const reads = count === 1 ? "1 read" : `${count} reads`;
  if (limits === undefined) {
    return `${reads}, one at a time:`;
  }
  const atOnce =
    Math.min(limits.jobs, count) === 1
      ? "one at a time"
      : `${Math.min(limits.jobs, count)} at a time`;
  const timeLimit =
    limits.timeoutMs > 0
      ? `, each stopped after ${durationText(limits.timeoutMs)}`
      : "";
  return `${reads}, ${atOnce}${timeLimit}:`;
}

const PROGRESS_LINE: {
  [K in ReadProgress["kind"]]: (
    event: Extract<ReadProgress, { kind: K }>,
    quiet: boolean,
  ) => string;
} = {
  started: (event) => `  started  ${event.command}\n`,
  again: (event) =>
    `  waiting  ${event.command}: ${event.reason}, so it runs again by itself once the other reads end\n`,
  ended: (event, quiet) => {
    const place = `[${event.done}/${event.total}]`;
    const took = durationText(event.ms);
    const outcome =
      "failure" in event.result
        ? `failed after ${took}\n      ${failureText(event.result.failure)}`
        : `${summaryCount(event.result.summaries)} in ${took}`;
    const output = event.output ?? "";
    const shown = quiet ? (javascriptReadLineIn(output) ?? "") : output;
    const printed = shown.trim() === "" ? "" : `${indented(shown)}\n`;
    return `  ${place} ${event.command}: ${outcome}\n${printed}`;
  },
};

function progressLine(event: ReadProgress, quiet: boolean): string {
  return (
    PROGRESS_LINE[event.kind] as (event: ReadProgress, quiet: boolean) => string
  )(event, quiet);
}

function summaryCount(count: number): string {
  return `${count} summar${count === 1 ? "y" : "ies"}`;
}

function indented(text: string): string {
  return text
    .trimEnd()
    .split("\n")
    .map((line) => `      ${line}`)
    .join("\n");
}

/**
 * Removes the files an earlier `readProjectInto` wrote into `dir`, and
 * the notes beside them, so an entry that fails this time leaves no
 * summaries from last time behind, and one that reads this time leaves
 * no note saying it failed.
 */
export function clearEarlierReads(dir: string): void {
  if (!fs.existsSync(dir)) {
    return;
  }
  for (const name of fs.readdirSync(dir)) {
    if (
      readEntryIndex(name) !== null ||
      readNoteIndex(name) !== null ||
      name === PROJECT_NOTE
    ) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  }
}

/** Returns how many summaries the entry's file has. */
async function runEntry(
  entry: ReadEntry,
  root: string,
  out: string,
  kept: KeptAdapters | undefined,
  quiet: boolean,
): Promise<number> {
  const command = commandFor(entry);
  if (entry.kind === "contract") {
    const spec = path.resolve(root, entry.file);
    kept?.filesRead.note(command, [spec]);
    const summaries = await contract({
      from: entry.from as ContractSource,
      spec,
      output: out,
      quiet,
      projectRoot: root,
    });
    return summaries.length;
  }
  return await extractToOutput({
    ...sourceOf(entry, root),
    frameworks: packSpecsOf(entry, root),
    output: out,
    quiet,
    lang: entry.language as Language,
    allowEmpty: true,
    ...(kept !== undefined
      ? {
          kept,
          onFilesRead: (files) => kept.filesRead.note(command, files),
        }
      : {}),
  });
}

function sourceOf(
  entry: ExtractEntry,
  root: string,
): { dir: string; tsconfig?: string; askedBy: string } {
  return {
    dir: path.resolve(root, entry.dir ?? "."),
    ...(entry.project !== undefined
      ? { tsconfig: path.resolve(root, entry.project) }
      : {}),
    askedBy: root,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
