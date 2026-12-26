/**
 * `suss ask`: one question, answered from the summaries already on disk,
 * and for a why question from the source as well.
 *
 * A question has to match one of eleven fixed patterns. Anything else
 * gets the eleven printed back instead of a guess, because a wrong answer
 * about a store misleads more than no answer.
 *
 * Every answer says what it is missing. Most stores have no declaration
 * on disk until somebody reads the deploy template in, and a field list
 * gathered from call sites would look like a declaration without being
 * one, so the answer lists it as what code here does.
 */

import path from "node:path";

import {
  BOUNDARY_ROLE,
  bindingIs,
  isUnreadShown,
  originalIdOf,
  readHttpMetadata,
  readRuntimeContractMetadata,
  readStorageContractMetadata,
  settlingSuffix,
  summaryIdentifier,
  unreadLine,
  unsettledSummaryId,
} from "@suss/behavioral-ir";
import {
  boundaryKeyOf,
  ownBoundariesOf,
  providesKeyOf,
  type ReachedTouch,
  reachedFunctions,
  surestFirst,
  type TargetTouch,
  touchesOfUnits,
  touchesReached,
  unitsServing,
} from "@suss/checker";

import { answerCalls, directCalls } from "./askCalls.js";
import { gapCaveats, unreadTestCaveats } from "./askCaveats.js";
import { groundedTouchesAt } from "./askGrounding.js";
import { answerHowUsed, renderUsage } from "./askHowUsed.js";
import { expandShorthand, looksLikeShorthand } from "./askShorthand.js";
import {
  askWhy,
  isWhyQuestion,
  preloadWhyQuestion,
  unitAt,
  WHY_SHAPES,
} from "./askWhy.js";
import { writeReport } from "./check.js";
import { feedbackFor } from "./feedback/feedbackFor.js";
import { knownLibrariesWithoutPack } from "./feedback/knownLibraries.js";
import { readSummariesFromDir } from "./inspect.js";
import { LANGUAGES, languageOfFile } from "./language.js";
import { loadedSummaries } from "./loadedSummaries.js";
import { reachTargetOf } from "./reachTarget.js";
import { sentenceList } from "./sentenceList.js";
import { readSummaries } from "./summaryFile.js";
import { unreadRecordIn } from "./summaryFolder.js";
import {
  ambiguousBoundarySpelling,
  collapseTouches,
  oneTouchPerCall,
  type ResolvedTarget,
  resolveTarget,
  type TargetKind,
} from "./target.js";
import { UsageError } from "./usageError.js";

import type {
  BehavioralSummary,
  Relation,
  TypeShape,
  UnreadPartOf,
  UnreadSide,
  ValueRef,
} from "@suss/behavioral-ir";
import type { CallFacts } from "@suss/checker";
import type { GroundingNote } from "./askGrounding.js";
import type { WhyShape } from "./askWhy.js";
import type { Language } from "./language.js";
import type { LoadedSummaries } from "./loadedSummaries.js";
import type { WhyPacks } from "./whyPacks.js";

/** The questions that ask what does one thing at a given boundary. */
type Direction = "reads" | "writes" | "invokes";

export type QuestionShape =
  | "declares"
  | Direction
  | "calls"
  | "reaches"
  | "reachedBy"
  | "provides"
  | "usedBy"
  | WhyShape;

export interface AskOptions {
  question: string;
  dir?: string;
  file?: string;
  /**
   * Summaries the caller already read, used instead of `dir` or `file`.
   * A server asking many questions over one directory can read it once
   * and pass the same value each time.
   */
  loaded?: LoadedSummaries;
  json?: boolean;
  /** Print every item instead of the first few and a count. */
  all?: boolean;
  output?: string;
  /** The source root for a why question. Defaults to the working directory. */
  project?: string;
  /** The packs a why question's sessions load, as `preloadForQuestion` gave them back. Without them a step only a pack declares is not explained. */
  whyPacks?: WhyPacks;
}

export interface ParsedQuestion {
  shape: QuestionShape;
  subject: string;
  /** The target of a why question: a boundary, a function, or a resolved value. */
  object?: string;
  /** The file and line a why-resolve question points at. */
  at?: { file: string; line: number };
}

export interface AnswerItem {
  text: string;
  data: Record<string, unknown>;
}

export interface Answer {
  shape: QuestionShape;
  subject: string;
  /** The answer in one sentence. */
  headline: string;
  items: AnswerItem[];
  /** The inputs that would let a run answer more. */
  needs: string[];
  /** What could make the answer wrong. */
  caveats: string[];
  /** False when the subject is not in these summaries at all. */
  found: boolean;
  /** Structure that only --json prints, such as chains, hops and costs. */
  detail?: Record<string, unknown>;
}

/** The patterns for the questions answered from summaries alone. */
const SHAPES: ReadonlyArray<{ shape: QuestionShape; pattern: RegExp }> = [
  { shape: "declares", pattern: /^what can i project from\s+(.+)$/i },
  { shape: "declares", pattern: /^what does\s+(.+?)\s+declare$/i },
  { shape: "reads", pattern: /^what reads\s+(.+)$/i },
  { shape: "writes", pattern: /^what writes\s+(.+)$/i },
  { shape: "invokes", pattern: /^what invokes\s+(.+)$/i },
  { shape: "calls", pattern: /^what calls\s+(.+)$/i },
  { shape: "reaches", pattern: /^what does\s+(.+?)\s+reach$/i },
  { shape: "reachedBy", pattern: /^what reaches\s+(.+)$/i },
  { shape: "provides", pattern: /^what does\s+(.+?)\s+(?:provide|export)$/i },
  { shape: "usedBy", pattern: /^how is\s+(.+?)\s+used$/i },
];

const HOW_TO_ASK = `suss ask takes one of eleven questions:
  suss ask 'what can I project from aws.dynamodb:editions#by-publication'
  suss ask 'what reads aws.dynamodb:editions'
  suss ask 'what writes aws.dynamodb:editions'
  suss ask 'what invokes unit:lambda ReportBuilder'
  suss ask 'what calls src/editions/dao.ts'
  suss ask 'what does src/editions/dao.ts reach'
  suss ask 'what reaches src/editions/dao.ts'
  suss ask 'what does @suss/checker provide'
  suss ask 'how is src/editions/dao.ts used'
  suss ask 'why does src/editions/dao.ts reach aws.dynamodb:editions'
  suss ask 'why does handler at src/app.ts:12 resolve to createHandler'
The same five, in symbols: '<- <unit>', '<unit> ->',
'<unit> -> <boundary> ?', 'r<- <boundary>', 'w<- <boundary>'.
Add --dir to say which summaries to read, or pass one summaries file.
A why question reads the source too; --project says where it is when it
is not the working directory.`;

