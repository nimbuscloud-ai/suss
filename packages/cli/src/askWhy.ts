/**
 * The two why questions: why a unit reaches a boundary, and why a value
 * resolves to what it does.
 *
 * The summaries on disk record which unit calls which and where each
 * boundary is touched. Why a callee resolves to a particular function
 * comes from the witness proof over the resolution rules. That proof is
 * computed when the question is asked, by re-reading the source through
 * the adapter for the file's language. When the adapter cannot read the
 * source, the answer says so in a caveat.
 */

import fs from "node:fs";
import path from "node:path";

import { hideSecrets, summaryIdentifier } from "@suss/behavioral-ir";
import {
  boundariesTouchedBy,
  compareChains,
  providesKeyOf,
  reachTargetOfTouches,
  representativeUnit,
} from "@suss/checker";

import { gapCaveats } from "./askCaveats.js";
import { groundedTouchesAt } from "./askGrounding.js";
import { checkedOutSubmodules } from "./gitSubmodules.js";
import { LANGUAGE_LABEL, LANGUAGES, languageOfFile } from "./language.js";
import { LANGUAGE_ADAPTERS } from "./languageAdapters.js";
import { functionsSpelled } from "./reachTarget.js";
import { resolveTarget } from "./target.js";
import { NO_WHY_PACKS, unloadedPackCaveats, whyPacksFor } from "./whyPacks.js";

import type { BehavioralSummary, BoundaryBinding } from "@suss/behavioral-ir";
import type {
  CallFacts,
  CallPath,
  CallRecord,
  FunctionKey,
  ReachTarget,
  TargetTouch,
  TouchedBoundary,
} from "@suss/checker";
import type { ValueLocation, WhyExplained } from "@suss/resolution";
import type { Answer, AnswerItem, AskOptions, ParsedQuestion } from "./ask.js";
import type { Language } from "./language.js";
import type { LoadedSummaries } from "./loadedSummaries.js";
import type { SpelledFunctions } from "./reachTarget.js";
import type { ForEachExplained, WhyPacks } from "./whyPacks.js";

export type WhyShape = "whyReaches" | "whyResolves";

/**
 * What a why question needs from a language's adapter: a way to find the
 * expression the user pointed at, and the proof of what it resolves to.
 * The value `findExpression` or `findCallee` returns is an opaque handle
 * that only goes back into `explain` on the same session.
 */
interface WhySessionLike {
  findExpression(file: string, line: number, text: string): unknown | null;
  findCallee(
    file: string,
    startLine: number,
    endLine: number,
    calleeText: string,
  ): unknown | null;
  explain(value: unknown, options?: { maxDepth?: number }): WhyExplained | null;
}

type OpenSession = (options: {
  dir: string;
  whyPacks: WhyPacks;
}) => WhySessionLike;

/** Loads a language's adapter and its grammar, and gives back what opens a session with them. */
const LOAD_SESSION: ForEachExplained<() => Promise<OpenSession>> = {
  typescript: async () => {
    const { TypeScriptWhySession } = await LANGUAGE_ADAPTERS.typescript();
    return ({ dir, whyPacks }) =>
      new TypeScriptWhySession({ dir, packs: whyPacks.packs.typescript ?? [] });
  },
  python: async () => {
    const { PythonWhySession, preloadPythonGrammar } =
      await LANGUAGE_ADAPTERS.python();
    await preloadPythonGrammar();
    return ({ dir, whyPacks }) =>
      new PythonWhySession({
        dir,
        additionalRoots: checkedOutSubmodules(path.resolve(dir)),
        packs: whyPacks.packs.python ?? [],
      });
  },
  ruby: async () => {
    const { RubyWhySession, preloadRubyGrammar } =
      await LANGUAGE_ADAPTERS.ruby();
    await preloadRubyGrammar();
    return ({ dir, whyPacks }) =>
      new RubyWhySession({ dir, packs: whyPacks.packs.ruby ?? [] });
  },
  go: null,
  rust: null,
};

const loadedSessions = new Map<Language, OpenSession>();

/**
 * Loads every language's adapter and parser before a why question runs,
 * because `askWhy` has to stay synchronous for its other callers.
 */
export async function preloadWhySessions(): Promise<void> {
  await Promise.all(
    LANGUAGES.map(async (language) => {
      const load = LOAD_SESSION[language];
      if (load !== null) {
        loadedSessions.set(language, await load());
      }
    }),
  );
}

