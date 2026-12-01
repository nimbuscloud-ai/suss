/**
 * Reports a consumer that depends on fields the declared contract does
 * not promise. If the consumer reads `body.role` and the declared 200
 * body has only `{ id, name, email }`, the provider can drop `role`
 * without breaking its contract, and the consumer breaks.
 */

import { providerCoversConsumerFields } from "../body/bodyCompatibility.js";
import {
  type DeclaredContract,
  readDeclaredContract,
  statusAccessorsFor,
  successAccessorsFor,
  unwrapBodyField,
} from "../contract/declaredContract.js";
import {
  consumerExpectedStatuses,
  isSuccessStatus,
  makeBoundary,
  makeSide,
} from "../coverage/responseMatch.js";
import { branchRunsOnStatus } from "../coverage/statusRanges.js";

import type {
  BehavioralSummary,
  Finding,
  TypeShape,
} from "@suss/behavioral-ir";

export function checkConsumerContract(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  const contract = readDeclaredContract(provider);
  if (!contract) {
    return [];
  }

  const findings: Finding[] = [];
  const boundary = makeBoundary(provider, consumer);

  const anyDeclaredBody =
    contract.responses.some((r) => r.body !== null) ||
    contract.responseRanges.some((r) => r.body !== null);
  if (!anyDeclaredBody) {
    return [];
  }

  const statusAccessors = statusAccessorsFor(consumer);
  const successAccessors = successAccessorsFor(consumer);

  for (const ct of consumer.transitions) {
    const expectedInput = ct.expectedInput;
    if (expectedInput === undefined || expectedInput === null) {
      continue;
    }

    const consumerBodyShape = unwrapBodyField(expectedInput, consumer);
    if (consumerBodyShape.type !== "record") {
      continue;
    }

    // `!(res.status === 404)` mentions 404 and never runs on it.
    const statuses = consumerExpectedStatuses(ct, statusAccessors).filter(
      (status) =>
        branchRunsOnStatus(ct, status, statusAccessors, successAccessors),
    );
    const toCheck =
      statuses.length > 0
        ? statuses.flatMap((status) => {
            const body = declaredBodyFor(contract, status);
            return body === null ? [] : [{ label: String(status), body }];
          })
        : ct.isDefault
          ? declaredSuccessBodies(contract)
          : [];

    for (const { label, body } of toCheck) {
      const missing: string[] = [];
      const result = providerCoversConsumerFields(
        body,
        consumerBodyShape,
        missing,
      );

      if (result === "nomatch") {
        findings.push({
          kind: "consumerContractViolation",
          boundary,
          provider: makeSide(provider),
          consumer: makeSide(consumer, ct.id),
          description: `Consumer reads ${missing.map((field) => `"${field}"`).join(", ")} on status ${label}, which the declared contract does not promise, so it relies on something the provider never agreed to keep`,
          severity: "warning",
        });
      } else if (result === "unknown") {
        findings.push({
          kind: "lowConfidence",
          boundary,
          provider: makeSide(provider),
          consumer: makeSide(consumer, ct.id),
          description: `Cannot tell whether the fields the consumer reads on status ${label} are covered by the declared contract`,
          severity: "info",
        });
      }
    }
  }

  return findings;
}

/**
 * The body the contract declares for one status: its literal entry
 * first, then a range containing it ("4XX" for 404), then the
 * catch-all default.
 */
function declaredBodyFor(
  contract: DeclaredContract,
  status: number,
): TypeShape | null {
  const literal = contract.responses.find((r) => r.statusCode === status);
  if (literal !== undefined) {
    return literal.body;
  }
  const range = contract.responseRanges.find(
    (r) => status >= r.min && status <= r.max,
  );
  if (range !== undefined) {
    return range.body;
  }
  return contract.defaultResponse?.body ?? null;
}

/** The declared success bodies a consumer's default branch is read against. */
function declaredSuccessBodies(
  contract: DeclaredContract,
): Array<{ label: string; body: TypeShape }> {
  const literals = contract.responses.flatMap((r) =>
    isSuccessStatus(r.statusCode) && r.body !== null
      ? [{ label: String(r.statusCode), body: r.body }]
      : [],
  );
  const ranges = contract.responseRanges.flatMap((r) =>
    r.min >= 200 && r.max < 300 && r.body !== null
      ? [{ label: r.spec, body: r.body }]
      : [],
  );
  return [...literals, ...ranges];
}
