/**
 * The fields a client reads with a default to fall back on:
 *
 *   const items = body.items ?? body.results ?? [];
 *
 * The client works without either one, so neither is a field it needs.
 * When no response has them, though, the default is all it ever gets,
 * which is what a renamed field looks like. The checker needs to know
 * which fields share a default to say so.
 */

import type { TypeShape } from "@suss/behavioral-ir";
import type { ResponseRead } from "./responseReads.js";

type ReadRecord = Extract<TypeShape, { type: "record" }>;

/** The fields one expression takes the first of before its default, as paths. */
export type ChoiceWithDefault = readonly (readonly string[])[];

/**
 * Every choice among the reads that ends in a default, once each. A
 * choice that may take the response itself, as `res.items ?? res` does,
 * always has something to take, so it's left out.
 */
export function choicesWithDefault(
  reads: readonly ResponseRead[],
): ChoiceWithDefault[] {
  const choices = new Map<
    string | number,
    { paths: (readonly string[])[]; among: number }
  >();
  for (const { path, whenMissing } of reads) {
    if (whenMissing?.is === "another") {
      const { of, among } = whenMissing;
      const known = choices.get(of)?.paths ?? [];
      choices.set(of, { paths: [...known, path], among });
    }
  }
  return onceEach(
    [...choices.values()]
      .filter(
        ({ paths, among }) =>
          paths.length < among && paths.every((path) => path.length > 0),
      )
      .map(({ paths }) => paths),
  );
}

/** The choices whose fields are all inside the property `name`, as paths from it. */
export function choicesInside(
  choices: readonly ChoiceWithDefault[],
  name: string,
): ChoiceWithDefault[] {
  return choices
    .filter((paths) => isInside(paths, name))
    .map((paths) => paths.map((path) => path.slice(1)));
}

/** The record's own entry for the choices no single property of it has all the fields of. */
export function readsWithDefaultOf(
  choices: readonly ChoiceWithDefault[],
): Pick<ReadRecord, "readsWithDefault"> {
  return entryFor(
    choices.filter((paths) => !isInside(paths, paths[0]?.[0] ?? "")),
  );
}

/** What two readers of one record each have a default for. */
export function mergedReadsWithDefault(
  a: ReadRecord,
  b: ReadRecord,
): Pick<ReadRecord, "readsWithDefault"> {
  return entryFor(
    [a, b].flatMap((shape) =>
      (shape.readsWithDefault ?? []).map(({ paths }) => paths),
    ),
  );
}

function isInside(paths: ChoiceWithDefault, name: string): boolean {
  return paths.every((path) => path.length > 1 && path[0] === name);
}

function entryFor(
  choices: readonly ChoiceWithDefault[],
): Pick<ReadRecord, "readsWithDefault"> {
  const readsWithDefault = onceEach(choices).map((paths) => ({
    paths: paths.map((path) => [...path]),
  }));
  return readsWithDefault.length > 0 ? { readsWithDefault } : {};
}

function onceEach(choices: readonly ChoiceWithDefault[]): ChoiceWithDefault[] {
  const byText = new Map(
    choices.map((paths) => [JSON.stringify(paths), paths] as const),
  );
  return [...byText.values()];
}
