import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  summaryIdentifier,
  UNREAD_FINDING_WORDS,
  unreadLine,
  wrapperIndex,
} from "@suss/behavioral-ir";
import {
  applySuppressions,
  boundaryCollisions,
  boundaryKeyOf,
  changesSince,
  changesWithin,
  checkAll,
  checkPair,
  confidenceOf,
  countCompared,
  countFindings,
  countsForThreshold,
  deploymentName,
  findingDeployments,
  findingIdentity,
  findingRuleBoundaryKey,
  groupBySharedCause,
  mergedSideOf,
  normalizedDescription,
  readSiteField,
  SEVERITIES,
  settleFindings,
  summaryWithDefinitionsInlined,
  touchedByChange,
} from "@suss/checker";
import {
  applyIntentSuppressions,
  checkIntentAgreement,
} from "@suss/checker-intent";
import { loadIntentDirectory } from "@suss/contract-intent";
import { distinctTsconfigProblems } from "@suss/extractor";
import { labelWithDetail } from "@suss/ir-core";

import {
  checkOutcome,
  emptyProjectFinding,
  exitCodeOf,
} from "./checkOutcome.js";
import {
  atConfidence,
  type ConfidenceFilter,
  leftOutLine,
} from "./confidenceFilter.js";
import { coveringTestLookup } from "./coveringTests.js";
import { feedbackAfterFindings, feedbackFor } from "./feedback/feedbackFor.js";
import { behaviorDiffText } from "./inspect.js";
import { languageOfFile } from "./language.js";
import { recordsUnfollowedCall } from "./map/mapReach.js";
import { notReadLines, renderNotRead } from "./notRead.js";
import {
  readEntryIndex,
  readOutputName,
  readProjectFile,
  unreadArtifacts,
} from "./projectFile.js";
import { commandFor, withFolderOfTsconfig } from "./projectRead.js";
import { readSummaries } from "./summaryFile.js";
import {
  isExtractNote,
  summaryFilesAmong,
  unreadRecordOf,
} from "./summaryFolder.js";
import { loadSuppressionsOrEmpty } from "./suppressionsLoader.js";
import {
  uncheckedStoresHeading,
  uncheckedStoreText,
} from "./uncheckedStoreText.js";
import {
  unreadRouteGroupText,
  unreadRoutesHeading,
} from "./unreadRouteText.js";
import { UsageError } from "./usageError.js";

import type {
  BehavioralSummary,
  Finding,
  FindingCause,
  RunFinding,
  RunFindingKind,
  UnreadFindingWords,
  UnreadKind,
  UnreadPart,
  UnreadPartOf,
  UnreadRecord,
} from "@suss/behavioral-ir";
import type {
  BoundaryCollision,
  CauseGroup,
  ChangeScope,
  ChangesSince,
  CheckAllResult,
  CheckedRun,
  ComparedCounts,
  ComparedPair,
  FindingCounts,
  SuppressionRule,
  UncheckedContract,
  UncheckedField,
  UncheckedRead,
  UncheckedRoute,
  UnreadRouteGroup,
} from "@suss/checker";
import type { CheckIntentResult, IntentFinding } from "@suss/checker-intent";
import type { BaseRevision } from "./checkBase.js";
import type { CheckOutcome } from "./checkOutcome.js";

export type FailOn = "error" | "warning" | "info" | "none";

/** Which `.sussignore` a run applies. */
export interface SuppressionOptions {
  /** A .sussignore file to use instead of the one found by searching. */
  sussignore?: string;
  /** Skip every .sussignore, including one the search would find. */
  noSuppressions?: boolean;
  /**
   * The project the summaries were read from, for a caller that knows it.
   * The search starts here, since the summaries may be in a temporary
   * folder that is nowhere near the project's `.sussignore`.
   */
  projectRoot?: string;
  /** The folder the command ran in, when this process runs in another one. */
  cwd?: string;
}

export interface CheckOptions extends SuppressionOptions {
  providerFile: string;
  consumerFile: string;
  json?: boolean;
  output?: string;
  failOn?: FailOn;
  /** `high` leaves the low-confidence findings out of the report and the exit code. */
  confidence?: ConfidenceFilter;
  /** Print every finding and every list instead of the collapsed report. */
  all?: boolean;
  /**
   * Let a run that compared nothing exit 0. Without it, the run fails.
   *
   * A run that pairs no boundary has no findings, and passing it would
   * hide that suss could not see enough of the code to compare anything.
   * `extract` takes the same option for the same reason. A two-file
   * `check` compares nothing when either file has no summaries in it.
   */
  allowEmpty?: boolean;
}

export interface CheckDirOptions extends SuppressionOptions {
  dir: string;
  json?: boolean;
  output?: string;
  failOn?: FailOn;
  /** `high` leaves the low-confidence findings out of the report and the exit code. */
  confidence?: ConfidenceFilter;
  all?: boolean;
  /** Let a run that compared nothing exit 0. See CheckOptions. */
  allowEmpty?: boolean;
  /**
   * Exit non-zero when more boundaries went unpaired than this allows,
   * as a count ("25") or a share of all boundaries ("50%"). Without it, a
   * run that pairs three boundaries out of hundreds looks the same as
   * one that paired everything.
   */
  failOnUnpaired?: string;
  /**
   * Exit non-zero when a file in the directory could not be read as
   * summaries. Without it, a truncated or malformed file is skipped and
   * the run can still pass.
   */
  failOnUnreadable?: boolean;
  /**
   * A directory of intent docs the team wrote (`*.intent` and `*.prd`).
   * When set, each boundary intent is compared with the code summaries
   * in `dir`, and the result gains an `intent` section.
   */
  intent?: string;
  /**
   * A directory of summaries from an earlier run. When set, the report
   * narrows to what changed since then: the findings that are new, the
   * ones that went away, and the boundaries the code changed at. The
   * run fails only on new findings.
   */
  since?: string;
  /**
   * The paths a change edited, relative to the repository or the
   * project. With `since`, the new and resolved findings narrow to the
   * ones the change touched, as `changesWithin` decides.
   */
  changedFiles?: readonly string[];
  /** The git revision `since` was read from, when `check --base` read it. */
  base?: BaseRevision;
}

export interface CheckResult {
  findings: Finding[];
  /** Problems with the run itself, present only when there were any. */
  run?: RunFinding[];
  /**
   * The intent findings and which intents were checked or left
   * unchecked, present only when --intent was passed.
   */
  intent?: CheckIntentResult;
  hasErrors: boolean;
  /** How the run ended, which decides the exit code. */
  outcome: CheckOutcome;
}

export function check(options: CheckOptions): CheckResult {
  const providerSummaries = readSummaryPair(options.providerFile);
  const consumerSummaries = readSummaryPair(options.consumerFile);

  const rawFindings: Finding[] = [];
  const wrappers = wrapperIndex(providerSummaries);
  for (const provider of providerSummaries) {
    for (const consumer of consumerSummaries) {
      rawFindings.push(...checkPair(provider, consumer, wrappers));
    }
  }

  const suppressions = loadSuppressionsForOptions(options, process.cwd());
  const findings = applySuppressions(
    settleFindings(rawFindings, [...providerSummaries, ...consumerSummaries]),
    suppressions,
  );

  const run =
    options.allowEmpty === true
      ? []
      : twoFileRunFindings([
          { file: options.providerFile, summaries: providerSummaries },
          { file: options.consumerFile, summaries: consumerSummaries },
        ]);
  return emitFindings(findings, run, options);
}

/**
 * The report for a bare `check` in a project where no pack matched, so
 * nothing was extracted. A project suss does not cover gets one line and
 * passes. `--allow-empty` does not apply, because no read ran.
 */
export function checkEmptyProject(
  root: string,
  options: { json?: boolean; output?: string },
): CheckResult {
  const finding = emptyProjectFinding(root);
  writeReport(renderEmptyProject(finding, options.json), options.output);

  const outcome = checkOutcome(false, [finding]);
  return {
    findings: [],
    run: [finding],
    hasErrors: exitCodeOf(outcome) !== 0,
    outcome,
  };
}

function renderEmptyProject(
  finding: RunFinding,
  json: boolean | undefined,
): string {
  if (json === true) {
    return `${JSON.stringify({ findings: [], run: [finding] }, null, 2)}\n`;
  }

  if (finding.kind === "notCovered") {
    return `${finding.description}\n`;
  }
  return renderRunFindings([finding]).trimStart();
}

/**
 * A parser of the bare findings array keeps working on every run that
 * compared something. A run that compared nothing fails, and the object
 * gives its `nothingPaired` finding somewhere to go.
 */
function twoFileJson(
  findings: Finding[],
  run: RunFinding[],
): Finding[] | { findings: Finding[]; run: RunFinding[] } {
  return run.length === 0 ? findings : { findings, run };
}

/**
 * A `nothingPaired` finding when one of the two files has no summaries,
 * since every provider in the first is compared with every consumer in
 * the second and an empty side leaves nothing to compare.
 */
function twoFileRunFindings(
  sides: ReadonlyArray<{ file: string; summaries: readonly unknown[] }>,
): RunFinding[] {
  const empty = sides.filter((side) => side.summaries.length === 0);
  if (empty.length === 0) {
    return [];
  }
  return [
    {
      kind: "nothingPaired",
      severity: "error",
      description: `${empty.map((side) => side.file).join(" and ")} ${empty.length === 1 ? "has" : "have"} no summaries in it. suss didn't compare anything.`,
      remedy:
        "Check that the extract or contract that wrote the file found what you expected. " +
        "Run `suss extract --explain` with the same packs to see how far each pack got. " +
        "Pass --allow-empty when an empty side is expected.\n" +
        feedbackFor("support-request").offer,
    },
  ];
}

function loadSuppressionsForOptions(
  options: SuppressionOptions,
  summariesDir: string,
): SuppressionRule[] {
  if (options.noSuppressions === true) {
    return [];
  }

  const { sussignore: overridePath, projectRoot } = options;
  const search =
    projectRoot === undefined
      ? { searchDir: summariesDir, nextStart: options.cwd ?? process.cwd() }
      : { searchDir: projectRoot };
  // An invalid rule is the user's to fix, so it can't read as a crash in suss.
  return attempt(() => loadSuppressionsOrEmpty({ overridePath, ...search }));
}

/** Everything one pass over a directory of summaries produced. */
export interface CheckedDirectory {
  summaries: BehavioralSummary[];
  /** The file each summary came from. */
  sourceFile: Map<BehavioralSummary, string>;
  /** Files in the directory that could not be read as summaries, each with the reason. */
  skipped: string[];
  /** The checker's result, with suppressions already applied. */
  result: CheckAllResult;
  suppressions: SuppressionRule[];
  /** Every part of the run the notes in this directory say was not read. */
  unread: UnreadRecord;
}

/**
 * The run finding each kind of part makes, in the order the report lists
 * them. Each is a warning, so the rest of the run is still checked and a
 * run that paired it passes with this beside it. The other kinds show in
 * the "Not read" block and change no exit code.
 */
