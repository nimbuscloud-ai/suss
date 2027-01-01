/**
 * Would this consumer path misread a response the provider sends?
 *
 * A path that reads a field off the response body, on a response whose
 * body does not include that field, gets undefined back and no error
 * says so. That is the outcome this check reports, and it fires only
 * when nothing on the path tells that response apart from one whose
 * body includes the field. The README beside this file says what
 * counts as telling responses apart and why each rule is so narrow.
 *
 * The provider's responses are its extracted transitions; in a pair
 * against an OpenAPI or ts-rest document those are the declared
 * responses.
 */

import {
  fieldsWithDefault,
  isHandedOn,
  isOptionalShape,
  neededKeys,
  shapeWhereSent,
} from "@suss/behavioral-ir";

import { coverageOnBranch } from "../body/bodyCompatibility.js";
import { narrowShape } from "../body/narrowUnion.js";
import { withoutVariants } from "../body/unionVariants.js";
import { lowWhereKeysUnsettled } from "../body/unsettledKeys.js";
import { markedLowForEach } from "../confidence.js";
import { unwrapBodyField } from "../contract/declaredContract.js";
import {
  everyBodyRead,
  LOWEST_SENT_IN_FRONT,
  NO_WRAPPER_SUMMARIES,
  neverSentReason,
  sendsUnreadInFront,
} from "../contract/partlyRead.js";
import {
  bodyFieldsConsumerTests,
  failureOnlyBodyFields,
} from "./contentDiscrimination.js";
import { defaultsAlwaysUsed } from "./defaultAlwaysUsed.js";
import { branchesToRead } from "./rejoinedPaths.js";
import { makeBoundary, makeSide } from "./responseMatch.js";
import {
  groupBySpan,
  pathAbsent,
  pathNoun,
  type ProviderResponse,
  providerResponses,
  responseReadingFor,
  responsesOnBranch,
  spansIntersect,
} from "./sentResponses.js";

import type {
  BehavioralSummary,
  Finding,
  Transition,
  TypeShape,
  WrapperIndex,
} from "@suss/behavioral-ir";

function describeMisread(
  ct: Transition,
  fields: readonly string[],
  label: string,
  carrier: string | null,
): string {
  const quoted = fields.map((field) => `"${field}"`).join(" or ");
  const [included, one] =
    fields.length === 1
      ? ["does not include it", "it"]
      : ["includes none of them", "one of them"];
  const opening = `${pathNoun(ct)} reads ${quoted}, but the ${label} body the provider sends ${included}`;
  if (carrier === null) {
    return `${opening}, and neither does any other response.`;
  }

  return `${opening}, and nothing on the path tells the ${label} apart from the ${carrier} whose body does include ${one}.`;
}

type ReadRecord = Extract<TypeShape, { type: "record" }>;

/** The fields a branch needs one of, all read off the same object in the body. */
interface NeededRead {
  container: readonly string[];
  keys: readonly string[];
  /**
   * The object around them the branch does without, or null when it needs
   * every one. `if (body.error) { show(body.error.message); }` needs the
   * message of a response that has an error.
   */
  ifSent: readonly string[] | null;
  /** Set for a field the branch only hands on, which somebody else may need. */
  handedOn?: true;
}

/**
 * Every field a consumer branch needs off the body, or hands on to code
 * that may need it, leaving out the body accessors and the top-level
 * fields the consumer's guards test.
 */
function readsNeeded(
  shape: ReadRecord,
  tested: ReadonlySet<string>,
  accessors: ReadonlySet<string>,
): NeededRead[] {
  const isAccessor = (container: readonly string[], key: string): boolean =>
    container.length === 0 && accessors.has(key);
  const skipped = (container: readonly string[], key: string): boolean =>
    isAccessor(container, key) || (container.length === 0 && tested.has(key));

  const walk = (
    node: ReadRecord,
    container: readonly string[],
    ifSent: readonly string[] | null,
  ): NeededRead[] =>
    neededKeys(node).flatMap((keys) => {
      const [key = ""] = keys;
      const child = keys.length === 1 ? node.properties[key] : undefined;
      const inside =
        child?.type === "record" && !isAccessor(container, key)
          ? walk(child, [...container, key], ifSent)
          : [];
      if (inside.length > 0) {
        return inside;
      }

      // `body.error.message ?? "failed"` does without the message, and
      // still needs the error.
      return keys.some((one) => skipped(container, one))
        ? []
        : [{ container, keys, ifSent }];
    });

  const insideOptional = (
    node: ReadRecord,
    container: readonly string[],
  ): NeededRead[] =>
    Object.entries(node.properties).flatMap(([key, field]) => {
      const child = shapeWhereSent(field);
      if (child.type !== "record" || isAccessor(container, key)) {
        return [];
      }

      const path = [...container, key];
      const own = isOptionalShape(field) ? walk(child, path, path) : [];
      return [...own, ...insideOptional(child, path)];
    });

  const handedOn = (
    node: ReadRecord,
    container: readonly string[],
    ifSent: readonly string[] | null,
  ): NeededRead[] =>
    Object.entries(node.properties).flatMap(([key, field]) => {
      if (skipped(container, key)) {
        return [];
      }

      const path = [...container, key];
      const child = shapeWhereSent(field);
      const inside =
        child.type === "record"
          ? handedOn(child, path, isOptionalShape(field) ? path : ifSent)
          : [];
      return isHandedOn(node, key)
        ? [{ container, keys: [key], ifSent, handedOn: true }, ...inside]
        : inside;
    });

  return [
    ...walk(shape, [], null),
    ...insideOptional(shape, []),
    ...handedOn(shape, [], null),
  ];
}

