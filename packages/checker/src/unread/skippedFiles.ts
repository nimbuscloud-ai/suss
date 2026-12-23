/**
 * Which findings a file suss skipped could settle.
 *
 * A run goes on without a file suss threw an error on or couldn't open.
 * That file can have a route, a query or a declaration in it, so nothing
 * the run says is missing is sure any more. Such a finding keeps its
 * severity and goes low, with the file as the reason.
 */

import { sameProject, unreadClause } from "@suss/behavioral-ir";

import { markedLow } from "../confidence.js";

import type {
  Finding,
  FindingKind,
  UnreadPart,
  UnreadRecord,
} from "@suss/behavioral-ir";

/**
 * Whether a finding of each kind can say that something is missing. A
 * kind that sometimes does counts, since the finding doesn't say which
 * it is.
 */
const CAN_SAY_MISSING: Readonly<Record<FindingKind, boolean>> = {
  unhandledProviderCase: true,
  misreadProviderResponse: false,
  deadConsumerBranch: true,
  providerContractViolation: true,
  consumerContractViolation: true,
  lowConfidence: false,
  contractDisagreement: false,
  contractOperationUnimplemented: true,
  restMethodOnUnknownPath: true,
  rpcMethodUnknown: true,
  graphqlUnknownFragment: true,
  authPolicyMismatch: true,
  scenarioCoverageGap: true,
  runtimeScopeUnknown: false,
  envVarRequiredButUnmarked: false,
  boundaryFieldUnknown: true,
  boundaryFieldUnused: true,
  boundaryShapeMismatch: false,
  boundaryFieldRequired: true,
  boundaryConstraintViolation: false,
  boundarySelectorMismatch: true,
  messageBusProducerOrphan: true,
  messageBusConsumerOrphan: true,
  messageBusUnused: true,
  messageBusConsumerDisabled: false,
  repeatUnsafeConsumer: false,
  unitInvocationTargetUnknown: true,
  unsupportedSemantics: false,
  opaquePredicateBlocking: false,
  ambiguousProvider: false,
};

export function lowForSkippedFiles(
  findings: readonly Finding[],
  unread: UnreadRecord,
): Finding[] {
  const skipped = unread.filter((part) => part.kind === "fileSkipped");
  return findings.map((finding) =>
    skipped
      .filter((part) => couldHaveIt(part, finding))
      .reduce(
        (marked, part) =>
          markedLow(
            marked,
            `${unreadClause(part)}, and what this finding says is missing could be in it`,
          ),
        finding,
      ),
  );
}

/** A finding about a missing route says which service it is missing from. Any other could be about code anywhere. */
function couldHaveIt(part: UnreadPart, finding: Finding): boolean {
  return (
    CAN_SAY_MISSING[finding.kind] &&
    sameProject(finding.target?.service, part.workspace)
  );
}
