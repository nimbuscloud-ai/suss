/**
 * What a handler does for one request method, and for one of its routes.
 *
 * One handler can serve every method at a path and test `req.method`
 * itself, as a Next.js API route does. Its summary has the paths of all
 * of them, and a client sends one. The pack says where a handler reads
 * the method, so each condition on it can be decided for that method.
 * Several routes can also share a handler, as the events of a Lambda do,
 * and the route a summary is for decides a test of which one matched.
 *
 * A path leaves only when one of its conditions is false for certain. A
 * condition suss can't decide, such as a lookup in a table of handlers,
 * keeps its path.
 */

import { routeOf, routePathAdmits } from "@suss/ir-core";

import { evalPredicate } from "../interpret.js";
import { readHttpMetadata } from "../metadata.js";
import { predicateRefs, replacePredicateRefs } from "../statusTests.js";
import { namedReadPathOf } from "./inputContract.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  ValueRef,
} from "../index.js";
import type { Tri } from "../interpret.js";
import type { HttpMetadata } from "../metadata.js";

/**
 * The handler with only the paths a request to its route with one of
 * `methods` can take. A condition that is true for every one of them is
 * dropped from its path, since it doesn't tell two of the paths left
 * apart. The same summary comes back when no condition tests either.
 *
 * `extracted` is the summary a caller made `handler` from without
 * changing its paths or their conditions. The decision is kept with it, so
 * a caller that copies a handler for each of its clients makes it once.
 */
export function servingMethods(
  handler: BehavioralSummary,
  methods: readonly string[],
  extracted: BehavioralSummary = handler,
): BehavioralSummary {
  const left = conditionsLeft(extracted, methods);
  return left === null
    ? handler
    : {
        ...handler,
        transitions: handler.transitions.flatMap((transition, at) =>
          withConditions(transition, left[at] ?? null),
        ),
      };
}

/** For each path of a handler, the conditions a request doesn't settle, or null for a path it can't take. */
type ConditionsLeft = readonly (readonly Predicate[] | null)[];

/** By handler, then by the methods a client sends. Null when the request settles none of the handler's conditions. */
const decided = new WeakMap<
  BehavioralSummary,
  Map<string, ConditionsLeft | null>
>();

function conditionsLeft(
  handler: BehavioralSummary,
  methods: readonly string[],
): ConditionsLeft | null {
  const byMethods = decided.get(handler) ?? new Map();
  decided.set(handler, byMethods);
  const key = methods.join();
  const known = byMethods.get(key);
  if (known !== undefined) {
    return known;
  }
  const left = decideConditions(handler, methods);
  byMethods.set(key, left);
  return left;
}

function decideConditions(
  handler: BehavioralSummary,
  methods: readonly string[],
): ConditionsLeft | null {
  const reads = requestReadsOf(readHttpMetadata(handler));
  if (reads === null) {
    return null;
  }

  const route = reads.route ? oneRouteOf(handler) : null;
  if (methods.length === 0 && route === null) {
    return null;
  }

  // A path repeats the conditions of the ones before it, and each path of
  // a parsed summary has a copy of its own.
  const answers = new Map<string, Tri>();
  const decide = (condition: Predicate): Tri => {
    const text = JSON.stringify(condition);
    const answer =
      answers.get(text) ??
      agreed(
        requestsTested(condition, methods, route).map((request) =>
          evalPredicate(
            replacePredicateRefs(condition, (ref) =>
              withRequest(handler, ref, reads, request),
            ),
            {},
          ),
        ),
      );
    answers.set(text, answer);
    return answer;
  };
  const left = handler.transitions.map(({ conditions }) =>
    unsettled(conditions, decide),
  );
  const unchanged = handler.transitions.every(
    ({ conditions }, at) => left[at]?.length === conditions.length,
  );
  return unchanged ? null : left;
}

/** The one answer every request gives, or unknown when two differ. */
function agreed(answers: readonly Tri[]): Tri {
  const [first = "unknown"] = answers;
  return answers.every((answer) => answer === first) ? first : "unknown";
}

