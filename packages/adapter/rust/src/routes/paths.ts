/**
 * The paths a Rust router is given, written with suss's own holes. The
 * `matchit` router under axum has written a parameter two ways, `:id` and
 * `*rest` before its version 0.8 and `{id}` and `{*rest}` since. A path
 * that has the other version's form in it doesn't start, so both are read
 * whichever version the project has.
 */

import { patternHole, rangedHole } from "@suss/behavioral-ir";

/** A segment that is a parameter, in either form, with its name and whether it takes the rest of the path. */
const PARAMETER = /^(?:\{(\*?)([^{}]+)\}|([:*])(.+))$/;

interface PathParameter {
  readonly name: string;
  readonly takesRest: boolean;
}

function parameterIn(segment: string): PathParameter | null {
  const found = PARAMETER.exec(segment);
  if (found === null) {
    return null;
  }
  const [, star, braced, mark, bare] = found;
  return {
    name: braced ?? bare ?? "",
    takesRest: star === "*" || mark === "*",
  };
}

/** The path with a hole for each parameter. The rest of a path is at least one character, so `/files/` alone isn't served. */
export function routePathOf(path: string): string {
  return path
    .split("/")
    .map((segment) => {
      const parameter = parameterIn(segment);
      if (parameter === null) {
        return segment;
      }
      return parameter.takesRest
        ? rangedHole(parameter.name, "many")
        : patternHole(parameter.name);
    })
    .join("/");
}

/** The names of a path's parameters, in the order a `Path((a, b))` takes them. */
export function pathParametersOf(path: string): string[] {
  return path.split("/").flatMap((segment) => parameterIn(segment)?.name ?? []);
}
