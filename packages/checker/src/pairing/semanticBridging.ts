/**
 * Reports provider sub-cases a consumer cannot tell apart.
 *
 * When one provider transition returns a body with a literal field,
 * such as `{ status: "deleted" }`, and another transition for the same
 * status has a different value there or no such field, the literal
 * tells the two cases apart. A consumer that never tests it treats both
 * cases the same way.
 *
 * A field that one transition has and another lacks tells them apart
 * too. There the question is whether the consumer copes without the
 * field, since `page.next?.cursor ?? null` handles both cases and has no
 * branch.
 */

import { readHttpMetadata } from "@suss/behavioral-ir";

import { bodyPathOf } from "../body/bodyPath.js";
import { allMarkedLow, lowWhereNeverSent } from "../contract/partlyRead.js";
import {
  type DistinguishingLiteral,
  findDistinguishingFields,
  findDistinguishingLiterals,
} from "../coverage/bodyDifferences.js";
import { handsResponseToCaller } from "../coverage/providerCoverage.js";
import { branchesToRead } from "../coverage/rejoinedPaths.js";
import {
  consumerExpectedStatuses,
  extractResponseStatus,
  isSuccessStatus,
  makeBoundary,
  makeSide,
} from "../coverage/responseMatch.js";
import {
  type ResponseReading,
  responseReadingFor,
} from "../coverage/sentResponses.js";
import {
  branchRunsOnStatus,
  isStatusPredicate,
} from "../coverage/statusRanges.js";
import { type WithoutField, withoutField } from "../coverage/unsentFields.js";

import type {
  BehavioralSummary,
  Finding,
  Predicate,
  Transition,
  ValueRef,
} from "@suss/behavioral-ir";

const CONDITION_UNREAD =
  "one of the consumer's conditions could not be read, so it may test for this there";

type ConsumerFieldTest =
  | {
      type: "equality";
      /** Property path from the response body, e.g. ["status"] */
      bodyPath: string[];
      value: string | number | boolean;
      transitionId: string;
    }
  | {
      type: "negatedEquality";
      bodyPath: string[];
      /** The value the consumer tests `!==` against. */
      value: string | number | boolean;
      transitionId: string;
    }
  | {
      type: "truthiness";
      bodyPath: string[];
      transitionId: string;
    }
  | {
      /** Whether the field is there, such as `!= null`, `in` or a `typeof`. */
      type: "presence";
      bodyPath: string[];
      transitionId: string;
    };

/** How a consumer handles the responses with one status. */
interface ConsumerHandling {
  tests: readonly ConsumerFieldTest[];
  without: (path: readonly string[]) => WithoutField;
}

/**
 * The consumer's tests on response body fields, with the body-relative
 * path and the literal compared against. `result.body.status ===
 * "deleted"` gives `["status"]` and `"deleted"`, and so does
 * `data.status === "deleted"` when `data` came from `res.json()`.
 */
function collectConsumerFieldTests(
  consumer: BehavioralSummary,
  accessors: ReadonlySet<string>,
): {
  tests: ConsumerFieldTest[];
  /** True when a condition could not be decomposed, so the tests may be incomplete (#126). */
  sawOpaqueCondition: boolean;
} {
  const tests: ConsumerFieldTest[] = [];
  let sawOpaqueCondition = false;
  for (const ct of consumer.transitions) {
    for (const pred of ct.conditions) {
      collectFieldTestsFromPredicate(pred, ct.id, accessors, tests);
      sawOpaqueCondition ||= containsOpaquePredicate(pred);
    }
  }
  for (const test of readHttpMetadata(consumer)?.valueTests ?? []) {
    // A boolean comparison expression evaluates to true on the matched value
    // and false on every other value, just like the two arms of an `if`.
    tests.push(
      {
        type: "equality",
        bodyPath: test.path,
        value: test.value,
        transitionId: "",
      },
      {
        type: "negatedEquality",
        bodyPath: test.path,
        value: test.value,
        transitionId: "",
      },
    );
  }
  return { tests, sawOpaqueCondition };
}

