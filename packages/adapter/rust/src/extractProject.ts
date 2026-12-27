/**
 * Reads a Rust project into summaries: the routes the packs find, with
 * what each handler takes from the request and what it sends, and the
 * functions that send a request, with what each one reads of the reply.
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
  wholeRun,
} from "@suss/extractor";
import { stateImplementations } from "@suss/resolution";

import { rustClientUnits } from "./clients/clientUnits.js";
import { bindRustProject } from "./factSource.js";
import { emitRustFacts, readRustFiles } from "./facts/modules.js";
import { rustPackRows, rustPackWords, rustUnreadRouters } from "./pack.js";
import { rustRouteUnits } from "./routes/routeUnits.js";
import { adapterStamp } from "./version.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  ExtractionReport,
  ExtractorOptions,
  PackTally,
  RunUnread,
  Timer,
  TimingReport,
  WholeRunCacheOptions,
} from "@suss/extractor";
import type { RustFilesRead } from "./facts/modules.js";
import type { UnreadFile } from "./modules.js";
import type { RustPack, RustPackFile } from "./pack.js";
import type { RustRun } from "./paths/bodyPaths.js";
import type { RustProject } from "./project.js";

export interface ExtractRustOptions extends WholeRunCacheOptions {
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

/** The project's summaries, from the cache when nothing the last run read has changed. */
export async function extractRustProject(
  options: ExtractRustOptions,
): Promise<ExtractRustResult> {
  const { project, packs, gapHandling, onTiming } = options;
  const timer = onTiming === undefined ? noopTimer() : createTimer();
  const files = project.files.map((file) => file.path);
  const run = await wholeRun(
    options,
    {
      stamp: adapterStamp,
      root: project.root,
      files,
      manifests: project.manifests,
      packs,
      gapHandling,
    },
    timer,
    async () => {
      const reading = await projectRun(options, timer);
      return {
        result: summarized(options, reading, timer),
        keep: readOnly(files, reading.run.read),
      };
    },
  );
  onTiming?.(timer.report());
  return { unreadFiles: [], ...run };
}

/**
 * Whether a run could read each of its files, and none besides `files`.
 * A `#[path]` can lead to a file that the project leaves out, and the
 * cache wouldn't see an edit to that one.
 */
function readOnly(files: readonly string[], read: RustFilesRead): boolean {
  const listed = new Set(files);
  return (
    read.unread.length === 0 && read.files.every(({ path }) => listed.has(path))
  );
}

function summarized(
  { project, packs, onExtractionReport, ...options }: ExtractRustOptions,
  { run, files, tallies }: ProjectRun,
  timer: Timer,
): ExtractRustResult {
  const gapHandling = options.gapHandling ?? "permissive";
  const routes = timer.time("discover", () =>
    rustRouteUnits(files, packs, run, tallies),
  );
  const listed = new Set(
    project.files.map((file) => path.relative(project.root, file.path)),
  );
  const clients = timer.time("discover", () =>
    files
      .filter((file) => listed.has(file.displayPath))
      .flatMap((file) => rustClientUnits(file, packs, run, tallies)),
  );
  const structures = [
    ...routes.units
      .map(({ structure }) => structure)
      .filter(({ identity }) => listed.has(identity.file)),
    ...clients,
  ];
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
  return {
    summaries,
    unread: runUnreadOf({
      tallies,
      registrationsUnread: rustUnreadRouters(
        files.filter(
          ({ parsed, displayPath }) =>
            parsed.testCode === null && listed.has(displayPath),
        ),
        packs,
        run.db,
      ),
    }),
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