function explainsLanguage(language: Language): boolean {
  return LOAD_SESSION[language] !== null;
}

function loadedSession(language: Language): OpenSession {
  const open = loadedSessions.get(language);
  if (open === undefined) {
    throw new Error(
      "A why question reads the source, and the parsers aren't loaded. Await preloadForQuestion before asking one.",
    );
  }
  return open;
}

/** Loads the parsers and the packs a why question about the source under `root` needs. */
export async function preloadWhyQuestion(root: string): Promise<WhyPacks> {
  await preloadWhySessions();
  return await whyPacksFor(root);
}

export function isWhyQuestion(question: ParsedQuestion): boolean {
  return question.shape === "whyReaches" || question.shape === "whyResolves";
}

/**
 * The patterns for the two why questions. The resolve pattern is tried
 * first, because the reach pattern would otherwise split a resolve
 * question at any " reach " inside its target.
 */
export const WHY_SHAPES: ReadonlyArray<{
  pattern: RegExp;
  read: (found: RegExpExecArray) => ParsedQuestion;
}> = [
  {
    pattern: /^why does\s+(.+?)\s+at\s+(.+?):(\d+)\s+resolve to\s+(.+)$/i,
    read: (found) => ({
      shape: "whyResolves",
      subject: found[1].trim(),
      at: { file: found[2].trim(), line: Number(found[3]) },
      object: found[4].trim(),
    }),
  },
  {
    pattern: /^why does\s+(.+?)\s+reach\s+(.+)$/i,
    read: (found) => ({
      shape: "whyReaches",
      subject: found[1].trim(),
      object: found[2].trim(),
    }),
  },
];

/** These answers quote the source, which still has the values a summary hides. */
export function askWhy(
  question: ParsedQuestion,
  options: AskOptions,
  loadSummaries: () => LoadedSummaries,
): Answer {
  return hideSecrets(
    question.shape === "whyResolves"
      ? answerWhyResolves(question, options)
      : answerWhyReaches(question, options, loadSummaries()),
  );
}

function miss(
  shape: WhyShape,
  subject: string,
  headline: string,
  needs: string[] = [],
  caveats: string[] = [],
): Answer {
  return {
    shape,
    subject,
    headline,
    items: [],
    needs,
    caveats,
    found: false,
  };
}

// ---------------------------------------------------------------------------
// Why a value resolves to what it does
// ---------------------------------------------------------------------------

function answerWhyResolves(
  question: ParsedQuestion,
  options: AskOptions,
): Answer {
  const at = question.at as { file: string; line: number };
  const asked = `${question.subject} at ${at.file}:${at.line}`;
  const root = path.resolve(options.project ?? process.cwd());

  if (!fs.existsSync(path.resolve(root, at.file))) {
    return miss("whyResolves", asked, `There is no ${at.file} under ${root}.`, [
      "--project says where the source is when it is not the working directory.",
    ]);
  }

  const language = languageOfFile(at.file) ?? "typescript";
  if (!explainsLanguage(language)) {
    return miss(
      "whyResolves",
      asked,
      `suss can't explain ${asked} yet, because it doesn't explain ${LANGUAGE_LABEL[language]} code.`,
      [
        "`what does <unit> reach` and `what calls <unit>` work for it. Ask one of those instead.",
      ],
    );
  }

  const whyPacks = options.whyPacks ?? NO_WHY_PACKS;
  const packCaveats = unloadedPackCaveats(whyPacks, new Set([language]));

  const open = loadedSession(language);
  let value: unknown | null;
  let explained: WhyExplained | null;
  try {
    const session = open({ dir: root, whyPacks });
    value = session.findExpression(at.file, at.line, question.subject);
    explained = value === null ? null : session.explain(value);
  } catch (error) {
    return miss(
      "whyResolves",
      asked,
      `suss cannot explain ${asked}.`,
      [],
      [adapterReadFailure(root, error, language)],
    );
  }

  if (value === null) {
    return miss(
      "whyResolves",
      asked,
      `${question.subject} isn't written anywhere on line ${at.line} of ${at.file}.`,
    );
  }

  if (explained === null) {
    return miss(
      "whyResolves",
      asked,
      `suss cannot follow ${asked} down to one function.`,
      [
        "The chain either leaves the source suss can read, or more than one value can end it.",
      ],
      packCaveats,
    );
  }

  const resolvedTo = `${explained.target.name} (${explained.target.file}:${explained.target.line})`;
  const matched = spellsValue(question.object ?? "", explained.target);
  return {
    shape: "whyResolves",
    subject: asked,
    headline: matched
      ? `${asked} resolves to ${resolvedTo}:`
      : `${asked} resolves to ${resolvedTo}, not ${question.object}.`,
    items: explanationItems(explained),
    needs: [],
    caveats: packCaveats,
    found: matched,
    detail: { resolution: resolutionJson(explained) },
  };
}