function containsOpaquePredicate(pred: Predicate): boolean {
  if (pred.type === "opaque") {
    return true;
  }
  if (pred.type === "compound") {
    return pred.operands.some(containsOpaquePredicate);
  }
  if (pred.type === "negation") {
    return containsOpaquePredicate(pred.operand);
  }
  return false;
}

function collectFieldTestsFromPredicate(
  pred: Predicate,
  transitionId: string,
  accessors: ReadonlySet<string>,
  out: ConsumerFieldTest[],
  negated = false,
): void {
  if (pred.type === "comparison" && (pred.op === "eq" || pred.op === "neq")) {
    // The literal can be on either side.
    const extracted =
      tryExtractFieldTestBody(pred.left, pred.right, accessors) ??
      tryExtractFieldTestBody(pred.right, pred.left, accessors);
    if (extracted !== null) {
      // A `!==`, or an `===` under a negation, excludes the value.
      const isNegated = (pred.op === "neq") !== negated;
      out.push({
        type: isNegated ? "negatedEquality" : "equality",
        bodyPath: extracted.bodyPath,
        value: extracted.value,
        transitionId,
      });
    }
    return;
  }
  if (pred.type === "truthinessCheck") {
    const bodyPath = bodyPathOf(pred.subject, accessors);
    if (bodyPath !== null) {
      out.push({ type: "truthiness", bodyPath, transitionId });
    }
    return;
  }

  const askedFor = fieldAskedFor(pred, accessors);
  if (askedFor !== null) {
    out.push({ type: "presence", bodyPath: askedFor, transitionId });
    return;
  }

  if (pred.type === "compound") {
    for (const op of pred.operands) {
      collectFieldTestsFromPredicate(op, transitionId, accessors, out, negated);
    }
    return;
  }
  if (pred.type === "negation") {
    collectFieldTestsFromPredicate(
      pred.operand,
      transitionId,
      accessors,
      out,
      !negated,
    );
  }
}

/** The field a condition asks for by presence or type, or null for any other condition. */
function fieldAskedFor(
  pred: Predicate,
  accessors: ReadonlySet<string>,
): string[] | null {
  if (pred.type === "propertyExists") {
    const object = bodyPathOf(pred.subject, accessors);
    return object === null ? null : [...object, pred.property];
  }

  // `x !== null` is true of an `x` that isn't there.
  const asks =
    pred.type === "typeCheck" ||
    (pred.type === "nullCheck" && pred.strictly !== "null");
  return asks ? bodyPathOf(pred.subject, accessors) : null;
}

/**
 * Whether the consumer handles both a response with these fields and one
 * without them. Either it tests one of them on some path, or it copes
 * without each one it reads. A test doesn't help a consumer that reads a
 * member off the same field where the test hasn't run.
 */
function handlesMissing(
  paths: readonly string[][],
  { tests, without }: ConsumerHandling,
): boolean {
  const tested = paths.some(
    (path) =>
      tests.some((test) => startsWith(test.bodyPath, path)) &&
      without(path) !== "throws",
  );
  if (tested) {
    return true;
  }

  const read = paths.map(without).filter((one) => one !== "unread");
  return read.length > 0 && read.every((one) => one === "copes");
}

function startsWith(
  path: readonly string[],
  start: readonly string[],
): boolean {
  return start.every((key, step) => path[step] === key);
}

function tryExtractFieldTestBody(
  ref: ValueRef,
  lit: ValueRef,
  accessors: ReadonlySet<string>,
): { bodyPath: string[]; value: string | number | boolean } | null {
  if (lit.type !== "literal" || lit.value === null) {
    return null;
  }

  const bodyPath = bodyPathOf(ref, accessors);
  if (bodyPath === null) {
    return null;
  }

  return { bodyPath, value: lit.value };
}