const RUN_FINDING_OF_PART: Readonly<Record<UnreadKind, FindingPart | null>> = {
  readFailed: "readFailed",
  packNeedsConfig: "packNeedsConfig",
  packPathMissing: "packPathMissing",
  tsconfigPartlyRead: "tsconfigPartlyRead",
  javascriptLeftOut: null,
  loadedFilesLeftOut: null,
  fileSkipped: null,
  functionThrew: null,
  exportsUnread: null,
  packThrew: null,
  helperUnmatched: null,
  registrationUnread: null,
  handlerNotFound: null,
  submoduleNotCheckedOut: null,
  projectNotRead: null,
  projectNoPackRead: null,
  sourceOutsideProjects: null,
  folderLeftOut: null,
  formatNotRead: null,
  testFilesNotRead: null,
  sourceNotRead: null,
  libraryWithoutPack: null,
  manifestReadInPart: null,
  contractUnread: null,
  servedBeside: null,
  routeUnread: null,
  packStatesNothing: null,
  entryNotRead: null,
};

type FindingPart = keyof typeof UNREAD_FINDING_WORDS & RunFindingKind;

/**
 * The run findings the record makes. Two reads under one tsconfig each
 * record its problem, and it is reported once, as before the record.
 */
export function unreadRunFindings(record: UnreadRecord): RunFinding[] {
  const order = Object.values(RUN_FINDING_OF_PART).filter(
    (kind): kind is FindingPart => kind !== null,
  );
  const parts = [
    ...record.filter((part) => part.kind !== "tsconfigPartlyRead"),
    ...distinctTsconfigProblems(
      record.filter(
        (part): part is UnreadPartOf<"tsconfigPartlyRead"> =>
          part.kind === "tsconfigPartlyRead",
      ),
    ),
  ];
  return order.flatMap((kind) =>
    parts
      .filter((part) => part.kind === kind)
      .map((part) => ({
        kind,
        severity: "warning" as const,
        ...findingWordsOf(kind, part),
      })),
  );
}

function findingWordsOf(
  kind: FindingPart,
  part: UnreadPart,
): UnreadFindingWords {
  const worder = UNREAD_FINDING_WORDS[kind] as (
    one: UnreadPart,
  ) => UnreadFindingWords;
  const words = worder(part);
  if (part.kind !== "readFailed" || part.remedy !== undefined) {
    return words;
  }
  return {
    ...words,
    remedy: `${words.remedy}\n${feedbackFor("crash").offer}`,
  };
}

/**
 * A `contractUnpaired` note for each contract document with operations
 * the run compared with nothing. It is info, because suss cannot tell
 * whether code it didn't read serves them.
 */
function unpairedContractFindings(
  contracts: readonly UncheckedContract[],
): RunFinding[] {
  return contracts.map((contract) => {
    const prefix = `${contract.source}:`;
    const file = contract.document.startsWith(prefix)
      ? contract.document.slice(prefix.length)
      : contract.document;
    return {
      kind: "contractUnpaired",
      severity: "info",
      ...UNPAIRED_CONTRACT_WORDS[contract.reason](file, contract),
    };
  });
}

const operationCount = (count: number): string =>
  count === 1 ? "1 operation" : `${count} operations`;

const UNPAIRED_CONTRACT_WORDS: Readonly<
  Record<
    UncheckedContract["reason"],
    (
      file: string,
      contract: UncheckedContract,
    ) => { description: string; remedy: string }
  >
> = {
  notServedOrCalled: (file, contract) => ({
    description: `${file} declares ${operationCount(contract.operations)}, and suss didn't read anything that serves or calls any of them. suss didn't compare anything with it. It is the contract either of a service this code calls in a way suss does not read, or of a server suss could not read, so none of its operations is reported as unimplemented.`,
    remedy:
      "If this code calls that service, for example through a client generated from the document, there is nothing to do. suss does not read calls made that way yet. " +
      "If this code serves the document, run `suss extract --explain` to see how far each pack got in reading the handlers.",
  }),
  serverNotRead: (file, contract) => ({
    description: servedElsewhere(file, contract, "didn't read"),
    remedy:
      "The notes on what suss didn't read say how to have it read. Once that code is read, suss compares these operations too.",
  }),
  routerNotFollowed: (file, contract) => ({
    description: servedElsewhere(file, contract, "couldn't follow"),
    remedy:
      "If the code behind that call adds these routes, there is nothing to do. If it doesn't, nothing in this code serves them.",
  }),
};

/** One of the places that could serve the operations, and how many more there are. */
function servedElsewhere(
  file: string,
  { operations, notRead = [] }: UncheckedContract,
  verb: "didn't read" | "couldn't follow",
): string {
  const [first = "all of the server's code", ...others] = notRead;
  const more =
    others.length === 0
      ? ""
      : ` There ${others.length === 1 ? "is 1 other" : `are ${others.length} others`} like it.`;
  const theyAre = operations === 1 ? "It may be" : "They may be";
  const notReported = operations === 1 ? "it isn't" : "they aren't";
  return `${file} declares ${operationCount(operations)} that suss didn't find any code for, and suss ${verb} ${first}.${more} ${theyAre} served there, so ${notReported} reported as unimplemented.`;
}

/**
 * Reads a directory of summaries and runs every pass over it.
 *
 * `suss check --dir` and `suss check --at` both call this, so a run
 * scoped with `--at` filters the full run's result and cannot disagree
 * with it.
 */
export function checkDirectory(
  options: SuppressionOptions & {
    dir: string;
    /** Rules already loaded, which take the place of the search. */
    suppressions?: SuppressionRule[];
  },
): CheckedDirectory {
  const resolved = path.resolve(options.dir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new UsageError(
      `No directory at ${resolved}. Pass the folder holding the summary files you wrote with \`suss extract -o\`.`,
    );
  }

  const entries = fs.readdirSync(resolved);
  const files = summaryFilesAmong(entries);
  const notes = entries.filter(isExtractNote);
  if (files.length === 0) {
    throw new UsageError(
      `${resolved} has no JSON files in it. Write summaries there first, for example: suss extract -p tsconfig.json -f express -o ${path.join(options.dir, "api.json")}`,
    );
  }

  const { summaries, sourceFile, skipped, rawResult, unread } = checkedFiles(
    resolved,
    files,
    notes,
  );

  if (skipped.length === files.length) {
    throw new UsageError(
      `None of the JSON files in ${resolved} is a summaries file:\n${listOfSkipped(skipped)}`,
    );
  }

  if (skipped.length > 0) {
    process.stderr.write(
      `Skipped ${skipped.length} file${skipped.length === 1 ? "" : "s"} in ${resolved} that suss could not read as summaries:\n${listOfSkipped(skipped)}\n`,
    );
  }

  const suppressions =
    options.suppressions ?? loadSuppressionsForOptions(options, resolved);
  return {
    summaries,
    sourceFile,
    skipped,
    result: {
      ...rawResult,
      findings: applySuppressions(rawResult.findings, suppressions),
    },
    suppressions,
    unread,
  };
}

interface CheckedFiles {
  summaries: BehavioralSummary[];
  /** Lets a caller report a boundary that two files both claim to provide. */
  sourceFile: Map<BehavioralSummary, string>;
  skipped: string[];
  /** The checker's result before any `.sussignore` rule. */
  rawResult: CheckAllResult;
  unread: UnreadRecord;
}

/**
 * The folders read most recently, by the name and content of every file
 * in them. A process that compares each read with the one before it
 * reads the earlier folder a second time, often after it was renamed or
 * copied, and a large project's files take about half a second each to
 * parse and check. Hashing one takes a tenth of that. A file's stamp
 * would be cheaper, and a same-size rewrite within the file system's
 * timestamp resolution would leave it unchanged.
 */
const checkedFolders = new Map<string, CheckedFiles>();
const FOLDERS_KEPT = 2;

function checkedFiles(
  dir: string,
  files: readonly string[],
  notes: readonly string[],
): CheckedFiles {
  // The hash streams through each file, so a file larger than one string
  // is still recognised, and parsing reads it a second time on a miss.
  const reads = files.map((file) => hashFolderFile(dir, file));
  const key = folderIdentity([
    ...reads,
    ...notes.map((note) => hashFolderFile(dir, note)),
  ]);
  const known = key === null ? undefined : checkedFolders.get(key);
  if (key !== null && known !== undefined) {
    checkedFolders.delete(key);
    checkedFolders.set(key, known);
    return known;
  }
  const checked = readAndCheck(dir, reads, notes);
  if (key !== null) {
    checkedFolders.set(key, checked);
    for (const stale of [...checkedFolders.keys()].slice(0, -FOLDERS_KEPT)) {
      checkedFolders.delete(stale);
    }
  }
  return checked;
}

/** One file of a summaries folder: a hash of its content, or why it could not be read. */
type FolderFile =
  | { file: string; digest: string }
  | { file: string; error: unknown };

const HASH_CHUNK_BYTES = 4 * 1024 * 1024;

function hashFolderFile(dir: string, file: string): FolderFile {
  let fd: number | null = null;
  try {
    fd = fs.openSync(path.join(dir, file), "r");
    const hash = createHash("sha1");
    const chunk = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    for (
      let read = fs.readSync(fd, chunk, 0, HASH_CHUNK_BYTES, null);
      read > 0;
      read = fs.readSync(fd, chunk, 0, HASH_CHUNK_BYTES, null)
    ) {
      hash.update(chunk.subarray(0, read));
    }
    return { file, digest: hash.digest("hex") };
  } catch (error) {
    return { file, error };
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
    }
  }
}

/** Null when a file cannot be read, so nothing is remembered. */
function folderIdentity(reads: readonly FolderFile[]): string | null {
  const parts: string[] = [];
  for (const read of reads) {
    if (!("digest" in read)) {
      return null;
    }
    parts.push(`${read.file}\0${read.digest}`);
  }
  return parts.join("\n");
}

function readAndCheck(
  dir: string,
  reads: readonly FolderFile[],
  notes: readonly string[],
): CheckedFiles {
  const summaries: BehavioralSummary[] = [];
  const sourceFile = new Map<BehavioralSummary, string>();
  const skipped: string[] = [];
  for (const one of reads) {
    const read = summariesOf(dir, one);
    if (!Array.isArray(read)) {
      // Other JSON ends up in a summaries folder, most often a report
      // written next to the summaries. Name the file and check the rest.
      skipped.push(`${one.file}: ${reasonOf(read.error)}`);
      continue;
    }

    for (const summary of read) {
      summaries.push(summary);
      sourceFile.set(summary, one.file);
    }
  }
  const unread = unreadRecordOf(dir, notes);
  return {
    summaries,
    sourceFile,
    skipped,
    rawResult: checkAll(summaries, { unread }),
    unread,
  };
}

function summariesOf(
  dir: string,
  one: FolderFile,
): BehavioralSummary[] | { error: unknown } {
  if (!("digest" in one)) {
    return one;
  }

  try {
    return summariesForChecking(path.resolve(dir, one.file));
  } catch (error) {
    return { error };
  }
}