/** The caveat for an adapter that threw, with the first line of its message. */
function adapterReadFailure(
  root: string,
  error: unknown,
  language: Language,
): string {
  const message =
    error instanceof Error ? error.message.split("\n")[0] : String(error);
  return `The source under ${root} could not be read as a ${LANGUAGE_LABEL[language]} project: ${message}. --project says where the source is.`;
}

/** Whether the target in the question is the resolved one, written as a name, a file, or a file and line. */
function spellsValue(spec: string, target: ValueLocation): boolean {
  return (
    spec === target.name ||
    spec === target.file ||
    spec === `${target.file}:${target.line}`
  );
}

/**
 * The resolution chain as answer items: the arrow line, one reason per
 * hop with its notes under it, the assumptions, and a line when the depth
 * cap cut the walk short. Each item's data has the same fact for --json.
 */
function explanationItems(explained: WhyExplained): AnswerItem[] {
  const { explanation, chain } = explained;
  const items: AnswerItem[] = [];
  if (explanation.steps.length === 0) {
    items.push({
      text: "it is written there itself; the chain has no hops",
      data: { chain },
    });
    return items;
  }

  items.push({ text: chain.join(" -> "), data: { chain } });
  for (const step of explanation.steps) {
    items.push({
      text: step.reason,
      data: { rule: step.rule, reason: step.reason },
    });
    for (const note of step.notes) {
      items.push({ text: `  ${note}`, data: { note } });
    }
  }
  for (const assumption of explanation.assumptions) {
    items.push({ text: `assuming ${assumption}`, data: { assumption } });
  }
  if (explanation.truncated) {
    items.push({
      text: "the chain goes on past the proof depth cap",
      data: { truncated: true },
    });
  }
  return items;
}

function resolutionJson(explained: WhyExplained): Record<string, unknown> {
  return {
    target: explained.target,
    chain: explained.chain,
    steps: explained.explanation.steps.map((step) => ({
      rule: step.rule,
      reason: step.reason,
      notes: step.notes,
      assumptions: step.assumptions,
    })),
    truncated: explained.explanation.truncated,
    cost: explained.stats,
  };
}

// ---------------------------------------------------------------------------
// Why a unit reaches a boundary
// ---------------------------------------------------------------------------

/** Where a why question ends, and which bindings count as touching it. */
interface WhyTarget {
  target: ReachTarget;
  label: string;
  /** The bindings at the boundary. Empty when the target is a function. */
  bindings: ReadonlySet<BoundaryBinding>;
}

type WhyTargetSpelled =
  | ({ found: true } & WhyTarget)
  | { found: false; headline: string; needs: string[] };

/** One call on the chain, with the summaries on both sides of it. */
interface WhyHop {
  from: BehavioralSummary;
  callee: string;
  /** Null when the call is to an export nothing here provides. */
  to: BehavioralSummary | null;
  recorded: CallRecord;
  inBackground?: true;
}

function answerWhyReaches(
  question: ParsedQuestion,
  options: AskOptions,
  { summaries, callFacts: facts }: LoadedSummaries,
): Answer {
  const subject = functionsSpelled(question.subject, summaries, facts);
  if (!subject.found) {
    return miss("whyReaches", question.subject, subject.headline);
  }

  const target = whyTargetSpelled(question.object ?? "", summaries, facts);
  if (!target.found) {
    return miss("whyReaches", question.subject, target.headline, target.needs);
  }

  const reaching = facts.reaching(target.target);
  if (reaching.size === 0) {
    return miss(
      "whyReaches",
      question.subject,
      `There is nothing in these summaries that goes through ${target.label}.`,
      [`Extract the code that goes through ${target.label}, then ask again.`],
    );
  }

  const found = bestFrom(subject.target.functions, reaching);
  if (found === null) {
    const nearest = nearestTo(reaching, facts);
    return miss(
      "whyReaches",
      question.subject,
      `These summaries don't say that ${question.subject} reaches ${target.label}.`,
      [
        `${target.label} is where ${nearest.text} go${nearest.one ? "es" : ""}, and there is no call chain here that connects ${question.subject} to ${nearest.one ? "it" : "any of them"}.`,
      ],
    );
  }

  const start = representativeUnit(facts, found.start);
  return reachAnswer(
    question.subject,
    start,
    hopsOf(start, found.path, facts),
    target,
    options,
  );
}

