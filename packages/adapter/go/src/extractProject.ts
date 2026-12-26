/**
 * Reads a Go project into summaries: the routes the packs find, with what
 * each handler sends, the requests the project's functions send, and
 * every function that those and the program's startup code reach.
 *
 * The facts for the whole project are stated first, and which types
 * implement each interface comes right after them. Every question depends
 * on both, so nothing else gets the database before `projectRun` is done.
 */

import path from "node:path";

import {
  disambiguateSummaryIds,
  linkCallsToSummaries,
  summaryIdFromParts,
  unfollowedCallGap,
} from "@suss/behavioral-ir";
import { Database } from "@suss/datalog";
import {
  assembleSummary,
  buildUngatedExtractionReport,
  composeUnits,
  createPackTallies,
  createTimer,
  noopTimer,
  reachedUnits,
  runUnreadOf,
  stampServedBeside,
  tallyUnit,
  wholeRun,
} from "@suss/extractor";
import { reachedBodies, stateImplementations } from "@suss/resolution";

import { goClientUnits } from "./clientCalls.js";
import { goRouteUnits } from "./discovery.js";
import { bindGoProject } from "./factSource.js";
import { emitGoFacts, readGoFiles } from "./facts/modules.js";
import { nodeKey } from "./facts/names.js";
import { goReachedCode } from "./reach/goReachedCode.js";
import { startingBodies } from "./reach/startingBodies.js";
import { goResponseBranches } from "./responses.js";
import { GO_ENVIRONMENT } from "./stdlib/dispatch.js";
import { adapterStamp } from "./version.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  ExtractionReport,
  ExtractorOptions,
  PackTally,
  RawCodeStructure,
  ReachedCode,
  ReachedUnit,
  ReachRoot,
  RunUnread,
  Timer,
  TimingReport,
  WholeRunCacheOptions,
} from "@suss/extractor";
import type {
  GoRoutePack,
  GoRouteUnit,
  GoRouteUnits,
  GoWrapperUnit,
} from "./discovery.js";
import type { UnreadGoFile } from "./facts/modules.js";
import type { GoPackFile } from "./pack.js";
import type { GoRun } from "./paths/bodyPaths.js";
import type { GoProject } from "./project.js";
import type { GoResponsePatterns } from "./terminals.js";

/** A Go pack as a run reads it: its routes, its requests and effects, and how a handler sends a response. */
export type GoProjectPack = GoRoutePack & Partial<GoResponsePatterns>;

export interface ExtractGoOptions extends WholeRunCacheOptions {
  /** The files to read, as `discoverGoProject` lists them. */
  readonly project: GoProject;
  readonly packs: readonly GoProjectPack[];
  readonly gapHandling?: ExtractorOptions["gapHandling"];
  readonly onTiming?: (report: TimingReport) => void;
  readonly onExtractionReport?: (report: ExtractionReport) => void;
}

export interface ExtractGoResult {
  readonly summaries: BehavioralSummary[];
  readonly unread: RunUnread;
  /** The files that couldn't be parsed, each with the reason. */
  readonly unreadFiles: readonly UnreadGoFile[];
}

/** What every step of a run reads. */
interface ProjectRun {
  readonly run: GoRun;
  readonly files: readonly GoPackFile[];
  readonly packs: readonly GoProjectPack[];
  readonly tallies: Map<string, PackTally>;
}

/** The project's summaries, from the cache when nothing the last run read has changed. */
export async function extractGoProject(
  options: ExtractGoOptions,
): Promise<ExtractGoResult> {
  const { project, packs, gapHandling, onTiming } = options;
  const timer = onTiming === undefined ? noopTimer() : createTimer();
  const run = await wholeRun(
    options,
    {
      stamp: adapterStamp,
      root: project.root,
      files: project.files.map((file) => file.path),
      manifests: manifestsOf(project),
      packs,
      gapHandling,
    },
    timer,
    async () => {
      const result = await readWhole(options, timer);
      return { result, keep: result.unreadFiles.length === 0 };
    },
  );
  onTiming?.(timer.report());
  return { unreadFiles: [], ...run };
}

/** Each go.mod the project has, and its go.work. */
function manifestsOf({ modules, workspace }: GoProject): string[] {
  return [
    ...modules.map((module) => path.join(module.root, "go.mod")),
    ...(workspace === null ? [] : [workspace.file]),
  ];
}

async function readWhole(
  options: ExtractGoOptions,
  timer: Timer,
): Promise<ExtractGoResult> {
  const { project, onExtractionReport } = options;
  const gapHandling = options.gapHandling ?? "permissive";
  const reading = await projectRun(options, timer);
  const { run, files, packs, tallies } = reading;
  const code = goReachedCode(run, files, {
    packs: [GO_ENVIRONMENT, ...packs],
    tallies,
  });

  const found = timer.time("discover", () => {
    const routes = goRouteUnits(files, packs, run.db);
    return { routes, starts: startsOf(routes, reading, code) };
  });
  const reached = timer.time("summarize", () =>
    reachedUnits(code, found.starts.roots),
  );
  const summaries = timer.time("summarize", () => {
    const all = summariesOf(reached, found.starts, gapHandling);
    for (const { name } of packs) {
      stampServedBeside(all, name, found.routes.servedBeside.get(name) ?? []);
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
        discovers:
          (pack.routes ?? []).length > 0 ||
          (pack.requestRecognizers ?? []).length > 0,
      })),
      tallies,
      filesWalked: files.length,
      summaries,
    }),
  );
  return {
    summaries,
    unread: runUnreadOf({ tallies }),
    unreadFiles: run.read.unread,
  };
}

