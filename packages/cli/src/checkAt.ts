/**
 * `suss check --at`, which reports the findings for one file, line,
 * boundary or summary.
 *
 * It runs the full check. `checkDirectory` reads the folder and every
 * pass looks at every summary, and only the printing is narrowed to the
 * target. A scoped report therefore cannot disagree with the full one,
 * and there is no second checker to keep in step.
 *
 * When the target has gaps, the report lists them. Without that, a
 * reader would take "no findings" to mean the two sides agree, when part
 * of the unit was never read.
 */

import { summaryIdentifier, summaryRef } from "@suss/behavioral-ir";
import { namesBoundary, spellingTokens } from "@suss/checker";

import {
  type CheckedDirectory,
  checkDirectory,
  type FailOn,
  meetsThreshold,
  renderFindings,
  writeReport,
} from "./check.js";
import {
  atConfidence,
  type ConfidenceFilter,
  leftOutLine,
} from "./confidenceFilter.js";
import { feedbackAfterFindings } from "./feedback/feedbackFor.js";
import {
  collapseTouches,
  type ResolvedTarget,
  resolveTarget,
} from "./target.js";
import { uncheckedStoreText } from "./uncheckedStoreText.js";
import { unreadRouteGroupText } from "./unreadRouteText.js";

import type { BehavioralSummary, Finding } from "@suss/behavioral-ir";
import type { CheckAllResult, ComparedPair } from "@suss/checker";
import type { SuppressionOptions } from "./check.js";

export interface CheckAtOptions extends SuppressionOptions {
  dir: string;
  /** The file, file and line, boundary, or summary id to report on. */
  at: string;
  json?: boolean;
  output?: string;
  failOn?: FailOn;
  /** `high` leaves the low-confidence findings out of the report and the exit code. */
  confidence?: ConfidenceFilter;
}

export interface CheckAtResult {
  findings: Finding[];
  /** False when nothing in the summaries matched the target. */
  matched: boolean;
  hasErrors: boolean;
}

/** The gaps one unit recorded, as printable lines. */
interface UnitGaps {
  summary: string;
  records: string[];
}

interface ScopedView {
  findings: Finding[];
  pairs: ComparedPair[];
  unmatched: CheckAllResult["unmatched"];
  uncheckedRoutes: CheckAllResult["unchecked"]["routes"];
  unreadRoutes: CheckAllResult["unchecked"]["unreadRoutes"];
  uncheckedFields: CheckAllResult["unchecked"]["graphqlFields"];
  uncheckedStores: CheckAllResult["unchecked"]["stores"];
  gaps: UnitGaps[];
}

export function checkAt(options: CheckAtOptions): CheckAtResult {
  const checked = checkDirectory(options);
  const resolution = resolveTarget(options.at, checked.summaries);

  if (!resolution.matched) {
    const rendered = options.json
      ? `${JSON.stringify({ at: options.at, matched: false, message: resolution.message }, null, 2)}\n`
      : `${resolution.message}\n`;
    writeReport(rendered, options.output);
    // Fail when the target matches nothing, because exit code 0 would tell
    // a script that the target was checked and agreed.
    return { findings: [], matched: false, hasErrors: true };
  }

  const target = resolution.target;
  const unfiltered = scopeTo(target, checked);
  const view = {
    ...unfiltered,
    findings: atConfidence(unfiltered.findings, options.confidence),
  };
  const rendered = options.json
    ? `${JSON.stringify(asJson(target, view), null, 2)}\n`
    : renderScoped(target, view) +
      leftOutLine(unfiltered.findings.length - view.findings.length)
        .map((line) => `\n${line}\n`)
        .join("");
  writeReport(rendered, options.output);

  return {
    findings: view.findings,
    matched: true,
    hasErrors: meetsThreshold(view.findings, options.failOn ?? "error"),
  };
}

// ---------------------------------------------------------------------------
// Narrowing the run to the target
// ---------------------------------------------------------------------------

