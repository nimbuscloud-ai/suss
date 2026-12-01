/**
 * What explains each finding, and which findings one fact explains.
 *
 * A pass that knows a cause sets it: the body comparison gives one per
 * place two shapes part, and the storage pass gives one to several
 * fields of a store that no query reads. The causes worked out here need
 * the whole run: where a provider outcome is written, such as a
 * middleware that sends 401 on every route behind it, and the client
 * helper a call goes through, whose handling every call through it
 * shares. The README beside this file has the grouping rule.
 */

import { readWrapperMetadata } from "@suss/behavioral-ir";

import { confidenceOf } from "./confidence.js";
import { isContractDocument } from "./contract/declaredContract.js";
import {
  type SummariesByRef,
  summariesAtSide,
  summariesByRef,
} from "./sideSummary.js";
import {
  boundaryKeyOf,
  normalizedDescription,
} from "./since/findingIdentity.js";

import type {
  BehavioralSummary,
  Finding,
  FindingCause,
  Transition,
} from "@suss/behavioral-ir";

/** Findings one fact explains, in the order the first of them came, or one finding with `cause` null. */
export interface CauseGroup {
  findings: Finding[];
  cause: FindingCause | null;
  /** Equal for every finding in the group, and null for a finding on its own. */
  key: string | null;
}

/** Kinds whose claim is about how a consumer handles a status, which a client helper decides. */
const HANDLING_KINDS: ReadonlySet<Finding["kind"]> = new Set([
  "unhandledProviderCase",
  "deadConsumerBranch",
]);

/**
 * Every finding with the causes only the whole run can tell: where the
 * provider outcome it cites is written, and the client helper its
 * consumer goes through. A finding a pass gave a cause keeps it alone.
 */
export function withRunCauses(
  findings: readonly Finding[],
  summaries: readonly BehavioralSummary[],
): Finding[] {
  const providers = summariesByRef(summaries);
  const helpers = helperLines(summaries);
  return findings.map((finding) => {
    if (finding.causes !== undefined && finding.causes.length > 0) {
      return finding;
    }
    const causes = [
      ...outcomeCause(finding, providers),
      ...handlingCause(finding, providers, helpers),
    ];
    return causes.length === 0 ? finding : { ...finding, causes };
  });
}

/**
 * Groups the findings one fact explains, so a filter that sends one
 * status on 50 routes prints once. Every finding stays in the list, so
 * counts, `--fail-on` and `.sussignore` rules see each one. Two findings
 * group only when they are the same kind at the same severity and
 * confidence, with the same suppression, and reach two boundaries or
 * more between them. A body finding groups only with findings that
 * differ at exactly the same places, since no one place explains it.
 */
export function groupBySharedCause(findings: readonly Finding[]): CauseGroup[] {
  const candidates = findings.map(candidateKeys);
  const sharing = new Map<string, number>();
  for (const keys of candidates) {
    for (const { key } of keys) {
      sharing.set(key, (sharing.get(key) ?? 0) + 1);
    }
  }

  const groups = new Map<string, CauseGroup>();
  const order: CauseGroup[] = [];
  findings.forEach((finding, at) => {
    const best = mostShared(candidates[at] ?? [], sharing);
    if (best === null) {
      order.push({ findings: [finding], cause: null, key: null });
      return;
    }
    const existing = groups.get(best.key);
    if (existing !== undefined) {
      existing.findings.push(finding);
      return;
    }
    const group: CauseGroup = {
      findings: [finding],
      cause: best.cause,
      key: best.key,
    };
    groups.set(best.key, group);
    order.push(group);
  });
  return order.flatMap(splitWhenOneBoundary);
}

interface Candidate {
  key: string;
  cause: FindingCause;
}

/** The groups a finding could join: one per cause, or for a body finding one for all its places together. */
function candidateKeys(finding: Finding): Candidate[] {
  const causes = finding.causes ?? [];
  if (causes.length === 0) {
    return [];
  }
  const sameKindAs = JSON.stringify([
    finding.kind,
    finding.severity,
    confidenceOf(finding).level,
    finding.suppressed?.effect ?? null,
  ]);
  const shapes = causes.filter((cause) => cause.kind === "shape");
  if (shapes.length > 0) {
    const first = shapes[0] as FindingCause;
    return [
      {
        key: `${sameKindAs} ${shapes.map((cause) => cause.key).join(" + ")}`,
        cause:
          shapes.length === 1
            ? first
            : { ...first, description: allPlaces(shapes) },
      },
    ];
  }
  return causes.map((cause) => ({ key: `${sameKindAs} ${cause.key}`, cause }));
}

/** Past this many causes, a group's description counts the rest. */
const CAUSES_LISTED = 3;

function allPlaces(shapes: readonly FindingCause[]): string {
  const listed = shapes
    .slice(0, CAUSES_LISTED)
    .map((cause) => cause.description);
  const rest = shapes.length - listed.length;
  return rest > 0
    ? `${listed.join("; ")}; and ${rest} more cause${rest === 1 ? "" : "s"}`
    : listed.join("; ");
}