/** Parses the project, states its facts and binds the readers to them. */
async function projectRun(
  { project, packs }: ExtractGoOptions,
  timer: Timer,
): Promise<ProjectRun> {
  const read = await timer.timeAsync("parse", () => readGoFiles(project));
  const db = new Database();
  const facts = timer.time("discover", () => {
    const stated = emitGoFacts(db, project, read);
    stateImplementations(db);
    bindGoProject(db, { files: read.files, facts: stated });
    return stated;
  });
  return {
    run: { db, facts, read },
    files: read.files.map((parsed) => ({
      parsed,
      displayPath: path.relative(project.root, parsed.path),
    })),
    packs,
    tallies: createPackTallies(packs),
  };
}

/** Where the walk starts, and the units it can't start at. */
interface Starts {
  readonly roots: readonly ReachRoot[];
  /** Routes whose handler is no function the run read. */
  readonly withoutBody: readonly RawCodeStructure[];
  /** The identities of the units that are test code. */
  readonly inTests: ReadonlySet<RawCodeStructure["identity"]>;
}

function startsOf(
  routes: GoRouteUnits,
  reading: ProjectRun,
  code: ReachedCode,
): Starts {
  const { run, files, packs, tallies } = reading;
  const units = [...routes.routes, ...routes.wrappers];
  const pathOf = new Map(
    files.map(({ parsed, displayPath }) => [displayPath, parsed.path]),
  );
  const handling = units.flatMap((unit) => {
    const file = pathOf.get(unit.structure.identity.file);
    return unit.fn === null || file === undefined
      ? []
      : [{ body: nodeKey(file, unit.fn), unit, file }];
  });
  const startup = startingBodies(run.read.files, run.db);
  // Reading responses asks about one call or value at a time, so the
  // rules answer for everything the handlers reach before it starts.
  code.askAhead?.([
    ...reachedBodies(run.db, [
      ...startup,
      ...handling.map(({ body }) => body),
    ]).keys(),
  ]);
  const handlers = handling.map(
    ({ body, unit, file }): ReachRoot => ({
      body,
      units: [withResponses(unit, file, run)],
    }),
  );
  const clients = files.flatMap((file) =>
    goClientUnits(file, packs, run, { tallies }).map(
      (structure): ReachRoot => ({
        body: keyOfSpan(file.parsed.path, structure),
        units: [structure],
      }),
    ),
  );
  for (const structure of [
    ...units.map((unit) => unit.structure),
    ...clients.flatMap((client) => client.units),
  ]) {
    tallyUnit(tallies, structure.boundaryBinding?.recognition);
  }
  return {
    roots: [
      ...startup.map((body) => ({ body, units: [] })),
      ...handlers,
      ...clients,
    ],
    withoutBody: units
      .filter((unit) => unit.fn === null)
      .map((unit) => unit.structure),
    inTests: new Set(
      units
        .filter((unit) => unit.inTests)
        .map((unit) => unit.structure.identity),
    ),
  };
}

function sendsResponses(
  pack: GoProjectPack,
): pack is GoProjectPack & GoResponsePatterns {
  return pack.terminals !== undefined;
}

/** A handler's unit with a branch for each path to a response, when its pack says how the library sends one. */
function withResponses(
  unit: GoRouteUnit | GoWrapperUnit,
  file: string,
  run: GoRun,
): RawCodeStructure {
  const { structure, fn, pack } = unit;
  const read =
    fn === null || !sendsResponses(pack)
      ? null
      : goResponseBranches(fn, {
          run,
          file,
          // The reads of helpers are kept by this object, so a copy of it
          // would have every unit read the same helpers again.
          patterns: pack,
          parameters: structure.parameters,
          ...("next" in unit
            ? { next: unit.next, isListed: unit.next === null }
            : {}),
        });
  return read === null
    ? structure
    : {
        ...structure,
        branches: read.branches,
        unmatchedReturns: read.unmatchedReturns,
      };
}

/** The key of the function a client unit is on, which its span gives. */
function keyOfSpan(file: string, { identity }: RawCodeStructure): string {
  return `${file}:${identity.span?.start}-${identity.span?.end}`;
}

function summariesOf(
  reached: readonly ReachedUnit[],
  { withoutBody, inTests }: Starts,
  gapHandling: ExtractorOptions["gapHandling"],
): BehavioralSummary[] {
  const units = [
    ...reached,
    ...withoutBody.map((structure) => ({ structure, stops: [] })),
  ];
  return units.map(({ structure, stops }) => {
    const summary = assembleSummary(structure, { gapHandling });
    if (gapHandling !== "silent") {
      summary.gaps.push(...stops.map(unfollowedCallGap));
    }
    if (inTests.has(structure.identity)) {
      summary.location.inTests = true;
    }
    return summary;
  });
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
