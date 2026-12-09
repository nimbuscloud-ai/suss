/**
 * Reports a consumer that depends on fields the declared contract does
 * not promise. If the consumer reads `body.role` and the declared 200
 * body has only `{ id, name, email }`, the provider can drop `role`
 * without breaking its contract, and the consumer breaks.
 */

import {
  analyzeConsumerFields,
  readPathStatus,
} from "../body/bodyCompatibility.js";
import {
  narrowShape,
  transitionsForDefaultCheck,
} from "../body/narrowUnion.js";
import { markedLow } from "../confidence.js";
import {
  bodyAccessorsFor,
  type DeclaredContract,
  readDeclaredContract,
  statusAccessorsFor,
  successAccessorsFor,
  unwrapBodyField,
} from "../contract/declaredContract.js";
import { bodyFieldsConsumerTests } from "../coverage/contentDiscrimination.js";
import {
  consumerExpectedStatuses,
  isSuccessStatus,
  makeBoundary,
  makeSide,
} from "../coverage/responseMatch.js";
import {
  branchRunsOnStatus,
  isStatusPredicate,
} from "../coverage/statusRanges.js";

import type {
  BehavioralSummary,
  Finding,
  TypeShape,
} from "@suss/behavioral-ir";

/**
 * Drops leaf reads of fields tested as union discriminators when the
 * un-narrowed contract body declares them on at least one variant, so the
 * false arm of `if (body.url)` isn't flagged for testing `url`.
 */
function withoutUnionDiscriminatorTests(
  consumerShape: Extract<TypeShape, { type: "record" }>,
  contractBody: TypeShape,
  tested: ReadonlySet<string>,
): TypeShape {
  if (tested.size === 0) {
    return consumerShape;
  }

  const kept = Object.entries(consumerShape.properties).filter(
    ([key, child]) =>
      !(
        tested.has(key) &&
        child.type === "unknown" &&
        readPathStatus(contractBody, [key]) !== "nomatch"
      ),
  );
  if (kept.length === Object.keys(consumerShape.properties).length) {
    return consumerShape;
  }

  return { ...consumerShape, properties: Object.fromEntries(kept) };
}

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
  const bodyAccessors = new Set(bodyAccessorsFor(consumer));
  const tested = bodyFieldsConsumerTests(consumer);
  const transitions = transitionsForDefaultCheck(consumer.transitions, (pred) =>
    isStatusPredicate(pred, statusAccessors, successAccessors),
  );

  for (const ct of transitions) {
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
      const narrowed = narrowShape(body, ct.conditions, bodyAccessors);
      const checkedShape = withoutUnionDiscriminatorTests(
        consumerBodyShape,
        body,
        tested,
      );
      const { result, missingEverywhere, missingInSome } =
        analyzeConsumerFields(narrowed, checkedShape);

      if (missingEverywhere.length > 0) {
        findings.push({
          kind: "consumerContractViolation",
          boundary,
          provider: makeSide(provider),
          consumer: makeSide(consumer, ct.id),
          description: `Consumer reads ${missingEverywhere.map((field) => `"${field}"`).join(", ")} on status ${label}, which the declared contract does not promise, so it relies on something the provider never agreed to keep`,
          severity: "warning",
        });
      }

      if (missingInSome.length > 0) {
        const quoted = missingInSome.map((field) => `"${field}"`).join(", ");
        findings.push(
          markedLow(
            {
              kind: "consumerContractViolation",
              boundary,
              provider: makeSide(provider),
              consumer: makeSide(consumer, ct.id),
              description: `Consumer reads ${quoted} on status ${label}, which only some variants of the declared contract promise`,
              severity: "warning",
            },
            `only some variants of the union have ${quoted}, and suss couldn't tell whether this branch narrows to them`,
          ),
        );
      }

      if (
        missingEverywhere.length === 0 &&
        missingInSome.length === 0 &&
        result === "unknown"
      ) {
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