export function ask(options: AskOptions): number {
  return answerQuestion(options).exitCode;
}

/**
 * Runs `ask` and also returns the answer as data, so a long-lived caller
 * in the same process does not have to parse it back off stdout.
 */
export function answerQuestion(options: AskOptions): {
  exitCode: number;
  answer: AnswerJson | null;
} {
  const question = parseQuestion(options.question);
  // The help tells users to run ask with no question to see the list, so
  // that run exits 0.
  const asked = options.question !== undefined && options.question !== "";
  if (question === null) {
    const report =
      options.json === true
        ? `${JSON.stringify(
            {
              question: options.question,
              answer: null,
              message:
                "Not one of the questions suss answers. Run suss --help for the forms.",
            },
            null,
            2,
          )}\n`
        : `${HOW_TO_ASK}\n`;
    writeReport(report, options.output);
    return { exitCode: asked ? 1 : 0, answer: null };
  }

  const answer = answerTo(question, options);
  const rendered = options.json
    ? `${JSON.stringify(asJson(options.question, answer), null, 2)}\n`
    : (RENDERERS[answer.shape] ?? renderAnswer)(answer, options.all === true);
  writeReport(rendered, options.output);
  return {
    exitCode: answer.found ? 0 : 1,
    answer: asJson(options.question, answer),
  };
}

/**
 * The answer about the subject as written, and about the subject without
 * the `?` at its end when these summaries don't have the first one.
 */
function answerTo(question: ParsedQuestion, options: AskOptions): Answer {
  // This question reads the source again, so it's looked up only once.
  if (question.shape === "whyResolves") {
    return askWhy(question, options, () => loadSummaries(options));
  }
  const loaded = loadSummaries(options);
  const lookUp = (one: ParsedQuestion): Answer =>
    one.shape === "whyReaches" || one.shape === "whyResolves"
      ? askWhy(one, options, () => loaded)
      : answerFromSummaries(one.shape, one.subject, loaded);
  const marked = withItsLastMark(options.question);
  const first = marked === null ? null : lookUp(marked);
  return first?.found ? first : lookUp(question);
}

/**
 * What `ask "what reads <boundary>"` or `"what writes <boundary>"` gives
 * as JSON, without printing it, for a caller that asks about every table.
 */
export function unitsAtBoundary(
  direction: "reads" | "writes",
  boundary: string,
  loaded: LoadedSummaries,
): AnswerJson {
  return asJson(
    `what ${direction} ${boundary}`,
    answerDirection(direction, boundary, loaded),
  );
}

/**
 * Loads what a why question needs, which loads asynchronously, so a
 * caller awaits this before asking and passes the result on as
 * `whyPacks`. That is the parsers, and the packs an extraction of the
 * project loads. Other questions read only summaries, need nothing
 * loaded, and get undefined.
 */
export async function preloadForQuestion(
  raw: string,
  project?: string,
): Promise<WhyPacks | undefined> {
  const question = parseQuestion(raw);
  if (question === null || !isWhyQuestion(question)) {
    return undefined;
  }
  return await preloadWhyQuestion(path.resolve(project ?? process.cwd()));
}

/**
 * Whether answering the question reads summaries. A question that does
 * not parse gets the list of questions, and a why-resolve question reads
 * only the source.
 */
export function readsSummaries(raw: string): boolean {
  const question = parseQuestion(raw);
  return question !== null && question.shape !== "whyResolves";
}

export function parseQuestion(raw: string): ParsedQuestion | null {
  const asked = inWords(raw);
  return asked === null ? null : readAs(asked.replace(/\?$/, "").trim());
}

/** The question with its symbols written out, or null for symbols that aren't a question. */
function inWords(raw: string): string | null {
  const written = looksLikeShorthand(raw) ? expandShorthand(raw) : raw;
  return written === null ? null : written.trim();
}

/**
 * The question with a `?` at its end kept as a part of the subject, since
 * Ruby has methods such as `admin?`. Null when it doesn't end in one.
 */
function withItsLastMark(raw: string): ParsedQuestion | null {
  const asked = inWords(raw);
  return asked?.endsWith("?") ? readAs(asked) : null;
}

function readAs(asked: string): ParsedQuestion | null {
  for (const { pattern, read } of WHY_SHAPES) {
    const found = pattern.exec(asked);
    if (found !== null) {
      return read(found);
    }
  }
  for (const { shape, pattern } of SHAPES) {
    const found = pattern.exec(asked);
    if (found !== null) {
      return { shape, subject: found[1].trim() };
    }
  }
  return null;
}

function loadSummaries(options: AskOptions): LoadedSummaries {
  if (options.loaded !== undefined) {
    return options.loaded;
  }
  if (options.dir !== undefined) {
    return loadedSummaries(
      readSummariesFromDir(options.dir),
      unreadRecordIn(options.dir),
    );
  }
  if (options.file !== undefined) {
    return loadedSummaries(readSummaries(options.file));
  }
  throw new UsageError(
    "ask needs summaries to read. Try: suss ask 'what reads aws.dynamodb:editions' --dir summaries/",
  );
}

// ---------------------------------------------------------------------------
// The answers read from summaries alone
// ---------------------------------------------------------------------------

const ANSWERS: Record<
  Exclude<QuestionShape, WhyShape>,
  (subject: string, loaded: LoadedSummaries) => Answer
> = {
  declares: answerDeclares,
  reads: (subject, loaded) => answerDirection("reads", subject, loaded),
  writes: (subject, loaded) => answerDirection("writes", subject, loaded),
  invokes: (subject, loaded) => answerDirection("invokes", subject, loaded),
  calls: answerCallsOf,
  reaches: answerReaches,
  reachedBy: answerReachedBy,
  provides: answerProvides,
  usedBy: answerHowUsed,
};

/** The questions whose answer lists the code that uses the subject. */
const LISTS_USES: ReadonlySet<QuestionShape> = new Set([
  "reads",
  "writes",
  "invokes",
  "calls",
  "usedBy",
]);

