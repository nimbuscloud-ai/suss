/**
 * wholeRunPasses.ts: what a run adds to its summaries once it has all of
 * them, such as which errors a caught one can be.
 *
 * A summary that the cache kept comes here with what an earlier run
 * added, and what its function calls can have changed since. So a pass
 * has to replace whatever it wrote before, and take it away when it has
 * nothing to write. The test beside this finds each place a pass writes
 * to, so a new pass goes in `addFromWholeRun` and is checked too.
 */

import { SyntaxKind } from "ts-morph";

import {
  readGraphqlMetadata,
  readSourceDocumentMetadata,
  withGraphqlMetadata,
  withSourceDocumentMetadata,
} from "@suss/behavioral-ir";
import { libraryEnvReadMarkers, stampModuleImports } from "@suss/extractor";

import { stampGraphqlClientRefs } from "./discovery/graphqlClientConstruction.js";
import { stampExitCodeFrom } from "./exitCode.js";
import { loadedFileOf, moduleLoadsOf } from "./facts/moduleLoads.js";
import { enrichRethrows } from "./resolve/rethrowEnrichment.js";
import { type ServedBesideRun, stampServedBesideOn } from "./servedBeside.js";
import { moduleFileOf } from "./walk/moduleSpecifier.js";
import { statementsOfKind } from "./walk/rawDescent.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Timer } from "@suss/extractor";
import type { Project, SourceFile } from "ts-morph";
import type { ClosureFacts } from "./resolve/reachableClosure.js";

/** What the passes read besides the summaries. */
export interface WholeRun extends ServedBesideRun {
  readonly closureFacts: ClosureFacts;
  readonly timer: Timer;
}

/** Changes the summaries in place, and gives them back with the ones that describe the whole run. */
export function addFromWholeRun(
  summaries: BehavioralSummary[],
  run: WholeRun,
): BehavioralSummary[] {
  const { closureFacts, frameworks, project, sourceFiles, store, timer } = run;

  // Runs after the closure, so that every callee's throw terminals
  // exist to read a rethrow's possible sources from.
  const enriched = timer.time("enrichRethrows", () =>
    enrichRethrows(summaries, project, closureFacts),
  );

  // Absolute paths here; the CLI makes them relative beside `location.file`.
  // A leaf file stays unstamped, as it always has for TypeScript.
  timer.time("stampModuleImports", () =>
    stampModuleImports(enriched, (file) => {
      const imports = internalImportsOf(project, file);
      return imports.length === 0 ? undefined : imports;
    }),
  );
  timer.time("emitLibraryEnvReadMarkers", () =>
    enriched.push(
      ...libraryEnvReadMarkers(frameworks, (prefix) =>
        fileImporting(project, prefix),
      ),
    ),
  );
  timer.time("stampServedBeside", () => stampServedBesideOn(enriched, run));
  timer.time("liftSchemasOntoDocuments", () =>
    liftSchemasOntoDocuments(enriched),
  );
  timer.time("stampGraphqlClientRefs", () =>
    stampGraphqlClientRefs(enriched, sourceFiles, frameworks, store),
  );
  // Before the cache write, over reused summaries too: a hit serves
  // what this run marks, and only a run with every file unchanged hits.
  timer.time("stampExitCodeFrom", () =>
    stampExitCodeFrom(enriched, project, store),
  );
  return enriched;
}

/** The first project file that loads a module starting with the prefix. */
function fileImporting(
  project: Project,
  modulePrefix: string,
): string | undefined {
  for (const sourceFile of project.getSourceFiles()) {
    if (sourceFile.isInNodeModules() || sourceFile.isDeclarationFile()) {
      continue;
    }

    if (
      moduleLoadsOf(sourceFile).some((load) =>
        load.specifier.startsWith(modulePrefix),
      )
    ) {
      return sourceFile.getFilePath();
    }
  }
  return undefined;
}

/**
 * Move each schema onto one summary standing for the document that
 * declares it, and leave every resolver pointing at that document.
 *
 * A server's `typeDefs` is one schema however many resolvers it
 * declares, and repeating it on each of them makes the artifact grow
 * with the schema times the field count. The checker reads it back
 * through the same label.
 */
function liftSchemasOntoDocuments(summaries: BehavioralSummary[]): void {
  const sdlByDocument = new Map<string, string>();
  for (const summary of summaries) {
    const label = readSourceDocumentMetadata(summary)?.label;
    const graphql = readGraphqlMetadata(summary);
    if (label === undefined || graphql?.schemaSdl === undefined) {
      continue;
    }
    sdlByDocument.set(label, graphql.schemaSdl);
    const { schemaSdl: _movedToTheDocument, ...rest } = graphql;
    summary.metadata = withGraphqlMetadata(summary.metadata, rest);
  }
  for (const [label, schemaSdl] of sdlByDocument) {
    summaries.push(schemaDocumentSummary(label, schemaSdl));
  }
}

/** Binds to no boundary: a client crosses `Query.users`, not a schema. */
function schemaDocumentSummary(
  label: string,
  schemaSdl: string,
): BehavioralSummary {
  return {
    kind: "library",
    location: { file: label, range: { start: 0, end: 0 }, exportName: null },
    identity: { name: label, exportPath: null, boundaryBinding: null },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: withGraphqlMetadata(
      withSourceDocumentMetadata(undefined, { label }),
      { schemaSdl },
    ),
  };
}

function internalImportsOf(project: Project, file: string): string[] {
  const sourceFile = project.getSourceFile(file);
  if (sourceFile === undefined) {
    return [];
  }
  const targets = new Set<string>();
  const record = (target: SourceFile | undefined): void => {
    if (
      target !== undefined &&
      !target.isInNodeModules() &&
      !target.isDeclarationFile()
    ) {
      targets.add(target.getFilePath());
    }
  };
  for (const load of moduleLoadsOf(sourceFile)) {
    record(loadedFileOf(load));
  }

  for (const exp of statementsOfKind(
    sourceFile,
    SyntaxKind.ExportDeclaration,
  )) {
    record(moduleFileOf(exp));
  }
  return [...targets].sort();
}