/** The arrivals that have the object at `path`, each without the variants of its body that don't. */
function arrivalsWith(
  arrivals: readonly Arrival[],
  path: readonly string[],
): Arrival[] {
  const lacksIt = (body: TypeShape): boolean => pathAbsent(body, path);
  return arrivals
    .filter(({ response }) => !lacksIt(response.body))
    .map(({ response, narrowed }) => ({
      response: { ...response, body: withoutVariants(response.body, lacksIt) },
      narrowed: withoutVariants(narrowed, lacksIt),
    }));
}

/** The path of each field a read needs one of, after each object on the way to them. */
function stepsTo({ container, keys }: NeededRead): string[][][] {
  const objects = container.map((_, i) => [container.slice(0, i + 1)]);
  return [...objects, keys.map((key) => [...container, key])];
}

/** A response the same status may arrive with, and its body as the branch's guards narrow it. */
interface Arrival {
  response: ProviderResponse;
  narrowed: TypeShape;
}

/** What reading one of `paths` finds across the responses a status may arrive with. */
type ReadOutcome = "absent" | "inSomeVariants" | null;

function readOutcome(
  arrivals: readonly Arrival[],
  paths: readonly string[][],
  wholePath: boolean,
): ReadOutcome {
  if (
    arrivals.every((a) =>
      paths.every((path) => pathAbsent(a.response.body, path)),
    )
  ) {
    return "absent";
  }

  // Of two fields the code takes one of, each may be in its own variant.
  const [only, ...others] = paths;
  if (!wholePath || only === undefined || others.length > 0) {
    return null;
  }

  const coverage = arrivals.map((a) =>
    coverageOnBranch(a.response.body, a.narrowed, only),
  );
  return coverage.some((c) => c === "partial") &&
    coverage.every((c) => c === "partial" || c === "nomatch")
    ? "inSomeVariants"
    : null;
}

/** One read that finds nothing, on one status. */
interface Misread {
  ct: Transition;
  /** The status, under the first response sent with it. */
  span: ProviderResponse;
  arrivals: readonly Arrival[];
  paths: readonly string[][];
  outcome: Exclude<ReadOutcome, null>;
  /** A response on another status whose body may include the field. */
  carrier: string | null;
  /** Whether the branch only hands the field on, so suss never saw the read. */
  handedOn: boolean;
}