export function checkDir(options: CheckDirOptions): CheckResult & {
  result: CheckAllResult;
  collisions: BoundaryCollision[];
  /** What moved since the earlier run, when `since` was given. */
  since?: SinceReport;
} {
  if (options.since !== undefined && options.intent !== undefined) {
    throw new UsageError(
      "--since reports what changed between two runs and --intent scores the code against your intent docs, so they cannot run together. Run them one at a time.",
    );
  }

  if (options.changedFiles !== undefined && options.since === undefined) {
    throw new UsageError(CHANGED_FILES_NEED_SINCE);
  }

  const {
    summaries: allSummaries,
    sourceFile,
    skipped,
    result: unfiltered,
    suppressions,
    unread,
  } = checkDirectory(options);

  const since =
    options.since === undefined
      ? null
      : sinceAtConfidence(
          compareWithEarlierRun(
            options.since,
            options,
            { summaries: allSummaries, findings: unfiltered.findings },
            suppressions,
          ),
          options.confidence,
        );
  const result = {
    ...unfiltered,
    findings: atConfidence(unfiltered.findings, options.confidence),
  };
  // With --since, the report is about the new findings only, and so is
  // the exit code.
  const reported = since === null ? result.findings : since.added;
  const leftOut =
    since === null
      ? unfiltered.findings.length - result.findings.length
      : since.leftOut.added;

  // Intent findings have their own type, so they get their own section
  // of the report. The same .sussignore rules apply to both lists.
  const intent = runIntentPass(options.intent, allSummaries, suppressions);

  const collisions = boundaryCollisions(
    [...sourceFile].map(([summary, file]) => ({ summary, file })),
  );

  const runtimeNamedCrossings = countRuntimeNamedCrossings(allSummaries);
  const summariesWithGaps = countSummariesWithGaps(allSummaries);
  // Checking a boundary against an intent doc counts as a comparison, so
  // provider summaries checked only against intent are not an empty run.
  const comparedIntent = (intent?.checked.length ?? 0) > 0;
  const run = [
    ...runFindings(
      options.allowEmpty !== true && !comparedIntent,
      allSummaries,
      result,
    ),
    ...unreadRunFindings(unread),
    ...unreadableFindings(options.failOnUnreadable === true, skipped),
    ...unpairedFindings(options.failOnUnpaired, result),
    ...unpairedContractFindings(result.unchecked.contracts),
  ];
  const notRead = notReadLines(unread);

  const rest = {
    counts: {
      findings: countFindings(reported),
      compared: countCompared(result),
      leftOut,
    },
    run,
    unread: unread.map((part) => ({ part, line: unreadLine(part) })),
    intent,
    pairs: result.pairs,
    unmatched: result.unmatched,
    unchecked: result.unchecked,
    skipped,
    runtimeNamedCrossings,
    summariesWithGaps,
    collisions,
  };
  const rendered = (): string => {
    if (options.json) {
      return `${JSON.stringify(since === null ? { findings: withGroupMarks(result.findings), ...rest } : { ...groupsMarkedIn(sinceJson(since)), ...rest }, null, 2)}\n`;
    }

    if (since?.change !== undefined) {
      return renderChange(
        since,
        scopeOf(options),
        run,
        allSummaries,
        result.pairs.length === 0,
      );
    }
    return (
      renderDirHuman(result, scopeOf(options), since, allSummaries) +
      (since === null ? linesOf(leftOutLine(leftOut)) : "") +
      renderRuntimeNamedCrossings(runtimeNamedCrossings) +
      renderGapCoverage(allSummaries) +
      renderCollisions(collisions) +
      renderUnreadArtifacts(sourceFile, result.unmatched) +
      renderIntentSection(intent) +
      renderNotRead(notRead) +
      renderRunFindings(run) +
      renderFeedbackOffer(reported)
    );
  };

  writeReport(rendered(), options.output);

  const failOn = options.failOn ?? "error";
  const outcome = checkOutcome(
    meetsThreshold(reported, failOn) ||
      intentMeetsThreshold(intent?.findings ?? [], failOn),
    run,
  );
  return {
    findings: reported,
    ...(run.length > 0 ? { run } : {}),
    ...(intent !== undefined ? { intent } : {}),
    hasErrors: exitCodeOf(outcome) !== 0,
    outcome,
    result,
    collisions,
    ...(since !== null ? { since } : {}),
  };
}

export const CHANGED_FILES_NEED_SINCE =
  "--changed-files narrows the findings that are new since an earlier run, so it needs --since. Try: suss check --dir .suss/after --since .suss/before --changed-files changed.txt";

/** What moved since an earlier run, for `check --since`. */
export interface SinceReport extends ChangesSince {
  /** The earlier run's directory, resolved. */
  dir: string;
  /** Present when the report narrows to one change, with `--changed-files` or `--base`. */
  change?: ChangeReport;
  /** How many new and resolved findings `--confidence high` left out. */
  leftOut: { added: number; resolved: number };
}

/** The part of a narrowed report that the narrowing left out, and what it narrowed to. */
interface ChangeReport {
  files: string[];
  base: BaseRevision | null;
  addedElsewhere: Finding[];
  resolvedElsewhere: Finding[];
  scope: ChangeScope;
  earlierSummaries: readonly BehavioralSummary[];
}

/**
 * Checks the earlier directory the same way as the later one, with the
 * later one's rules, so a finding a rule accepts counts the same on both
 * sides. The earlier directory may be a temporary one with no
 * `.sussignore` near it.
 */
function compareWithEarlierRun(
  dir: string,
  options: CheckDirOptions,
  later: CheckedRun,
  suppressions: SuppressionRule[],
): Omit<SinceReport, "leftOut"> {
  const earlier = earlierRun(dir, options, suppressions);
  if (options.changedFiles === undefined) {
    return { dir: path.resolve(dir), ...changesSince(earlier, later) };
  }

  const within = changesWithin(earlier, later, options.changedFiles);
  return {
    dir: path.resolve(dir),
    added: within.added,
    resolved: within.resolved,
    changedBoundaries: within.changedBoundaries,
    change: {
      files: within.changedFiles,
      base: options.base ?? null,
      addedElsewhere: within.addedElsewhere,
      resolvedElsewhere: within.resolvedElsewhere,
      scope: within.scope,
      earlierSummaries: earlier.summaries,
    },
  };
}

/**
 * A base revision that had none of the folders the reads cover leaves
 * nothing in its folder, and then everything in the later run is new.
 */
function earlierRun(
  dir: string,
  options: CheckDirOptions,
  suppressions: SuppressionRule[],
): CheckedRun {
  if (options.base !== undefined && !hasSummaryFiles(dir)) {
    return { summaries: [], findings: [] };
  }
  const checked = checkDirectory({ dir, suppressions });
  return { summaries: checked.summaries, findings: checked.result.findings };
}

function hasSummaryFiles(dir: string): boolean {
  return (
    fs.existsSync(dir) && summaryFilesAmong(fs.readdirSync(dir)).length > 0
  );
}

/**
 * The boundary a report says a finding is at. A finding about one read
 * is at a boundary with no label of its own, so it is spelled with the
 * variable, `runtime-config ACCOUNTS_REGION`, the way a changed read is.
 */
function reportedBoundaryKey(finding: Finding): string {
  const read = readSiteField(finding);
  return isReadSite(finding) && read !== null
    ? labelWithDetail(finding.boundary, read)
    : boundaryKeyOf(finding.boundary);
}

/**
 * The `--since` part of the JSON report. Each finding also gets its
 * identity, its boundary key, whether that boundary is one the code
 * changed at, and the `.sussignore` rule that would accept it, so a
 * program acting on the report does not have to work those out. A
 * report narrowed to a change also says which parts of each finding the
 * change touched, and lists the findings it left out.
 */
function sinceJson(since: SinceReport): Record<string, unknown> {
  const changedKeys = new Set(since.changedBoundaries.map((b) => b.key));
  const { change } = since;
  const described = (findings: readonly Finding[]) =>
    findings.map((finding) => {
      const rule = acceptingRule(finding);
      const key = reportedBoundaryKey(finding);
      return {
        ...finding,
        identity: findingIdentity(finding),
        boundaryKey: key,
        atChangedBoundary: changedKeys.has(key),
        ...(change !== undefined
          ? { touchedByChange: touchedByChange(finding, change.scope) }
          : {}),
        ...(rule !== null ? { rule } : {}),
      };
    });
  // With --base the earlier folder is a temporary one, gone by the time
  // anybody reads the report, so the report gives the revision instead.
  return {
    ...(change !== undefined && change.base !== null
      ? { base: change.base }
      : { since: since.dir }),
    ...(change !== undefined ? { changedFiles: change.files } : {}),
    findings: described(since.added),
    resolved: described(since.resolved),
    ...(change !== undefined
      ? {
          addedElsewhere: described(change.addedElsewhere),
          resolvedElsewhere: described(change.resolvedElsewhere),
        }
      : {}),
    changedBoundaries: since.changedBoundaries,
  };
}

/** The `--since` part of the printed report, which takes the place of the full findings list. */
function renderSince(since: SinceReport, scope: ReportScope): string[] {
  const changed = since.changedBoundaries;
  const lines = [
    ...sinceHeading(since),
    changed.length === 0
      ? "  The boundaries didn't change."
      : `  ${changed.length} boundar${changed.length === 1 ? "y" : "ies"} changed: ${changed.map((b) => b.key).join(", ")}`,
    `  ${newFindingsCount(countFindings(since.added))}, ${since.resolved.length} resolved.`,
    ...sinceLeftOutLine(since.leftOut).map((line) => `  ${line}`),
    ...elsewhereLines(since.change),
  ];
  if (since.added.length > 0) {
    lines.push("", renderFindings(since.added, scope).trimEnd());
  }

  if (since.resolved.length > 0) {
    lines.push("", "Resolved:");
    for (const finding of since.resolved) {
      lines.push(`  ${findingInOneLine(finding)}`);
    }
  }
  return lines;
}

/** "2 new findings (1 low confidence)", from the one tally every surface uses. */
function newFindingsCount(counts: FindingCounts): string {
  const said = `${counts.total} new finding${counts.total === 1 ? "" : "s"}`;
  return counts.low > 0 ? `${said} (${counts.low} low confidence)` : said;
}

function sinceLeftOutLine({
  added,
  resolved,
}: SinceReport["leftOut"]): string[] {
  const said = [
    ...(added > 0 ? [`${added} new`] : []),
    ...(resolved > 0 ? [`${resolved} resolved`] : []),
  ];
  return leftOutLine(added + resolved, said.join(" and "));
}

/** The earlier run compared at the confidence the report asks for, so `--since` and `--base` filter as a bare run does. */
function sinceAtConfidence(
  since: Omit<SinceReport, "leftOut">,
  filter: ConfidenceFilter | undefined,
): SinceReport {
  const keep = (findings: readonly Finding[]): Finding[] =>
    atConfidence(findings, filter);
  const added = keep(since.added);
  const resolved = keep(since.resolved);
  return {
    ...since,
    added,
    resolved,
    leftOut: {
      added: since.added.length - added.length,
      resolved: since.resolved.length - resolved.length,
    },
    ...(since.change === undefined
      ? {}
      : {
          change: {
            ...since.change,
            addedElsewhere: keep(since.change.addedElsewhere),
            resolvedElsewhere: keep(since.change.resolvedElsewhere),
          },
        }),
  };
}

/** The `--since` report with its new findings marked by the groups the printed report shows. */
function groupsMarkedIn(
  report: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...report,
    findings: withGroupMarks(report.findings as Finding[]),
  };
}

function linesOf(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `\n${lines.join("\n")}\n`;
}

/** A finding as one line, with the file and line on each side. */
export function findingInOneLine(finding: Finding): string {
  return `${finding.kind} at ${reportedBoundaryKey(finding)}: ${normalizedDescription(finding)} (${sideAt(finding.provider)} and ${sideAt(finding.consumer)})`;
}

/**
 * A report narrowed to one change. The pairing counts and unpaired lists
 * describe the whole repository, which a review of one change has no use
 * for, so they are left out.
 */
function renderChange(
  since: SinceReport,
  scope: ReportScope,
  run: RunFinding[],
  summaries: readonly BehavioralSummary[],
  nothingPaired: boolean,
): string {
  const lines = renderSince(since, scope);
  if (nothingPaired && since.change !== undefined) {
    lines.push(
      ...unitChangeLines(
        since.change.earlierSummaries,
        summaries,
        since.change,
      ),
    );
  }
  return `${lines.join("\n")}\n${renderRunFindings(run)}${renderFeedbackOffer(since.added)}`;
}

