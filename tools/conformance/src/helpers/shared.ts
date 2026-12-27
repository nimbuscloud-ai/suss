/**
 * Shared types, grading, and file helpers for project-helper conformance tests.
 * Each boundary kind supplies its own `HelperKindSpec` (cases, runners, record
 * normalization, summary extraction, and optional `suss ask` question).
 */

import fs from "node:fs";
import path from "node:path";

import { payloadKeysOf } from "../project.js";
import { sortedSet } from "../rows.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Language, LanguageRunner } from "../languages.js";
import type { AskJson } from "../suss.js";

export type HelperKind =
  | "http"
  | "env"
  | "queue"
  | "table"
  | "graphql"
  | "bucket"
  | "topic";

export const HELPER_KINDS: readonly HelperKind[] = [
  "http",
  "env",
  "queue",
  "table",
  "graphql",
  "bucket",
  "topic",
];

/** The languages most kinds have programs in. `env` has them in Go and Rust too. */
export type HelperLanguage = Extract<
  Language,
  "typescript" | "python" | "ruby"
>;

export const HELPER_LANGUAGES: readonly HelperLanguage[] = [
  "typescript",
  "python",
  "ruby",
];

export const HELPERS_DIR = path.resolve(import.meta.dirname, "../../helpers");

export const RECORD_HOST = "127.0.0.1";
export const RECORD_STAGE = "prod";

export interface CallerInvocation {
  /** Normalized camelCase caller name (`orders`, `defaultItems`, `region`, ...). */
  readonly caller: string;
  /** Arguments passed to the caller function when recording. */
  readonly args?: readonly (string | boolean | readonly string[])[];
  /** Arguments in Go and Rust, where a caller can't leave one out. Without it, they get `args`. */
  readonly everyArg?: readonly (string | boolean)[];
  /** The one language whose program has this caller. */
  readonly only?: Language;
  /** True when the caller reads nothing, so any access that suss lists for it is wrong. */
  readonly readsNothing?: true;
  /** True when the caller passes a runtime value static analysis cannot know. */
  readonly unknown?: true;
  /** True when suss may leave the caller unread as long as it records an unread entry. */
  readonly mayBeUnread?: true;
  /** Readable static suffix when a prefix comes from deployment environment (`${stage}-orders`). */
  readonly partialSuffix?: string;
  /** True when the case tests passing the message payload through the helper. */
  readonly recordPayload?: true;
  /** True when the case tests passing filter keys through the helper. */
  readonly recordFilters?: true;
  /** True when the case tests passing GraphQL variables through the helper. */
  readonly recordVariables?: true;
  /** True when the case checks which response body fields the caller reads. */
  readonly recordFields?: true;
  /** True when recording passes the module's exported `RUNTIME_DOC` as the argument. */
  readonly runtimeDocArg?: true;
}

export interface HelperCaseSpec {
  readonly name: string;
  readonly description: string;
  /** Normalized camelCase names of helper units whose unread summaries are allowed. */
  readonly helpers: readonly string[];
  /** True when suss may miss a caller, so `what calls <helper>` needs a caveat if it leaves one out. */
  readonly otherCallers?: true;
  /** True when the first of `helpers` is exported, which Go shows in its name. */
  readonly exportsHelper?: true;
  /** Invocations the recorder executes to observe every access the case performs. */
  readonly invocations: readonly CallerInvocation[];
}

export type Verdict = "right" | "in doubt" | "missing" | "silent" | "wrong";

export interface HelperBugEntry {
  readonly case: string;
  readonly language: Language;
  readonly verdict: Exclude<Verdict, "right">;
  readonly detail: string;
}

export interface HelperBugsFile {
  readonly bugs: readonly HelperBugEntry[];
}

/** Normalized target recorded at runtime for any outgoing helper kind. */
export interface ExpectedAccess {
  readonly caller: string;
  readonly verb: string | null;
  readonly target: string;
  readonly payload?: readonly string[];
  readonly filters?: readonly string[];
  readonly fields?: readonly string[];
  readonly variables?: readonly string[];
  readonly partialSuffix?: string;
  readonly unknown?: true;
  readonly mayBeUnread?: true;
}

/** Normalized observation extracted from `BehavioralSummary`. */
export interface ExtractedAccess {
  readonly unit: string;
  readonly verb: string | null;
  readonly target: string | null;
  readonly payload?: readonly string[];
  readonly filters?: readonly string[];
  readonly fields?: readonly string[];
  readonly variables?: readonly string[];
  readonly confidence: string;
  /** Whether the summary gave a reason (confidence.reason or a gap) when confidence is below high. */
  readonly hasReason?: boolean;
}

