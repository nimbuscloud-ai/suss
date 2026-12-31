import { compareBodyShapes } from "../body/bodyMatch.js";
import {
  CODE_AGAINST_SCHEMA,
  differencesText,
  lowWhenOnlyUnevaluated,
  shapeCauses,
} from "../body/shapeDifferences.js";
import {
  keysEachDifferenceCites,
  lowWhereKeysUnsettled,
} from "../body/unsettledKeys.js";
import { coverageOf } from "../coverage/providerCoverage.js";
import {
  extractResponseStatus,
  makeBoundary,
  makeSide,
  statusesConsumerTests,
} from "../coverage/responseMatch.js";
import {
  contractDeclaresStatus,
  type DeclaredContract,
  readDeclaredContract,
  statusAccessorsFor,
} from "./declaredContract.js";
import {
  allMarkedLow,
  consumerReadInPart,
  unreadConditionReason,
} from "./partlyRead.js";

const DECLARED = CODE_AGAINST_SCHEMA;

import type {
  BehavioralSummary,
  BoundaryBinding,
  Finding,
  Gap,
} from "@suss/behavioral-ir";

/**
 * What each type of gap says about the contract in the handler's own
 * code, or null when it says nothing about the contract.
 */
const ABOUT_THE_CONTRACT: Readonly<
  Record<Gap["type"], Pick<Finding, "kind" | "severity"> | null>
> = {
  unhandledCase: { kind: "providerContractViolation", severity: "error" },
  // suss couldn't read this part, so the handler may well be right.
  unreadOutcome: { kind: "lowConfidence", severity: "info" },
  // What the handler calls doesn't send the response, so a call suss
  // couldn't follow doesn't put a status in doubt.
  unfollowedCall: null,
};

export function checkContractConsistency(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  const contract = readDeclaredContract(provider);
  if (!contract) {
    return [];
  }

  const findings: Finding[] = [];
  const boundary = makeBoundary(provider, consumer);
  // A derived contract comes from the same source as the transitions, so
  // a mismatch between them would be a pack bug. The provider checks are
  // skipped for it, and the consumer checks still run.
  const skipSelfComparison = contract.provenance === "derived";

  if (!skipSelfComparison) {
    for (const gap of provider.gaps) {
      const about = ABOUT_THE_CONTRACT[gap.type];
      if (about === null) {
        continue;
      }
      findings.push({
        kind: about.kind,
        boundary,
        provider: makeSide(provider),
        consumer: makeSide(consumer),
        description: gap.description,
        severity: about.severity,
        ...(about.kind === "providerContractViolation" &&
        gap.consequence !== "frameworkDefault"
          ? { missing: "nothing" }
          : {}),
      });
    }
  }

  const statusAccessors = statusAccessorsFor(consumer);

  const consumerExplicit = new Set<number>();
  for (const ct of consumer.transitions) {
    for (const s of statusesConsumerTests(ct, statusAccessors)) {
      consumerExplicit.add(s);
    }
  }
  findings.push(
    ...allMarkedLow(
      declaredButUnhandled(provider, consumer, contract, boundary),
      consumerReadInPart(consumer),
    ),
  );

  for (const expected of consumerExplicit) {
    if (contractDeclaresStatus(contract, expected)) {
      continue;
    }
    findings.push({
      kind: "consumerContractViolation",
      boundary,
      provider: makeSide(provider),
      consumer: makeSide(consumer),
      description: `Consumer handles status ${expected} but contract does not declare it`,
      // If the contract is right the branch never runs, and nothing is
      // misread either way, so this is a warning like deadConsumerBranch
      // (#471).
      severity: "warning",
      missing: "nothing",
    });
  }

  if (skipSelfComparison) {
    return findings;
  }

  findings.push(
    ...checkBodiesAgainstDeclared(provider, contract, boundary, consumer),
  );

  return findings;
}

/** Each status or range the contract declares that the consumer does not handle. */
function declaredButUnhandled(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
  contract: DeclaredContract,
  boundary: BoundaryBinding,
): Finding[] {
  const findings: Finding[] = [];
  // The same rule the coverage check uses, so a catch on a client that
  // throws on failure counts here as it does there.
  const covers = coverageOf(provider, consumer);

  for (const declared of new Set(contract.responses.map((r) => r.statusCode))) {
    if (covers(declared)) {
      continue;
    }
    findings.push({
      kind: "consumerContractViolation",
      boundary,
      provider: makeSide(provider),
      consumer: makeSide(consumer),
      description: `Contract declares response ${declared} but consumer does not handle it`,
      severity: "warning",
    });
  }

  // A declared range promises one response with some status in it, so
  // handling any member handles the range, and an unhandled range gets
  // one finding.
  for (const range of contract.responseRanges) {
    const someMemberHandled = (): boolean => {
      for (let status = range.min; status <= range.max; status++) {
        if (covers(status)) {
          return true;
        }
      }
      return false;
    };
    if (someMemberHandled()) {
      continue;
    }
    findings.push({
      kind: "consumerContractViolation",
      boundary,
      provider: makeSide(provider),
      consumer: makeSide(consumer),
      description: `Contract declares ${range.spec} responses but the consumer doesn't handle any of them`,
      severity: "warning",
    });
  }
  return findings;
}

/**
 * Compare each body the provider returns on a declared status with the
 * body the contract declares for it. `other` is the summary on the
 * finding's consumer side: the caller in a pair, or the document the
 * contract came from when no caller is in the run.
 */
export function checkBodiesAgainstDeclared(
  provider: BehavioralSummary,
  contract: DeclaredContract,
  boundary: BoundaryBinding,
  other: BehavioralSummary,
): Finding[] {
  const findings: Finding[] = [];

  for (const declared of contract.responses) {
    if (declared.body === null) {
      continue;
    }
    for (const pt of provider.transitions) {
      if (pt.output.type !== "response") {
        continue;
      }
      const status = extractResponseStatus(pt);
      if (status !== declared.statusCode) {
        continue;
      }
      const actualBody = pt.output.body;
      if (actualBody === null) {
        continue;
      }
      const { verdict, differences } = compareBodyShapes(
        actualBody,
        declared.body,
      );
      if (verdict === "match") {
        continue;
      }
      if (verdict === "nomatch") {
        const finding: Finding = {
          kind: "providerContractViolation",
          boundary,
          provider: makeSide(provider, pt.id),
          consumer: makeSide(other),
          description: `Handler returns a body on status ${declared.statusCode} that does not match the declared schema: ${differencesText(differences, DECLARED)}`,
          severity: "error",
          missing: "nothing",
          causes: shapeCauses(differences, other.location.file, DECLARED),
        };
        const marked = lowWhereKeysUnsettled(
          lowWhenOnlyUnevaluated(finding, differences, DECLARED),
          provider,
          keysEachDifferenceCites(pt.id, differences),
        );
        findings.push(
          ...allMarkedLow([marked], unreadConditionReason(provider, pt)),
        );
        continue;
      }
      findings.push({
        kind: "lowConfidence",
        boundary,
        provider: makeSide(provider, pt.id),
        consumer: makeSide(other),
        description: `Handler returns a body on status ${declared.statusCode} that could not be compared with the declared schema`,
        severity: "info",
      });
    }
  }

  return findings;
}