function answerFromSummaries(
  shape: Exclude<QuestionShape, WhyShape>,
  subject: string,
  loaded: LoadedSummaries,
): Answer {
  const answer = ANSWERS[shape](subject, loaded);
  if (!answer.found || !LISTS_USES.has(shape)) {
    return answer;
  }
  return {
    ...answer,
    caveats: [
      ...answer.caveats,
      ...unreadTestCaveats(
        subject,
        loaded.unread,
        languagesUsing(subject, loaded.summaries),
      ),
    ],
  };
}

/** The languages of the code a function can be called from, which are its own, or null for a boundary, which any language can use. */
function languagesUsing(
  subject: string,
  summaries: ReadonlyArray<BehavioralSummary>,
): ReadonlySet<Language> | null {
  const resolution = resolveTarget(subject, summaries);
  if (!resolution.matched || resolution.target.kind === "boundary") {
    return null;
  }
  return new Set(
    resolution.target.summaries.flatMap(
      (summary) => languageOfFile(summary.location.file) ?? [],
    ),
  );
}

/** The answers printed as tables of their own. Every other one prints its headline and a line per item. */
const RENDERERS: Partial<
  Record<QuestionShape, (answer: Answer, all: boolean) => string>
> = {
  usedBy: renderUsage,
};

/**
 * The boundary's label in the answer. A subject that matched one boundary
 * gets that boundary's label. A subject that matched several keeps the
 * user's words, and each line then says which boundary it is about.
 */
function boundaryLabelFor(
  subject: string,
  touches: ReadonlyArray<{ touched: { label: string } }>,
): string {
  const labels = new Set(touches.map((touch) => touch.touched.label));
  return labels.size === 1 ? [...labels][0] : subject;
}

/** The questions that list the units at a boundary. */
type AtBoundary = Direction | "calls";

/** "2 units read", "1 unit reads". */
const PLURAL_VERB: Record<AtBoundary, string> = {
  reads: "read",
  writes: "write",
  invokes: "invoke",
  calls: "call",
};

/** What a call suss could not read could be hiding, for each question. */
const HIDDEN_ACTOR: Record<AtBoundary, string> = {
  reads: "a reader",
  writes: "a writer",
  invokes: "a caller",
  calls: "a caller",
};

/** The touches each question lists. Calling a boundary is anything a unit does at it from the outside. */
const LISTED_RELATIONS: Record<AtBoundary, readonly Relation[]> = {
  reads: ["reads"],
  writes: ["writes"],
  invokes: ["invokes"],
  calls: ["reads", "writes", "invokes"],
};

/**
 * A unit's label in a list, where its location prints beside it.
 *
 * A summary identifier is `workspace::file::symbol`, and the file already
 * appears in the parentheses after it, so the label drops the path. The
 * workspace is kept only when the answer spans several workspaces, since
 * only then does it tell two units apart.
 */
function unitLabel(summary: BehavioralSummary, withWorkspace: boolean): string {
  // The settling suffix contains its own `::`, so split the id without it.
  const settledWith = settlingSuffix(summary);
  const parts = (
    settledWith === "" ? originalIdOf(summary) : unsettledSummaryId(summary)
  ).split("::");
  const symbol = `${parts[parts.length - 1] ?? summary.identity.name}${settledWith}`;
  return withWorkspace && parts.length > 2 ? `${parts[0]}::${symbol}` : symbol;
}

function spansWorkspaces(summaries: ReadonlyArray<BehavioralSummary>): boolean {
  return new Set(summaries.map((s) => s.location.workspace)).size > 1;
}

/** ", on the objects made at app/main.py:12:12 and app/repos.py:31:16", or nothing for a unit that is not a copy. */
function constructionsClause(constructions: readonly string[]): string {
  return constructions.length === 0
    ? ""
    : `, on the objects made at ${sentenceList([...constructions].sort())}`;
}

/** ", which grounds to prod-x via wrangler.toml", or nothing. */
function groundsClause(grounding: GroundingNote[] | undefined): string {
  if (grounding === undefined) {
    return "";
  }
  const spelled = grounding
    .map((note) => `${note.to} via ${note.by}`)
    .join(" and ");
  return `, which grounds to ${spelled}`;
}

function notHere(
  shape: QuestionShape,
  subject: string,
  hints: string[],
  loaded: LoadedSummaries,
): Answer {
  const unconfigured = packConfigNeeds(loaded);
  const support = hints.length > 0 ? [] : unreadSupportNeeds(loaded, null);
  const fallback =
    hints.length === 0 &&
    unconfigured.length === 0 &&
    support.length === 0 &&
    nothingPairedIn(loaded.summaries)
      ? [feedbackFor("support-request").offer]
      : [];
  const explained = [...hints, ...unconfigured, ...support];
  return {
    shape,
    subject,
    headline: `There is nothing at ${subject} in these summaries.`,
    items: [],
    needs:
      explained.length > 0
        ? explained
        : [
            `Extract the code that goes through ${subject}, or read its deploy template in with suss contract, then ask again.`,
            ...fallback,
          ],
    caveats: [],
    found: false,
  };
}

/**
 * Support-request offers for libraries, file formats or folders the run
 * recorded it could not read, when they could serve or call the side the
 * question asked about.
 */
function unreadSupportNeeds(
  loaded: LoadedSummaries,
  wanted: UnreadSide | null,
): string[] {
  const known = knownLibrariesWithoutPack();
  const seenLibraries = new Set<string>();
  const lines: string[] = [];
  let genericOffer = false;

  const matches = (sides: readonly UnreadSide[]): boolean =>
    wanted === null ||
    sides.length === 0 ||
    sides.some(
      (side) =>
        side.semantics === wanted.semantics && side.role === wanted.role,
    );

  for (const part of loaded.unread) {
    if (!matches(part.sides) || !isUnreadShown(part)) {
      continue;
    }

    if (
      part.kind === "javascriptLeftOut" ||
      part.kind === "loadedFilesLeftOut" ||
      part.kind === "sourceOutsideProjects"
    ) {
      lines.push(unreadLine(part));
    } else if (part.kind === "libraryWithoutPack") {
      if (seenLibraries.has(part.library)) {
        continue;
      }
      seenLibraries.add(part.library);
      lines.push(
        `${unreadLine(part)}\n${feedbackFor("support-request", { library: part.library }, known).offer}`,
      );
    } else if (part.kind === "formatNotRead") {
      lines.push(unreadLine(part));
      genericOffer = true;
    } else if (part.kind === "projectNoPackRead") {
      lines.push(
        `${unreadLine(part)}\n${feedbackFor("support-request", part.language === undefined ? {} : { language: part.language }, known).offer}`,
      );
    }
  }

  if (genericOffer) {
    lines.push(feedbackFor("support-request", {}, known).offer);
  }
  return lines;
}