export interface GradeResult {
  readonly kind: HelperKind;
  readonly caseName: string;
  readonly language: Language;
  readonly verdict: Verdict;
  readonly detail: string;
}

export type RecordedFile<T> = Readonly<
  Record<string, Readonly<Partial<Record<Language, readonly T[]>>>>
>;

/** Per-kind definition stored in the `HELPER_KIND_SPECS` record. */
export interface HelperKindSpec<T = unknown> {
  readonly kind: HelperKind;
  readonly languages: readonly Language[];
  readonly runners: Readonly<Partial<Record<Language, LanguageRunner>>>;
  readonly cases: readonly HelperCaseSpec[];
  /** True when a concrete observation must include a non-null verb (`http`, `table`, `graphql`, `bucket`). */
  readonly requiresVerb: boolean;
  /** True when an access with a full target but missing verb uses `? <target>` formatting (`http`). */
  readonly unknownVerbLabel?: true;
  readonly normalizeRecorded: (entries: readonly T[]) => ExpectedAccess[];
  readonly extractAccesses: (
    summaries: readonly BehavioralSummary[],
  ) => ExtractedAccess[];
  readonly askQuestion?: (
    language: Language,
    verb: string | null,
    target: string,
  ) => string;
}

/**
 * Converts snake_case or receiver-qualified names (`Client#create_order`, `App.region`,
 * `main.ts::loadItem#GET /orders`) and Go's exported ones (`helper.Setting`) to camelCase.
 */
export function normalizeUnitName(raw: string): string {
  const withoutRoute = raw.replace(/#[^#]*\s.*$/, "");
  const leaf = withoutRoute.split(/[.#:/]/).at(-1) ?? withoutRoute;
  return leaf
    .replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase())
    .replace(/^[A-Z](?=[a-z])/, (ch) => ch.toLowerCase());
}

/** Converts camelCase (`createOrder`) to snake_case (`create_order`) for Python/Ruby invocation. */
export function toSnakeCase(name: string): string {
  return name.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}

/** Whether the summary itself says that something in the unit wasn't read. */
export function isSummaryUnread(summary: BehavioralSummary): boolean {
  return summary.gaps.length > 0 || summary.confidence.level !== "high";
}

/** Whether the summary carries an explicit reason (confidence.reason or a gap). */
export function hasSummaryReason(summary: BehavioralSummary): boolean {
  return (
    (summary.confidence.reason !== undefined &&
      summary.confidence.reason.trim() !== "") ||
    summary.gaps.length > 0
  );
}

/** Shared extraction for `storage-access` summaries (`table` and `bucket`). */
export function extractStorageAccesses(
  summaries: readonly BehavioralSummary[],
): ExtractedAccess[] {
  const accesses: ExtractedAccess[] = [];
  for (const summary of summaries) {
    const unit = normalizeUnitName(summary.identity.name);
    const unread = isSummaryUnread(summary);
    const hasReason = hasSummaryReason(summary);
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (
          effect.type !== "interaction" ||
          effect.interaction.class !== "storage-access" ||
          effect.binding.semantics.name !== "storage"
        ) {
          continue;
        }
        const raw = effect.binding.semantics.container;
        const filters = sortedSet(effect.interaction.selector ?? []);
        accesses.push({
          unit,
          verb: effect.interaction.kind,
          target: raw === null || raw === "" ? null : raw,
          ...(unread && filters.length === 0 ? {} : { filters }),
          confidence: summary.confidence.level,
          hasReason,
        });
      }
    }
  }
  return accesses;
}

/** Shared extraction for `message-send` summaries (`queue` and `topic`). */
export function extractMessageSends(
  summaries: readonly BehavioralSummary[],
  normalizeChannel: (messageBus: string, raw: string | null) => string | null,
): ExtractedAccess[] {
  const sends: ExtractedAccess[] = [];
  for (const summary of summaries) {
    const unit = normalizeUnitName(summary.identity.name);
    const unread = isSummaryUnread(summary);
    const hasReason = hasSummaryReason(summary);
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (
          effect.type !== "interaction" ||
          effect.interaction.class !== "message-send" ||
          effect.binding.semantics.name !== "message-bus"
        ) {
          continue;
        }
        const target = normalizeChannel(
          effect.binding.semantics.messageBus,
          effect.binding.semantics.channel,
        );
        const payload = payloadKeysOf(effect.interaction.body);
        sends.push({
          unit,
          verb: null,
          target,
          ...(unread && payload.length === 0 ? {} : { payload }),
          confidence: summary.confidence.level,
          hasReason,
        });
      }
    }
  }
  return sends;
}