/**
 * With nothing paired no finding can be new, so the units that moved are
 * the only account of what the change did.
 */
function unitChangeLines(
  before: readonly BehavioralSummary[],
  after: readonly BehavioralSummary[],
  change: ChangeReport,
): string[] {
  const diff = behaviorDiffText(before, after, change.files);
  if (diff === null) {
    return [
      "",
      "suss didn't pair any boundaries, and every unit behaves the same.",
    ];
  }
  return [
    "",
    "suss didn't pair any boundaries, so these are the units that changed:",
    "",
    diff,
  ];
}

function sinceHeading(since: SinceReport): string[] {
  const change = since.change;
  if (change === undefined) {
    return [`Since ${since.dir}:`];
  }

  const files = `${change.files.length} file${change.files.length === 1 ? "" : "s"} changed`;
  if (change.base === null) {
    return [`Since ${since.dir}, narrowed to what touches the ${files}:`];
  }

  const commit = change.base.commit.slice(0, 7);
  const where = change.base.branchPoint
    ? `${commit}, where this branch left ${change.base.ref}`
    : `${change.base.ref} at ${commit}`;
  return [`Compared with ${where}. ${files}:`];
}

/** How many moved findings the narrowing left out, so leaving them out is never silent. */
function elsewhereLines(change: ChangeReport | undefined): string[] {
  if (change === undefined) {
    return [];
  }
  const added = change.addedElsewhere.length;
  const resolved = change.resolvedElsewhere.length;
  if (added + resolved === 0) {
    return [];
  }
  return [
    `  Left out ${added} new and ${resolved} resolved finding${added + resolved === 1 ? "" : "s"} that don't touch anything the change edited. --json lists them under addedElsewhere and resolvedElsewhere.`,
  ];
}

function sideAt(side: Finding["provider"]): string {
  return `${side.location.file}:${side.location.range.start}`;
}

/**
 * A `nothingPaired` finding when the run paired nothing, including a run
 * over no summaries at all. The run fails because of this finding, so an
 * automated fixer that sees the red exit also gets a reason and a remedy
 * to act on.
 */
function runFindings(
  shouldFail: boolean,
  summaries: readonly BehavioralSummary[],
  result: CheckAllResult,
): RunFinding[] {
  if (!shouldFail || result.pairs.length > 0) {
    return [];
  }
  return [
    summaries.length === 0
      ? nothingReadFinding()
      : {
          kind: "nothingPaired",
          severity: "error",
          description:
            `Read ${summaries.length} ${summaries.length === 1 ? "summary" : "summaries"} and didn't pair anything. ` +
            "Every boundary in this run was missing a provider or a consumer. suss didn't compare anything.",
          remedy:
            "Check that both sides of at least one boundary are in the directory. " +
            "A provider extracted from code needs its consumer extracted too, or its contract read with `suss contract`. " +
            "`suss inspect --dir` over the same files lists the boundaries each side claims, and two spellings of one boundary is the usual cause.\n" +
            feedbackFor("support-request").offer,
        },
  ];
}

function nothingReadFinding(): RunFinding {
  return {
    kind: "nothingPaired",
    severity: "error",
    description:
      "Didn't read any summaries, so there was nothing to pair or compare.",
    remedy:
      "Whatever wrote the summaries didn't recognize anything in what it read. " +
      "Run `suss extract --explain` with the same packs to see how far each pack got. " +
      "The usual cause is a pack that read the files and didn't recognize a boundary in them.\n" +
      feedbackFor("support-request").offer,
  };
}

function unreadableFindings(
  asked: boolean,
  skipped: readonly string[],
): RunFinding[] {
  if (!asked || skipped.length === 0) {
    return [];
  }
  return [
    {
      kind: "unreadableInput",
      severity: "error",
      description:
        `${skipped.length} ${skipped.length === 1 ? "file" : "files"} in the directory could not be read as summaries: ` +
        skipped.join("; "),
      remedy:
        "Fix or remove the files, or write summaries somewhere reports are not written back to. " +
        "A truncated extract output and a report saved into the summaries directory are the usual causes.",
    },
  ];
}

/** "25" allows 25 unpaired boundaries; "50%" allows half of them. */
function unpairedFindings(
  threshold: string | undefined,
  result: CheckAllResult,
): RunFinding[] {
  if (threshold === undefined) {
    return [];
  }

  const match = threshold.match(/^(\d+)(%?)$/);
  if (match === null) {
    throw new UsageError(
      `--fail-on-unpaired takes a count ("25") or a share ("50%"), not "${threshold}".`,
    );
  }

  // Counted by boundary the way the report's first line counts them, so
  // the floor and that line agree on how many went unpaired.
  const coverage = pairingCoverage(result);
  const unpaired = unpairedCount(coverage);
  const total = unpaired + coverage.compared;
  if (total === 0) {
    return [];
  }

  const allowed =
    match[2] === "%" ? (total * Number(match[1])) / 100 : Number(match[1]);
  if (unpaired <= allowed) {
    return [];
  }

  return [
    {
      kind: "mostlyUnpaired",
      severity: "error",
      description:
        `${unpaired} of ${total} boundaries didn't have anything to pair with, over the --fail-on-unpaired floor of ${threshold}. ` +
        `${coverage.compared} paired.`,
      remedy:
        "The unmatched lists in this report say which side each boundary is missing. " +
        "Extract the missing side, read its contract with `suss contract`, or raise the floor if this share is expected.",
    },
  ];
}

function renderRunFindings(findings: readonly RunFinding[]): string {
  if (findings.length === 0) {
    return "";
  }
  return findings
    .map(
      (one) =>
        `\n${one.severity}: ${one.kind}\n  ${one.description}\n  ${one.remedy.replace(/\n/g, "\n  ")}\n`,
    )
    .join("");
}

/**
 * Whether pairing could tell the claiming services apart. It can when the
 * summaries name more than one service, and then a caller outside all of
 * them is compared with none.
 */
type CollisionKind = "namedServices" | "unnamedServices";

const COLLISION_NOTE: Record<CollisionKind, readonly string[]> = {
  namedServices: [
    "  suss tells boundaries apart by method and path, so two services that",
    "  serve the same route share one boundary. A client inside one of these",
    "  services is compared with its own service's route. Any other client",
    "  is compared with neither and gets an ambiguousProvider warning, so",
    "  check it against one service at a time.",
  ],
  unnamedServices: [
    "  suss tells boundaries apart by method and path, so two services that",
    "  serve the same route look like one. These summaries do not say which",
    "  service they came from, so anything compared against these was",
    "  compared against both. Check one service at a time to be sure.",
  ],
};

function collisionKind(collision: BoundaryCollision): CollisionKind {
  return collision.services.length > 1 ? "namedServices" : "unnamedServices";
}

function renderCollisions(
  collisions: ReadonlyArray<BoundaryCollision>,
): string {
  if (collisions.length === 0) {
    return "";
  }
  const readsOf = readsInProjectFile();
  const blocks = (["namedServices", "unnamedServices"] as const).map((kind) =>
    collisionBlock(
      collisions.filter((collision) => collisionKind(collision) === kind),
      COLLISION_NOTE[kind],
      readsOf,
    ),
  );
  return blocks.join("");
}

function collisionBlock(
  collisions: ReadonlyArray<BoundaryCollision>,
  note: readonly string[],
  readsOf: (file: string) => string | null,
): string {
  if (collisions.length === 0) {
    return "";
  }

  const lines = [
    "",
    `${collisions.length} ${collisions.length === 1 ? "boundary is" : "boundaries are"} claimed by more than one file:`,
  ];
  for (const collision of collisions) {
    lines.push(...claimLines(collision, readsOf));
  }
  lines.push("", ...note);
  return `${lines.join("\n")}\n`;
}

/**
 * A numbered file that a bare `check` or `extract --out-dir` wrote is one
 * the user never saw, while they saw the command of the read that wrote
 * it, so the claim is listed by the commands when `suss.json` gives them.
 */
function claimLines(
  collision: BoundaryCollision,
  readsOf: (file: string) => string | null,
): string[] {
  const commands = collision.files.map(readsOf);
  if (commands.some((command) => command === null)) {
    return [`  ${collision.key}  in ${collision.files.join(" and ")}`];
  }
  return [
    `  ${collision.key}  in what each of these reads wrote:`,
    ...commands.map((command) => `    ${command}`),
  ];
}

/** The command of the `suss.json` read that wrote a numbered summaries file, or null for any other file. */
function readsInProjectFile(): (file: string) => string | null {
  const root = process.cwd();
  const project = readProjectFile(root);
  return (file) => {
    const index = readEntryIndex(file);
    if (index === null) {
      return null;
    }
    const entry = project?.read[index];
    if (entry === undefined || readOutputName(index, entry) !== file) {
      return null;
    }
    return commandFor(withFolderOfTsconfig(root, entry));
  };
}

/** Rethrows any error as a UsageError, so the CLI prints its message without a stack trace. */
function attempt<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new UsageError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

function runIntentPass(
  intentDir: string | undefined,
  code: BehavioralSummary[],
  suppressions: SuppressionRule[],
): CheckIntentResult | undefined {
  if (intentDir === undefined) {
    return undefined;
  }
  // A doc that fails to load is the author's to fix, so they get the
  // reason as a message.
  const intents = attempt(() => loadIntentDirectory(intentDir));
  if (intents.length === 0) {
    // An empty intent directory is a usage error, the same as an empty
    // --dir, so it cannot pass as a run with nothing wrong.
    throw new UsageError(
      `There are no intent docs in ${intentDir}. suss looks for *.intent.yaml, *.intent.yml, *.intent.json, and the same three for *.prd.`,
    );
  }
  const result = checkIntentAgreement(intents, code, coveringTestLookup(code));
  return {
    ...result,
    findings: applyIntentSuppressions(result.findings, suppressions),
  };
}

function intentMeetsThreshold(
  findings: IntentFinding[],
  failOn: FailOn,
): boolean {
  if (failOn === "none") {
    return false;
  }
  const threshold = SEVERITY_ORDER[failOn];
  // Suppressions apply the same way as in meetsThreshold.
  return findings.some(
    (f) => countsForThreshold(f) && SEVERITY_ORDER[f.severity] <= threshold,
  );
}

function renderIntentSection(intent: CheckIntentResult | undefined): string {
  if (intent === undefined) {
    return "";
  }
  const lines = ["", "Intent:"];
  const boundaries = intent.checked.filter((c) => c.kind === "boundary");
  const prds = intent.checked.filter((c) => c.kind === "prd");
  const n = boundaries.length;
  lines.push(
    `  ${n} boundary intent${n === 1 ? "" : "s"} checked against code`,
  );
  if (prds.length > 0) {
    const scenarios = prds.reduce((sum, p) => sum + p.scenarios, 0);
    const resolved = prds.reduce((sum, p) => sum + p.resolved, 0);
    const covered = prds.reduce((sum, p) => sum + p.covered, 0);
    const unlinked = prds.reduce((sum, p) => sum + p.unlinked, 0);
    lines.push(
      `  ${prds.length} PRD${prds.length === 1 ? "" : "s"} checked: ${scenarios} scenario${scenarios === 1 ? "" : "s"}, ${resolved} resolved, ${covered} covered by tests, ${unlinked} unlinked`,
    );
  }
  for (const f of intent.findings) {
    lines.push(`  [${f.severity}] ${f.boundary}: ${f.message}`);
    if (f.suppressed !== undefined) {
      lines.push(
        `    suppressed (${f.suppressed.effect}): ${f.suppressed.reason}`,
      );
    }
  }
  for (const u of intent.unchecked) {
    lines.push(`  not checked: ${u.intent}: ${u.detail}`);
  }
  return `${lines.join("\n")}\n`;
}