/** Whether no boundary in these summaries has both a provider and a consumer. */
function nothingPairedIn(summaries: ReadonlyArray<BehavioralSummary>): boolean {
  const providers = new Set<string>();
  const consumers = new Set<string>();
  for (const { touched } of touchesOfUnits(summaries)) {
    const key = boundaryKeyOf(touched.binding);
    if (key === null) {
      continue;
    }
    if (touched.relation === "provides") {
      if (consumers.has(key)) {
        return false;
      }
      providers.add(key);
    } else {
      if (providers.has(key)) {
        return false;
      }
      consumers.add(key);
    }
  }
  return true;
}

/** What a boundary's semantics and missing role ask of an unread part. */
function wantedSideOf(
  touches: ReadonlyArray<TargetTouch>,
  role: UnreadSide["role"],
): UnreadSide | null {
  const semantics = touches[0]?.touched.binding.semantics.name;
  return semantics === undefined ? null : { semantics, role };
}

/**
 * What to do about each pack the extract left out for want of an
 * option. Whatever that pack reads is missing from these summaries, so
 * extracting the same code again would give the same answer.
 */
function packConfigNeeds(loaded: LoadedSummaries): string[] {
  return loaded.unread
    .filter(
      (part): part is UnreadPartOf<"packNeedsConfig"> =>
        part.kind === "packNeedsConfig",
    )
    .map(
      (need) =>
        `The ${need.pack} pack didn't read anything, because ${need.option} is not set, so whatever it reads is missing here. Write a JSON file such as ${need.example}, pass it to the extract as -f ${need.pack}=<config.json>, then ask again.`,
    );
}

/**
 * The answer when a subject matches more than one boundary, the same
 * rejection `suss check --at` gives. When the subject is also a package
 * with providers here, the answer points at `what does <package>
 * provide`, which lists each export once by its own label.
 */
function ambiguousAnswer(
  shape: QuestionShape,
  subject: string,
  message: string,
  summaries: BehavioralSummary[],
): Answer {
  const packageProviders = providersOfPackage(subject, summaries);
  return {
    shape,
    subject,
    headline: message,
    items: [],
    needs:
      packageProviders.length === 0
        ? []
        : [
            `${subject} is a package. suss ask 'what does ${subject} provide' lists what it exports.`,
          ],
    caveats: [],
    found: false,
  };
}

function answerDeclares(subject: string, loaded: LoadedSummaries): Answer {
  const { summaries } = loaded;
  const ambiguous = ambiguousBoundarySpelling(subject, summaries);
  if (ambiguous !== null) {
    return ambiguousAnswer("declares", subject, ambiguous, summaries);
  }

  const { touches, hints } = groundedTouchesAt(subject, summaries);
  if (touches.length === 0) {
    return notHere("declares", subject, hints, loaded);
  }

  const label = boundaryLabelFor(subject, touches);
  const providers = touches
    .filter((touch) => touch.touched.relation === "provides")
    .map((touch) => touch.summary);
  const declared = providers.flatMap((provider) =>
    declarationsOf(provider).map((entry) => ({
      text: `${entry.what} ${entry.name}${entry.detail === undefined ? "" : ` (${entry.detail})`}  from ${summaryIdentifier(provider)}`,
      data: { ...entry, from: summaryIdentifier(provider) },
    })),
  );

  if (declared.length > 0) {
    return {
      shape: "declares",
      subject,
      headline: `${label} declares ${declared.length} thing${declared.length === 1 ? "" : "s"} you can ask it for:`,
      items: declared,
      needs: [],
      caveats: gapCaveats(providers),
      found: true,
    };
  }

  const missingProviderNeeds =
    providers.length === 0
      ? unreadSupportNeeds(loaded, wantedSideOf(touches, "provider"))
      : [];
  return {
    shape: "declares",
    subject,
    headline: `There is nothing here that says what ${label} serves.`,
    items: touchedFields(touches),
    needs: [
      providers.length === 0
        ? `There is no summary here that provides ${label}. Read the schema or deploy template that declares it: suss contract --from terraform <path> -o summaries/infra.json`
        : `${summaryIdentifier(providers[0])} provides ${label} but doesn't declare anything about it. Whatever suss read it from does not say what the boundary serves.`,
      ...missingProviderNeeds,
      ...(providers.length === 0 &&
      missingProviderNeeds.length === 0 &&
      packConfigNeeds(loaded).length === 0 &&
      nothingPairedIn(summaries)
        ? [feedbackFor("support-request").offer]
        : []),
    ],
    caveats: gapCaveats(touches.map((touch) => touch.summary)),
    found: true,
  };
}

/**
 * What code does at the boundary, for a boundary with no declaration. A
 * list gathered from call sites only shows what callers happened to use,
 * so each line says "code here reads it" and never presents it as a
 * declaration.
 */
function touchedFields(touches: ReadonlyArray<TargetTouch>): AnswerItem[] {
  const items: AnswerItem[] = [];
  for (const { summary, touched } of touches) {
    if (touched.relation === "provides") {
      continue;
    }
    items.push({
      text: `code here ${touched.relation} it${touched.callee === undefined ? "" : ` through ${touched.callee}`}, in ${summaryIdentifier(summary)}`,
      data: {
        unit: summaryIdentifier(summary),
        relation: touched.relation,
        ...(touched.callee !== undefined ? { via: touched.callee } : {}),
      },
    });
  }
  return items;
}

/**
 * Whether the subject is a function-call boundary. Reading, writing and
 * invoking one all mean calling it, so those questions use the `what
 * calls` answer over the call facts and the two agree.
 */
function isFunctionCallBoundary(
  subject: string,
  summaries: BehavioralSummary[],
): boolean {
  const resolution = resolveTarget(subject, summaries);
  return (
    resolution.matched &&
    resolution.target.kind === "boundary" &&
    isCalledInProcess(resolution.target)
  );
}

function isCalledInProcess(target: ResolvedTarget): boolean {
  return target.touches.every((touch) =>
    bindingIs(touch.touched.binding, "function-call"),
  );
}

function answerDirection(
  shape: Direction,
  subject: string,
  loaded: LoadedSummaries,
): Answer {
  if (isFunctionCallBoundary(subject, loaded.summaries)) {
    return { ...answerCalls(subject, loaded), shape };
  }
  return answerAtBoundary(shape, subject, loaded);
}

