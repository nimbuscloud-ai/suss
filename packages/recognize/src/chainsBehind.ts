/**
 * The links a router written as a chain came through, read back from the
 * place that mounts it. In
 *
 *     fn base() -> Router { Router::new().route("/a", get(a)) }
 *
 *     app.nest("/x", base().route("/b", get(b)))
 *        .nest("/y", base().route("/c", get(c)))
 *
 * each link hands a new router on, so `/x` has `/a` and `/b`, and the
 * links after `Router::new()` would put `/c` there too. The reading goes
 * back through names, parameters and project functions, and remembers
 * the calls it went into.
 */

import { calledOn, callsInto, sitesOf, takenBy } from "./constructions.js";
import { bodyRunIn } from "./runOrder.js";

import type { CallOps, ValueOps } from "@suss/extractor";
import type { CallInto, Taken, Within } from "./constructions.js";

/** A call of a chain, with the calls the reading went into to come to it. */
export interface ChainLink {
  readonly call: CallOps;
  readonly into: CallInto | null;
}

export interface Chain {
  /** The first call, such as `Router::new()`. */
  readonly start: ChainLink;
  /** The links after it, in the order they run. */
  readonly links: readonly ChainLink[];
}

export interface ChainSources {
  /** Whether a call builds the value a chain starts with. */
  readonly isStart: (call: CallOps) => boolean;
  /** Every call to a function. */
  readonly callersOf: (fn: ValueOps) => readonly CallOps[];
}

/** How many calls one value is read back through, for a program whose functions fan out too far to list. */
const MOST_CALLS = 5_000;

/**
 * The chains a value may be the end of: one for each call that starts
 * one, with the links of every way that leads there. Null when a part of
 * the way doesn't read, such as a router kept in a field.
 */
export function chainsBehind(
  value: ValueOps,
  within: Within,
  sources: ChainSources,
): readonly Chain[] | null {
  const read = new ChainsBehind(sources).of(value, within);
  return read === null || read.length === 0 ? null : read;
}

/** What one reading knows: null for a part that didn't read, and no chains for one that leads back into itself. */
type Read = readonly Chain[] | null;

class ChainsBehind {
  private readonly known = new Map<string, Read>();
  private readonly open = new Set<string>();

  constructor(private readonly sources: ChainSources) {}

  of(value: ValueOps, within: Within): Read {
    const taken = takenBy(value, within.body);
    if (taken !== null) {
      return this.withLaterWrites(
        this.passedFor(taken, within),
        value.setAgainTo?.() ?? [],
        within,
      );
    }
    const call = value.asCall?.({ follow: "names" }) ?? null;
    const named = call === null ? (value.callsNamed?.() ?? []) : [call];
    const written = named.length > 0 ? named : (value.asCalls?.() ?? []);
    return written.length === 0
      ? null
      : joined(written.map((one) => this.endingIn(one, within)));
  }

  /** The chains passed for a parameter, with the links the function adds where it sets the parameter again. A write that doesn't read adds none, since the routes that were passed are on the router either way. */
  private withLaterWrites(
    passed: Read,
    writes: readonly ValueOps[],
    within: Within,
  ): Read {
    const keys = writes.map((value) =>
      ["again", value.site?.(), ...sitesOf(within.into)].join("<"),
    );
    const added = writes.map((value, at) => {
      // The parameter in a write has what the writes before it left.
      const later = keys.slice(at).filter((key) => !this.open.has(key));
      if (keys[at] !== later[0]) {
        return [];
      }
      later.forEach((key) => this.open.add(key));
      const read = this.of(value, within);
      later.forEach((key) => this.open.delete(key));
      return read ?? [];
    });
    return passed === null ? null : joined([passed, ...added]);
  }

  /** What each caller passes for a parameter, or only the call the reading came through. */
  private passedFor({ fn, at }: Taken, { into }: Within): Read {
    const entered = callsInto(fn, into);
    const calls =
      entered === null ? this.sources.callersOf(fn) : [entered.call];
    if (calls.length === 0) {
      return null;
    }
    return joined(
      calls.map((call) => {
        const passed = at === "receiver" ? calledOn(call) : call.valueAt(at);
        const outside = { body: bodyRunIn(call), into: entered?.outer ?? null };
        return passed === null ? null : this.of(passed, outside);
      }),
    );
  }

  private endingIn(call: CallOps, within: Within): Read {
    const link = { call, into: within.into };
    const key = keyOfLink(link);
    const known = this.known.get(key);
    if (known !== undefined) {
      return known;
    }

    if (this.open.has(key)) {
      return [];
    }

    if (this.known.size > MOST_CALLS) {
      return null;
    }
    this.open.add(key);
    const read = this.sources.isStart(call)
      ? [{ start: link, links: [] }]
      : this.before(link, within);
    this.open.delete(key);
    this.known.set(key, read);
    return read;
  }

  /** The chains a call takes further: what a project function returns, or for a library's method the value it is called on, with the call as the last link. */
  private before(link: ChainLink, within: Within): Read {
    const callee = link.call.functionCalled?.() ?? null;
    if (callee !== null) {
      return this.givenBack(callee, link);
    }
    const on = calledOn(link.call);
    const before = on === null ? null : this.of(on, within);
    return (
      before?.map(({ start, links }) => ({ start, links: [...links, link] })) ??
      null
    );
  }

  /** The chains a project function returns. */
  private givenBack(callee: ValueOps, { call, into }: ChainLink): Read {
    const returned = callee.returns?.() ?? [];
    if (returned.length === 0) {
      return null;
    }

    if (isInside(callee, call, into)) {
      return [];
    }
    const outer = callsInto(bodyRunIn(call), into);
    const inside = { body: callee, into: { callee, call, outer } };
    return joined(returned.map((one) => this.of(one, inside)));
  }
}

/** Whether a call to the function is made while the function runs, so that it calls itself. */
function isInside(
  callee: ValueOps,
  call: CallOps,
  into: CallInto | null,
): boolean {
  const running = [bodyRunIn(call)];
  for (let at = into; at !== null; at = at.outer) {
    running.push(at.callee, bodyRunIn(at.call));
  }
  return running.some((fn) => fn !== null && fn.site?.() === callee.site?.());
}

/** A key for a call as the reading came to it, so the same call of a function called twice has two. */
export function keyOfLink({ call, into }: ChainLink): string {
  return [call.site?.() ?? "", ...sitesOf(into)].join("<");
}

/** Every way's chains together, with the ones that start at the same call as one. */
function joined(ways: readonly Read[]): Read {
  const byStart = new Map<string, Chain>();
  for (const chains of ways) {
    if (chains === null) {
      return null;
    }
    for (const chain of chains) {
      const key = keyOfLink(chain.start);
      const other = byStart.get(key);
      byStart.set(key, other === undefined ? chain : merged(other, chain));
    }
  }
  return [...byStart.values()];
}

function merged(one: Chain, other: Chain): Chain {
  const have = new Set(one.links.map(keyOfLink));
  const more = other.links.filter((link) => !have.has(keyOfLink(link)));
  return more.length === 0
    ? one
    : { start: one.start, links: [...one.links, ...more] };
}
