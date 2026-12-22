/**
 * The setup the variable lookups share: give every runtime a scope to
 * look its variables up in, and group the units by file.
 *
 * `deployedValues` and `deployedRefs` both need it. A caller that wants
 * both, which is anything that builds a `Deployment`, would otherwise
 * walk the module graph twice.
 */

import { buildModuleGraph } from "./entryClosure.js";
import { placeRuntimes } from "./placement.js";
import { unitsByFile } from "./unitScope.js";

import type { BehavioralSummary } from "../index.js";
import type { ModuleGraph } from "./entryClosure.js";
import type { UnitScope, UnitsByFile } from "./unitScope.js";

/** A runtime, and the code its variables are looked up for. */
export interface RuntimeScope {
  runtime: BehavioralSummary;
  /**
   * For a runtime that doesn't say where its code is, this is its unit
   * alone. It still sets the variables of code that says it's deployed
   * as that unit. Don't use such a scope to say that nothing reads a
   * variable, since it leaves out every file that gives no unit.
   */
  scope: UnitScope;
}

export interface DeploymentScope {
  runtimes: RuntimeScope[];
  byFile: UnitsByFile;
  /** Kept so a caller placing more declared summaries can reuse it. */
  graph: ModuleGraph;
}

export function deploymentScope(
  summaries: BehavioralSummary[],
): DeploymentScope {
  const graph = buildModuleGraph(summaries);
  const { placed, unplaced } = placeRuntimes(summaries, graph);
  const byUnitAlone = unplaced.map(({ runtime }) => ({
    runtime,
    scope: { unit: runtime.identity.deployableUnit },
  }));
  return {
    runtimes: [...placed, ...byUnitAlone],
    byFile: unitsByFile(summaries),
    graph,
  };
}