function scopeTo(
  target: ResolvedTarget,
  checked: CheckedDirectory,
): ScopedView {
  const ids = new Set(target.summaries.map((s) => summaryIdentifier(s)));
  const refs = new Set<string>(target.summaries.map((s) => summaryRef(s)));
  const { result } = checked;

  const keyed = (key: string | null): boolean =>
    key !== null && spellingCovers(target.spelledAs, key);
  const pairInScope = (pair: ComparedPair): boolean =>
    target.kind === "boundary"
      ? keyed(pair.key)
      : ids.has(pair.provider) || ids.has(pair.consumer);
  const listed = <T extends { id: string; key: string | null }>(
    entries: ReadonlyArray<T>,
  ): T[] =>
    entries.filter((entry) =>
      target.kind === "boundary" ? keyed(entry.key) : ids.has(entry.id),
    );

  const callInScope = (one: { call: string; consumer: string }): boolean =>
    target.kind === "boundary" ? keyed(one.call) : ids.has(one.consumer);

  return {
    findings: result.findings.filter((f) => findingInScope(f, target, refs)),
    pairs: result.pairs.filter(pairInScope),
    unmatched: {
      providers: listed(result.unmatched.providers),
      consumers: listed(result.unmatched.consumers),
      unpairable: listed(result.unmatched.unpairable),
    },
    uncheckedRoutes: result.unchecked.routes.filter(callInScope),
    unreadRoutes: result.unchecked.unreadRoutes.flatMap((group) => {
      const isTarget = group.routes.some(
        ({ provider }) => provider !== undefined && ids.has(provider),
      );
      const calls = isTarget ? group.calls : group.calls.filter(callInScope);
      return calls.length === 0 ? [] : [{ ...group, calls }];
    }),
    uncheckedFields: result.unchecked.graphqlFields.filter((one) =>
      target.kind === "boundary"
        ? keyed(`gql:${one.field}`)
        : ids.has(one.consumer),
    ),
    uncheckedStores: result.unchecked.stores.filter((one) =>
      target.kind === "boundary" ? keyed(one.store) : ids.has(one.consumer),
    ),
    gaps: gapsOn(target.summaries),
  };
}

/**
 * For a boundary target, keeps the findings on that boundary. For a unit,
 * keeps the findings on either side of it. When the target includes a
 * line, keeps only the findings on the branches containing that line,
 * because a user pointing at line 43 is asking about that branch and not
 * about statuses the rest of the function returns.
 */
function findingInScope(
  finding: Finding,
  target: ResolvedTarget,
  refs: ReadonlySet<string>,
): boolean {
  if (target.kind === "boundary") {
    return namesBoundary(target.spelledAs, finding.boundary);
  }

  const sides = [finding.provider, finding.consumer].filter((side) =>
    refs.has(side.summary),
  );
  if (sides.length === 0) {
    return false;
  }
  if (target.kind !== "line" || target.transitionIds.length === 0) {
    return true;
  }

  const covered = new Set(target.transitionIds);
  return sides.some(
    (side) => side.transitionId === undefined || covered.has(side.transitionId),
  );
}

/** Whether a pairing key contains every token of the boundary the user asked about. */
function spellingCovers(subject: string, key: string): boolean {
  const wanted = spellingTokens(subject);
  if (wanted.length === 0) {
    return false;
  }
  const tokens = new Set(spellingTokens(key));
  return wanted.every((token) => tokens.has(token));
}

