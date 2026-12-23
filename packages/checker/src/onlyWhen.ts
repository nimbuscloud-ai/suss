/**
 * When the outcome a finding cites can happen at all.
 *
 * `before_action :require_functional!, if: :user_signed_in?` sends its 403
 * to somebody who is signed in, and to nobody else. The condition is
 * written where the filter is registered, away from both sides of the
 * finding, so the finding says it.
 */

import { formatConditions, registrationConditions } from "@suss/behavioral-ir";

import { citedOutcomes, summariesByRef } from "./sideSummary.js";

import type { BehavioralSummary, Finding } from "@suss/behavioral-ir";
import type { SummariesByRef } from "./sideSummary.js";

export function withOnlyWhen(
  findings: readonly Finding[],
  summaries: readonly BehavioralSummary[],
): Finding[] {
  const providers = summariesByRef(summaries);
  return findings.map((finding) => {
    const onlyWhen = onlyWhenOf(finding, providers);
    return onlyWhen === null
      ? finding
      : { ...finding, provider: { ...finding.provider, onlyWhen } };
  });
}

/** The conditions on the outcomes a finding cites, or null when one of them can happen on any request. */
function onlyWhenOf(
  finding: Finding,
  providers: SummariesByRef,
): string | null {
  const cited = citedOutcomes(finding, providers);
  if (cited === null) {
    return null;
  }
  const each = cited.transitions.map((transition) =>
    registrationConditions(cited.summary, transition),
  );
  if (each.some((conditions) => conditions.length === 0)) {
    return null;
  }
  return [...new Set(each.map(formatConditions))].join(", or ");
}