/** The finding for a read that finds nothing, marked low where suss can't be sure the path gets that body, or that anybody reads the field. */
function misreadFinding(
  misread: Misread,
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding {
  const { ct, span, arrivals, paths, outcome, carrier, handedOn } = misread;
  const fields = paths.map((path) => path.join("."));
  const [field = ""] = fields;
  const finding: Finding = {
    kind: "misreadProviderResponse",
    aspect: "read",
    boundary: makeBoundary(provider, consumer),
    provider: makeSide(provider, span.transitionId),
    consumer: makeSide(consumer, ct.id),
    // The path runs on a response the provider sends and reads a
    // value that is not there, so this is an error (#471).
    description:
      outcome === "absent"
        ? describeMisread(ct, fields, span.label, carrier)
        : `${pathNoun(ct)} reads "${field}", which only some variants of the ${span.label} body the provider sends include.`,
    severity: "error",
  };
  const cited = arrivals.map(({ response }) => ({
    transitionId: response.transitionId,
    path: (paths[0] ?? []).slice(0, -1),
    keys: paths.flatMap((path) => path.slice(-1)),
  }));
  const variantsDoubt =
    outcome === "absent"
      ? null
      : `only some variants of the ${span.label} body union have "${field}", and suss couldn't tell whether this path narrows to them`;
  // The finding cites one response, and any of them may show the misread.
  const neverSent = neverSentReason(
    provider,
    cited.map(({ transitionId }) => transitionId),
  );
  const unseenRead = handedOn
    ? `the consumer returns, stores or passes on the whole object "${field}" is in, and suss can't see whether anybody reads this field`
    : null;
  return lowWhereKeysUnsettled(
    markedLowForEach(finding, [variantsDoubt, neverSent, unseenRead]),
    provider,
    cited,
  );
}

/** What suss says about a field none of the responses it read includes, where one it couldn't read may. */
function maybeSentInFront(
  { ct, paths }: Misread,
  inFront: string,
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
): Finding {
  const quoted = paths.map((path) => `"${path.join(".")}"`).join(" or ");
  return {
    kind: "lowConfidence",
    boundary: makeBoundary(provider, consumer),
    provider: makeSide(provider),
    consumer: makeSide(consumer, ct.id),
    description: `${pathNoun(ct)} reads ${quoted}, which isn't in any response suss read. ${inFront} runs before the route and may send it, and suss couldn't read everything it sends.`,
    severity: "info",
  };
}

export function checkResponseMisread(
  provider: BehavioralSummary,
  consumer: BehavioralSummary,
  wrappers: WrapperIndex = NO_WRAPPER_SUMMARIES,
): Finding[] {
  const responses = providerResponses(provider);
  if (responses.length === 0) {
    return [];
  }

  const findings: Finding[] = [];
  const inFront = sendsUnreadInFront(provider, wrappers);
  const readAll = everyBodyRead(provider, wrappers);
  const reading = responseReadingFor(provider, consumer);
  const tested = bodyFieldsConsumerTests(consumer);
  const failureOnly = new Set(
    failureOnlyBodyFields(provider).flatMap((entry) => [...entry.fields]),
  );

  for (const ct of branchesToRead(consumer)) {
    const expectedInput = ct.expectedInput;
    if (expectedInput === undefined || expectedInput === null) {
      continue;
    }

    const shape = unwrapBodyField(expectedInput, consumer);
    const reads =
      shape.type === "record"
        ? readsNeeded(shape, tested, reading.bodyAccessors)
        : [];
    if (reads.length === 0 && fieldsWithDefault(shape).length === 0) {
      continue;
    }

    const onBranch = responsesOnBranch(ct, responses, reading);
    const spans = groupBySpan(onBranch).map(
      (group) => group[0] as ProviderResponse,
    );
    const success = spans.find(isSuccess);
    if (readAll && success !== undefined) {
      findings.push(
        ...defaultsAlwaysUsed(
          {
            ct,
            reads: shape,
            success,
            successes: onBranch.filter(isSuccess),
            needed: reads.flatMap(({ container, keys, ifSent, handedOn }) =>
              ifSent === null && handedOn !== true
                ? keys.map((key) => [...container, key])
                : [],
            ),
            notAFieldRead: (name) =>
              tested.has(name) || reading.bodyAccessors.has(name),
          },
          provider,
          consumer,
        ),
      );
    }

    const claimed = new Map<string, ProviderResponse[]>();
    for (const span of spans) {
      // The absence proof takes in every response the same status may
      // arrive with: a declared 404 and a declared 4XX alike.
      const every: Arrival[] = responses
        .filter((r) => spansIntersect(r, span))
        .map((response) => ({
          response,
          narrowed: narrowShape(
            response.body,
            ct.conditions,
            reading.bodyAccessors,
          ),
        }));
      // A field only a failure body includes marks that case, so reading
      // it says nothing about the 2xx. The coverage README explains.
      const claims = isSuccess(span)
        ? reads.filter(({ container, keys }) => {
            const top = container.length > 0 ? container.slice(0, 1) : keys;
            return !top.some((field) => failureOnly.has(field));
          })
        : reads;

      for (const read of claims) {
        const arrivals =
          read.ifSent === null ? every : arrivalsWith(every, read.ifSent);
        const [first] = arrivals;
        if (first === undefined) {
          continue;
        }

        const cited = read.ifSent === null ? span : first.response;
        const steps = stepsTo(read);
        for (const [at, paths] of steps.entries()) {
          const outcome = readOutcome(arrivals, paths, at === steps.length - 1);
          if (outcome === null) {
            continue;
          }

          // One struct for the result and the error has fields only the
          // other response sends, and the caller may know which it got.
          const handedOn = read.handedOn === true;
          const carrier = carrierOf(responses, span, paths);
          if (handedOn && (outcome !== "absent" || carrier !== null)) {
            break;
          }

          const claim = paths.map((path) => path.join(".")).join("\0");
          const already = claimed.get(claim) ?? [];
          if (already.some((prior) => spansIntersect(prior, span))) {
            break;
          }

          claimed.set(claim, [...already, span]);
          const misread = {
            ct,
            span: cited,
            arrivals,
            paths,
            outcome,
            carrier,
            handedOn,
          };
          findings.push(
            inFront !== null &&
              outcome === "absent" &&
              carrier === null &&
              span.max >= LOWEST_SENT_IN_FRONT
              ? maybeSentInFront(misread, inFront, provider, consumer)
              : misreadFinding(misread, provider, consumer),
          );
          break;
        }
      }
    }
  }

  return findings;
}

function isSuccess({ min, max }: ProviderResponse): boolean {
  return min >= 200 && max < 300;
}

/** The label of a response on another status whose body may include one of `paths`. */
function carrierOf(
  responses: readonly ProviderResponse[],
  span: ProviderResponse,
  paths: readonly string[][],
): string | null {
  return (
    responses.find(
      (r) =>
        !spansIntersect(r, span) &&
        paths.some((path) => !pathAbsent(r.body, path)),
    )?.label ?? null
  );
}
