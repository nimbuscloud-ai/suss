/**
 * Which registrations of a route table run for the calls a route came
 * through. After `resource(r, "/tags", false)`, the `Post` never runs in
 *
 *     func resource(r chi.Router, path string, writable bool) {
 *         if writable {
 *             r.Post(path, create)
 *         }
 *     }
 *
 * `TimesRun` decides that, as it does for a loop over the files of a
 * folder. It gets one call for each function here, the one the route came
 * through, and that call may be in another file.
 */

import { sameValue, TimesRun } from "@suss/values";

import type { RouteOutcome } from "@suss/extractor";
import type { GivenValues, ScopesOf, Truthiness, Value } from "@suss/values";

/** What a language says about the functions that register routes. */
export interface RouteFunctions<N> {
  /** The call with the key `CallOps.site` gives, or null for one outside every function. */
  callAt(site: string): N | null;
  /** The functions around a call and what each is passed. `callBefore` gives the last call on the way to a function, which ran it or has the call that did among its arguments. */
  scopes(callBefore: (fn: N) => N | null): ScopesOf<N>;
  /** Whether a function may call itself, also through others. Finding out takes long, so this is only asked about a route that would be left out. */
  mayRunAgain(fn: N): boolean;
  /** A value that is right in every run, or a hole. A wrong one here loses a route. */
  read(node: N, given: GivenValues<N>): Value;
  readonly truthiness: Truthiness;
}

/** One for all the route tables of a run, because their routes come through the same functions. */
export class RoutesRun<N> {
  private readonly values: ValuesRead<N>;

  constructor(private readonly language: RouteFunctions<N>) {
    this.values = new ValuesRead(language);
  }

  /** The outcomes of a route table, less each route and each piece of middleware that what the callers pass leaves out. */
  of(outcomes: readonly RouteOutcome[]): RouteOutcome[] {
    return outcomes.flatMap((outcome) => {
      const calls = this.callsTo(outcome);
      const isLeftOut = this.leftOutAlong(calls);
      if (calls.some(isLeftOut)) {
        return [];
      }

      const unread =
        "wrappersUnread" in outcome ? (outcome.wrappersUnread ?? []) : [];
      const around = unread.filter(
        ({ call }) => !this.callAt(call.site?.()).some(isLeftOut),
      );
      return [
        around.length === unread.length
          ? outcome
          : { ...outcome, wrappersUnread: around },
      ];
    });
  }

  /** Whether a route isn't on its router where one call mounts it, as after `r.Mount("/tags", resource(false))`. */
  isLeftOutAt(outcome: RouteOutcome, mount: string): boolean {
    const calls = [...this.callAt(mount), ...this.callsTo(outcome)];
    return calls.some(this.leftOutAlong(calls));
  }

  /** The calls a route is registered through, its own last. */
  private callsTo(outcome: RouteOutcome): N[] {
    if (!("entry" in outcome) || outcome.entry.form !== "call") {
      return [];
    }
    return [...(outcome.through ?? []), outcome.entry.call].flatMap((call) =>
      this.callAt(call.site?.()),
    );
  }

  private callAt(site: string | undefined): N[] {
    const call = site === undefined ? null : this.language.callAt(site);
    return call === null ? [] : [call];
  }

  /** Whether a call never runs, with each function getting what the call before it on this way passes. */
  private leftOutAlong(calls: readonly N[]): (call: N) => boolean {
    const { language, values } = this;
    const isIn = (node: N, fn: N): boolean => {
      const around = scopes.around(node);
      return (
        around !== null &&
        (scopes.idOf(around) === scopes.idOf(fn) || isIn(around, fn))
      );
    };
    const scopes: ScopesOf<N> = language.scopes(
      (fn) => calls[calls.findIndex((call) => isIn(call, fn)) - 1] ?? null,
    );
    const isConditional = (node: N): boolean => {
      const around = scopes.around(node);
      return (
        around !== null &&
        (scopes.conditionsBefore(node, around).length > 0 ||
          isConditional(around))
      );
    };
    const timesIn = (from: ScopesOf<N>): TimesRun<N> =>
      new TimesRun(
        from,
        (node, given) => values.of(node, given),
        language.truthiness,
      );
    const times = timesIn(scopes);
    // A function that runs again gets something else then, which this way to the route doesn't show.
    const timesAgain = timesIn({
      ...scopes,
      namesGiven: (fn) =>
        language.mayRunAgain(fn) ? { kind: "nothing" } : scopes.namesGiven(fn),
    });
    return (call) =>
      isConditional(call) &&
      times.of(call).length === 0 &&
      timesAgain.of(call).length === 0;
  }
}

/**
 * The values read so far, by what the names around each had then. All the
 * routes a function registers ask for the same conditions, and so do two
 * callers that pass the same.
 */
class ValuesRead<N> {
  private readonly known = new Map<
    N,
    { readonly given: GivenValues<N>; readonly value: Value }[]
  >();

  constructor(private readonly language: Pick<RouteFunctions<N>, "read">) {}

  of(node: N, given: GivenValues<N>): Value {
    const read = this.known.get(node) ?? [];
    this.known.set(node, read);
    const same = read.find((one) => areSame(one.given, given));
    if (same !== undefined) {
      return same.value;
    }

    const value = this.language.read(node, given);
    read.push({ given, value });
    return value;
  }
}

function areSame<N>(one: GivenValues<N>, other: GivenValues<N>): boolean {
  return (
    one.size === other.size &&
    [...one].every(([node, value]) => {
      const there = other.get(node);
      return there !== undefined && sameValue(value, there);
    })
  );
}