function emitFindings(
  every: Finding[],
  run: RunFinding[],
  options: {
    json?: boolean;
    output?: string;
    failOn?: FailOn;
    all?: boolean;
    confidence?: ConfidenceFilter;
  },
): CheckResult {
  const findings = atConfidence(every, options.confidence);
  const rendered = options.json
    ? `${JSON.stringify(twoFileJson(findings, run), null, 2)}\n`
    : renderFindings(findings, scopeOf(options)) +
      linesOf(leftOutLine(every.length - findings.length)) +
      renderRunFindings(run) +
      renderFeedbackOffer(findings);

  writeReport(rendered, options.output);

  const outcome = checkOutcome(
    meetsThreshold(findings, options.failOn ?? "error"),
    run,
  );
  return {
    findings,
    ...(run.length > 0 ? { run } : {}),
    hasErrors: exitCodeOf(outcome) !== 0,
    outcome,
  };
}

/** Where a rendered report goes: a file when asked for, stdout otherwise. */
export function writeReport(
  rendered: string,
  output: string | undefined,
): void {
  if (output !== undefined) {
    fs.writeFileSync(output, rendered);
    return;
  }
  process.stdout.write(rendered);
}

const SEVERITY_ORDER: Record<string, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

export function meetsThreshold(findings: Finding[], failOn: FailOn): boolean {
  if (failOn === "none") {
    return false;
  }
  const threshold = SEVERITY_ORDER[failOn];
  // A suppressed finding counts only when its rule downgraded it, and
  // then at the lower severity.
  return findings.some(
    (f) => countsForThreshold(f) && SEVERITY_ORDER[f.severity] <= threshold,
  );
}

function listOfSkipped(skipped: readonly string[]): string {
  return skipped.map((line) => `  - ${line}`).join("\n");
}

/**
 * The whole error message, indented to line up under a list item. The
 * specific reason starts on the second line, so printing only the first
 * line would leave it out.
 */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n").join("\n    ");
}

function readSummaryPair(file: string): BehavioralSummary[] {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) {
    throw new UsageError(`No file at ${resolved}.`);
  }
  return summariesForChecking(resolved);
}

function summariesForChecking(resolved: string): BehavioralSummary[] {
  // A summary writes a named type once and refers to it by name after
  // that. Inline the definitions here so the checker compares the types'
  // structure and not two names.
  return readSummaries(resolved, "expectedOutput").map(
    summaryWithDefinitionsInlined,
  );
}

/** How much of a report is printed in full. The rest is only counted. */
export interface ReportScope {
  /** Print every finding and every list in full. */
  all?: boolean;
  /** The severity the run fails on. Findings at or above it print in full. */
  failOn?: FailOn;
}

function scopeOf(options: { all?: boolean; failOn?: FailOn }): ReportScope {
  return {
    ...(options.all === true ? { all: true } : {}),
    ...(options.failOn !== undefined ? { failOn: options.failOn } : {}),
  };
}

/**
 * The severity a finding has to reach to print in full: a warning, or the
 * severity the run fails on when that is lower. Every finding that sets
 * the exit code prints. Warnings print too, because a default run that
 * counts them and shows none leaves the reader a number with nothing
 * behind it to open.
 */
function printedSeverity(failOn: FailOn | undefined): number {
  const threshold =
    failOn === undefined || failOn === "none" ? "error" : failOn;
  return Math.max(SEVERITY_ORDER[threshold], SEVERITY_ORDER.warning);
}

/**
 * Renders the findings for a person, most severe first, and within one
 * severity the high-confidence ones first. Errors, warnings and anything
 * else that fails the run print in full, and the rest are counted by
 * kind, unless `scope.all` is set. The findings one cause explains print
 * once. `--json` output does not go through here.
 */
export function renderFindings(
  allFindings: readonly Finding[],
  scope: ReportScope = {},
): string {
  if (allFindings.length === 0) {
    return "No findings.\n";
  }
  const printed = printedSeverity(scope.failOn);
  const ordered = mostSevereFirst(allFindings);
  const shown =
    scope.all === true
      ? ordered
      : ordered.filter((f) => SEVERITY_ORDER[f.severity] <= printed);

  const lines: string[] = [];
  const groups = groupBySharedCause(shown);
  for (const group of groups) {
    lines.push(`${"─".repeat(60)}`);
    lines.push(
      ...(group.cause === null
        ? findingBlock(group.findings[0] as Finding)
        : sharedCauseBlock(
            { findings: group.findings, cause: group.cause },
            ordered,
            scope.all === true,
          )),
    );
  }
  if (shown.length > 0) {
    lines.push("─".repeat(60));
  }
  lines.push(findingCountLine(countFindings(allFindings)));
  lines.push(...sharedCauseCountLines(groups));
  lines.push(...notShownLines(ordered, shown));

  return `${lines.join("\n")}\n`;
}

function renderFeedbackOffer(findings: readonly unknown[]): string {
  const offer = feedbackAfterFindings(findings);
  return offer === null ? "" : `\n${offer}\n`;
}

/** The findings one cause explains, with the rule that accepts them, as a report lists them. */
export interface ReportedGroup {
  findings: Finding[];
  /** Null for a finding no other one shares a cause with. */
  cause: FindingCause | null;
  /** Equal for every finding in the group, and null for a finding on its own. */
  key: string | null;
  /** The rule a report prints under the group, or null when none can be that narrow. */
  rule: GroupRule | null;
}

/**
 * The groups a report lists, most severe first and high confidence first
 * within a severity, each with its rule. `suss check` prints these, and
 * the MCP server and the plugin list them.
 */
export function reportedGroups(findings: readonly Finding[]): ReportedGroup[] {
  const ordered = mostSevereFirst(findings);
  return groupBySharedCause(ordered).map((group) => ({
    ...group,
    rule:
      group.cause === null
        ? singleRule(group.findings[0] as Finding)
        : groupRule({ findings: group.findings, cause: group.cause }, ordered),
  }));
}

/** Which group a finding is in, as `--json` gives it, so a reader of the report can list the groups `check` prints. */
export interface GroupMark {
  /** Equal for every finding in the group. */
  key: string;
  size: number;
  /** The fact that explains the group, in a few words. */
  cause: string;
  rule?: AcceptingRule;
  ruleAccepts?: GroupRule["accepts"];
}

/** Each finding in a group of two boundaries or more, marked with that group. */
export function withGroupMarks<T extends Finding>(
  findings: readonly T[],
): Array<T & { group?: GroupMark }> {
  const marks = new Map<Finding, GroupMark>();
  for (const group of reportedGroups(findings)) {
    if (group.key === null || group.cause === null) {
      continue;
    }
    const mark: GroupMark = {
      key: group.key,
      size: group.findings.length,
      cause: group.cause.description,
      ...(group.rule === null
        ? {}
        : { rule: group.rule.rule, ruleAccepts: group.rule.accepts }),
    };
    for (const f of group.findings) {
      marks.set(f, mark);
    }
  }
  return findings.map((f) => {
    const mark = marks.get(f);
    return mark === undefined ? f : { ...f, group: mark };
  });
}

function singleRule(f: Finding): GroupRule | null {
  const rule = acceptingRule(f);
  return rule === null || f.suppressed !== undefined
    ? null
    : { rule, accepts: "group", alsoAccepts: 0 };
}

/** Errors, then warnings, then info, each with its high-confidence findings first, in the order the run found them. */
function mostSevereFirst(findings: readonly Finding[]): Finding[] {
  return findings
    .map((finding, at) => ({ finding, at }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.finding.severity] -
          SEVERITY_ORDER[b.finding.severity] ||
        confidenceRank(a.finding) - confidenceRank(b.finding) ||
        a.at - b.at,
    )
    .map(({ finding }) => finding);
}

function confidenceRank(f: Finding): number {
  return confidenceOf(f).level === "high" ? 0 : 1;
}

/** "86 findings: 80 error (75 low confidence), 6 warning, 0 info", from the one tally every surface uses. */
export function findingCountLine(counts: FindingCounts): string {
  const each = SEVERITIES.map((severity) => {
    const { total, low } = counts[severity];
    return low > 0
      ? `${total} ${severity} (${low} low confidence)`
      : `${total} ${severity}`;
  });
  return `${counts.total} finding${counts.total === 1 ? "" : "s"}: ${each.join(", ")}`;
}

function findingBlock(f: Finding): string[] {
  return [
    `[${formatSeverityHeader(f)}] ${f.kind}`,
    `  ${f.description}`,
    ...confidenceLines(f, "  "),
    ...suppressedLines(f),
    ...sideLines(f, "  "),
    ...targetLines(f, "  "),
    `  ${boundaryLine(f)}`,
    ...formatSuppressionRule(f),
  ];
}

/**
 * Why a finding is low confidence, so a reader can weigh it. A finding at
 * high confidence says nothing here. Confidence never changes severity.
 */
function confidenceLines(f: Finding, indent: string): string[] {
  const { level, reasons } = confidenceOf(f);
  if (level === "high") {
    return [];
  }
  if (reasons.length <= 1) {
    return [
      `${indent}confidence: low${reasons.length === 1 ? `, because ${reasons[0]}` : ""}`,
    ];
  }
  return [
    `${indent}confidence: low, because:`,
    ...reasons.map((reason) => `${indent}  ${reason}`),
  ];
}

/** The service a call to a missing route goes to. The description already lists the routes nearby. */
function targetLines(f: Finding, indent: string): string[] {
  if (f.target === undefined) {
    return [];
  }
  const { service, routes } = f.target;
  const named = service === "" ? "(unnamed)" : service;
  return [
    `${indent}service: ${named}, ${routes} route${routes === 1 ? "" : "s"} read`,
  ];
}

function suppressedLines(f: Finding): string[] {
  return f.suppressed === undefined
    ? []
    : [`  suppressed (${f.suppressed.effect}): ${f.suppressed.reason}`];
}

/**
 * Both sides of a finding. One merged from several sources lists the
 * others under the side they replace, so a reviewer can see every
 * summary behind it.
 */
function sideLines(f: Finding, indent: string): string[] {
  if (isReadSite(f)) {
    return [
      `${indent}read: ${formatSide(f.consumer)}`,
      ...runsInLines(f, indent),
    ];
  }
  // A call to a missing route has no provider, and its provider side
  // repeats the consumer.
  if (f.target !== undefined) {
    return [`${indent}consumer: ${formatSide(f.consumer)}`];
  }
  const mergedSide = mergedSideOf(f);
  return [
    `${indent}provider: ${formatSide(f.provider)}`,
    ...onlyWhenLines(f, `${indent}  `),
    ...(mergedSide === "provider"
      ? alsoFromLines(f, f.provider.summary, indent)
      : []),
    `${indent}consumer: ${formatSide(f.consumer)}`,
    ...(mergedSide === "consumer"
      ? alsoFromLines(f, f.consumer.summary, indent)
      : []),
  ];
}