/**
 * Code calls a route, a table or a queue across the boundary, and no call
 * fact records that, so the answer lists every unit at it from outside.
 */
function answerCallsOf(subject: string, loaded: LoadedSummaries): Answer {
  const resolution = resolveTarget(subject, loaded.summaries);
  if (
    !resolution.matched ||
    resolution.target.kind !== "boundary" ||
    isCalledInProcess(resolution.target)
  ) {
    return answerCalls(subject, loaded);
  }

  // Code that calls the route's handler as a function calls it too.
  const direct = directCalls(
    loaded.callFacts,
    reachTargetOf(resolution.target),
    `the code serving ${subject}`,
  );
  return answerAtBoundary("calls", subject, loaded, direct);
}

const NO_DIRECT_CALLS = { items: [], callers: [], calls: [] };

export function answerAtBoundary(
  shape: AtBoundary,
  subject: string,
  loaded: LoadedSummaries,
  direct: ReturnType<typeof directCalls> = NO_DIRECT_CALLS,
): Answer {
  const { summaries } = loaded;
  const ambiguous = ambiguousBoundarySpelling(subject, summaries);
  if (ambiguous !== null) {
    return ambiguousAnswer(shape, subject, ambiguous, summaries);
  }

  const { touches, hints } = groundedTouchesAt(
    subject,
    summaries,
    LISTED_RELATIONS[shape],
  );
  if (touches.length === 0) {
    return notHere(shape, subject, hints, loaded);
  }

  const label = boundaryLabelFor(subject, touches);
  const matching = byModule(
    oneTouchPerCall(
      touches.filter((touch) =>
        LISTED_RELATIONS[shape].includes(touch.touched.relation),
      ),
    ),
  );
  const named = spansWorkspaces(matching.map((touch) => touch.summary));
  // A question that lists more than one relation says which on each line.
  const saysRelations = LISTED_RELATIONS[shape].length > 1;
  const items = [
    ...matching.map(
      ({ summary, touched, grounding, relations, constructions }) => ({
        text: `${moduleTag(summary)}${unitLabel(summary, named)} (${summary.location.file}:${summary.location.range.start})${touched.label === label ? "" : `  at ${touched.label}`}${touched.callee === undefined ? "" : ` through ${touched.callee}`}${groundsClause(grounding)}${constructionsClause(constructions)}${saysRelations ? `, ${sentenceList(relations)}` : ""}`,
        data: {
          unit: originalIdOf(summary),
          file: summary.location.file,
          line: summary.location.range.start,
          ...(summary.location.module !== undefined
            ? { module: summary.location.module }
            : {}),
          ...(touched.callee !== undefined ? { via: touched.callee } : {}),
          ...(grounding !== undefined ? { grounding } : {}),
          ...(constructions.length > 0
            ? { constructions: [...constructions].sort() }
            : {}),
          ...(saysRelations ? { relations } : {}),
        },
      }),
    ),
    ...direct.items,
  ];
  const listed = [...matching.map((touch) => touch.summary), ...direct.callers];
  const modules = modulesOf(matching);

  const providers = touches
    .filter((touch) => touch.touched.relation === "provides")
    .map((touch) => summaryIdentifier(touch.summary));
  const servedBy =
    providers.length === 0
      ? []
      : [`${label} is provided by ${providers.join(", ")}.`];

  const hidden = hiddenAtBoundary(touches, loaded, {
    actor: HIDDEN_ACTOR[shape],
    label,
    listed,
  });
  if (items.length === 0) {
    const unconfigured = packConfigNeeds(loaded);
    const support = unreadSupportNeeds(
      loaded,
      wantedSideOf(touches, "consumer"),
    );
    const fallback =
      hints.length === 0 &&
      unconfigured.length === 0 &&
      support.length === 0 &&
      nothingPairedIn(summaries)
        ? [feedbackFor("support-request").offer]
        : [];
    return {
      shape,
      subject,
      headline: `There is nothing in these summaries that ${shape} ${label}.`,
      items: [],
      needs: [...servedBy, ...hints, ...unconfigured, ...support, ...fallback],
      caveats: hidden,
      found: true,
    };
  }

  const units = new Set(listed).size;
  return {
    shape,
    subject,
    headline: `${units} unit${units === 1 ? "" : "s"} ${units === 1 ? shape : PLURAL_VERB[shape]} ${label}${fromModules(modules)}:`,
    items,
    ...(modules.length === 0 ? {} : { detail: { modules } }),
    needs: servedBy,
    caveats: [...hints, ...gapCaveats(listed), ...hidden],
    found: true,
  };
}

/**
 * The boundaries a target goes on to touch. A unit's own boundary is left
 * out, since listing that a route serves itself would bury what it calls.
 * For a boundary target, the walk starts from the units that serve it and
 * collects everything they touch.
 */
function reachedFrom(target: ResolvedTarget, facts: CallFacts): ReachedTouch[] {
  const start = reachStart(target);
  const direct =
    target.kind === "boundary" ? touchesOfUnits(start) : target.touches;
  return touchesReached(direct, reachedFunctions(start, facts), facts);
}

function reachStart(target: ResolvedTarget): BehavioralSummary[] {
  return target.kind === "boundary"
    ? unitsServing(target.touches)
    : target.summaries;
}

/**
 * Warns that a boundary the target reaches could be missing, because
 * the code it calls stops at a call suss did not follow. The target's
 * own units print their gaps one by one, so only the code they call is
 * counted here.
 */
function reachCaveats(target: ResolvedTarget, facts: CallFacts): string[] {
  const start = reachStart(target);
  const own = new Set(start);
  const called = [...reachedFunctions(start, facts).keys()]
    .flatMap((fn) => facts.units.get(fn) ?? [])
    .filter(
      (unit) =>
        !own.has(unit) &&
        unit.gaps.some((gap) => gap.type === "unfollowedCall"),
    );
  if (called.length === 0) {
    return [];
  }
  return [
    hiddenBehindLine(
      unfollowedCalls(called),
      "a boundary it reaches",
      "in the code it calls",
    ),
  ];
}

/** Units in a module first, grouped by module name, and the rest after in their order. */
function byModule<T extends { summary: BehavioralSummary }>(
  touches: readonly T[],
): T[] {
  return [...touches].sort((a, b) => {
    const left = a.summary.location.module;
    const right = b.summary.location.module;
    if (left === right) {
      return 0;
    }
    if (left === undefined || right === undefined) {
      return left === undefined ? 1 : -1;
    }
    return left.localeCompare(right);
  });
}