/** Questions to ask `suss ask` for one kind spec, language, and recorded concrete accesses. */
export function askQuestionsForSpec(
  kindSpec: HelperKindSpec,
  expected: readonly ExpectedAccess[],
  language: Language,
): string[] {
  const buildQuestion = kindSpec.askQuestion;
  if (buildQuestion === undefined) {
    return [];
  }
  const concrete = expected.filter(
    (item) => item.unknown !== true && item.partialSuffix === undefined,
  );
  return [
    ...new Set(
      concrete.map((item) => buildQuestion(language, item.verb, item.target)),
    ),
  ];
}

/**
 * Questions `gradeHelperCase` will actually consult for one case: only concrete
 * items where `extracted` has a matching `(caller, verb, target)` observation.
 */
export function askQuestionsNeededForSpec(
  kindSpec: HelperKindSpec,
  expected: readonly ExpectedAccess[],
  extracted: readonly ExtractedAccess[],
  language: Language,
): string[] {
  const matched = expected.filter(
    (item) =>
      item.unknown !== true &&
      item.partialSuffix === undefined &&
      extracted.some(
        (access) =>
          access.unit === item.caller &&
          access.verb === item.verb &&
          access.target === item.target,
      ),
  );
  return askQuestionsForSpec(kindSpec, matched, language);
}

/** Asks who calls the case's helper, by the name the helper has in that language. */
export function callerListQuestion(
  spec: HelperCaseSpec,
  language: Language,
): string {
  return `what calls ${WRITTEN_NAMES[language](spec.helpers[0], spec.exportsHelper === true)}`;
}

/** How each language writes a function that the case tables have in camelCase. */
const WRITTEN_NAMES: Record<
  Language,
  (name: string, exported: boolean) => string
> = {
  typescript: (name) => name,
  python: toSnakeCase,
  ruby: toSnakeCase,
  rust: toSnakeCase,
  // Go exports a name by writing its first letter as a capital.
  go: (name, exported) =>
    exported ? name.charAt(0).toUpperCase() + name.slice(1) : name,
};

const VERDICTS_FROM_BEST: readonly Verdict[] = [
  "right",
  "in doubt",
  "missing",
  "silent",
  "wrong",
];

function worseOf(one: Verdict, other: Verdict): Verdict {
  return VERDICTS_FROM_BEST.indexOf(one) > VERDICTS_FROM_BEST.indexOf(other)
    ? one
    : other;
}

/**
 * Grades the list of the helper's callers on top of the case's own grade.
 * A list with every caller that ran is right, and so is one with a caveat.
 * Any other list is `silent`, since it looks as if no other caller exists.
 * The case keeps its own mistakes in the detail, so that a fix for one of
 * the two shows.
 */
export function gradeCallerList(
  graded: GradeResult,
  spec: HelperCaseSpec,
  expected: readonly ExpectedAccess[],
  answer: AskJson,
): GradeResult {
  const listed = new Set(
    answer.items.map(({ unit }) => normalizeUnitName(unit ?? "")),
  );
  const callers = new Set(expected.map(({ caller }) => caller));
  // The recorder calls an exported helper itself, as another project would.
  const leftOut = [...callers]
    .filter((caller) => !listed.has(caller))
    .map((caller) =>
      spec.helpers.includes(caller) ? "other projects" : caller,
    );
  if (leftOut.length === 0 || answer.caveats.length > 0) {
    return graded;
  }

  const mistake = `ask "${answer.question}" leaves out ${leftOut.join(", ")} without a caveat`;
  return {
    ...graded,
    verdict: worseOf(graded.verdict, "silent"),
    detail:
      graded.verdict === "right" ? mistake : `${graded.detail}; ${mistake}`,
  };
}

function formatTarget(verb: string | null, target: string): string {
  return verb === null ? target : `${verb} ${target}`;
}

function hasFullTarget(access: ExtractedAccess): boolean {
  return access.target !== null && !access.target.includes("{");
}

function isConcreteAccess(
  kindSpec: HelperKindSpec,
  access: ExtractedAccess,
): boolean {
  if (!hasFullTarget(access)) {
    return false;
  }
  return kindSpec.requiresVerb ? access.verb !== null : true;
}