/**
 * Resolves the target of a why question. A function is matched the same
 * way as in `what calls`, so a bare name that could mean two functions is
 * rejected with both listed. Anything else is matched as a boundary, the
 * same way as in `what reads`, deployed names included.
 */
function whyTargetSpelled(
  spec: string,
  summaries: BehavioralSummary[],
  facts: CallFacts,
): WhyTargetSpelled {
  const resolution = resolveTarget(spec, summaries);
  const spelledAsUnit =
    resolution.matched && resolution.target.kind !== "boundary";
  if (spelledAsUnit) {
    return functionTarget(functionsSpelled(spec, summaries, facts));
  }

  const grounded = groundedTouchesAt(spec, summaries);
  if (grounded.touches.length > 0) {
    return {
      found: true,
      target: reachTargetOfTouches(grounded.touches),
      label: boundaryLabelFor(spec, grounded.touches),
      bindings: new Set(grounded.touches.map((touch) => touch.touched.binding)),
    };
  }

  // The call facts can still match a name resolveTarget does not, such
  // as a method written without its class.
  const spelled = functionsSpelled(spec, summaries, facts);
  if (spelled.found) {
    return functionTarget(spelled);
  }
  return {
    found: false,
    headline: `There is nothing in these summaries that goes through ${spec}.`,
    needs: [
      ...grounded.hints,
      `Extract the code that goes through ${spec}, then ask again.`,
    ],
  };
}

function functionTarget(spelled: SpelledFunctions): WhyTargetSpelled {
  if (!spelled.found) {
    return { found: false, headline: spelled.headline, needs: [] };
  }
  return {
    found: true,
    target: spelled.target,
    label: spelled.label,
    bindings: new Set(),
  };
}

/** The label the touches share, or what the user typed when they differ. */
function boundaryLabelFor(
  spec: string,
  touches: ReadonlyArray<TargetTouch>,
): string {
  const labels = new Set(touches.map((touch) => touch.touched.label));
  return labels.size === 1 ? [...labels][0] : spec;
}

/** The subject's function with the best path to the target, if any reaches it. */
function bestFrom(
  starts: ReadonlyArray<FunctionKey>,
  reaching: ReadonlyMap<FunctionKey, CallPath>,
): { start: FunctionKey; path: CallPath } | null {
  let best: { start: FunctionKey; path: CallPath } | null = null;
  for (const start of starts) {
    const path = reaching.get(start);
    if (path === undefined) {
      continue;
    }
    if (best === null || compareChains(path, best.path) < 0) {
      best = { start, path };
    }
  }
  return best;
}

const NEAREST_SHOWN = 5;

/**
 * The functions that touch the target or call it directly, as a phrase.
 * Several summaries can share a name and a busy export can have dozens
 * of direct callers, so the names are deduplicated and capped.
 */
function nearestTo(
  reaching: ReadonlyMap<FunctionKey, CallPath>,
  facts: CallFacts,
): { text: string; one: boolean } {
  const names = [
    ...new Set(
      [...reaching]
        .filter(([, path]) => path.length <= 1)
        .map(([fn]) => representativeUnit(facts, fn).identity.name),
    ),
  ];
  const shown = names.slice(0, NEAREST_SHOWN);
  const rest = names.length - shown.length;
  return {
    text: rest > 0 ? `${shown.join(", ")} and ${rest} more` : shown.join(", "),
    one: names.length === 1,
  };
}

/** The path's hops with the summary on each side, starting from the subject. */
function hopsOf(
  start: BehavioralSummary,
  path: CallPath,
  facts: CallFacts,
): WhyHop[] {
  const hops: WhyHop[] = [];
  let from: BehavioralSummary | null = start;
  for (const hop of path) {
    if (from === null) {
      break;
    }
    const to = hop.to === null ? null : representativeUnit(facts, hop.to);
    hops.push({ ...hop, from, to });
    from = to;
  }
  return hops;
}

/** A summary's location as an answer prints it, `file:line`. */
export function unitAt(summary: BehavioralSummary): string {
  return `${summary.location.file}:${summary.location.range.start}`;
}

