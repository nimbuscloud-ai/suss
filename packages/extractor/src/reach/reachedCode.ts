/**
 * What a language says about its code so that the functions a run reaches
 * can become units.
 *
 * The rules in `@suss/resolution` find the calls each body makes and what
 * each may run. They work on facts, and every language states the same
 * ones. An adapter adds only what is left to syntax: how a call is
 * written, a body's branches, and where on them each call is.
 */

import type { DeclaredAt, Effect } from "@suss/behavioral-ir";
import type { Database, OnDemandRules } from "@suss/datalog";
import type { CallReach } from "@suss/resolution";
import type { EffectSite, PlacedEffect } from "../effectGuards.js";
import type { EffectArg, RawCodeStructure } from "../index.js";

/** A body a run starts at, and the units that already describe it. */
export interface ReachRoot {
  /** The key its facts are under: a function, or a file whose calls run as it loads. */
  readonly body: string;
  /** The routes a handler serves, for example. With none, the body gets a unit of its own. */
  readonly units: readonly RawCodeStructure[];
}

/** A call as the source writes it. */
export interface WrittenCall {
  readonly callee: string;
  readonly args: EffectArg[];
  readonly location: { start: number; end: number };
  /** Whether the source does something with what the call returns, rather than writing the call as a statement. */
  readonly usedAsValue: boolean;
}

/** An effect a pack read, and the call it read it at. */
export interface RecognizedEffect extends PlacedEffect<Effect> {
  /** Null for a read that isn't a call. */
  readonly call: string | null;
}

/** Where on a body's branches its calls are, and what packs recognized in it. */
export interface BodyPlaces {
  /** Where each call is written. The guards of an inline function around it are included. */
  readonly siteOf: (call: string) => EffectSite;
  readonly recognized: readonly RecognizedEffect[];
}

export interface ReachedCode {
  readonly db: Database;
  readonly program?: OnDemandRules;
  /**
   * Asks the rules what the units on these bodies will need, before any is
   * built. A round of the rules costs about the same for one value as for
   * thousands. Leaving it out changes only how long a run takes.
   */
  askAhead?(bodies: readonly string[]): void;
  /** Where a function or a call is written, in the terms a summary's location uses. */
  placeOf(key: string): DeclaredAt | null;
  /** Null for a call that gets no effect, such as a type conversion that passes no function. */
  writtenCall(call: CallReach): WrittenCall | null;
  /** The unit a body becomes when no other describes it. Its branches have no effects yet. */
  unitOf(body: string): RawCodeStructure | null;
  /**
   * Where these calls are in the body, and what packs recognize in it.
   * `parts` is the body and the inline functions that run as part of it.
   * Some of the calls are written in those.
   */
  placesIn(
    body: string,
    parts: readonly string[],
    calls: readonly string[],
  ): BodyPlaces;
}