function isConfidentAccess(
  kindSpec: HelperKindSpec,
  access: ExtractedAccess,
): boolean {
  return isConcreteAccess(kindSpec, access) && access.confidence === "high";
}

function accessKey(unit: string, verb: string | null, target: string): string {
  return `${unit}|${verb ?? ""}|${target}`;
}

function sameSortedList(
  actual: readonly string[] | undefined,
  expected: readonly string[],
): boolean {
  if (actual === undefined || actual.length !== expected.length) {
    return false;
  }
  const a = [...actual].sort();
  const b = [...expected].sort();
  return a.every((value, index) => value === b[index]);
}

function matchesPartialSuffix(target: string | null, suffix: string): boolean {
  return Boolean(target?.includes("{") && target.endsWith(suffix));
}

function gradeListProperty(
  matching: readonly ExtractedAccess[],
  expected: readonly string[],
  label: string,
  caller: string,
  property: "payload" | "filters" | "fields" | "variables",
  ignoreTemplatePlaceholders: boolean,
  wrong: string[],
  missing: string[],
  inDoubt: string[],
): void {
  const matched = matching.some((access) =>
    sameSortedList(access[property], expected),
  );
  if (matched) {
    return;
  }
  const extra = matching.flatMap((access) =>
    (access[property] ?? []).filter(
      (entry) =>
        (!ignoreTemplatePlaceholders || !entry.includes("{")) &&
        !expected.includes(entry),
    ),
  );
  if (extra.length > 0) {
    wrong.push(
      `extra ${property} [${[...new Set(extra)].sort().join(", ")}] on ${caller} ${label}`,
    );
    return;
  }
  const markedUnread = matching.some((access) => {
    const list = access[property];
    if (list === undefined) {
      return true;
    }
    return (
      ignoreTemplatePlaceholders && list.some((entry) => entry.includes("{"))
    );
  });
  if (markedUnread) {
    inDoubt.push(`${caller} ${label} ${property} unread`);
  } else {
    missing.push(`${caller} ${label} ${property} missing`);
  }
}

/**
 * Grades extracted observations (and optional `suss ask` results) for one
 * `(kindSpec, case, language)` against the recorded accesses.
 */