/** `[billing] `, in front of a unit a module listed in suss.json owns. */
function moduleTag(summary: BehavioralSummary): string {
  const module = summary.location.module;
  return module === undefined ? "" : `[${module}] `;
}

/** Each module the units are in, with its units, in the order they are listed. */
function modulesOf(
  touches: ReadonlyArray<{ summary: BehavioralSummary }>,
): Array<{ module: string; units: string[] }> {
  const byName = new Map<string, string[]>();
  for (const { summary } of touches) {
    const module = summary.location.module;
    if (module === undefined) {
      continue;
    }
    const units = byName.get(module) ?? [];
    const unit = summaryIdentifier(summary);
    if (!units.includes(unit)) {
      units.push(unit);
    }
    byName.set(module, units);
  }
  return [...byName].map(([module, units]) => ({ module, units }));
}

/** ", from billing and catalog", or nothing when no unit is in a module. */
function fromModules(modules: ReadonlyArray<{ module: string }>): string {
  if (modules.length === 0) {
    return "";
  }
  return `, from ${sentenceList(modules.map((one) => one.module))}`;
}

/**
 * The number of recorded calls that never resolved to a unit. Any of them
 * could be a step in a chain, so the backward walk may miss boundaries
 * that reach the target, and the answer warns about it.
 */
function unresolvedCallCount(summaries: BehavioralSummary[]): number {
  let count = 0;
  for (const summary of writtenOnly(summaries)) {
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (
          effect.type === "invocation" &&
          effect.summary === undefined &&
          effect.possibleSummaries === undefined
        ) {
          count += 1;
        }
      }
    }
  }
  return count;
}

/**
 * Every boundary whose unit ends up calling into the target, and the
 * calls on the way.
 *
 * This walks the same call facts as `reaches`, in the other direction.
 * Somebody changing a unit needs to know which boundaries behave
 * differently afterwards, so a function is reported only when it serves a
 * boundary of its own, and the functions in between are left out.
 */
function answerReachedBy(subject: string, loaded: LoadedSummaries): Answer {
  const { summaries } = loaded;
  const resolution = resolveTarget(subject, summaries);
  if (!resolution.matched) {
    return {
      shape: "reachedBy",
      subject,
      headline: resolution.message,
      items: [],
      needs: [],
      caveats: [],
      found: false,
    };
  }

  const target = resolution.target;
  const facts = loaded.callFacts;
  const reaching = facts.reaching(reachTargetOf(target));
  const unresolved = unresolvedCallCount(summaries);
  const walkCaveats =
    unresolved === 0
      ? []
      : [
          `warning: ${unresolved} call${unresolved === 1 ? "" : "s"} here didn't resolve to any unit, so a boundary reaching ${subject} through one of them is missing from this answer.`,
        ];
  const items: AnswerItem[] = [];
  const said = new Set<string>();
  for (const [fn, through, possible] of surestFirst(reaching, facts)) {
    for (const own of ownBoundariesOf(facts, fn)) {
      const hops =
        through.length === 0 ? "" : `, by calling ${through.join(", then ")}`;
      const text = `${own.touched.label}${hops}`;
      if (said.has(text)) {
        continue;
      }
      said.add(text);
      const provides = providesKeyOf(own.summary);
      items.push({
        text,
        data: {
          boundary: own.touched.label,
          unit: summaryIdentifier(own.summary),
          through: [...through],
          ...(possible ? { possible } : {}),
          ...(provides !== undefined ? { provides } : {}),
        },
      });
    }
  }

  if (items.length === 0) {
    return {
      shape: "reachedBy",
      subject,
      headline: `There is nothing in these summaries that reaches ${subject}.`,
      items: [],
      needs: [
        "A caller outside these summaries would not be here. Extract the code that calls it into the same folder, then ask again.",
      ],
      caveats: gapCaveats(target.summaries),
      found: true,
    };
  }

  return {
    shape: "reachedBy",
    subject,
    headline: `${items.length} boundar${items.length === 1 ? "y reaches" : "ies reach"} ${subject}:`,
    items,
    needs: [],
    caveats: [...walkCaveats, ...gapCaveats(target.summaries)],
    found: true,
  };
}

function answerReaches(subject: string, loaded: LoadedSummaries): Answer {
  const { summaries } = loaded;
  const resolution = resolveTarget(subject, summaries);
  if (!resolution.matched) {
    return {
      shape: "reaches",
      subject,
      headline: resolution.message,
      items: [],
      needs: [],
      caveats: [],
      found: false,
    };
  }

  const target = resolution.target;
  const seen = new Set<string>();
  const items: AnswerItem[] = [];
  for (const touch of collapseTouches(reachedFrom(target, loaded.callFacts))) {
    const data = {
      boundary: touch.boundary,
      relations: touch.relations,
      unit: touch.unit,
      ...(touch.callee !== undefined ? { via: touch.callee } : {}),
      ...(touch.provides !== undefined ? { provides: touch.provides } : {}),
      ...(touch.through !== undefined ? { through: touch.through } : {}),
      ...(touch.possible === true ? { possible: true } : {}),
    };
    const hops =
      touch.through === undefined || touch.through.length === 0
        ? ""
        : `, by calling ${touch.through.join(", then ")}`;
    const text = `${touch.relations.join(" and ")} ${touch.boundary}${touch.callee === undefined ? "" : `  through ${touch.callee}`}${hops}`;
    if (!seen.has(text)) {
      seen.add(text);
      items.push({ text, data });
    }
  }

  if (items.length === 0) {
    const noProvider =
      target.kind === "boundary" && unitsServing(target.touches).length === 0;
    return {
      shape: "reaches",
      subject,
      headline: noProvider
        ? `There is nothing in these summaries that serves ${subject}, so there is nothing here that goes on from it.`
        : `${subject} doesn't cross any boundary this run knows how to read.`,
      items: [],
      needs: [
        noProvider
          ? `Extract the code serving ${subject} into the same folder, then ask again.`
          : "A pack that reads the library this code calls would say more. suss extract -f <pack> lists what is built in.",
      ],
      caveats: [
        ...gapCaveats(target.summaries),
        ...reachCaveats(target, loaded.callFacts),
      ],
      found: true,
    };
  }

  return {
    shape: "reaches",
    subject,
    headline: `${subject}, ${target.summaries.length} summar${target.summaries.length === 1 ? "y" : "ies"}, reaches ${items.length} boundar${items.length === 1 ? "y" : "ies"}:`,
    items,
    needs: [],
    caveats: [
      ...gapCaveats(target.summaries),
      ...reachCaveats(target, loaded.callFacts),
    ],
    found: true,
  };
}