/** The conditions that aren't true for certain, or null when one is false. */
function unsettled(
  conditions: readonly Predicate[],
  decide: (condition: Predicate) => Tri,
): Predicate[] | null {
  const answers = conditions.map(decide);
  return answers.includes("false")
    ? null
    : conditions.filter((_, at) => answers[at] !== "true");
}

function withConditions(
  transition: Transition,
  conditions: readonly Predicate[] | null,
): Transition[] {
  if (conditions === null) {
    return [];
  }
  return conditions.length === transition.conditions.length
    ? [transition]
    : [{ ...transition, conditions: [...conditions] }];
}

/** What a handler can read off the request as text, each undefined when suss can't tell. */
interface RequestText {
  method?: string | undefined;
  key?: string;
  template?: string;
  path?: string;
}

const TEXTS = ["method", "key", "template", "path"] as const;

/** Where a handler reads each text of the request, and what it reads to ask whether the method is one of them. */
interface RequestReads {
  text: Record<(typeof TEXTS)[number], readonly (readonly string[])[]>;
  tests: readonly { path: readonly string[]; method: string }[];
  /** Whether the pack says where a handler reads the route. */
  route: boolean;
}

function requestReadsOf(http: HttpMetadata | undefined): RequestReads | null {
  const { requestMethod, requestMethodTests, requestRoute } = http ?? {};
  if (
    requestMethod === undefined &&
    requestMethodTests === undefined &&
    requestRoute === undefined
  ) {
    return null;
  }
  return {
    text: {
      method: requestMethod ?? [],
      key: requestRoute?.key ?? [],
      template: requestRoute?.template ?? [],
      path: requestRoute?.path ?? [],
    },
    tests: requestMethodTests ?? [],
    route: requestRoute !== undefined,
  };
}

interface Route {
  method: string;
  path: string;
}

/** The one route the summary is for, or null when suss couldn't read its method or its path. */
function oneRouteOf(handler: BehavioralSummary): Route | null {
  const route = routeOf(handler.identity.boundaryBinding?.semantics);
  return route === null || route.method === null || route.path === null
    ? null
    : { method: route.method, path: route.path };
}

/** The requests the condition has to agree on: one for each method, and for each path the handler may see. */
function requestsTested(
  condition: Predicate,
  methods: readonly string[],
  route: Route | null,
): RequestText[] {
  const sent = methods.length === 0 ? [undefined] : methods;
  if (route === null) {
    return sent.map((method) => ({ method }));
  }

  const written = predicateRefs(condition).flatMap((ref) =>
    ref.type === "literal" && typeof ref.value === "string" ? [ref.value] : [],
  );
  return pathsSeen(route.path, written).flatMap((path) =>
    sent.map((method) => ({
      method,
      key: `${route.method} ${route.path}`,
      template: route.path,
      path,
    })),
  );
}

/**
 * The texts a read of the request's path can give, out of the ones the
 * condition compares it with. A text the route's parameters admit, or
 * one with a stage in front of the route, is only possible, so the
 * condition is decided both with it and with the route's own path.
 */
function pathsSeen(route: string, written: readonly string[]): string[] {
  return written.includes(route)
    ? [route]
    : [route, ...written.filter((text) => endsInRoute(text, route))];
}

function endsInRoute(text: string, route: string): boolean {
  return [...text.matchAll(/\//g)].some((slash) =>
    routePathAdmits(route, text.slice(slash.index)),
  );
}

/** The value with each read of the request written out as its text, and each test of the method as its answer. */
function withRequest(
  handler: BehavioralSummary,
  ref: ValueRef,
  reads: RequestReads,
  request: RequestText,
): ValueRef {
  const path = namedReadPathOf(handler, ref);
  const read =
    path === null
      ? undefined
      : TEXTS.find((text) => reads.text[text].some((at) => samePath(at, path)));
  const value = read === undefined ? undefined : request[read];
  if (value !== undefined) {
    return { type: "literal", value };
  }

  const test =
    path === null || request.method === undefined
      ? undefined
      : reads.tests.find((t) => samePath(t.path, path));
  if (test !== undefined) {
    return { type: "literal", value: test.method === request.method };
  }
  return ref.type === "derived"
    ? { ...ref, from: withRequest(handler, ref.from, reads, request) }
    : ref;
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((segment, at) => segment === b[at]);
}
