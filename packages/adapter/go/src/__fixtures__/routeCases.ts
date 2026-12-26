/** A table of small programs, each with the routes suss should read in it. */

import { expect, it } from "vitest";

import { routesSaid, unitsOver } from "./routePacks.js";

import type { RouteLibrary } from "./routePacks.js";

export type RouteCase = readonly [
  layout: string,
  library: RouteLibrary,
  program: string,
  routes: readonly string[],
];

export function reads(cases: readonly RouteCase[]): void {
  it.each(cases)("%s", async (_layout, library, program, routes) => {
    expect(routesSaid(await unitsOver(library, program))).toEqual(routes);
  });
}
