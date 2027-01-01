/**
 * Would this consumer path throw reading a field off a null the provider
 * sends?
 *
 * When the provider allows the body, or an object inside it, to be null,
 * a path that reads a field off it throws on that response unless it
 * checks for null first. A branch's conditions don't say whether a read
 * came before or after them, so every finding here is low confidence
 * with the reason. A branch whose guards rule the null out, and a value
 * every read takes with `?.`, are left alone. The README beside this
 * file says which guards count.
 */

import { isHandedOn, shapeWhereSent } from "@suss/behavioral-ir";

import {
  containerAllowsStatedNull,
  narrowShape,
  readsInConditions,
} from "../body/narrowUnion.js";
import { lowWhereKeysUnsettled } from "../body/unsettledKeys.js";
import { markedLow } from "../confidence.js";
import { unwrapBodyField } from "../contract/declaredContract.js";
import {
  failureOnlyBodyFields,
  falsyBodyField,
  fieldIsFalsy,
} from "./contentDiscrimination.js";
import { branchesToRead } from "./rejoinedPaths.js";
import { makeBoundary, makeSide } from "./responseMatch.js";
import {
  groupBySpan,
  pathNoun,
  type ProviderResponse,
  providerResponses,
  type ResponseReading,
  responseReadingFor,
  responsesOnBranch,
  spansIntersect,
} from "./sentResponses.js";
import { isStatusPredicate } from "./statusRanges.js";

