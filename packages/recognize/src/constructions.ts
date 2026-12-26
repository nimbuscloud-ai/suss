/**
 * Which object a router belongs to, when one piece of code builds a
 * router for each of several objects. In
 *
 *     a, b := New(), New()
 *     a.routes()
 *     root.Mount("/b", b.router)
 *
 * the facts say one call in `New` built both routers. Here a router is
 * told apart by where its object is built and by the calls that led
 * there, so what `a.routes()` registers isn't served under `/b`.
 */

import { bodyRunIn, encloses } from "./runOrder.js";

import type { CallOps, ValueOps } from "@suss/extractor";

/** One object or router a program builds, by the calls that led to it. */
export interface Construction {
  /** The site of the call that builds it. */
  readonly site: string;
  /** The function that call is in, or "" at the top of a file. */
  readonly body: string;
  /** Set when the router is read off a field of what the call builds. */
  readonly isOwner: boolean;
  /** The call into `body`, then the call into the function around that one, as far as the source says. */
  readonly calls: readonly string[];
}

/** A call the reading went into, whose arguments the function's parameters are read as. */
export interface CallInto {
  readonly callee: ValueOps;
  readonly call: CallOps;
  readonly outer: CallInto | null;
}

export interface ConstructionSources {
  /** Every call to a function, by its site, or null when some call to it may be out of sight. */
  readonly callersOf: (fn: string) => readonly CallOps[] | null;
  /** The site of the loop a call is written in, inside its own function. */
  readonly loopAround: (site: string) => string | null;
}

/** Where a value is written: the function around it, and the calls already gone into, innermost first. */
export interface Within {
  readonly body: ValueOps | null;
  readonly into: CallInto | null;
}

export interface Constructions {
  /** What a library's call builds when its function was reached through these calls, or null when that can't be told or none of them goes into its function. */
  readonly madeIn: (
    call: CallOps,
    into: CallInto | null,
  ) => Construction | null;
  /**
   * Each object or router a value may belong to, one for each way the
   * program reaches it, or null when any of them can't be told.
   */
  readonly of: (
    value: ValueOps | null,
    writtenIn: CallOps,
    into?: CallInto | null,
  ) => readonly Construction[] | null;
  /** The same for a value in a function that a call leads to, as that call reaches it. */
  readonly reachedFrom: (
    value: ValueOps | null,
    writtenIn: CallOps,
    from: Pick<CallInto, "callee" | "call">,
  ) => readonly Construction[] | null;
  /** Whether each object has one router built at a call, so telling objects apart tells the routers apart. */
  readonly hasOneEach: (
    built: CallOps,
    owners: readonly Construction[],
  ) => boolean;
}

/** How many names, calls and parameters one value is followed through. */
const DEPTH = 12;

/** How many functions a helper may go through to a registration, and by how many ways, before suss gives up telling its routers apart. */
const NESTED = 4;
const WAYS = 16;