/** A summary's location, followed by the boundary it provides when it has one. */
function locationClause(summary: BehavioralSummary): string {
  const provides = providesKeyOf(summary);
  return `${unitAt(summary)}${provides === undefined ? "" : `, provides ${provides}`}`;
}

function reachAnswer(
  subject: string,
  start: BehavioralSummary,
  hops: WhyHop[],
  target: WhyTarget,
  options: AskOptions,
): Answer {
  const root = path.resolve(options.project ?? process.cwd());
  const startName = start.identity.name;
  const last = hops.length === 0 ? start : hops[hops.length - 1].to;
  const ending = last === null ? null : touchAtTarget(last, target);

  const chain = [
    startName,
    ...hops.map((hop) => hop.callee),
    ...(ending?.callee !== undefined ? [ending.callee] : []),
  ];

  const items: AnswerItem[] = [{ text: chain.join(" -> "), data: { chain } }];
  const caveats: string[] = [];
  const whyPacks = options.whyPacks ?? NO_WHY_PACKS;
  const sessions = new Map<Language, WhySessionLike | null>();
  const sessionFor = (language: Language): WhySessionLike | null => {
    const cached = sessions.get(language);
    if (cached !== undefined) {
      return cached;
    }
    const opened = openSession(language, root, whyPacks);
    sessions.set(language, opened);
    return opened;
  };
  const hopsJson: Array<Record<string, unknown>> = [];
  let missingProofs = false;
  const notExplained = new Set<Language>();

  for (const hop of hops) {
    items.push({ text: hopLine(hop), data: hopJson(hop) });
    const hopLanguage = languageOfFile(hop.from.location.file) ?? "typescript";
    const explains = explainsLanguage(hopLanguage);
    if (provable(hop) && !explains) {
      notExplained.add(hopLanguage);
    }

    const explained =
      provable(hop) && explains
        ? explainHop(sessionFor(hopLanguage), hop)
        : null;
    if (provable(hop) && explains && explained === null) {
      missingProofs = true;
    }
    for (const item of explained === null ? [] : explanationItems(explained)) {
      items.push({ text: `  ${item.text}`, data: item.data });
    }
    hopsJson.push({
      ...hopJson(hop),
      ...(explained === null ? {} : { resolution: resolutionJson(explained) }),
    });
  }

  if (last !== null && ending !== null) {
    const through =
      ending.callee === undefined ? "" : ` through ${ending.callee}`;
    const where =
      hops.length === 0
        ? `, in its own body (${locationClause(last)})`
        : ` (${locationClause(last)})`;
    const provides = providesKeyOf(last);
    items.push({
      text: `${last.identity.name} ${ending.relation} ${ending.label}${through}${where}`,
      data: {
        unit: summaryIdentifier(last),
        relation: ending.relation,
        boundary: ending.label,
        ...(ending.callee !== undefined ? { via: ending.callee } : {}),
        ...(provides !== undefined ? { provides } : {}),
      },
    });
  }

  if (missingProofs) {
    caveats.push(
      `The source under ${root} does not line up with these summaries, so some hops show without their resolution steps. --project says where the source is.`,
    );
  }
  for (const language of notExplained) {
    caveats.push(
      `suss doesn't explain ${LANGUAGE_LABEL[language]} code yet, so the calls written in it are shown without the steps that say what each one runs.`,
    );
  }
  caveats.push(...unloadedPackCaveats(whyPacks, new Set(sessions.keys())));
  const along = [start, ...hops.map((hop) => hop.to)].filter(
    (unit): unit is BehavioralSummary => unit !== null,
  );
  caveats.push(...gapCaveats(along));

  return {
    shape: "whyReaches",
    subject,
    headline: `${startName} reaches ${target.label}:`,
    items,
    needs: [],
    caveats,
    found: true,
    detail: {
      boundary: target.label,
      chain,
      hops: hopsJson,
    },
  };
}

/**
 * What the last function on the chain does at the target: its touch on
 * the boundary in the question, or the export it provides when the target
 * is a function. Returns null for a function with no boundary of its own,
 * since the hop that reached it already ends the chain.
 */
function touchAtTarget(
  unit: BehavioralSummary,
  target: WhyTarget,
): TouchedBoundary | null {
  const touches = boundariesTouchedBy(unit);
  if (target.bindings.size > 0) {
    return touches.find((touch) => target.bindings.has(touch.binding)) ?? null;
  }
  return touches.find((touch) => touch.relation === "provides") ?? null;
}

