/**
 * Reads a Rust project into summaries: the routes the packs find, with
 * what each handler takes from the request and what it sends.
 *
 * The facts for the whole project are stated first. The value engine and
 * the packs' readers all ask about them, so nothing else gets the
 * database before `projectRun` is done.
 */

import path from "node:path";

import {
  disambiguateSummaryIds,
  linkCallsToSummaries,
  summaryIdFromParts,
} from "@suss/behavioral-ir";
import { Database } from "@suss/datalog";
import {
  assembleSummary,
  buildUngatedExtractionReport,
  composeUnits,
  createPackTallies,
  createTimer,
  noopTimer,
  runUnreadOf,
  stampServedBeside,
  tallyUnit,
} from "@suss/extractor";
import { stateImplementations } from "@suss/resolution";

import { bindRustProject } from "./factSource.js";
import { emitRustFacts, readRustFiles } from "./facts/modules.js";
import { rustPackRows, rustPackWords } from "./pack.js";
import { rustRouteUnits } from "./routes/routeUnits.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  ExtractionReport,
  ExtractorOptions,
  PackTally,
  RunUnread,
  Timer,
  TimingReport,
} from "@suss/extractor";
import type { UnreadFile } from "./modules.js";
import type { RustPack, RustPackFile } from "./pack.js";
import type { RustRun } from "./paths/bodyPaths.js";
import type { RustProject } from "./project.js";

export interface ExtractRustOptions {
  /** What `discoverRustProject` found. A summary comes only from a file it lists, and every module of its crates is read. */
  readonly project: RustProject;
  readonly packs: readonly RustPack[];
  readonly gapHandling?: ExtractorOptions["gapHandling"];
  readonly onTiming?: (report: TimingReport) => void;
  readonly onExtractionReport?: (report: ExtractionReport) => void;
}

export interface ExtractRustResult {
  readonly summaries: BehavioralSummary[];
  readonly unread: RunUnread;
  /** The files that couldn't be parsed, each with the reason. */
  readonly unreadFiles: readonly UnreadFile[];
}

/** What every step of a run reads. */
interface ProjectRun {
  readonly run: RustRun;
  readonly files: readonly RustPackFile[];
  readonly tallies: Map<string, PackTally>;
}

export async function extractRustProject(
  options: ExtractRustOptions,
): Promise<ExtractRustResult> {
  const { project, packs, onTiming, onExtractionReport } = options;
  const gapHandling = options.gapHandling ?? "permissive";
  const timer = onTiming === undefined ? noopTimer() : createTimer();
  const { run, files, tallies } = await projectRun(options, timer);

  const routes = timer.time("discover", () =>
    rustRouteUnits(files, packs, run, tallies),
  );
  const listed = new Set(
    project.files.map((file) => path.relative(project.root, file.path)),
  );
  const structures = routes.units
    .map(({ structure }) => structure)
    .filter(({ identity }) => listed.has(identity.file));
  for (const { boundaryBinding } of structures) {
    tallyUnit(tallies, boundaryBinding?.recognition);
  }
  const summaries = timer.time("summarize", () => {
    const all = structures.map((structure) =>
      assembleSummary(structure, { gapHandling }),
    );
    for (const { name, otherMethods } of packs) {
      const entries = routes.servedBeside.get(name) ?? [];
      stampServedBeside(all, name, entries, otherMethods);
    }
    identify(all, project.root);
    linkCallsToSummaries(all);
    return composeUnits(all, { gapHandling });
  });

  onExtractionReport?.(
    buildUngatedExtractionReport({
      packs: packs.map((pack) => ({
        name: pack.name,
        version: pack.version ?? null,
        discovers: (pack.routes ?? []).length > 0,
      })),
      tallies,
      filesWalked: files.filter((file) => listed.has(file.displayPath)).length,
      summaries,
    }),
  );
  onTiming?.(timer.report());
  return {
    summaries,
    unread: runUnreadOf({ tallies }),
    unreadFiles: run.read.unread,
  };
}

/** Parses the project, states its facts and binds the readers to them. */
async function projectRun(
  { project, packs }: ExtractRustOptions,
  timer: Timer,
): Promise<ProjectRun> {
  const read = await timer.timeAsync("parse", () => readRustFiles(project));
  const db = new Database();
  timer.time("discover", () => {
    const facts = emitRustFacts(db, project, read, {
      macros: packs.flatMap((pack) => pack.macros ?? []),
    });
    stateImplementations(db);
    bindRustProject(db, {
      files: read.files,
      facts,
      words: rustPackWords(packs),
      rows: rustPackRows(packs),
    });
  });
  return {
    run: { db, read },
    files: read.files.map((parsed) => ({
      parsed,
      displayPath: path.relative(project.root, parsed.path),
    })),
    tallies: createPackTallies(packs),
  };
}

function identify(summaries: BehavioralSummary[], root: string): void {
  for (const summary of summaries) {
    summary.identity.id = summaryIdFromParts({
      workspace: undefined,
      file: path.relative(root, path.resolve(root, summary.location.file)),
      name: summary.identity.name,
      exportPath: summary.identity.exportPath,
    });
  }
  disambiguateSummaryIds(summaries);
}
