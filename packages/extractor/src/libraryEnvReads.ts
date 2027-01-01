/**
 * Environment variables a library reads from its own installed code,
 * where no walk over the project goes. Without them the checker would
 * call a variable in a template unused when the library reads it on
 * every invocation. An adapter writes one marker summary per declared
 * library that some project file imports, and runtime-config pairing
 * checks the markers before it reports a variable as unused.
 */

import { functionCallBinding } from "@suss/behavioral-ir";

import type { BehavioralSummary, LibraryEnvReads } from "@suss/behavioral-ir";

export interface LibraryEnvVars {
  /** What the library's import starts with: `@aws-lambda-powertools/`, `aws_lambda_powertools`. */
  module: string;
  /** Prefixes of the variables the library reads, such as `POWERTOOLS_`. */
  prefixes?: string[];
  /** Exact names of the variables the library reads. */
  names?: string[];
}

export interface RuntimeEnvVarsEntry {
  readonly recognition: string;
  readonly names: readonly string[];
}

/**
 * One marker for each library a pack declares that some project file
 * imports, in pack order, at the first file `firstImporter` finds whose
 * import starts with the library's `module`.
 */
export function libraryEnvReadMarkers(
  packs: ReadonlyArray<{
    readonly name: string;
    readonly libraryEnvVars?: readonly LibraryEnvVars[];
  }>,
  firstImporter: (modulePrefix: string) => string | undefined,
): BehavioralSummary[] {
  return packs.flatMap((pack) =>
    (pack.libraryEnvVars ?? []).flatMap((declared) => {
      const importer = firstImporter(declared.module);
      return importer === undefined
        ? []
        : [libraryEnvReadMarker(pack.name, declared, importer)];
    }),
  );
}

/**
 * One marker for each entry, with the variables a language or its runtime
 * reads as it starts. `extensions` are the suffixes of the language's
 * files, and the pairing counts the variables for every runtime that runs
 * such a file, so one marker is enough however many functions there are.
 *
 * A run where no code is deployed as a unit or reads a variable gets no
 * marker, since a template has nothing to pair with there. A deployed
 * function that reads nothing still needs one: another language's run can
 * contain the reads that make the pairing judge its variables.
 */
export function runtimeEnvReadMarkers(
  entries: ReadonlyArray<RuntimeEnvVarsEntry>,
  extensions: readonly string[],
  summaries: ReadonlyArray<BehavioralSummary>,
): BehavioralSummary[] {
  const configured = summaries.find(
    (summary) =>
      summary.identity.deployableUnit !== undefined || readsConfig(summary),
  );
  if (configured === undefined) {
    return [];
  }
  const { file, workspace } = configured.location;
  return entries.flatMap(({ recognition, names }) => {
    if (names.length === 0) {
      return [];
    }
    const marker = libraryEnvReadMarker(
      recognition,
      {
        module: recognition,
        names: [...names],
        extensions: [...extensions],
      },
      file,
    );
    return [
      workspace === undefined
        ? marker
        : { ...marker, location: { ...marker.location, workspace } },
    ];
  });
}

function readsConfig(summary: BehavioralSummary): boolean {
  return summary.transitions.some((transition) =>
    transition.effects.some(
      (effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "config-read",
    ),
  );
}

function libraryEnvReadMarker(
  recognition: string,
  declared: LibraryEnvReads,
  importer: string,
): BehavioralSummary {
  return {
    kind: "library",
    location: { file: importer, range: { start: 0, end: 0 }, exportName: null },
    identity: {
      name: `${declared.module} env reads`,
      exportPath: null,
      boundaryBinding: functionCallBinding({
        transport: "in-process",
        recognition,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      libraryEnvReads: {
        module: declared.module,
        ...(declared.prefixes !== undefined
          ? { prefixes: declared.prefixes }
          : {}),
        ...(declared.names !== undefined ? { names: declared.names } : {}),
        ...(declared.extensions !== undefined
          ? { extensions: declared.extensions }
          : {}),
      },
    },
  };
}