const HOP_LINE: Record<CallRecord, (hop: WhyHop) => string> = {
  // The bound line already ends with the export hop.to provides, so only
  // the written line adds it after hop.to's location.
  written: (hop) =>
    `${hop.from.identity.name} (${locationClause(hop.from)}) calls ${hop.callee}, and that call runs ${hop.to?.identity.name} (${hop.to === null ? "" : locationClause(hop.to)}):`,
  bound: (hop) =>
    hop.to === null
      ? `${hop.from.identity.name} (${locationClause(hop.from)}) is bound to ${hop.callee}, and there is nothing in these summaries that provides it`
      : `${hop.from.identity.name} (${locationClause(hop.from)}) is bound to ${hop.callee}, which ${hop.to.identity.name} (${unitAt(hop.to)}) provides`,
  // `hop.callee` is the receiving function's name plus the parameter it
  // calls the passed function as, e.g. "walkStatements, which calls it as visit".
  passed: (hop) =>
    `${hop.from.identity.name} (${locationClause(hop.from)}) passes ${hop.to?.identity.name} to ${hop.callee}:`,
  wraps: (hop) =>
    `${hop.callee} (${hop.to === null ? "" : locationClause(hop.to)}) is registered around ${hop.from.identity.name} (${locationClause(hop.from)}), so it runs on the way in:`,
  possible: (hop) =>
    `${hop.from.identity.name} (${locationClause(hop.from)}) calls ${hop.callee}, which picks a function at run time, and one it may run is ${hop.to?.identity.name} (${hop.to === null ? "" : locationClause(hop.to)}):`,
  sent: (hop) =>
    `${hop.from.identity.name} (${locationClause(hop.from)}) enqueues ${hop.callee}, and ${hop.to?.identity.name} (${hop.to === null ? "" : locationClause(hop.to)}) runs it later:`,
};

/** The line for a call that starts a task, for the two records such a call can have. */
const BACKGROUND_LINE: Partial<Record<CallRecord, (hop: WhyHop) => string>> = {
  written: (hop) =>
    `${hop.from.identity.name} (${locationClause(hop.from)}) starts ${hop.callee}, which runs ${hop.to?.identity.name} (${hop.to === null ? "" : locationClause(hop.to)}) in the background:`,
  passed: (hop) =>
    `${hop.from.identity.name} (${locationClause(hop.from)}) passes ${hop.to?.identity.name} to ${hop.callee}, and it runs in the background:`,
};

function hopLine(hop: WhyHop): string {
  const line =
    hop.inBackground === true ? BACKGROUND_LINE[hop.recorded] : undefined;
  return (line ?? HOP_LINE[hop.recorded])(hop);
}

function hopJson(hop: WhyHop): Record<string, unknown> {
  const fromProvides = providesKeyOf(hop.from);
  const toProvides = hop.to === null ? undefined : providesKeyOf(hop.to);
  return {
    from: summaryIdentifier(hop.from),
    ...(fromProvides !== undefined ? { fromProvides } : {}),
    callee: hop.callee,
    to: hop.to === null ? null : summaryIdentifier(hop.to),
    ...(toProvides !== undefined ? { toProvides } : {}),
    recorded: hop.recorded,
    ...(hop.inBackground === true ? { inBackground: true } : {}),
  };
}

/** Only a call written in the source has a resolution proof to show. */
function provable(hop: WhyHop): boolean {
  return hop.recorded === "written";
}

/** Returns null when the adapter cannot open the root as a project in this language. */
function openSession(
  language: Language,
  root: string,
  whyPacks: WhyPacks,
): WhySessionLike | null {
  const open = loadedSession(language);
  try {
    return open({ dir: root, whyPacks });
  } catch {
    return null;
  }
}

/**
 * The witness proof for one hop. Finds the recorded call within the
 * caller's lines and explains what its callee resolves to. Returns null
 * when the source and the summaries disagree, and the caller then prints
 * one caveat for the whole answer.
 */
function explainHop(
  session: WhySessionLike | null,
  hop: WhyHop,
): WhyExplained | null {
  if (session === null) {
    return null;
  }
  try {
    const range = hop.from.location.range;
    const callee = session.findCallee(
      hop.from.location.file,
      range.start,
      range.end,
      hop.callee,
    );
    return callee === null ? null : session.explain(callee);
  } catch {
    return null;
  }
}