export function constructions({
  callersOf,
  loopAround,
}: ConstructionSources): Constructions {
  const isInLoop = (site: string): boolean => loopAround(site) !== null;

  const read = (
    value: ValueOps | null,
    within: Within,
    isOwner: boolean,
    depth: number,
  ): readonly Construction[] | null => {
    if (value === null || depth > DEPTH) {
      return null;
    }

    const taken = takenBy(value, within.body);
    if (taken !== null) {
      return fromCallers(taken, within, isOwner, depth);
    }

    const field = value.read?.() ?? null;
    if (field !== null) {
      // A field of a field may be shared by several of the objects around it.
      return isOwner ? null : read(field.object, within, true, depth + 1);
    }

    const call = value.asCall?.({ follow: "names" }) ?? null;
    return call === null ? null : builtBy(call, within, isOwner, depth);
  };

  const builtBy = (
    call: CallOps,
    { into }: Within,
    isOwner: boolean,
    depth: number,
  ): readonly Construction[] | null => {
    const site = call.site?.() ?? "";
    const body = bodyRunIn(call);
    const entered = callsInto(body, into);
    const callee = call.functionCalled?.();
    if (site === "" || callee === undefined || isInLoop(site)) {
      return null;
    }

    const [returned = null, ...others] = callee?.returns?.() ?? [];
    if (callee !== null && returned !== null) {
      const inner = { callee, call, outer: entered };
      return others.length > 0
        ? null
        : read(returned, { body: callee, into: inner }, isOwner, depth + 1);
    }

    const calls = sitesOf(entered);
    const known = { site, body: body?.site?.() ?? "", isOwner, calls };
    return calls.some(isInLoop) ? null : [known];
  };

  /** What each caller passes for a parameter, or calls the method on. */
  const fromCallers = (
    { fn, at }: Taken,
    { into }: Within,
    isOwner: boolean,
    depth: number,
  ): readonly Construction[] | null => {
    const entered = callsInto(fn, into);
    const calls =
      entered === null ? callersOf(fn.site?.() ?? "") : [entered.call];
    const found = (calls ?? []).map((call) => {
      const outside = { body: bodyRunIn(call), into: entered?.outer ?? null };
      const passed =
        at === "receiver" ? calledOn(call) : (call.valueAt(at) ?? null);
      return read(passed, outside, isOwner, depth + 1);
    });
    return found.length === 0 ? null : flattened(found);
  };

  /** Each way a call leads to a function, straight or through the functions its callee calls, or null when there are too many to say. */
  const waysInto = (
    fn: ValueOps | null,
    from: Pick<CallInto, "callee" | "call">,
    passed: readonly string[] = [],
  ): readonly CallInto[] | null => {
    const site = fn?.site?.() ?? "";
    if (fn === null || passed.includes(site)) {
      return [];
    }

    if (site === from.callee.site?.()) {
      return [{ ...from, outer: null }];
    }

    if (passed.length > NESTED) {
      return null;
    }

    const ways: CallInto[] = [];
    for (const call of callersOf(site) ?? []) {
      const around = waysInto(bodyRunIn(call), from, [...passed, site]);
      if (around === null || ways.length + around.length > WAYS) {
        return null;
      }
      ways.push(...around.map((outer) => ({ callee: fn, call, outer })));
    }
    return ways;
  };

  return {
    madeIn: (call, into) => {
      const [made = null] = builtBy(call, { body: null, into }, false, 0) ?? [];
      const isReached = made?.body === "" || made?.calls.length !== 0;
      return isReached ? made : null;
    },
    of: (value, writtenIn, into = null) =>
      read(value, { body: bodyRunIn(writtenIn), into }, false, 0),
    reachedFrom: (value, writtenIn, from) => {
      const body = bodyRunIn(writtenIn);
      const ways = waysInto(body, from) ?? [];
      return ways.length === 0
        ? null
        : flattened(ways.map((into) => read(value, { body, into }, false, 0)));
    },
    hasOneEach: (built, owners) => {
      const site = built.site?.() ?? "";
      const home = bodyRunIn(built);
      const homeSite = home?.site?.() ?? "";
      const isDirect = owners.every((one) => !one.isOwner);
      if (isInLoop(site)) {
        return false;
      }

      if (isDirect) {
        return owners.every((one) => one.site === site);
      }

      if (home === null) {
        return false;
      }

      const isBuiltTogether =
        home.isConstructor?.() === true ||
        owners.every((one) => one.body === homeSite);
      if (isBuiltTogether) {
        return true;
      }

      const setters = flattened(
        (callersOf(homeSite) ?? []).map((call) => {
          const outside = { body: bodyRunIn(call), into: null };
          return isInLoop(call.site?.() ?? "")
            ? null
            : read(calledOn(call), outside, true, 1);
        }),
      );
      return owners.every(
        (owner) =>
          setters?.filter((one) => isSame(one, owner) !== false).length === 1,
      );
    },
  };
}

/** The value a method's call is made on. */
export function calledOn(call: CallOps): ValueOps | null {
  return call.receiverValue?.() ?? null;
}

export interface Taken {
  readonly fn: ValueOps;
  readonly at: number | "receiver";
}

/** The function around a value whose parameter or receiver the value is, or null when it is neither. */
export function takenBy(value: ValueOps, body: ValueOps | null): Taken | null {
  for (let fn = body; fn !== null; fn = fn.enclosingBody?.() ?? null) {
    const at = value.parameterAt?.(fn) ?? null;
    if (at !== null) {
      return { fn, at };
    }

    if (value.isReceiverOf?.(fn) === true) {
      return { fn, at: "receiver" };
    }
  }
  return null;
}

/** The calls gone into, from the one that reaches a function outwards. A function around the one gone into was reached some other way. */
export function callsInto(
  fn: ValueOps | null,
  into: CallInto | null,
): CallInto | null {
  for (let at = into; at !== null; at = at.outer) {
    if (fn !== null && encloses(at.callee, fn)) {
      return at;
    }
  }
  return null;
}

export function sitesOf(into: CallInto | null): string[] {
  const sites: string[] = [];
  for (let at = into; at !== null; at = at.outer) {
    sites.push(at.call.site?.() ?? "");
  }
  return sites;
}

function flattened(
  found: readonly (readonly Construction[] | null)[],
): readonly Construction[] | null {
  return found.some((one) => one === null)
    ? null
    : found.flatMap((one) => one ?? []);
}

/**
 * Whether two constructions are of the same object, or null when that
 * can't be told. One read from further out has more calls, and agrees
 * with the other as far as that one goes.
 */
export function isSame(one: Construction, other: Construction): boolean | null {
  if (one.site !== other.site) {
    const isPair = one.isOwner !== other.isOwner;
    if (!isPair) {
      return false;
    }

    if (one.body === "" || one.body !== other.body) {
      return null;
    }
  }
  const shared = Math.min(one.calls.length, other.calls.length);
  return one.calls
    .slice(0, shared)
    .every((call, at) => call === other.calls[at]);
}

/** Whether something on any of several constructions is on this one, or null when it can't be told. */
export function isAmong(
  several: readonly Construction[],
  one: Construction,
): boolean | null {
  const found = several.map((each) => isSame(each, one));
  if (found.includes(true)) {
    return true;
  }
  return found.includes(null) ? null : false;
}
