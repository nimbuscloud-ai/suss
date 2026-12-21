/**
 * Hands the environment chain every call a body makes, through the pack
 * runner, so the chain runs the way a library's pack does. Which calls a
 * body owns is the runner's walk: a function literal waits for its own
 * unit.
 */

import { goDeclaredEffectsAt, goReadSites } from "../pack.js";
import { environmentReads, GO_ENV_RECOGNITION } from "./environment.js";

import type { Effect } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { PackTally } from "@suss/extractor";
import type { GoPack } from "../pack.js";
import type { GoNode } from "../parser.js";

/** The environment as a pack the runner can run. */
export const GO_ENVIRONMENT: GoPack = {
  name: GO_ENV_RECOGNITION,
  protocol: "env",
  accessRecognizers: [environmentReads],
};

/** One read the chain found, with the call it was read at. */
export interface GoEnvironmentRead {
  readonly effect: Effect;
  readonly at: GoNode;
}

/**
 * The environment reads in a body, in source order. `root` itself is not
 * read. Go has no environment object to read an entry off, so only a
 * call can read the environment.
 */
export function goEnvironmentReads(
  root: GoNode,
  file: string,
  db: Database,
  tallies?: ReadonlyMap<string, PackTally>,
): GoEnvironmentRead[] {
  return goReadSites(root)
    .filter((site) => site.type === "call_expression")
    .flatMap((site) =>
      goDeclaredEffectsAt(site, file, [GO_ENVIRONMENT], db, tallies).map(
        (effect) => ({ effect, at: site }),
      ),
    );
}