export function gradeHelperCaseWithSpec(
  kindSpec: HelperKindSpec,
  spec: HelperCaseSpec,
  language: Language,
  expected: readonly ExpectedAccess[],
  extracted: readonly ExtractedAccess[],
  askResults: ReadonlyMap<string, AskJson> = new Map(),
): GradeResult {
  const helperNames = new Set(spec.helpers.map(normalizeUnitName));
  const concrete = expected.filter(
    (item) => item.unknown !== true && item.partialSuffix === undefined,
  );
  const partialItems = expected.filter(
    (item) => item.unknown !== true && item.partialSuffix !== undefined,
  );
  const unknownItems = expected.filter((item) => item.unknown === true);
  const concreteKeys = new Set(
    concrete.map((item) => accessKey(item.caller, item.verb, item.target)),
  );
  const concreteTargetsByCaller = new Map<string, Set<string>>();
  for (const item of concrete) {
    let targets = concreteTargetsByCaller.get(item.caller);
    if (targets === undefined) {
      targets = new Set();
      concreteTargetsByCaller.set(item.caller, targets);
    }
    targets.add(item.target);
  }
  const partialSuffixesByCaller = new Map<string, Set<string>>();
  for (const item of partialItems) {
    let suffixes = partialSuffixesByCaller.get(item.caller);
    if (suffixes === undefined) {
      suffixes = new Set();
      partialSuffixesByCaller.set(item.caller, suffixes);
    }
    suffixes.add(item.partialSuffix as string);
  }
  const unknownCallers = new Set(unknownItems.map((item) => item.caller));
  const mixedUnknownCallers = new Set(
    [...unknownCallers].filter((caller) => concreteTargetsByCaller.has(caller)),
  );
  const pureUnknownCallers = new Set(
    [...unknownCallers].filter(
      (caller) => !concreteTargetsByCaller.has(caller),
    ),
  );

  const wrong: string[] = [];
  const silent: string[] = [];
  const missing: string[] = [];
  const inDoubt: string[] = [];
  const callersWithUnmatchedConcrete = new Set<string>();

  for (const access of extracted) {
    if (!hasFullTarget(access)) {
      if (
        access.target?.includes("{") &&
        partialSuffixesByCaller.has(access.unit)
      ) {
        const expectedSuffixes = partialSuffixesByCaller.get(access.unit);
        const matchesAny =
          expectedSuffixes !== undefined &&
          [...expectedSuffixes].some((suffix) =>
            matchesPartialSuffix(access.target, suffix),
          );
        const isBareHole = /^\{[^}]+\}$/.test(access.target);
        if (!matchesAny && !isBareHole) {
          wrong.push(
            `extra ${formatTarget(access.verb, access.target)} on ${access.unit}`,
          );
        }
      }
      continue;
    }
    const target = access.target as string;
    const label =
      kindSpec.unknownVerbLabel === true
        ? `${access.verb ?? "?"} ${target}`
        : formatTarget(access.verb, target);
    if (pureUnknownCallers.has(access.unit)) {
      wrong.push(`fabricated ${label} on unknown caller ${access.unit}`);
      continue;
    }
    if (partialSuffixesByCaller.has(access.unit)) {
      wrong.push(`fabricated ${label} on partial caller ${access.unit}`);
      continue;
    }
    if (kindSpec.unknownVerbLabel === true && access.verb === null) {
      if (!concreteTargetsByCaller.get(access.unit)?.has(target)) {
        wrong.push(`extra ? ${target} on ${access.unit}`);
      }
      continue;
    }
    const key = accessKey(access.unit, access.verb, target);
    if (!concreteKeys.has(key)) {
      wrong.push(`extra ${label} on ${access.unit}`);
    }
  }

  for (const item of concrete) {
    const onCaller = extracted.filter((access) => access.unit === item.caller);
    const label = formatTarget(item.verb, item.target);
    const highMatches = onCaller.filter(
      (access) =>
        isConfidentAccess(kindSpec, access) &&
        access.verb === item.verb &&
        access.target === item.target,
    );
    const lowMatches =
      highMatches.length > 0
        ? []
        : onCaller.filter(
            (access) =>
              access.confidence !== "high" &&
              access.verb === item.verb &&
              access.target === item.target,
          );
    const matching = highMatches.length > 0 ? highMatches : lowMatches;
    const exact = highMatches.length > 0;
    const lowExact = lowMatches.length > 0;

    if (exact || lowExact) {
      if (item.payload !== undefined) {
        gradeListProperty(
          matching,
          item.payload,
          label,
          item.caller,
          "payload",
          false,
          wrong,
          missing,
          inDoubt,
        );
      }
      if (item.filters !== undefined) {
        gradeListProperty(
          matching,
          item.filters,
          label,
          item.caller,
          "filters",
          true,
          wrong,
          missing,
          inDoubt,
        );
      }
      if (item.fields !== undefined) {
        gradeListProperty(
          matching,
          item.fields,
          label,
          item.caller,
          "fields",
          false,
          wrong,
          missing,
          inDoubt,
        );
      }
      if (item.variables !== undefined) {
        gradeListProperty(
          matching,
          item.variables,
          label,
          item.caller,
          "variables",
          false,
          wrong,
          missing,
          inDoubt,
        );
      }
      if (kindSpec.askQuestion !== undefined) {
        const question = kindSpec.askQuestion(language, item.verb, item.target);
        const answer = askResults.get(question);
        if (answer !== undefined) {
          const units = answer.items
            .map((entry) =>
              entry.unit === undefined ? "" : normalizeUnitName(entry.unit),
            )
            .filter((name) => name !== "");
          if (!units.includes(item.caller)) {
            wrong.push(
              `ask "${question}" returned [${units.join(", ")}] instead of ${item.caller}`,
            );
          }
          const badHelper = units.find((name) => helperNames.has(name));
          if (badHelper !== undefined) {
            wrong.push(
              `ask "${question}" attributed request to helper ${badHelper}`,
            );
          }
        }
      }
      if (mixedUnknownCallers.has(item.caller)) {
        if (exact) {
          wrong.push(
            `${item.caller} ${label} is high confidence despite unread write`,
          );
        } else if (lowMatches.every((access) => access.hasReason === false)) {
          inDoubt.push(
            `${item.caller} ${label} is low confidence without a reason`,
          );
        }
      } else if (lowExact && item.mayBeUnread !== true) {
        inDoubt.push(`${item.caller} ${label} is low confidence`);
      }
      continue;
    }

    callersWithUnmatchedConcrete.add(item.caller);

    const unreadOnCaller = onCaller.some(
      (access) =>
        !isConcreteAccess(kindSpec, access) &&
        (access.verb === null || access.verb === item.verb) &&
        (!hasFullTarget(access) || access.target === item.target),
    );
    if (unreadOnCaller) {
      if (item.mayBeUnread !== true) {
        inDoubt.push(`${item.caller} ${label} is unread`);
      }
      continue;
    }

    if (item.mayBeUnread === true) {
      silent.push(`${item.caller} ${label} silent`);
      continue;
    }

    missing.push(`${item.caller} ${label} missing`);
  }

  for (const caller of concreteTargetsByCaller.keys()) {
    if (
      helperNames.has(caller) ||
      unknownCallers.has(caller) ||
      partialSuffixesByCaller.has(caller) ||
      callersWithUnmatchedConcrete.has(caller) ||
      concrete.some(
        (item) => item.caller === caller && item.mayBeUnread === true,
      )
    ) {
      continue;
    }
    const hasExtraUnread = extracted.some(
      (access) => access.unit === caller && !hasFullTarget(access),
    );
    if (hasExtraUnread) {
      inDoubt.push(`${caller} has extra unread access`);
    }
  }

  for (const item of partialItems) {
    const suffix = item.partialSuffix as string;
    const onCaller = extracted.filter((access) => access.unit === item.caller);
    const label = formatTarget(item.verb, `{*}${suffix}`);
    const exactPartial = onCaller.some(
      (access) =>
        access.confidence === "high" &&
        (access.verb === null || access.verb === item.verb) &&
        matchesPartialSuffix(access.target, suffix),
    );
    if (exactPartial) {
      continue;
    }
    const lowPartial = onCaller.some(
      (access) =>
        access.confidence !== "high" &&
        (access.verb === null || access.verb === item.verb) &&
        matchesPartialSuffix(access.target, suffix),
    );
    if (lowPartial) {
      inDoubt.push(`${item.caller} ${label} is low confidence`);
      continue;
    }
    const unreadOnCaller = onCaller.some(
      (access) =>
        !hasFullTarget(access) &&
        (access.verb === null || access.verb === item.verb),
    );
    if (unreadOnCaller) {
      inDoubt.push(`${item.caller} ${label} is unread`);
      continue;
    }
    missing.push(`${item.caller} ${label} missing`);
  }

  for (const item of unknownItems) {
    const onCaller = extracted.filter((access) => access.unit === item.caller);
    const hasUnread = onCaller.some((access) => !hasFullTarget(access));
    if (mixedUnknownCallers.has(item.caller)) {
      if (!hasUnread) {
        const hasConcrete = onCaller.some(hasFullTarget);
        if (hasConcrete) {
          missing.push(`${item.caller} unread target missing`);
        } else {
          missing.push(`unknown caller ${item.caller} missing`);
        }
      }
      continue;
    }
    const hasWrong = onCaller.some(hasFullTarget);
    if (!hasUnread && !hasWrong) {
      missing.push(`unknown caller ${item.caller} missing`);
    }
  }

  if (wrong.length > 0) {
    wrong.sort();
    return {
      kind: kindSpec.kind,
      caseName: spec.name,
      language,
      verdict: "wrong",
      detail: wrong.join("; "),
    };
  }
  if (silent.length > 0) {
    return {
      kind: kindSpec.kind,
      caseName: spec.name,
      language,
      verdict: "silent",
      detail: silent.join("; "),
    };
  }
  if (missing.length > 0) {
    return {
      kind: kindSpec.kind,
      caseName: spec.name,
      language,
      verdict: "missing",
      detail: missing.join("; "),
    };
  }
  if (inDoubt.length > 0) {
    return {
      kind: kindSpec.kind,
      caseName: spec.name,
      language,
      verdict: "in doubt",
      detail: inDoubt.join("; "),
    };
  }
  return {
    kind: kindSpec.kind,
    caseName: spec.name,
    language,
    verdict: "right",
    detail: "matched all recorded caller accesses",
  };
}

export function kindDir(kind: HelperKind): string {
  return path.join(HELPERS_DIR, kind);
}

export function caseDir(
  kind: HelperKind,
  caseName: string,
  language: Language,
): string {
  return path.join(kindDir(kind), caseName, language);
}

export function readRecordedFile<T = unknown>(
  kind: HelperKind,
  file = path.join(kindDir(kind), "recorded.json"),
): RecordedFile<T> {
  return JSON.parse(fs.readFileSync(file, "utf8")) as RecordedFile<T>;
}

export function readHelperBugs(
  kind: HelperKind,
  file = path.join(kindDir(kind), "bugs.json"),
): readonly HelperBugEntry[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  return (JSON.parse(fs.readFileSync(file, "utf8")) as HelperBugsFile).bugs;
}
