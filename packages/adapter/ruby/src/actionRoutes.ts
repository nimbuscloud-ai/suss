/**
 * The routes a pack's routing gives a controller's action. The routing may
 * list a folder, and its files then decide the routes. A cached run notes
 * each such answer beside the controller and asks again in the next run,
 * so a controller is read again when a file added to the folder routes to it.
 */

import { runPackHook } from "@suss/extractor";
import { noteLookup } from "@suss/resolution";

import type { Database } from "@suss/datalog";
import type { PackTally } from "@suss/extractor";
import type {
  ControllerActions,
  ControllerRoute,
  RoutingReads,
  RubyDiscoveryPattern,
  RubyPack,
} from "./pack.js";

/** What a note about an action's routes starts with. */
export const ACTION_ROUTES = "routes";

export interface ActionAsked {
  readonly controller: string;
  readonly action: string;
  /** Where a failure is reported, the controller's file when it's known. */
  readonly file: string;
}

/** What the pattern's routing has read so far, or null for a pattern without routing. */
export function routingReadsOf(
  pattern: RubyDiscoveryPattern,
): RoutingReads | null {
  return pattern.type === "controllerActions"
    ? (pattern.routingReads?.() ?? null)
    : null;
}

/** An action gets no route when `routesFor` throws, so it's still a unit, and the failure goes on the pack's tally. */
function askRoutes(
  pack: RubyPack,
  pattern: ControllerActions,
  { controller, action, file }: ActionAsked,
  tally?: PackTally,
): readonly ControllerRoute[] {
  return runPackHook(
    tally,
    { pack: pack.name, hook: "routesFor", file },
    () => pattern.routesFor(controller, action),
    [],
  );
}

export function routesOfAction(
  pack: RubyPack,
  pattern: ControllerActions,
  asked: ActionAsked,
  run: {
    readonly facts?: Database | undefined;
    readonly tallies?: ReadonlyMap<string, PackTally> | undefined;
  },
): readonly ControllerRoute[] {
  const routes = askRoutes(pack, pattern, asked, run.tallies?.get(pack.name));
  const listsFolders = (routingReadsOf(pattern)?.listings.size ?? 0) > 0;
  if (listsFolders && run.facts !== undefined) {
    noteLookup(
      run.facts,
      `${ACTION_ROUTES} ${pack.name} ${pack.discovery.indexOf(pattern)} ${asked.controller} ${asked.action}`,
      JSON.stringify(routes),
    );
  }
  return routes;
}

/** The routes of an action noted before, asked again over this run's files. */
export function actionRoutesAgain(
  packs: readonly RubyPack[],
  noted: string,
): string {
  const [name, at, controller = "", action = ""] = noted.split(" ");
  const pack = packs.find((one) => one.name === name);
  const pattern = pack?.discovery[Number(at)];
  const asked = { controller, action, file: controller };
  return pack !== undefined && pattern?.type === "controllerActions"
    ? JSON.stringify(askRoutes(pack, pattern, asked))
    : "";
}