/**
 * The package name on a summary's own function-call binding. Callers use
 * it together with `providesKeyOf`, so a package subject never matches a
 * summary that only calls into the package.
 */
function packageOf(summary: BehavioralSummary): string | undefined {
  const binding = summary.identity.boundaryBinding;
  return bindingIs(binding, "function-call")
    ? binding.semantics.package
    : undefined;
}

function providersOfPackage(
  pkg: string,
  summaries: ReadonlyArray<BehavioralSummary>,
): BehavioralSummary[] {
  return summaries.filter(
    (summary) =>
      providesKeyOf(summary) !== undefined && packageOf(summary) === pkg,
  );
}

// A boundary subject with callers and no provider means the exporting
// package was never extracted. A unit subject means its summaries were
// read and they only consume boundaries.
const PROVIDES_GAP_NEED: Record<TargetKind, (subject: string) => string> = {
  boundary: (subject) =>
    `There is no summary here that provides ${subject}. Extract the package that exports it with -f package-exports so its package.json exports become boundaries.`,
  summary: (subject) =>
    `The units ${subject} picked out only consume boundaries.`,
  file: (subject) => `The units ${subject} picked out only consume boundaries.`,
  line: (subject) => `The units ${subject} picked out only consume boundaries.`,
  module: (subject) =>
    `The module ${subject} has no public export here. Its public file is its ${sentenceList(
      LANGUAGES.flatMap((language) => PUBLIC_FILE_OF_MODULE[language] ?? []),
      "or",
    )}, unless suss.json gives "public".`,
};

/** The file other modules call a module through, which each adapter looks for, or null when suss doesn't read modules in the language. */
const PUBLIC_FILE_OF_MODULE: Record<Language, string | null> = {
  typescript: "index.ts",
  python: "__init__.py",
  ruby: "the Ruby file named for it",
  go: null,
  rust: null,
};

function providesAnswer(
  subject: string,
  providers: BehavioralSummary[],
  resolvedAs: TargetKind,
): Answer {
  if (providers.length === 0) {
    return {
      shape: "provides",
      subject,
      headline: `There is nothing here that says ${subject} provides a boundary.`,
      items: [],
      needs: [PROVIDES_GAP_NEED[resolvedAs](subject)],
      caveats: [],
      found: true,
    };
  }

  const items = [...providers]
    .sort((a, b) =>
      (providesKeyOf(a) ?? "").localeCompare(providesKeyOf(b) ?? ""),
    )
    .map((summary) => {
      const boundary = providesKeyOf(summary) ?? "";
      return {
        text: `${boundary}, from ${summary.identity.name} (${unitAt(summary)})`,
        data: {
          boundary,
          unit: summaryIdentifier(summary),
          name: summary.identity.name,
          file: summary.location.file,
          line: summary.location.range.start,
          kind: summary.kind,
        },
      };
    });

  return {
    shape: "provides",
    subject,
    headline: `${subject} provides ${items.length} boundar${items.length === 1 ? "y" : "ies"}:`,
    items,
    needs: [],
    caveats: [],
    found: true,
  };
}

// A package's exports are spread over its files, so the subject is tried
// as a package name against every provider before it is tried as a unit.
function answerProvides(subject: string, loaded: LoadedSummaries): Answer {
  const { summaries } = loaded;
  const packageProviders = providersOfPackage(subject, summaries);
  if (packageProviders.length > 0) {
    return providesAnswer(subject, packageProviders, "boundary");
  }

  const resolution = resolveTarget(subject, summaries);
  if (!resolution.matched) {
    return notHere("provides", subject, [], loaded);
  }

  const providers = resolution.target.summaries.filter(
    (summary) => providesKeyOf(summary) !== undefined,
  );
  return providesAnswer(subject, providers, resolution.target.kind);
}

// ---------------------------------------------------------------------------
// Declarations, and what is missing
// ---------------------------------------------------------------------------

interface Declaration {
  what: string;
  name: string;
  detail?: string;
}

/**
 * What a provider declares its boundary serves. Each reader returns an
 * empty list for a summary without its kind of declaration, so a provider
 * that declares two kinds reports both.
 */
const DECLARATION_READERS: ReadonlyArray<
  (summary: BehavioralSummary) => Declaration[]
> = [
  (summary) =>
    (readStorageContractMetadata(summary)?.fields ?? []).map((field) => ({
      what: "field",
      name: field.name,
      ...(field.type !== undefined ? { detail: field.type } : {}),
    })),
  (summary) => {
    const contract = readHttpMetadata(summary)?.declaredContract;
    return [
      ...(contract?.responses ?? []).map((response) => ({
        what: "response",
        name: String(response.statusCode),
      })),
      ...(contract?.responseRanges ?? []).map((range) => ({
        what: "response",
        name: range.spec,
      })),
      ...(contract?.defaultResponse !== undefined
        ? [{ what: "response", name: "default" }]
        : []),
    ];
  },
  (summary) =>
    (readRuntimeContractMetadata(summary)?.envVars ?? []).map((name) => ({
      what: "env var",
      name,
    })),
  respondsWith,
];

/**
 * The responses a handler returns, for a boundary suss read from code.
 *
 * The other readers only cover a boundary with a written spec. A route
 * extracted from source shows the same thing through what it returns,
 * and a caller asking what it can get back gets the same kind of answer
 * either way.
 *
 * A status the run could not resolve is printed as the expression that
 * decides it, so the reader at least learns that another branch exists.
 */
function respondsWith(summary: BehavioralSummary): Declaration[] {
  const seen = new Map<string, Declaration>();
  for (const transition of summary.transitions) {
    const output = transition.output;
    if (output.type !== "response") {
      continue;
    }
    const name = statusName(output.statusCode);
    if (name === null || seen.has(name)) {
      continue;
    }
    const fields = bodyFields(output.body);
    seen.set(name, {
      what: "response",
      name,
      ...(fields === undefined ? {} : { detail: fields }),
    });
  }
  return [...seen.values()];
}

/** A status as the answer prints it, or null when there is nothing to print. */
function statusName(status: ValueRef | null): string | null {
  if (status === null) {
    return null;
  }
  if (status.type === "literal") {
    return String(status.value);
  }
  return status.type === "unresolved"
    ? `decided by ${status.sourceText}`
    : null;
}