/** The condition a filter or another wrapper is registered under, when the finding is about one of its outcomes. */
function onlyWhenLines({ provider }: Finding, indent: string): string[] {
  return provider.onlyWhen === undefined
    ? []
    : [`${indent}only when: ${provider.onlyWhen}`];
}

function boundaryLine(f: Finding): string {
  return `boundary: ${f.boundary.recognition} (${f.boundary.transport})${formatRoute(f.boundary)}`;
}

/** How many boundaries of a shared cause print in full without `--all`. */
const SHARED_CAUSE_LISTED = 3;

/**
 * Findings that one fact explains at several boundaries, such as a status
 * a filter sends on every route behind it or one field several handlers
 * return null in, printed once with the boundaries under it.
 */
function sharedCauseBlock(
  group: { findings: Finding[]; cause: FindingCause },
  every: readonly Finding[],
  all: boolean,
): string[] {
  const first = group.findings[0] as Finding;
  const listed = all
    ? group.findings
    : group.findings.slice(0, SHARED_CAUSE_LISTED);
  const oneText = group.findings.every(
    (f) => normalizedDescription(f) === normalizedDescription(first),
  );
  const oneCondition = group.findings.every(
    (f) => f.provider.onlyWhen === first.provider.onlyWhen,
  );
  const lines = [
    `[${formatSeverityHeader(first)}] ${first.kind} ${atBoundaries(group.findings)}`,
    ...(oneText ? [`  ${first.description}`] : []),
    ...suppressedLines(first),
    `  ${causeLine(group.cause)}`,
    ...(oneCondition ? onlyWhenLines(first, "  ") : []),
  ];
  for (const finding of listed) {
    const f = oneCondition ? withoutOnlyWhen(finding) : finding;
    lines.push(
      `  ${boundaryLine(f)}`,
      ...(oneText ? [] : [`    ${f.description}`]),
      ...confidenceLines(f, "    "),
      ...sideLines(f, "    "),
    );
  }
  const rest = group.findings.length - listed.length;
  if (rest > 0) {
    lines.push(
      `  and ${rest} more. Run the same command with --all to list them.`,
    );
  }
  lines.push(...groupRuleLines(groupRule(group, every), group));
  return lines;
}

/** The finding for a list whose heading has said the condition already. */
function withoutOnlyWhen(f: Finding): Finding {
  const { onlyWhen: _onlyWhen, ...provider } = f.provider;
  return { ...f, provider };
}

/** Where an outcome comes from reads as it always has. Every other cause says the fact. */
function causeLine(cause: FindingCause): string {
  return cause.kind === "outcome"
    ? cause.description.replace(/^comes from /, "comes from: ")
    : `cause: ${cause.description}`;
}

/** The rule printed under a group, and how much it accepts. */
export interface GroupRule {
  rule: AcceptingRule;
  /** "group" when it accepts every finding in the group, "first" when it accepts only the first. */
  accepts: "group" | "first";
  /** How many findings outside the group the shorter rule for the whole group would also accept. */
  alsoAccepts: number;
}

/**
 * The rule for a group. One that cites the outcome's transition accepts
 * the group when that transition picks out those findings and no other,
 * and otherwise the report offers the first finding's own rule. One by
 * cause accepts every finding the cause explains. A body group lists each
 * place, since a body finding is accepted only when every place it
 * differs at is.
 */
function groupRule(
  group: { findings: Finding[]; cause: FindingCause },
  every: readonly Finding[],
): GroupRule | null {
  const { findings, cause } = group;
  const first = findings[0] as Finding;
  if (first.suppressed !== undefined) {
    return null;
  }
  if (cause.kind !== "outcome") {
    const keys = groupCauseKeys(first, cause);
    const rule: AcceptingRule = {
      kind: first.kind,
      cause: keys.length === 1 ? (keys[0] as string) : keys,
    };
    return {
      rule,
      accepts: "group",
      alsoAccepts: acceptedBesides(rule, findings, every),
    };
  }
  const transitionId = first.provider.transitionId;
  if (transitionId === undefined) {
    return null;
  }
  const rule: AcceptingRule = { kind: first.kind, provider: { transitionId } };
  const others = acceptedBesides(rule, findings, every);
  const own = acceptingRule(first);
  if (others > 0 || !acceptsAll(rule, findings)) {
    return own === null
      ? null
      : { rule: own, accepts: "first", alsoAccepts: others };
  }
  return { rule, accepts: "group", alsoAccepts: 0 };
}

function groupRuleLines(
  found: GroupRule | null,
  group: { findings: Finding[]; cause: FindingCause },
): string[] {
  if (found === null) {
    return [];
  }
  const { rule, accepts, alsoAccepts } = found;
  const others = `${alsoAccepts} other finding${alsoAccepts === 1 ? "" : "s"}`;
  if (accepts === "first") {
    return [
      ...ruleLines("to silence it at the first boundary", rule),
      ...(alsoAccepts > 0
        ? [
            `  Without the boundary line the rule would also accept ${others} that cite${alsoAccepts === 1 ? "s" : ""} this transition.`,
          ]
        : []),
    ];
  }
  const count = group.findings.length;
  const where = count === 2 ? "both" : `all ${count}`;
  return [
    ...ruleLines(`to silence it at ${where}`, rule),
    ...(alsoAccepts > 0
      ? [
          `  The rule also accepts ${others} this cause explains, printed apart because ${alsoAccepts === 1 ? "its" : "their"} severity or confidence differs.`,
        ]
      : []),
  ];
}

function acceptsAll(
  rule: AcceptingRule,
  findings: readonly Finding[],
): boolean {
  const marked = applySuppressions(
    [...findings],
    [{ ...rule, reason: "shared cause", scope: "narrow", effect: "mark" }],
  );
  return marked.every((f) => f.suppressed !== undefined);
}

/** The keys of the cause a group shares: every place of a body finding, or the one cause it formed on. */
function groupCauseKeys(f: Finding, cause: FindingCause): string[] {
  if (cause.kind !== "shape") {
    return [cause.key];
  }
  return (f.causes ?? [])
    .filter((one) => one.kind === "shape")
    .map((one) => one.key);
}

/** How many findings outside the group a rule would also accept. */
function acceptedBesides(
  rule: AcceptingRule,
  findings: readonly Finding[],
  every: readonly Finding[],
): number {
  const open = every.filter((f) => f.suppressed === undefined);
  const marked = applySuppressions(open, [
    { ...rule, reason: "shared cause", scope: "narrow", effect: "mark" },
  ]);
  return open.filter(
    (f, i) => marked[i]?.suppressed !== undefined && !findings.includes(f),
  ).length;
}

function atBoundaries(findings: readonly Finding[]): string {
  const boundaries = new Set(findings.map((f) => boundaryKeyOf(f.boundary)));
  const at = `at ${boundaries.size} ${boundaries.size === 1 ? "boundary" : "boundaries"}`;
  return boundaries.size === findings.length
    ? at
    : `${at} (${findings.length} findings)`;
}

/** How many printed findings went into shared causes, so the count above them adds up. */
function sharedCauseCountLines(groups: readonly CauseGroup[]): string[] {
  const shared = groups.filter((group) => group.cause !== null);
  if (shared.length === 0) {
    return [];
  }
  const findings = shared.reduce(
    (sum, group) => sum + group.findings.length,
    0,
  );
  return [
    `${findings} of them come from ${shared.length} shared cause${shared.length === 1 ? "" : "s"}, each printed once with the boundaries it reaches.`,
  ];
}

function alsoFromLines(f: Finding, shown: string, indent: string): string[] {
  return (f.sources ?? [])
    .filter((s) => s !== shown)
    .map((other) => `${indent}  also from: ${other}`);
}

/**
 * A count, by kind, of the findings the report did not print. Empty when
 * it printed everything.
 */
function notShownLines(
  findings: ReadonlyArray<Finding>,
  shown: ReadonlyArray<Finding>,
): string[] {
  const printedOut = new Set(shown);
  const hidden = findings.filter((f) => !printedOut.has(f));
  if (hidden.length === 0) {
    return [];
  }

  const perKind = new Map<string, number>();
  for (const f of hidden) {
    const key = `${f.kind} (${f.severity})`;
    perKind.set(key, (perKind.get(key) ?? 0) + 1);
  }
  const spelled = [...perKind]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, count]) => `${count} ${key}`);
  return [
    "",
    `Not shown: ${spelled.join(", ")}. Run the same command with --all to see ${hidden.length === 1 ? "it" : "them"}.`,
  ];
}

function formatSeverityHeader(f: Finding): string {
  if (
    f.suppressed !== undefined &&
    f.suppressed.effect === "downgrade" &&
    f.suppressed.originalSeverity !== undefined
  ) {
    return `${f.severity.toUpperCase()}, downgraded from ${f.suppressed.originalSeverity.toUpperCase()}`;
  }
  if (f.suppressed !== undefined && f.suppressed.effect !== "downgrade") {
    return `${f.severity.toUpperCase()}, suppressed`;
  }
  return f.severity.toUpperCase();
}

function formatSide(side: Finding["provider"]): string {
  return `${side.summary} (${sideAt(side)})`;
}

/**
 * A `.sussignore` rule that matches this finding and nothing else, ready
 * to paste.
 *
 * The rule has to key on the side that has the transition id. A finding
 * about a status the provider returns has its id on the provider side,
 * and a rule keyed on `consumer.transitionId` would never match it.
 *
 * A finding with no transition or field on either side gets no rule,
 * because `kind` plus `boundary` would also silence every other finding
 * of that kind there. A finding a rule already covers gets none either.
 */
function formatSuppressionRule(
  f: Finding,
  heading = "to silence this one",
): string[] {
  const rule = acceptingRule(f);
  if (rule === null || f.suppressed !== undefined) {
    return [];
  }
  return ruleLines(heading, rule);
}

function ruleLines(heading: string, rule: AcceptingRule): string[] {
  const lines = [
    `  ${heading}, add to the rules in .sussignore.yml:`,
    `    - kind: ${rule.kind}`,
  ];
  if (rule.boundary !== undefined) {
    lines.push(`      boundary: ${JSON.stringify(rule.boundary)}`);
  }

  if (typeof rule.cause === "string") {
    lines.push(`      cause: ${JSON.stringify(rule.cause)}`);
  }

  if (Array.isArray(rule.cause)) {
    lines.push(
      "      cause:",
      ...rule.cause.map((key) => `        - ${JSON.stringify(key)}`),
    );
  }

  for (const side of ["provider", "consumer"] as const) {
    const matched = rule[side];
    if (matched !== undefined) {
      lines.push(`      ${side}: ${ruleSideText(matched)}`);
    }
  }

  if (rule.deployments !== undefined) {
    lines.push(`      deployments: ${JSON.stringify(rule.deployments)}`);
  }
  lines.push("      reason: TODO say why you accept this");
  return lines;
}

function ruleSideText(side: AcceptingSide): string {
  if ("transitionId" in side) {
    return `{ transitionId: ${JSON.stringify(side.transitionId)} }`;
  }
  if ("summary" in side) {
    return `{ summary: ${JSON.stringify(side.summary)} }`;
  }
  return `{ field: ${JSON.stringify(side.field)} }`;
}

/** What a printed rule matches one side of a finding by. */
export type AcceptingSide =
  | { transitionId: string }
  | { field: string }
  | { summary: string };

/** A `.sussignore` rule without its reason, which the person accepting it writes. */
export interface AcceptingRule {
  kind: Finding["kind"];
  boundary?: string;
  /** The cause a group shares, or every place of a body group. */
  cause?: string | string[];
  provider?: AcceptingSide;
  consumer?: AcceptingSide;
  deployments?: string[];
}

