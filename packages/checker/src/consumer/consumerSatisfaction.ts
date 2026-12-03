import { statusAccessorsFor } from "../contract/declaredContract.js";
import {
  allMarkedLow,
  statusesSentUnread,
  type UnreadStatuses,
} from "../contract/partlyRead.js";
import {
  consumerExpectedStatuses,
  extractResponseStatus,
  extractResponseStatusRange,
  hasOpaqueStatus,
  isCatchAllResponse,
  makeBoundary,
  makeSide,
  nothingWasRead,
} from "../coverage/responseMatch.js";

import type {
  BehavioralSummary,
  Finding,
  WrapperIndex,
} from "@suss/behavioral-ir";
import type { DeclaredStatusRange } from "../coverage/responseMatch.js";

/** No summaries to look a wrapper up in, so every wrapper counts as unread. */
const NO_WRAPPER_SUMMARIES: WrapperIndex = new Map();

export function checkConsumerSatisfaction(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
  wrappers: WrapperIndex = NO_WRAPPER_SUMMARIES,
): Finding[] {
  const findings: Finding[] = [];
  const boundary = makeBoundary(provider, consumer);

  // When suss read nothing of the provider it has no statuses, so a
  // branch it calls dead may run after all, and the finding is low.
  const unread = nothingWasRead(provider);
  // A wrapper suss did not read, or a throw the framework turns into a
  // status, can send a status no transition shows.
  const sentUnread = statusesSentUnread(provider, wrappers);

  const providerStatuses = new Set<number>();
  const providerRanges: DeclaredStatusRange[] = [];
  // A catch-all response covers every status the other transitions
  // leave out, so when one is present a consumer branch is never dead.
  let providerHasCatchAll = false;
  let providerHasOpaqueStatus = false;
  for (const pt of provider.transitions) {
    const status = extractResponseStatus(pt);
    if (status !== null) {
      providerStatuses.add(status);
      continue;
    }
    const range = extractResponseStatusRange(pt);
    if (range !== null) {
      providerRanges.push(range);
      continue;
    }
    if (isCatchAllResponse(pt)) {
      providerHasCatchAll = true;
      continue;
    }
    if (hasOpaqueStatus(pt)) {
      providerHasOpaqueStatus = true;
    }
  }

  const producesStatus = (status: number): boolean =>
    providerHasCatchAll ||
    providerStatuses.has(status) ||
    providerRanges.some((r) => status >= r.min && status <= r.max);

  const statusAccessors = statusAccessorsFor(consumer);

  for (const ct of consumer.transitions) {
    const expected = consumerExpectedStatuses(ct, statusAccessors);
    for (const status of expected) {
      if (producesStatus(status)) {
        continue;
      }
      const dead: Finding = {
        kind: "deadConsumerBranch",
        boundary,
        provider: makeSide(provider),
        consumer: makeSide(consumer, ct.id),
        description: `Consumer expects status ${status} but provider never produces it`,
        severity: "warning",
      };
      findings.push(
        ...allMarkedLow(
          [dead],
          whyItMaySend(status, unread, providerHasOpaqueStatus, sentUnread),
        ),
      );
    }
  }

  return findings;
}

/** Why the provider may send a status no transition shows, or null when suss read every status it sends. */
function whyItMaySend(
  status: number,
  nothingRead: boolean,
  opaqueStatus: boolean,
  sentUnread: UnreadStatuses | null,
): string | null {
  if (nothingRead) {
    return "suss didn't read anything of what the provider sends, so it may send this status";
  }
  if (opaqueStatus) {
    return "one of the provider's statuses could not be read, and it may be this one";
  }
  if (sentUnread !== null && status >= sentUnread.from) {
    return sentUnread.reason;
  }
  return null;
}