import type {
  BehavioralSummary,
  Finding,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

/** The fields one branch reads off one container in the body, `[]` for the body itself. */
interface ContainerRead {
  containerPath: string[];
  fields: string[];
  /**
   * Whether a condition reads every one of the fields right after an
   * earlier operand checked the container for null. The condition's read
   * is safe, and suss can't tell whether the path reads them again.
   */
  onlyBehindCheck: boolean;
}

function pathKey(path: readonly string[]): string {
  return path.join("\0");
}

type BodyRecord = Extract<TypeShape, { type: "record" }>;

/**
 * The fields of `node` the branch reads other fields off. One it can do
 * without is still among them: `(body.error ?? {}).code` is safe where
 * there's no error, and a default doesn't replace a null in every language.
 */
function objectsReadOff(node: BodyRecord): Array<[string, BodyRecord]> {
  return Object.entries(node.properties).flatMap(([key, shape]) => {
    const child = shapeWhereSent(shape);
    return child.type === "record" ? [[key, child]] : [];
  });
}

/** Records in the branch's reads whose every field read uses `?.`, by path. */
function nullSafeContainers(shape: TypeShape | null): Set<string> {
  const out = new Set<string>();
  const walk = (node: BodyRecord, path: readonly string[]): void => {
    if (node.nullSafe === true) {
      out.add(pathKey(path));
    }

    for (const [key, child] of objectsReadOff(node)) {
      walk(child, [...path, key]);
    }
  };
  if (shape !== null && shape.type === "record") {
    walk(shape, []);
  }

  return out;
}

/**
 * Every container whose fields `ct` reads, through its recorded reads or
 * through a test in its conditions.
 */
function containerReads(
  ct: Transition,
  shape: TypeShape | null,
  reading: ResponseReading,
): ContainerRead[] {
  const { behindNullCheck, unguarded } = readsInConditions(
    ct.conditions,
    reading.bodyAccessors,
  );
  const nullSafe = nullSafeContainers(shape);
  const byContainer = new Map<
    string,
    { containerPath: string[]; fields: Set<string>; plain: boolean }
  >();
  const record = (containerPath: readonly string[], field: string): void => {
    const id = pathKey(containerPath);
    if (nullSafe.has(id)) {
      return;
    }

    const entry = byContainer.get(id) ?? {
      containerPath: [...containerPath],
      fields: new Set<string>(),
      plain: false,
    };
    entry.fields.add(field);
    entry.plain ||= !behindNullCheck.has(`${id}\0${field}`);
    byContainer.set(id, entry);
  };

  const walk = (node: BodyRecord, containerPath: readonly string[]): void => {
    const isAccessor = (key: string): boolean =>
      containerPath.length === 0 && reading.bodyAccessors.has(key);
    for (const key of Object.keys(node.properties)) {
      if (!isAccessor(key) && !isHandedOn(node, key)) {
        record(containerPath, key);
      }
    }

    for (const [key, child] of objectsReadOff(node)) {
      if (!isAccessor(key)) {
        walk(child, [...containerPath, key]);
      }
    }
  };
  if (shape !== null && shape.type === "record") {
    walk(shape, []);
  }

  for (const full of unguarded) {
    const containerPath = full.slice(0, -1);
    const field = full[full.length - 1] as string;
    if (containerPath.length > 0 || !reading.notBodyFields.has(field)) {
      record(containerPath, field);
    }
  }

  return [...byContainer.values()].map(({ containerPath, fields, plain }) => ({
    containerPath,
    fields: [...fields],
    onlyBehindCheck: !plain,
  }));
}

const FIELDS_LISTED = 3;

function listedFields(fields: readonly string[]): string {
  const quoted = fields.slice(0, FIELDS_LISTED).map((f) => `"${f}"`);
  const rest = fields.length - quoted.length;
  if (rest > 0) {
    return `${quoted.join(", ")} and ${rest} more`;
  }

  return quoted.join(", ");
}

/** What a finding says about one container read, and why suss is unsure. */
function describeNullableRead(
  ct: Transition,
  read: ContainerRead,
  fields: readonly string[],
  label: string,
): { description: string; reason: string } {
  const container = read.containerPath.join(".");
  const atRoot = read.containerPath.length === 0;
  const named = atRoot
    ? fields
    : fields.map((field) => `${container}.${field}`);
  const where = atRoot ? `the ${label} body` : `"${container}"`;
  const description = atRoot
    ? `${pathNoun(ct)} reads ${listedFields(named)} off the ${label} body, which the provider allows to be null.`
    : `${pathNoun(ct)} reads ${listedFields(named)} off "${container}" in the ${label} body, which the provider allows to be null.`;
  if (read.onlyBehindCheck) {
    return {
      description,
      reason: `the condition reads ${listedFields(named)} only after checking that ${where} isn't null, and suss couldn't tell whether this path reads them again after the condition`,
    };
  }

  return {
    description,
    reason: `suss couldn't tell whether this path checks that ${where} isn't null first`,
  };
}

/** Whether `ct` has no status guard and handles `r` through a falsy body-field test (`!data.exists`). */
function handlesNullableByFalsyGuard(
  ct: Transition,
  r: ProviderResponse,
  reading: ResponseReading,
): boolean {
  if (
    ct.conditions.some((pred) =>
      isStatusPredicate(pred, reading.statusAccessors, reading.successAccessors),
    )
  ) {
    return false;
  }

  return ct.conditions.some((pred) => {
    const field = falsyBodyField(pred, reading.bodyAccessors);
    return field !== null && fieldIsFalsy(r.body, field);
  });
}

/** One nullable read to report: the container read, the fields to name, and the response that allows the null. */
interface NullableRead {
  read: ContainerRead;
  fields: string[];
  span: ProviderResponse;
  nullable: ProviderResponse;
}

export function checkNullableReads(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding[] {
  const responses = providerResponses(provider);
  if (responses.length === 0) {
    return [];
  }

  const boundary = makeBoundary(provider, consumer);
  const reading = responseReadingFor(provider, consumer);
  const failureOnly = new Set(
    failureOnlyBodyFields(provider).flatMap((entry) => [...entry.fields]),
  );

  const toFinding = (ct: Transition, one: NullableRead): Finding => {
    const { description, reason } = describeNullableRead(
      ct,
      one.read,
      one.fields,
      one.span.label,
    );
    const finding = markedLow(
      {
        kind: "misreadProviderResponse",
        aspect: "read",
        boundary,
        provider: makeSide(provider, one.nullable.transitionId),
        consumer: makeSide(consumer, ct.id),
        description,
        severity: "error",
      },
      reason,
    );
    const { containerPath } = one.read;
    return containerPath.length === 0
      ? finding
      : lowWhereKeysUnsettled(finding, provider, [
          {
            transitionId: one.nullable.transitionId,
            path: containerPath.slice(0, -1),
            keys: containerPath.slice(-1),
          },
        ]);
  };

  return branchesToRead(consumer).flatMap((ct) => {
    const shape =
      ct.expectedInput === undefined || ct.expectedInput === null
        ? null
        : unwrapBodyField(ct.expectedInput, consumer);
    const reads = containerReads(ct, shape, reading);
    if (reads.length === 0) {
      return [];
    }

    const admitted = responsesOnBranch(ct, responses, reading);
    const nullableIn = (r: ProviderResponse, path: readonly string[]) =>
      containerAllowsStatedNull(
        narrowShape(r.body, ct.conditions, reading.bodyAccessors),
        path,
      );
    const claimed = new Map<string, ProviderResponse[]>();
    const claim = (read: ContainerRead, span: ProviderResponse): boolean => {
      const key = pathKey(read.containerPath);
      const already = claimed.get(key) ?? [];
      if (already.some((prior) => spansIntersect(prior, span))) {
        return false;
      }

      claimed.set(key, [...already, span]);
      return true;
    };

    const found: NullableRead[] = [];
    for (const group of groupBySpan(admitted)) {
      const span = group[0] as ProviderResponse;
      const success = span.min >= 200 && span.max < 300;
      for (const read of reads) {
        const fields =
          success && read.containerPath.length === 0
            ? read.fields.filter((field) => !failureOnly.has(field))
            : read.fields;
        const nullable = group.find((r) => nullableIn(r, read.containerPath));
        if (fields.length > 0 && nullable !== undefined && claim(read, span)) {
          found.push({ read, fields, span, nullable });
        }
      }
    }

    // A falsy-field guard (`!data.exists`) handles a failure response whose
    // body may be null, and evaluating `data.exists` throws on the null body.
    const root = reads.find(
      (read) => read.containerPath.length === 0 && !read.onlyBehindCheck,
    );
    const falsyHandled = responses.filter(
      (r) =>
        !admitted.includes(r) && handlesNullableByFalsyGuard(ct, r, reading),
    );
    for (const group of root === undefined ? [] : groupBySpan(falsyHandled)) {
      const span = group[0] as ProviderResponse;
      const nullable = group.find((r) => nullableIn(r, []));
      if (root !== undefined && nullable !== undefined && claim(root, span)) {
        found.push({ read: root, fields: root.fields, span, nullable });
      }
    }

    return found.map((one) => toFinding(ct, one));
  });
}
