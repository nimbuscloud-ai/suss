/**
 * Which findings a file or a function suss went on without could settle.
 *
 * A run goes on without a file suss threw an error on or couldn't open.
 * That file can have a route, a query or a declaration in it, so nothing
 * the run says is missing is sure any more. When suss throws on one
 * function, the run still has every route and declaration around it, and
 * goes on without what the function does. Such a finding keeps its
 * severity and goes low, with the file or the function as the reason.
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
 * What a finding says is missing. A `declaration` is a route, a queue
 * consumer, a schema or a resource. suss looks for those in the whole
 * file before it reads what any function does, so one is still found
 * when suss throws on the function that registers it. An `action` is
 * something code does, such as sending a message or handling a status,
 * and a function suss threw on can do it.
 */
type Missing = "nothing" | "declaration" | "action";

/**
 * What a finding of each kind can say is missing. A kind that sometimes
 * does counts, since the finding doesn't say which it is.
 */
const CAN_SAY_MISSING: Readonly<Record<FindingKind, Missing>> = {
  unhandledProviderCase: "action",
  misreadProviderResponse: "nothing",
  deadConsumerBranch: "action",
  providerContractViolation: "action",
  consumerContractViolation: "action",
  lowConfidence: "nothing",
  contractDisagreement: "nothing",
  contractOperationUnimplemented: "declaration",
  restMethodOnUnknownPath: "declaration",
  rpcMethodUnknown: "declaration",
  graphqlUnknownFragment: "declaration",
  authPolicyMismatch: "action",
  scenarioCoverageGap: "declaration",
  runtimeScopeUnknown: "nothing",
  envVarRequiredButUnmarked: "nothing",
  boundaryFieldUnknown: "action",
  boundaryFieldUnused: "action",
  boundaryShapeMismatch: "nothing",
  boundaryFieldRequired: "action",
  boundaryConstraintViolation: "nothing",
  boundarySelectorMismatch: "declaration",
  messageBusProducerOrphan: "declaration",
  messageBusConsumerOrphan: "action",
  messageBusUnused: "action",
  messageBusConsumerDisabled: "nothing",
  repeatUnsafeConsumer: "nothing",
  unitInvocationTargetUnknown: "declaration",
  unsupportedSemantics: "nothing",
  opaquePredicateBlocking: "nothing",
  ambiguousProvider: "nothing",
};

export function lowForUnreadCode(
  findings: readonly Finding[],
  unread: UnreadRecord,
): Finding[] {
  const wentWithout = unread.filter(
    (part) => part.kind === "fileSkipped" || part.kind === "functionThrew",
  );
  return findings.map((finding) =>
    wentWithout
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
  const missing = CAN_SAY_MISSING[finding.kind];
  const canHave =
    part.kind === "functionThrew"
      ? missing === "action"
      : missing !== "nothing";
  return canHave && sameProject(finding.target?.service, part.workspace);
}