export function checkSemanticBridging(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  // The caller tells the cases apart from the response it is handed, and
  // this pair does not include that caller.
  if (handsResponseToCaller(consumer)) {
    return [];
  }

  const findings: Finding[] = [];
  const boundary = makeBoundary(provider, consumer);
  const reading = responseReadingFor(provider, consumer);
  const branches = branchesToRead(consumer);

  const providerByStatus = new Map<number, Transition[]>();
  for (const pt of provider.transitions) {
    const status = extractResponseStatus(pt);
    if (status === null) {
      continue;
    }
    if (!providerByStatus.has(status)) {
      providerByStatus.set(status, []);
    }
    providerByStatus.get(status)?.push(pt);
  }

  const { tests: consumerFieldTests, sawOpaqueCondition } =
    collectConsumerFieldTests(consumer, reading.bodyAccessors);

  for (const [status, providerTransitions] of providerByStatus) {
    if (providerTransitions.length <= 1) {
      continue;
    }

    const consumerForStatus = consumer.transitions.filter((ct) => {
      if (ct.isDefault && isSuccessStatus(status)) {
        return true;
      }
      return consumerExpectedStatuses(ct, reading.statusAccessors).includes(
        status,
      );
    });

    if (consumerForStatus.length === 0) {
      continue; // provider coverage reports an unhandled status
    }

    const readingStatus = branches.filter((ct) =>
      mayReadStatus(ct, status, reading),
    );
    const handling: ConsumerHandling = {
      tests: consumerFieldTests,
      without: (path) => withoutField(consumer, readingStatus, path),
    };

    for (const pt of providerTransitions) {
      const untested = untestedDifference(pt, providerTransitions, handling);
      if (untested === null) {
        continue;
      }

      // A condition the extractor could not decompose may test for this,
      // so the finding is low confidence (#126).
      findings.push(
        ...allMarkedLow(
          [
            {
              kind: "unhandledProviderCase",
              boundary,
              provider: makeSide(provider, pt.id),
              consumer: makeSide(consumer),
              description: `Provider transition ${pt.id} for status ${status} ${untested}`,
              severity: "warning",
            },
          ],
          sawOpaqueCondition ? CONDITION_UNREAD : null,
        ),
      );
    }
  }

  return lowWhereNeverSent(findings, provider);
}

/** Whether the branch can read the body of a response with this status. A 2xx also reaches a branch that tests no status. */
function mayReadStatus(
  ct: Transition,
  status: number,
  reading: ResponseReading,
): boolean {
  return (
    branchRunsOnStatus(ct, status, reading) ||
    (isSuccessStatus(status) &&
      !ct.conditions.some((pred) =>
        isStatusPredicate(
          pred,
          reading.statusAccessors,
          reading.successAccessors,
        ),
      ))
  );
}

/**
 * What a finding says about this response when the consumer treats it
 * like its siblings, or null when the consumer handles the difference.
 * Presence is asked about only when no value differs, since a value is
 * the more specific difference.
 */
function untestedDifference(
  pt: Transition,
  siblings: readonly Transition[],
  handling: ConsumerHandling,
): string | null {
  const literals = findDistinguishingLiterals(pt, siblings);
  if (literals.some((lit) => testsLiteral(lit, handling.tests))) {
    return null;
  }

  const fields = findDistinguishingFields(pt, siblings).map(({ path }) => path);
  const missing = literals.flatMap(({ missingAt }) => missingAt ?? []);
  const onlyPresence = literals.every(({ missingAt }) => missingAt !== null);
  if (onlyPresence && handlesMissing([...missing, ...fields], handling)) {
    return null;
  }

  const [lit] = literals;
  if (lit !== undefined) {
    return `produces body with ${formatPath(lit.path)} = ${JSON.stringify(lit.value)}, but the consumer has no branch that tests for this value`;
  }

  // One the consumer copes without isn't the one it leaves untested.
  const field =
    fields.find((path) => handling.without(path) !== "copes") ?? fields[0];
  return field === undefined
    ? null
    : `has body field ${formatPath(field)} that other transitions lack, but the consumer has no branch that tests for this field`;
}

function testsLiteral(
  lit: DistinguishingLiteral,
  tests: readonly ConsumerFieldTest[],
): boolean {
  return tests.some((test) => {
    if (!pathsEqual(test.bodyPath, lit.path) || test.type === "presence") {
      return false;
    }

    if (test.type === "equality") {
      return test.value === lit.value;
    }

    if (test.type === "negatedEquality") {
      return test.value !== lit.value;
    }

    // A truthiness test on the same path is enough.
    return true;
  });
}

function pathsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function formatPath(path: string[]): string {
  return path.join(".");
}