interface NamedSide {
  name: "provider" | "consumer";
  matches: AcceptingSide;
}

/**
 * The `.sussignore` rule that matches this finding and nothing else, or
 * null when no rule can be that narrow.
 */
export function acceptingRule(f: Finding): AcceptingRule | null {
  const key = findingRuleBoundaryKey(f);
  const side =
    findingTransitionSide(f) ??
    findingFieldSide(f, key) ??
    findingCallSide(f, key);
  if (side === null) {
    return null;
  }
  const deployments = findingDeployments(f);
  return {
    kind: f.kind,
    ...(key !== null ? { boundary: key } : {}),
    [side.name]: side.matches,
    ...(deployments.length > 0 ? { deployments } : {}),
  };
}

function findingTransitionSide(f: Finding): NamedSide | null {
  if (f.provider.transitionId !== undefined) {
    return {
      name: "provider",
      matches: { transitionId: f.provider.transitionId },
    };
  }
  if (f.consumer.transitionId !== undefined) {
    return {
      name: "consumer",
      matches: { transitionId: f.consumer.transitionId },
    };
  }
  return null;
}

/**
 * The side whose field picks out the finding, the consumer's first. A
 * field means one column only within one table, so a finding with no
 * boundary key gets no rule from it.
 */
function findingFieldSide(f: Finding, key: string | null): NamedSide | null {
  if (key === null) {
    return null;
  }
  if (f.consumer.field !== undefined) {
    return { name: "consumer", matches: { field: f.consumer.field } };
  }
  if (f.provider.field !== undefined) {
    return { name: "provider", matches: { field: f.provider.field } };
  }
  return null;
}

/**
 * The consumer by its summary, for a finding about one call with no
 * provider behind it. The call and its route are one boundary, so the
 * rule matches nothing else.
 */
function findingCallSide(f: Finding, key: string | null): NamedSide | null {
  if (key === null || f.target === undefined) {
    return null;
  }
  return { name: "consumer", matches: { summary: f.consumer.summary } };
}

/** Whether a finding is about one read, listing in `sources` the deployments it is against. */
function isReadSite(f: Finding): boolean {
  return readSiteField(f) !== null && (f.sources?.length ?? 0) > 0;
}

/** The deployments a finding about one read is against, by name, from the summaries `sources` lists. */
function runsInLines(f: Finding, indent: string): string[] {
  const names = (f.sources ?? []).map(deploymentName);
  return [`${indent}not declared by: ${names.join(", ")}`];
}

function formatRoute(boundary: Finding["boundary"]): string {
  if (boundary.semantics.name !== "rest") {
    return "";
  }
  const { method, path } = boundary.semantics;
  if (method === null && path === null) {
    return "";
  }
  return ` ${method ?? ""} ${path ?? ""}`.trimEnd();
}

/**
 * How many message sends go to a queue or bus whose name the code works
 * out only at runtime. suss records these and cannot check them, so the
 * report prints the count to keep them from passing as checked. The
 * count is per send site, so a wrapper's summary and the summaries
 * derived from it do not count one send twice.
 */
function countRuntimeNamedCrossings(
  summaries: ReadonlyArray<BehavioralSummary>,
): number {
  const sites = new Set<string>();
  for (const summary of summaries) {
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (
          effect.type !== "interaction" ||
          effect.interaction.class !== "message-send" ||
          effect.binding.semantics.name !== "message-bus" ||
          effect.binding.semantics.channel !== null
        ) {
          continue;
        }
        sites.add(
          `${summary.location.file}:${summary.location.range.start}:${effect.callee ?? ""}`,
        );
      }
    }
  }
  return sites.size;
}

function renderRuntimeNamedCrossings(count: number): string {
  if (count === 0) {
    return "";
  }
  return `\n${count} send${count === 1 ? "" : "s"} name${count === 1 ? "s" : ""} ${count === 1 ? "its" : "their"} queue or bus at runtime. Each is recorded, but suss can't check any of them from source.\n`;
}

/**
 * How many summaries describe a unit suss could not read all of, for any
 * reason a gap records. `--json` gives it as `summariesWithGaps`.
 */
function countSummariesWithGaps(
  summaries: ReadonlyArray<BehavioralSummary>,
): number {
  return summaries.filter((summary) => summary.gaps.length > 0).length;
}

/**
 * A run with no findings agreed on everything it compared, so the report
 * says how much of that code suss saw only in part. The sentence is about
 * calls, so it counts the units that stopped at one, as `suss map` does.
 */
function renderGapCoverage(
  summaries: ReadonlyArray<BehavioralSummary>,
): string {
  const stopped = summaries.filter(recordsUnfollowedCall).length;
  if (stopped === 0) {
    return "";
  }
  const units = stopped === 1 ? "one unit" : `${stopped} units`;
  return `\nsuss met a call it could not follow in ${units}, of ${summaries.length}, so ${stopped === 1 ? "that one is" : "those are"} described in part. \`suss inspect\` says which calls.\n`;
}

/**
 * When something went unpaired, lists the artifacts in `suss.json` that
 * this run never read, with the `suss contract` command for each.
 *
 * A declared artifact describes the other side of a boundary, so a run
 * that skips it leaves those boundaries with nothing to pair against.
 */
function renderUnreadArtifacts(
  sourceFile: ReadonlyMap<BehavioralSummary, string>,
  unmatched: CheckAllResult["unmatched"],
): string {
  if (unmatched.providers.length + unmatched.consumers.length === 0) {
    return "";
  }

  const project = readProjectFile(process.cwd());
  if (project === null) {
    return "";
  }

  const unread = unreadArtifacts(project, {
    labels: new Set([...sourceFile.keys()].map((one) => one.location.file)),
    entries: new Set(
      [...sourceFile.values()]
        .map(readEntryIndex)
        .filter((index): index is number => index !== null),
    ),
  });
  if (unread.length === 0) {
    return "";
  }

  const lines = [
    "",
    `${unread.length} ${unread.length === 1 ? "artifact this project declares was" : "artifacts this project declares were"} not read, and ${unread.length === 1 ? "it describes" : "they describe"} the other side of a boundary:`,
    "",
  ];
  for (const entry of unread) {
    lines.push(
      `    suss contract --from ${entry.from} ${entry.file} -o summaries/${entry.from}.json`,
    );
  }
  lines.push("");
  lines.push("  Then check them together with suss check --dir summaries/.");
  return `${lines.join("\n")}\n`;
}

/**
 * One line per runtime whose code may read variables nothing judged: a
 * read in a file it loads that no call from its handler reaches, or one
 * reached only through a call that may run another function.
 */
function uncheckedReadLines(
  unchecked: readonly UncheckedRead[],
  summaries: readonly BehavioralSummary[],
): string[] {
  if (unchecked.length === 0) {
    return [];
  }
  const byRuntime = new Map<string, UncheckedRead[]>();
  for (const read of unchecked) {
    byRuntime.set(read.runtime, [...(byRuntime.get(read.runtime) ?? []), read]);
  }
  const nameOf = new Map(
    summaries.map((summary) => [
      summaryIdentifier(summary),
      summary.identity.name,
    ]),
  );
  const lines = [""];
  for (const [runtime, reads] of byRuntime) {
    const unreached = reads.filter((r) => r.reason === "notReached").length;
    const possible = reads.length - unreached;
    const parts = [
      ...(unreached > 0
        ? [
            `${unreached} ${unreached === 1 ? "read" : "reads"} in files it loads ${unreached === 1 ? "was" : "were"} not reached from its handler`,
          ]
        : []),
      ...(possible > 0
        ? [
            `${possible} ${possible === 1 ? "read is" : "reads are"} reached only through a call that may run another function`,
          ]
        : []),
    ];
    lines.push(
      `${nameOf.get(runtime) ?? runtime}: ${parts.join(", and ")}, so ${reads.length === 1 ? "it was" : "they were"} not checked against its environment.`,
    );
  }
  return lines;
}

function renderDirHuman(
  result: CheckAllResult,
  scope: ReportScope,
  since: SinceReport | null,
  summaries: readonly BehavioralSummary[],
): string {
  const extractHint = extractHintFor(summaries);
  const all = scope.all === true;
  const lines: string[] = [];
  const { providers, consumers, unpairable } = result.unmatched;
  const noBoundary = unpairable.filter((u) => u.reason === "noBoundary");
  const nothingToCompare = unpairable.filter(
    (u) => u.reason === "unnamedBoundary",
  );

  // Print at most a screenful, then a count. A monorepo run has thousands
  // of these and they would bury the findings. `--json` includes them all.
  const listed = (grouped: Map<string, string[]>): string[] => {
    const out: string[] = [];
    let shown = 0;
    for (const [key, ids] of grouped) {
      if (shown === DIAGNOSTIC_LIMIT) {
        out.push(`  ... and ${grouped.size - shown} more`);
        break;
      }
      out.push(`  ${key}`);
      for (const id of ids) {
        out.push(`    ${id}`);
      }
      shown++;
    }
    return out;
  };

  // Open with how much was compared. "No findings" alone looks like a
  // pass even when nothing paired and nothing was checked.
  const comparedByBoundary = groupPairsByKey(result.pairs);
  const coverage = pairingCoverage(result);
  if (comparedByBoundary.size > 0) {
    lines.push(`${comparedHeadline(coverage)}${all ? ":" : "."}`);
    if (all) {
      for (const [key, sides] of comparedByBoundary) {
        lines.push(`  ${key}`);
        for (const side of sides) {
          lines.push(`    ${side}`);
        }
      }
    }
  } else {
    lines.push("suss didn't compare anything.");
    lines.push("");
    // Count by boundary, the way the lists below group them, so two
    // summaries of one route count as one route missing a client.
    lines.push(
      `  ${nothingComparedReason(groupByKey(providers).size, groupByKey(consumers).size, unpairable.length)}`,
    );
    lines.push(
      "  Extract both sides of the boundary into the same folder, then check them together:",
    );
    lines.push(`    ${extractHint}`);
    lines.push("    suss check --dir summaries/");
  }

  // Group by boundary. A route described by both a deploy template and
  // its handler is one boundary missing a client, and should count once.
  if (all) {
    if (providers.length > 0) {
      lines.push("");
      lines.push("Providers without a client to compare against:");
      lines.push(...listed(groupByKey(providers)));
    }

    if (consumers.length > 0) {
      lines.push("");
      lines.push("Clients without a provider to compare against:");
      lines.push(...listed(groupByKey(consumers)));
    }

    // Something crossed each of these boundaries unchecked, and a reader
    // deciding what to trust needs to see which.
    if (nothingToCompare.length > 0) {
      const many = nothingToCompare.length !== 1;
      lines.push("");
      lines.push(
        `This run didn't pair anything with ${many ? `these ${nothingToCompare.length} boundaries` : "this boundary"}. suss didn't check anything across ${many ? "them" : "it"}:`,
      );
      lines.push(...listed(groupByKey(nothingToCompare)));
    }
  }

  // The closure pass adds dozens of internal helpers with no boundary.
  // That is normal, so they get one line of count and no list.
  const internal =
    noBoundary.length === 0
      ? null
      : `${noBoundary.length} other summar${noBoundary.length === 1 ? "y is" : "ies are"} internal code without a boundary. ${noBoundary.length === 1 ? "It doesn't" : "They don't"} pair with anything.`;

  if (!all) {
    // When one side is empty, the block above already gave this count.
    // Printing it again would look like a second problem.
    const oneSided =
      comparedByBoundary.size === 0 &&
      (providers.length === 0 || consumers.length === 0);
    const counts = unpairedCounts(
      oneSided ? [] : providers,
      oneSided ? [] : consumers,
      nothingToCompare,
    );
    if (counts.length > 0) {
      lines.push("");
      for (const count of counts) {
        lines.push(`  ${count}`);
      }
      lines.push("  Run the same command with --all to list them.");
    }
  }

  if (internal !== null) {
    lines.push("", internal);
  }

  lines.push(...uncheckedReadLines(result.unchecked.runtimeConfig, summaries));
  lines.push(...uncheckedRouteLines(result.unchecked.routes, all));
  lines.push(...unreadRouteLines(result.unchecked.unreadRoutes, all));
  lines.push(...uncheckedFieldLines(result.unchecked.graphqlFields, all));
  lines.push(
    ...listUnchecked(
      uncheckedStoresHeading(result.unchecked.stores),
      result.unchecked.stores.map(uncheckedStoreText),
      all,
    ),
  );

  const testCode = unpairable.filter((u) => u.reason === "testCode").length;
  if (testCode > 0) {
    lines.push(
      "",
      `${testCode} summar${testCode === 1 ? "y is" : "ies are"} test code, so ${testCode === 1 ? "it was" : "they were"} left out of pairing.`,
    );
  }

  const unknownKinds = unpairable.filter((u) => u.reason === "unknownKind");
  if (unknownKinds.length > 0) {
    lines.push("");
    lines.push(
      `${unknownKinds.length} summar${unknownKinds.length === 1 ? "y carries" : "ies carry"} a kind this version does not know, likely written by a newer suss.`,
    );
  }

  lines.push(...unknownServiceLines(unpairable, all));
  lines.push(...returnedValueLines(unpairable, all));
  lines.push(...findingLines(result, scope, since, coverage));
  return `${lines.join("\n")}\n`;
}