/** The top-level fields of a response body, on one line. */
function bodyFields(body: TypeShape | null): string | undefined {
  if (body === null || body.type !== "record") {
    return undefined;
  }
  const fields = Object.keys(body.properties ?? {});
  return fields.length === 0 ? undefined : fields.join(", ");
}

function declarationsOf(summary: BehavioralSummary): Declaration[] {
  return DECLARATION_READERS.flatMap((read) => read(summary));
}

/**
 * What could hide a unit the answer leaves out. A route's caller is a
 * request, so a request whose URL suss could not read could be one. Any
 * other boundary is touched by code, so a call suss did not follow in
 * the code at the boundary, or in what that code calls, could be one.
 * Units the answer lists print their own gaps, so they are left out.
 */
function hiddenAtBoundary(
  touches: ReadonlyArray<TargetTouch>,
  loaded: LoadedSummaries,
  said: {
    actor: string;
    label: string;
    listed: ReadonlyArray<BehavioralSummary>;
  },
): string[] {
  if (touches.some((touch) => bindingIs(touch.touched.binding, "rest"))) {
    return unreadRequestCaveats(
      loaded.summaries,
      `${said.actor} of ${said.label}`,
    );
  }
  const start = [...new Set(touches.map((touch) => touch.summary))];
  const listed = new Set(said.listed);
  const facts = loaded.callFacts;
  const stopped = [
    ...start,
    ...[...reachedFunctions(start, facts).keys()].flatMap(
      (fn) => facts.units.get(fn) ?? [],
    ),
  ].filter(
    (unit) =>
      !listed.has(unit) &&
      unit.gaps.some((gap) => gap.type === "unfollowedCall"),
  );
  if (stopped.length === 0) {
    return [];
  }
  return [
    hiddenBehindLine(
      unfollowedCalls([...new Set(stopped)]),
      said.actor,
      `in the code at ${said.label} or the code it calls`,
    ),
  ];
}

/**
 * The requests here whose URL suss could not read, any of which could
 * be a call to the route the answer is about. A request made through a
 * call suss did not follow is still read where it is made, so this
 * covers it too.
 */
function unreadRequestCaveats(
  summaries: ReadonlyArray<BehavioralSummary>,
  actor: string,
): string[] {
  const unread = writtenOnly(summaries).filter((summary) => {
    const binding = summary.identity.boundaryBinding;
    return (
      BOUNDARY_ROLE[summary.kind] === "consumer" &&
      bindingIs(binding, "rest") &&
      binding.semantics.path === null
    );
  });
  const places = [...new Set(unread.map(unitAt))];
  if (places.length === 0) {
    return [];
  }
  const shown = places.slice(0, 3);
  const more = places.length - shown.length;
  const listed =
    more === 0 ? sentenceList(shown) : `${shown.join(", ")} and ${more} more`;
  return [
    `warning: ${actor} could be one of ${places.length} request${places.length === 1 ? "" : "s"} here whose URL suss could not read: ${listed}.`,
  ];
}

/** The summaries as written. A copy made for one construction of a receiver repeats its original's calls, so it is left out. */
function writtenOnly(
  summaries: ReadonlyArray<BehavioralSummary>,
): BehavioralSummary[] {
  return summaries.filter(
    (summary) => summary.receiverConstruction === undefined,
  );
}

/** The distinct calls the run stopped at across these units. */
export function unfollowedCalls(summaries: ReadonlyArray<BehavioralSummary>): {
  count: number;
  callees: string[];
} {
  const callees = new Set<string>();
  let nameless = 0;
  for (const summary of writtenOnly(summaries)) {
    for (const gap of summary.gaps) {
      if (gap.type !== "unfollowedCall") {
        continue;
      }

      if (gap.callee !== undefined) {
        callees.add(gap.callee);
      } else {
        nameless += 1;
      }
    }
  }
  return {
    count: Math.max(callees.size + nameless, 1),
    callees: [...callees].sort(),
  };
}

/**
 * The single warning for gaps in units the answer did not list. Up to
 * three unfollowed calls are listed by name, so a reader can judge
 * whether any could reach what they asked about. Past that the warning
 * gives only the count, since a long list would stop reading as a warning.
 */
export function hiddenBehindLine(
  stops: { count: number; callees: string[] },
  actor: string,
  where = "elsewhere in this run",
): string {
  if (stops.count === 1) {
    const called = stops.callees.length === 1 ? ` to ${stops.callees[0]}` : "";
    return `warning: ${actor} could be hidden behind an unfollowed call${called} ${where}.`;
  }
  const listed =
    stops.count <= 3 && stops.callees.length === stops.count
      ? ` (${stops.callees.join(", ")})`
      : "";
  return `warning: ${actor} could be hidden behind one of ${stops.count} unfollowed calls${listed} ${where}. Run with --json to see them.`;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

/**
 * An answer as `--json` writes it and as a caller in the same process
 * receives it. A why question adds its chain and hops as extra top-level
 * fields, so the type allows keys beyond the ones every shape has.
 */
export interface AnswerJson {
  question: string;
  shape: QuestionShape;
  subject: string;
  found: boolean;
  headline: string;
  items: unknown[];
  needs: string[];
  caveats: string[];
  [extra: string]: unknown;
}

function asJson(question: string, answer: Answer): AnswerJson {
  return {
    question,
    shape: answer.shape,
    subject: answer.subject,
    found: answer.found,
    headline: answer.headline,
    items: answer.items.map((item) => item.data),
    needs: answer.needs,
    caveats: answer.caveats,
    ...(answer.detail ?? {}),
  };
}

/**
 * How many items an answer prints before it prints a count instead. A
 * question over a repository can match hundreds of units, and a screen of
 * them would bury the lines under the list about what provides the
 * boundary and what suss could not follow.
 */
const ITEMS_SHOWN = 10;

function renderAnswer(answer: Answer, all: boolean): string {
  const shown = all ? answer.items : answer.items.slice(0, ITEMS_SHOWN);
  const hidden = answer.items.length - shown.length;
  const lines = [answer.headline];
  for (const item of shown) {
    lines.push(`  ${item.text}`);
  }
  if (hidden > 0) {
    lines.push(
      `  ... and ${hidden} more. Run the same command with --all to see them.`,
    );
  }
  for (const need of answer.needs) {
    lines.push("", need);
  }
  if (answer.caveats.length > 0) {
    lines.push("", ...answer.caveats);
  }
  return `${lines.join("\n")}\n`;
}