function gapsOn(summaries: ReadonlyArray<BehavioralSummary>): UnitGaps[] {
  return summaries
    .filter((summary) => summary.gaps.length > 0)
    .map((summary) => ({
      summary: summaryIdentifier(summary),
      records: summary.gaps.map((gap) => gap.description),
    }));
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function asJson(target: ResolvedTarget, view: ScopedView): unknown {
  return {
    at: target.spelledAs,
    matched: true,
    target: {
      kind: target.kind,
      detail: target.detail,
      summaries: target.summaries.map((s) => summaryIdentifier(s)),
      transitions: target.transitionIds,
    },
    touches: collapseTouches(target.touches).map((touch) => ({
      boundary: touch.boundary,
      relations: touch.relations,
      unit: touch.unit,
      ...(touch.callee !== undefined ? { via: touch.callee } : {}),
    })),
    findings: view.findings,
    pairs: view.pairs,
    unmatched: view.unmatched,
    unchecked: {
      routes: view.uncheckedRoutes,
      unreadRoutes: view.unreadRoutes,
      graphqlFields: view.uncheckedFields,
      stores: view.uncheckedStores,
    },
    gaps: view.gaps,
  };
}

const WHY_UNPAIRED: Record<string, string> = {
  noBoundary: "internal code, so it doesn't pair with anything",
  unnamedBoundary: "its boundary has no name to pair on",
  unknownKind: "its kind is one this version does not know",
  testCode: "it is test code, which is left out of pairing",
  unknownService: "suss could not tell which service its client talks to",
  onReturnedValue:
    "it calls a method of what a package's function returns, and suss doesn't know that value's methods",
};

function renderScoped(target: ResolvedTarget, view: ScopedView): string {
  const lines = [`${target.spelledAs} (${target.detail})`];

  const touches = renderTouches(target);
  if (touches.length > 0) {
    lines.push("", "What it touches:", ...touches);
  }

  const compared = renderCompared(view.pairs);
  lines.push(
    "",
    ...(compared.length > 0
      ? compared
      : ["suss didn't compare anything here."]),
  );

  const unpaired = renderUnpaired(view);
  if (unpaired.length > 0) {
    lines.push("", ...unpaired);
  }

  // The user already narrowed the report to one target, so every finding
  // prints in full instead of being collapsed to a count.
  if (view.findings.length > 0) {
    lines.push("", renderFindings(view.findings, { all: true }).trimEnd());
  } else {
    lines.push("", "No findings here.");
  }

  if (view.gaps.length > 0) {
    lines.push("", ...renderGaps(view.gaps));
  }

  const offer = feedbackAfterFindings(view.findings);
  if (offer !== null) {
    lines.push("", offer);
  }

  return `${lines.join("\n")}\n`;
}

/** Each boundary the target touches, with the units there and what each one does. */
function renderTouches(target: ResolvedTarget): string[] {
  const byBoundary = new Map<string, string[]>();
  for (const touch of collapseTouches(target.touches)) {
    const via = touch.callee !== undefined ? `  via ${touch.callee}` : "";
    const line = `    ${touch.relations.join(" and ")} ${touch.unit}${via}`;
    const lines = byBoundary.get(touch.boundary) ?? [];
    if (!lines.includes(line)) {
      lines.push(line);
    }
    byBoundary.set(touch.boundary, lines);
  }

  const rendered: string[] = [];
  for (const [label, lines] of byBoundary) {
    rendered.push(`  ${label}`, ...lines);
  }
  return rendered;
}

function renderCompared(pairs: ReadonlyArray<ComparedPair>): string[] {
  if (pairs.length === 0) {
    return [];
  }
  const byKey = new Map<string, string[]>();
  for (const pair of pairs) {
    const sides = byKey.get(pair.key) ?? [];
    const line = `    ${pair.provider} <-> ${pair.consumer}`;
    if (!sides.includes(line)) {
      sides.push(line);
    }
    byKey.set(pair.key, sides);
  }

  const lines = [
    `Compared ${byKey.size} boundar${byKey.size === 1 ? "y" : "ies"} here:`,
  ];
  for (const [key, sides] of byKey) {
    lines.push(`  ${key}`, ...sides);
  }
  return lines;
}

function renderUnpaired(view: ScopedView): string[] {
  const lines: string[] = [];
  for (const provider of view.unmatched.providers) {
    lines.push(`  ${provider.id}: no client to compare against`);
  }
  for (const consumer of view.unmatched.consumers) {
    lines.push(`  ${consumer.id}: no provider to compare against`);
  }
  for (const entry of view.unmatched.unpairable) {
    lines.push(
      `  ${entry.id}: ${entry.detail ?? WHY_UNPAIRED[entry.reason] ?? "it doesn't pair with anything"}`,
    );
  }
  for (const route of view.uncheckedRoutes) {
    lines.push(`  ${route.consumer} (${route.call}): ${route.reason}`);
  }
  for (const group of view.unreadRoutes) {
    lines.push(`  ${unreadRouteGroupText(group, true)}`);
  }
  for (const { consumer, field, reason } of view.uncheckedFields) {
    lines.push(`  ${consumer} (${field}): ${reason}`);
  }
  lines.push(
    ...view.uncheckedStores.map((store) => `  ${uncheckedStoreText(store)}`),
  );
  if (lines.length === 0) {
    return [];
  }
  return ["Went unchecked:", ...lines];
}

function renderGaps(gaps: ReadonlyArray<UnitGaps>): string[] {
  const total = gaps.reduce((sum, unit) => sum + unit.records.length, 0);
  const lines = [
    `${total} thing${total === 1 ? "" : "s"} here suss could not read, so what it knows about this target is partial:`,
  ];
  for (const unit of gaps) {
    lines.push(`  ${unit.summary}`);
    for (const record of unit.records) {
      lines.push(`    ${record}`);
    }
  }
  return lines;
}
