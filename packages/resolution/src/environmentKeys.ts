/**
 * The reads of the environment whose key the program works out, such as
 * `os.environ[name]`, for an adapter that states every file's facts
 * before anybody asks. The question starts from the expressions that
 * spell the environment. It can't start from the reads, since one written
 * through a parameter is off an object no scan of the source would pick.
 */

import { byFileAndPlace } from "./nodeKey.js";
import { askResolution, resolutionProgram } from "./program.js";

import type { Database, OnDemandRules } from "@suss/datalog";

/** A read, and the key the facts give the expression it takes its key from. */
export interface EnvironmentKey {
  readonly site: string;
  readonly key: string;
}

/** Those reads in the order of the source. A site that assigns the entry isn't one. */
export function environmentKeys(
  db: Database,
  program: OnDemandRules = resolutionProgram(),
): EnvironmentKey[] {
  const objects = db.facts("environmentObject").map((row) => String(row[0]));
  if (objects.length === 0) {
    return [];
  }
  askResolution(db, objects, "wantedEnvObject", program);
  return db
    .facts("wantedEnvKey")
    .map(([site, key]) => ({ site: String(site), key: String(key) }))
    .filter(({ site }) => db.lookup("assigns", 0, site).length === 0)
    .sort((a, b) => byFileAndPlace(a.site, b.site));
}
