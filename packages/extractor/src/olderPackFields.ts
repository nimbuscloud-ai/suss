/**
 * What a pack written for an older suss has to change before this one can
 * read with it. A pack published as JavaScript isn't typechecked again
 * when suss gets a newer version, so without this check suss would ignore
 * a field that has a new name, and routes would get wrong statuses.
 */

import type {
  DiscoveryPattern,
  PatternPack,
  WrapperRegistration,
} from "./framework.js";

/** `wraps` as an older pack may have it. */
interface OlderWraps {
  method: string;
  variadic?: unknown;
  runs?: unknown;
  inStackOrder?: unknown;
}

const VARIADIC =
  'replace `variadic: true` with `variadic: { pathCovers: "everythingBelow" }`, or with `"whatItMatches"` if a path covers only the routes it matches';
const IN_STACK_ORDER = 'replace `inStackOrder: true` with `runs: "inOrder"`';
const NO_RUNS =
  'add `runs: "whereverWritten"`, or `"inOrder"` if the framework runs the wrapper only for the routes registered after it';

function changesFor(wraps: WrapperRegistration): string[] {
  if (!("method" in wraps)) {
    return [];
  }

  const { method, variadic, runs, inStackOrder }: OlderWraps = wraps;
  const order = inStackOrder === true ? IN_STACK_ORDER : NO_RUNS;
  return [
    ...(variadic === true ? [VARIADIC] : []),
    ...(runs === undefined ? [order] : []),
  ].map((change) => `  \`${method}\`: ${change}.`);
}

/** The message for a pack with older fields, with every entry that has to change, or null for a pack suss can read with. */
export function olderPackFields(
  pack: Pick<PatternPack, "name"> & {
    discovery: readonly Pick<DiscoveryPattern, "wraps">[];
  },
): string | null {
  const changes = new Set(
    pack.discovery.flatMap(({ wraps }) =>
      wraps === undefined ? [] : changesFor(wraps),
    ),
  );
  return changes.size === 0
    ? null
    : [
        `The ${pack.name} pack was written for an older version of suss. To use it with this one, change its \`wraps\` entries:`,
        ...changes,
      ].join("\n");
}
