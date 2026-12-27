/** settledUses.ts: where a value goes, through every project function it is passed to. */

import { Node, type SourceFile } from "ts-morph";

import { parametersSurelyGiven } from "@suss/resolution";

import type { CallArrivals, HeldUses } from "@suss/resolution";
import type { ResolutionStore } from "../facts/store.js";

/**
 * Where the value built at each key goes. A function it is passed to may
 * pass it on again, so that function's file is read and the question
 * asked once more until no new file turns up.
 */
export function settledUsesOf(
  keys: readonly string[],
  resolution: ResolutionStore,
): ReadonlyMap<string, HeldUses> {
  const { nodeOf } = resolution.factAccess();
  const read = new Set<SourceFile>();
  const followed = new Set<string>();
  while (keys.length > 0) {
    const uses = resolution.heldUsesOf(keys);
    const passedTo = [...uses.values()]
      .flatMap((one) => one.arguments)
      .filter((call) => !followed.has(call));
    const callees = passedTo.flatMap((call) => {
      followed.add(call);
      const node = nodeOf(call);
      return Node.isCallExpression(node) ? [node.getExpression()] : [];
    });
    const files = [...resolution.resolveCalledFunctions(callees).values()]
      .flatMap((func) => (func === null ? [] : [func.getSourceFile()]))
      .filter((file) => !read.has(file) && isProjectSource(file));
    if (files.length === 0) {
      return uses;
    }

    for (const file of files) {
      read.add(file);
    }
    resolution.extractFiles(files);
  }
  return new Map();
}

/**
 * The same, followed also into a function that only the call shows, as in
 * `const { setup } = require("./setup")`. Route discovery starts from the
 * function and doesn't find those calls, so a reader of routes must not
 * use this: it would count the call as followed while the routes in there
 * are missing.
 */
export function usesThroughCalls(
  keys: readonly string[],
  resolution: ResolutionStore,
): ReadonlyMap<string, HeldUses> {
  const startsOf = new Map(keys.map((key) => [key, new Set([key])]));
  const arrivals = new Map<string, CallArrivals>();
  for (;;) {
    const starts = new Set([...startsOf.values()].flatMap((one) => [...one]));
    const uses = settledUsesOf([...starts], resolution);
    const all = new Map(
      [...startsOf].map(([key, from]) => [
        key,
        mergedUses([...from].flatMap((start) => uses.get(start) ?? [])),
      ]),
    );
    const unasked = [...all.values()]
      .flatMap(callsNotFollowed)
      .filter((call) => !arrivals.has(call));
    for (const [call, found] of resolution.arrivalsAt(unasked)) {
      arrivals.set(call, found);
    }

    let goesOn = false;
    for (const [key, one] of all) {
      const from = startsOf.get(key) ?? new Set();
      const { parameters, calls } = takenInto(one, arrivals);
      all.set(key, { ...one, into: new Set([...one.into, ...calls]) });
      for (const parameter of parameters) {
        goesOn ||= !from.has(parameter);
        from.add(parameter);
      }
    }
    if (!goesOn) {
      return all;
    }
  }
}

function callsNotFollowed({ arguments: passedTo, into }: HeldUses): string[] {
  return passedTo.filter((call) => !into.has(call));
}

/** The calls that surely run a function which takes the value, and the parameters it arrives at there. */
function takenInto(
  uses: HeldUses,
  arrivals: ReadonlyMap<string, CallArrivals>,
): { parameters: string[]; calls: string[] } {
  const places = new Set(uses.places);
  const parameters: string[] = [];
  const calls: string[] = [];
  for (const call of callsNotFollowed(uses)) {
    const found = arrivals.get(call);
    const given =
      found === undefined ? [] : parametersSurelyGiven(found, places);
    if (given.length > 0) {
      parameters.push(...given);
      calls.push(call);
    }
  }
  return { parameters, calls };
}

function mergedUses(uses: readonly HeldUses[]): HeldUses {
  return {
    places: unique(uses.flatMap((one) => one.places)),
    calls: unique(uses.flatMap((one) => one.calls)),
    keyedCalls: unique(uses.flatMap((one) => one.keyedCalls)),
    arguments: unique(uses.flatMap((one) => one.arguments)),
    into: new Set(uses.flatMap((one) => [...one.into])),
    stored: unique(uses.flatMap((one) => one.stored)),
    partCalls: unique(uses.flatMap((one) => one.partCalls)),
    partArguments: unique(uses.flatMap((one) => one.partArguments)),
    partsPassed: unique(uses.flatMap((one) => one.partsPassed)),
  };
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Map(items.map((item) => [JSON.stringify(item), item]))].map(
    ([, item]) => item,
  );
}

function isProjectSource(file: SourceFile): boolean {
  return !file.isDeclarationFile() && !file.isInNodeModules();
}
