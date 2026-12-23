/**
 * Reading an answer that was asked for under one allocation site.
 *
 * The context-free readers take a key and get everything the rules
 * settled it on. These take a key and a site, and get what the value is
 * when the receiver behind it is the one that site made, so two clients
 * of one class answer apart here and together context-free.
 *
 * Nothing is derived until `askResolutionUnder` has put the pair as a
 * question, the same way the context-free readers need `askResolution`.
 */

import { byFileAndPlace } from "./nodeKey.js";
import { answersAt, aroundOne, coveringFallback } from "./writtenValue.js";

import type { Database } from "@suss/datalog";
import type { FallbackRelations } from "./writtenValue.js";

function answersUnder(
  db: Database,
  relation: string,
  key: string,
  site: string,
): string[] {
  return db
    .lookup(relation, 0, key)
    .filter((row) => String(row[1]) === site)
    .map((row) => String(row[2]));
}

/** Every expression the value was written as under this site. */
export function isWrittenAsUnder(
  db: Database,
  key: string,
  site: string,
): string[] {
  return answersUnder(db, "wantedIsWrittenAsUnder", key, site);
}

/** Every function or object the value comes down to under this site. */
export function comesToUnder(
  db: Database,
  key: string,
  site: string,
): string[] {
  return answersUnder(db, "wantedComesToUnder", key, site);
}

/** Every object the value refers to under this site, sites included. */
export function objectOfUnder(
  db: Database,
  key: string,
  site: string,
): string[] {
  return answersUnder(db, "wantedObjectOfUnder", key, site);
}

/** Puts each `[key, site]` pair to the rules, the way `askResolutionUnder` does. */
export type AskUnder = (
  pairs: ReadonlyArray<readonly [string, string]>,
) => void;

/**
 * The single expression the value was written as under this site, under
 * the policy the context-free reader applies: two answers are ambiguity,
 * and ambiguity is nothing. A value written as a fallback reads as the
 * fallback, as `writtenValueOf` reads it, so `a or b` means the same
 * thing whichever path asked. `ask` puts the fallback's own question.
 */
export function writtenValueUnder(
  db: Database,
  key: string,
  site: string,
  ask: AskUnder,
): string | null {
  const answers = answersAt(db, UNDER_SITE.writtenAs, key, site);
  if (answers.length === 1) {
    return answers[0] as string;
  }
  return coveringFallback(db, key, UNDER_SITE, site, askingAt(site, ask));
}

/** `fallbackAroundOne` under this site. */
export function fallbackAroundOneUnder(
  db: Database,
  key: string,
  site: string,
  ask: AskUnder,
): string | null {
  return aroundOne(db, key, UNDER_SITE, site, askingAt(site, ask));
}

function askingAt(
  site: string,
  ask: AskUnder,
): (keys: readonly string[]) => void {
  return (keys) => {
    ask(keys.map((value) => [value, site] as const));
  };
}

const UNDER_SITE: FallbackRelations = {
  writtenAs: "wantedIsWrittenAsUnder",
  fallbacks: "wantedFallbackBehindUnder",
};

/**
 * Every site a class was made at, once `askResolution` has asked
 * `wantedSites` about it, one file after another. These are the sites to
 * put a value question under.
 */
export function allocationSitesOf(db: Database, cls: string): string[] {
  return db
    .lookup("wantedAllocatedAt", 0, cls)
    .map((row) => String(row[1]))
    .sort(byFileAndPlace);
}