function mostShared(
  candidates: readonly Candidate[],
  sharing: ReadonlyMap<string, number>,
): Candidate | null {
  let best: Candidate | null = null;
  for (const candidate of candidates) {
    const count = sharing.get(candidate.key) ?? 0;
    if (best === null || count > (sharing.get(best.key) ?? 0)) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Two summaries of one route can share where an outcome is written, and
 * that is one finding seen twice, so such a group needs two boundaries.
 * The fields of one store or the places in one body are at one boundary
 * by nature, so those need only two findings.
 */
function splitWhenOneBoundary(group: CauseGroup): CauseGroup[] {
  const onePlaceIsEnough =
    group.cause?.kind === "store" || group.cause?.kind === "shape";
  const boundaries = new Set(
    group.findings.map((f) => boundaryKeyOf(f.boundary)),
  );
  if (group.findings.length > 1 && (boundaries.size > 1 || onePlaceIsEnough)) {
    return [group];
  }
  return group.findings.map((f) => ({ findings: [f], cause: null, key: null }));
}

/** Where a provider outcome is written: a wrapper, or the unit's own body. */
interface OutcomeOrigin {
  file: string;
  name: string;
  line: number;
}

/**
 * Where the provider transitions a finding cites were written, as one
 * cause, or none when the finding cites no transition, cites a consumer
 * path, comes from a contract document, or cites a transition the run
 * does not have. A consumer path is part of what such a finding says.
 */
function outcomeCause(
  f: Finding,
  providers: ReadonlyMap<string, readonly BehavioralSummary[]>,
): FindingCause[] {
  const cited =
    f.provider.transitionIds ??
    (f.provider.transitionId === undefined ? [] : [f.provider.transitionId]);
  if (cited.length === 0 || f.consumer.transitionId !== undefined) {
    return [];
  }

  const summary = providerOf(f, cited, providers.get(f.provider.summary) ?? []);
  if (summary === undefined || isContractDocument(summary)) {
    return [];
  }
  const origins: OutcomeOrigin[] = [];
  for (const id of cited) {
    const transition = summary.transitions.find((t) => t.id === id);
    if (transition === undefined) {
      return [];
    }
    origins.push(originOf(transition, summary));
  }
  const written = origins.map((o) => `${o.name} (${o.file}:${o.line})`);
  const first = origins[0] as OutcomeOrigin;
  return [
    {
      kind: "outcome",
      // Two claims about one outcome, such as its status and its body, stay apart.
      key: `outcome ${written.join(", ")} ${normalizedDescription(f)}`,
      description: `comes from ${written.join(", ")}`,
      location: first,
    },
  ];
}

/** The summary a finding's provider side refers to, out of those sharing its reference. */
function providerOf(
  f: Finding,
  cited: readonly string[],
  candidates: readonly BehavioralSummary[],
): BehavioralSummary | undefined {
  const hasAll = candidates.filter((s) =>
    cited.every((id) => s.transitions.some((t) => t.id === id)),
  );
  const key = boundaryKeyOf(f.boundary);
  return (
    hasAll.find(
      (s) =>
        s.identity.boundaryBinding !== null &&
        boundaryKeyOf(s.identity.boundaryBinding) === key,
    ) ?? hasAll[0]
  );
}

function originOf(
  transition: Transition,
  summary: BehavioralSummary,
): OutcomeOrigin {
  const from = readWrapperMetadata(transition)?.from;
  return {
    file: from?.file ?? summary.location.file,
    name: from?.name ?? summary.identity.name,
    line: transition.location.start,
  };
}

/**
 * The client helper a consumer's handling comes from, as one cause, for
 * a finding about how the consumer handles a status. The TypeScript
 * adapter reads each call through a helper such as `getJson(path)` as a
 * consumer of its own, and records which helper it came through.
 */
function handlingCause(
  f: Finding,
  consumers: SummariesByRef,
  helpers: ReadonlyMap<string, number>,
): FindingCause[] {
  if (!HANDLING_KINDS.has(f.kind)) {
    return [];
  }
  const helper = summariesAtSide(f.consumer, consumers)
    .map(helperOf)
    .find((one) => one !== null);
  if (helper === undefined || helper === null) {
    return [];
  }
  const line = helpers.get(`${helper.file}\0${helper.name}`);
  const at = line === undefined ? helper.file : `${helper.file}:${line}`;
  return [
    {
      kind: "handling",
      key: `handling ${helper.file} ${helper.name} ${normalizedDescription(f)}`,
      description: `every call through the client helper ${helper.name} (${at}) shares its handling`,
      location: {
        file: helper.file,
        name: helper.name,
        ...(line === undefined ? {} : { line }),
      },
    },
  ];
}

function helperOf(
  summary: BehavioralSummary,
): { file: string; name: string } | null {
  const derived = summary.metadata?.derivedFromWrapper;
  if (
    typeof derived !== "object" ||
    derived === null ||
    !("file" in derived) ||
    !("name" in derived) ||
    typeof derived.file !== "string" ||
    typeof derived.name !== "string"
  ) {
    return null;
  }
  return { file: derived.file, name: derived.name };
}

/** The line each summary starts on, by file and name, to say where a helper is written. */
function helperLines(
  summaries: readonly BehavioralSummary[],
): Map<string, number> {
  const lines = new Map<string, number>();
  for (const summary of summaries) {
    const key = `${summary.location.file}\0${summary.identity.name}`;
    if (!lines.has(key)) {
      lines.set(key, summary.location.range.start);
    }
  }
  return lines;
}
