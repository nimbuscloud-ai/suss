/**
 * What `inspect` prints for middleware that responds in many ways.
 *
 * Every route behind a session middleware gets all of its outcomes, so
 * printing them under each route repeats the same block for each one.
 * Middleware with more than a few outcomes gets one line there instead,
 * with its statuses and where the paths to them are listed: its own
 * summary, or the first route that printed them when it has none.
 */

import { wrapperFor, wrapperIndex } from "@suss/behavioral-ir";

import type {
  BehavioralSummary,
  Output,
  Transition,
  WrapperIndex,
  WrapperReference,
} from "@suss/behavioral-ir";

/** Up to this many outcomes print in full under every route. */
const PRINTED_IN_FULL = 3;

const UNREAD_STATUS = "a status suss didn't read";

/** The outcomes one middleware, filter or error handler adds to a route. */
export interface MiddlewareOutcomes {
  readonly wrapper: WrapperReference;
  readonly transitions: readonly Transition[];
}

/** The text of an output that isn't a response, such as `throw HTTPException`. */
type FormatOutput = (output: Output) => string;

/** Finds where a middleware's outcomes are listed, over one render. */
export class MiddlewareListings {
  private readonly index: WrapperIndex;
  /** The first route each set of outcomes printed under. */
  private readonly printedUnder = new Map<string, string>();

  constructor(
    all: readonly BehavioralSummary[],
    private readonly shown: ReadonlySet<BehavioralSummary>,
    private readonly formatOutput: FormatOutput,
  ) {
    this.index = wrapperIndex(all);
  }

  /**
   * The rest of the middleware's line under `route`, or null when its
   * outcomes have to print there in full.
   */
  lineUnder(
    route: string,
    outcomes: MiddlewareOutcomes,
    declares: ((status: number) => boolean) | null,
  ): string | null {
    const { transitions } = outcomes;
    if (transitions.length <= PRINTED_IN_FULL) {
      return null;
    }
    const place = this.placeOf(route, outcomes);
    if (place === null) {
      return null;
    }
    const undeclared = statusesOf(transitions).filter(
      (status) => declares !== null && !declares(status),
    );
    const note =
      undeclared.length === 0 ? "" : `  !! ${undeclared.join(", ")} undeclared`;
    return `${this.outcomeList(transitions)} (${transitions.length} paths, ${place})${note}`;
  }

  private placeOf(route: string, outcomes: MiddlewareOutcomes): string | null {
    const own = wrapperFor(this.index, outcomes.wrapper);
    if (own !== undefined && this.listsAll(own, outcomes)) {
      const at = `${own.location.file}:${own.location.range.start}`;
      return this.shown.has(own)
        ? `listed at ${at}`
        : `see suss inspect --at ${at}`;
    }

    const key = keyOf(outcomes);
    const first = this.printedUnder.get(key);
    if (first === undefined) {
      this.printedUnder.set(key, route);
      return null;
    }
    return `listed under ${first}`;
  }

  /**
   * Whether the middleware's own summary has every outcome the route got.
   * A registration can pass options that give it others.
   */
  private listsAll(
    own: BehavioralSummary,
    { transitions }: MiddlewareOutcomes,
  ): boolean {
    const listed = new Set(this.outcomeTexts(own.transitions));
    return this.outcomeTexts(transitions).every((text) => listed.has(text));
  }

  /** `302, 400 or 500`, with a status suss didn't read at the end. */
  private outcomeList(transitions: readonly Transition[]): string {
    const texts = this.outcomeTexts(transitions);
    const last = texts.at(-1) ?? "";
    return texts.length < 2
      ? last
      : `${texts.slice(0, -1).join(", ")} or ${last}`;
  }

  /** Each outcome once, the statuses first and an unread one last. */
  private outcomeTexts(transitions: readonly Transition[]): string[] {
    const others = transitions.flatMap(({ output }) =>
      output.type === "response" ? [] : [this.formatOutput(output)],
    );
    const hasUnread = transitions.some(
      ({ output }) => output.type === "response" && statusOf(output) === null,
    );
    return [
      ...statusesOf(transitions).map(String),
      ...new Set(others),
      ...(hasUnread ? [UNREAD_STATUS] : []),
    ];
  }
}

function statusOf(output: Output): number | null {
  const code = output.type === "response" ? output.statusCode : null;
  return code?.type === "literal" && typeof code.value === "number"
    ? code.value
    : null;
}

function statusesOf(transitions: readonly Transition[]): number[] {
  const statuses = transitions.flatMap(({ output }) => statusOf(output) ?? []);
  return [...new Set(statuses)].sort((one, other) => one - other);
}

function keyOf({ wrapper, transitions }: MiddlewareOutcomes): string {
  const { file, name, line, onThrow } = wrapper;
  return JSON.stringify([
    file,
    name,
    line,
    onThrow,
    transitions.map(({ conditions, output }) => [conditions, output]),
  ]);
}