/**
 * REST calls suss didn't compare with a route. Each line has its own
 * reason, because the fix depends on it.
 */
function uncheckedRouteLines(
  unchecked: readonly UncheckedRoute[],
  all: boolean,
): string[] {
  const one = unchecked.length === 1;
  return listUnchecked(
    `${unchecked.length} REST call${one ? " was" : "s were"} not checked against the routes ${one ? "it goes" : "they go"} to:`,
    unchecked.map((u) => `${u.consumer} (${u.call}): ${u.reason}`),
    all,
  );
}

/** The routes suss couldn't read in full, each with the calls it may take. */
function unreadRouteLines(
  groups: readonly UnreadRouteGroup[],
  all: boolean,
): string[] {
  return listUnchecked(
    unreadRoutesHeading(groups),
    groups.map((group) => unreadRouteGroupText(group, all)),
    all,
  );
}

/**
 * GraphQL fields that an operation selects and suss didn't find a
 * resolver for, where something in the run says the service may have one.
 */
function uncheckedFieldLines(
  unchecked: readonly UncheckedField[],
  all: boolean,
): string[] {
  const one = unchecked.length === 1;
  return listUnchecked(
    `${unchecked.length} GraphQL field${one ? " was" : "s were"} not checked against ${one ? "its resolver" : "their resolvers"}:`,
    unchecked.map((u) => `${u.consumer} (${u.field}): ${u.reason}`),
    all,
  );
}

/** A heading and what went unchecked under it, or nothing when all of it was checked. */
function listUnchecked(
  heading: string,
  entries: readonly string[],
  all: boolean,
): string[] {
  if (entries.length === 0) {
    return [];
  }
  const shown = all ? entries : entries.slice(0, DIAGNOSTIC_LIMIT);
  return [
    "",
    heading,
    ...shown.map((entry) => `  ${entry}`),
    ...(shown.length < entries.length
      ? [
          `  ... and ${entries.length - shown.length} more. Run the same command with --all to list them.`,
        ]
      : []),
  ];
}

/**
 * GraphQL operations left unchecked because their client could not be
 * tied to a service. Each says why, since the fix is different for a
 * choice made at run time and for a client nobody bound.
 */
function unknownServiceLines(
  unpairable: CheckAllResult["unmatched"]["unpairable"],
  all: boolean,
): string[] {
  const unchecked = unpairable.filter((u) => u.reason === "unknownService");
  const one = unchecked.length === 1;
  return listUnchecked(
    `${unchecked.length} GraphQL operation${one ? " was" : "s were"} not checked, because suss could not tell which service ${one ? "its" : "their"} client talks to:`,
    unchecked.map((u) => `${u.id}: ${u.detail ?? "no reason recorded"}`),
    all,
  );
}

/** Calls on what a package's function returns, when suss doesn't know the methods of that value. */
function returnedValueLines(
  unpairable: CheckAllResult["unmatched"]["unpairable"],
  all: boolean,
): string[] {
  const unchecked = unpairable.filter((u) => u.reason === "onReturnedValue");
  const one = unchecked.length === 1;
  return listUnchecked(
    `${unchecked.length} call${one ? " on a value" : "s on values"} that a package's function returns ${one ? "was" : "were"} not checked:`,
    unchecked.map((u) => `${u.id}: ${u.detail ?? "no reason recorded"}`),
    all,
  );
}

/** The end of the report: what changed since an earlier run, or every finding. */
function findingLines(
  result: CheckAllResult,
  scope: ReportScope,
  since: SinceReport | null,
  coverage: PairingCoverage,
): string[] {
  if (since !== null) {
    return ["", ...renderSince(since, scope)];
  }
  if (result.findings.length > 0) {
    return ["", renderFindings(result.findings, scope).trimEnd()];
  }
  if (result.pairs.length > 0) {
    return ["", noFindingsLine(coverage)];
  }
  return [];
}

/**
 * How many boundaries the run read, counted by boundary the way the
 * unpaired lists group them, and how many of those paired. `map`, the
 * MCP server and `--json` give the same numbers from `countCompared`.
 */
type PairingCoverage = ComparedCounts;

function pairingCoverage(result: CheckAllResult): PairingCoverage {
  return countCompared(result);
}

function unpairedCount(coverage: PairingCoverage): number {
  return coverage.total - coverage.compared;
}

/**
 * "Compared 1 boundary" when that is every boundary the run read, and
 * "Compared 1 of 571 boundaries" when the rest went unpaired, so a thin
 * pairing shows up in the first line of the report.
 */
export function comparedHeadline(coverage: PairingCoverage): string {
  const unpaired = unpairedCount(coverage);
  if (unpaired === 0) {
    return `Compared ${coverage.compared} ${boundaries(coverage.compared)}`;
  }

  return `Compared ${coverage.compared} of ${coverage.total} ${boundaries(coverage.total)}`;
}

/**
 * "Agreed" only when pairing covered every boundary the run read. With
 * boundaries left unpaired, an empty finding list says nothing about them.
 */
function noFindingsLine(coverage: PairingCoverage): string {
  const unpaired = unpairedCount(coverage);
  if (unpaired === 0) {
    return "No findings. Every compared boundary agreed.";
  }

  const compared = `${coverage.compared} ${boundaries(coverage.compared)}`;
  const rest = unpaired === 1 ? "other boundary" : `${unpaired} others`;
  return `No findings on the ${compared} that paired. The ${rest} didn't have anything to pair with. suss didn't check anything across ${unpaired === 1 ? "it" : "them"}.`;
}

function boundaries(count: number): string {
  return count === 1 ? "boundary" : "boundaries";
}

/** The extract command to suggest when one side is missing. Only a TypeScript project has a tsconfig to point it at. */
function extractHintFor(summaries: ReadonlyArray<BehavioralSummary>): string {
  const withoutTsconfig = summaries.some((summary) => {
    const language = languageOfFile(summary.location.file);
    return language !== null && language !== "typescript";
  });
  if (withoutTsconfig) {
    return "suss extract --dir <project> -f <pack> -o summaries/<name>.json";
  }

  return "suss extract -p <tsconfig> -f <pack> -o summaries/<name>.json";
}

/**
 * One sentence per kind of unpaired boundary, with a count by boundary
 * that matches how `--all` lists them. None of these are findings, and on
 * a monorepo the full lists run to thousands of lines.
 */
function unpairedCounts(
  providers: ReadonlyArray<{ id: string; key?: string | null }>,
  consumers: ReadonlyArray<{ id: string; key?: string | null }>,
  nothingToCompare: ReadonlyArray<{ id: string; key?: string | null }>,
): string[] {
  const counts: string[] = [];
  if (providers.length > 0) {
    const n = groupByKey(providers).size;
    counts.push(
      `${n} provider-side boundar${n === 1 ? "y has" : "ies have"} no client to compare against.`,
    );
  }
  if (consumers.length > 0) {
    const n = groupByKey(consumers).size;
    counts.push(
      `${n} client-side boundar${n === 1 ? "y has" : "ies have"} no provider to compare against.`,
    );
  }
  if (nothingToCompare.length > 0) {
    const n = nothingToCompare.length;
    counts.push(
      `${n} boundar${n === 1 ? "y" : "ies"} didn't have anything to pair with. suss didn't check anything across ${n === 1 ? "it" : "them"}.`,
    );
  }
  return counts;
}

/**
 * Groups summaries under the boundary they describe. Each line under a
 * boundary is a full summary id, because two files can both export
 * `update` and the reader has to tell them apart.
 */
function groupByKey(
  entries: ReadonlyArray<{ id: string; key?: string | null }>,
): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const entry of entries) {
    fileUnderKey(byKey, entry.key ?? "no name to pair on", entry.id);
  }
  return byKey;
}

/**
 * Groups compared pairs under the boundary they met on. A route that a
 * service and its OpenAPI document both describe is one boundary with
 * two rows, so the report counts keys.
 */
function groupPairsByKey(
  pairs: ReadonlyArray<ComparedPair>,
): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const pair of pairs) {
    fileUnderKey(byKey, pair.key, `${pair.provider} <-> ${pair.consumer}`);
  }
  return byKey;
}

/** Adds a line under a key, skipping it when the key already lists that line. */
function fileUnderKey(
  byKey: Map<string, string[]>,
  key: string,
  line: string,
): void {
  const lines = byKey.get(key);
  if (lines === undefined) {
    byKey.set(key, [line]);
    return;
  }

  if (!lines.includes(line)) {
    lines.push(line);
  }
}

/** How many unpaired boundaries a report lists before it counts the rest. */
const DIAGNOSTIC_LIMIT = 10;

/** Why a run compared nothing, in terms of which side the user has and which is missing. */
function nothingComparedReason(
  providerCount: number,
  consumerCount: number,
  unpairableCount: number,
): string {
  if (providerCount + consumerCount + unpairableCount === 0) {
    return "This run didn't have any summaries, so there was nothing to pair.";
  }
  if (providerCount > 0 && consumerCount === 0) {
    return `These summaries cover ${providerCount} boundar${providerCount === 1 ? "y" : "ies"} on the provider side and none on the client side, so there was no other side to compare against.`;
  }
  if (consumerCount > 0 && providerCount === 0) {
    return `These summaries cover ${consumerCount} boundar${consumerCount === 1 ? "y" : "ies"} on the client side and none on the provider side, so there was no other side to compare against.`;
  }
  if (providerCount > 0 && consumerCount > 0) {
    return "Providers and clients in this run don't share a boundary. They don't line up. Check that the paths match, including any prefix your router adds.";
  }
  return "These summaries don't describe any boundary, so there was nothing to pair.";
}
