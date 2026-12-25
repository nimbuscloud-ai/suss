/**
 * A project's own helpers across boundary kinds (`http`, `env`, `queue`,
 * `table`, `graphql`, `bucket`, `topic`, and `response`), across TypeScript,
 * Python, and Ruby.
 *
 * Each kind lives in its own file under `src/helpers/<kind>.ts`, and outgoing
 * kinds are indexed by `HELPER_KIND_SPECS` so dispatch needs no condition chain.
 */

import { bucketKindSpec } from "./helpers/bucket.js";
import { envKindSpec } from "./helpers/env.js";
import { graphqlKindSpec } from "./helpers/graphql.js";
import { httpKindSpec } from "./helpers/http.js";
import { queueKindSpec } from "./helpers/queue.js";
import {
  askQuestionsForSpec,
  askQuestionsNeededForSpec,
  gradeHelperCaseWithSpec,
  HELPER_KINDS,
  readRecordedFile as readRawRecordedFile,
} from "./helpers/shared.js";
import { tableKindSpec } from "./helpers/table.js";
import { topicKindSpec } from "./helpers/topic.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { RecordedBucketAccess } from "./helpers/bucket.js";
import type { RecordedEnvRead } from "./helpers/env.js";
import type { RecordedGraphqlOperation } from "./helpers/graphql.js";
import type { RecordedHttpRequest } from "./helpers/http.js";
import type { RecordedQueueSend } from "./helpers/queue.js";
import type {
  ExpectedAccess,
  ExtractedAccess,
  GradeResult,
  HelperCaseSpec,
  HelperKind,
  HelperKindSpec,
  HelperLanguage,
  RecordedFile,
} from "./helpers/shared.js";
import type { RecordedTableAccess } from "./helpers/table.js";
import type { RecordedTopicPublish } from "./helpers/topic.js";
import type { LanguageRunner } from "./languages.js";
import type { AskJson } from "./suss.js";

export * from "./helpers/bucket.js";
export * from "./helpers/env.js";
export * from "./helpers/graphql.js";
export * from "./helpers/http.js";
export * from "./helpers/queue.js";
export * from "./helpers/response.js";
export * from "./helpers/shared.js";
export * from "./helpers/table.js";
export * from "./helpers/topic.js";

export type RecordedEntry =
  | RecordedHttpRequest
  | RecordedEnvRead
  | RecordedQueueSend
  | RecordedTableAccess
  | RecordedGraphqlOperation
  | RecordedBucketAccess
  | RecordedTopicPublish;

/** Registry of every outgoing helper kind's cases, runners, extraction, and ask builder. */
export const HELPER_KIND_SPECS: Readonly<
  Record<HelperKind, HelperKindSpec<never>>
> = {
  http: httpKindSpec,
  env: envKindSpec,
  queue: queueKindSpec,
  table: tableKindSpec,
  graphql: graphqlKindSpec,
  bucket: bucketKindSpec,
  topic: topicKindSpec,
};

function kindSpecFor(kind: HelperKind): HelperKindSpec {
  return HELPER_KIND_SPECS[kind] as unknown as HelperKindSpec;
}

/** Languages that have a suss pack for each helper kind. */
export const HELPER_LANGUAGES_BY_KIND: Readonly<
  Record<HelperKind, readonly HelperLanguage[]>
> = Object.fromEntries(
  HELPER_KINDS.map((kind) => [kind, kindSpecFor(kind).languages]),
) as Record<HelperKind, readonly HelperLanguage[]>;

export const HELPER_RUNNERS: Readonly<
  Record<HelperKind, Readonly<Partial<Record<HelperLanguage, LanguageRunner>>>>
> = Object.fromEntries(
  HELPER_KINDS.map((kind) => [kind, kindSpecFor(kind).runners]),
) as Record<
  HelperKind,
  Readonly<Partial<Record<HelperLanguage, LanguageRunner>>>
>;

export const HELPER_CASES_BY_KIND: Readonly<
  Record<HelperKind, readonly HelperCaseSpec[]>
> = Object.fromEntries(
  HELPER_KINDS.map((kind) => [kind, kindSpecFor(kind).cases]),
) as Record<HelperKind, readonly HelperCaseSpec[]>;

export function helperRunnerFor(
  kind: HelperKind,
  language: HelperLanguage,
): LanguageRunner {
  const runner = kindSpecFor(kind).runners[language];
  if (runner === undefined) {
    throw new Error(`No suss runner configured for ${kind}/${language}`);
  }
  return runner;
}

export function readRecordedFile(
  kind: HelperKind,
  file?: string,
): RecordedFile<RecordedEntry> {
  return readRawRecordedFile<RecordedEntry>(kind, file);
}

export function normalizeRecorded(
  kind: HelperKind,
  entries: readonly RecordedEntry[],
): ExpectedAccess[] {
  return kindSpecFor(kind).normalizeRecorded(entries);
}

/** Extracts normalized observations from summaries for one helper kind. */
export function extractHelperAccesses(
  kind: HelperKind,
  summaries: readonly BehavioralSummary[],
): ExtractedAccess[] {
  return kindSpecFor(kind).extractAccesses(summaries);
}

/** Questions to ask `suss ask` for one kind, language, and recorded concrete accesses. */
export function askQuestionsFor(
  kind: HelperKind,
  expected: readonly ExpectedAccess[],
  language: HelperLanguage,
): string[] {
  return askQuestionsForSpec(kindSpecFor(kind), expected, language);
}

/**
 * Questions `gradeHelperCase` will actually consult for one case: only concrete
 * items where `extracted` has a matching `(caller, verb, target)` observation.
 */
export function askQuestionsNeeded(
  kind: HelperKind,
  expected: readonly ExpectedAccess[],
  extracted: readonly ExtractedAccess[],
  language: HelperLanguage,
): string[] {
  return askQuestionsNeededForSpec(
    kindSpecFor(kind),
    expected,
    extracted,
    language,
  );
}

/**
 * Grades extracted observations (and optional `suss ask` results) for one
 * `(kind, case, language)` against the recorded accesses.
 */
export function gradeHelperCase(
  kind: HelperKind,
  spec: HelperCaseSpec,
  language: HelperLanguage,
  expected: readonly ExpectedAccess[],
  extracted: readonly ExtractedAccess[],
  askResults: ReadonlyMap<string, AskJson> = new Map(),
): GradeResult {
  return gradeHelperCaseWithSpec(
    kindSpecFor(kind),
    spec,
    language,
    expected,
    extracted,
    askResults,
  );
}
