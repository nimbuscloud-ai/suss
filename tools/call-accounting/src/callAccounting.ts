// callAccounting.ts: classify every call the invocation walk visits
// against the terminal shapes every function has, with no pack in front
// of the source.

import { type Node, Project, type SourceFile, SyntaxKind } from "ts-morph";

import {
  extractRawBranches,
  GENERIC_TERMINALS,
  hasBody,
  NO_BARRIERS,
  startsItsOwnScope,
} from "@suss/adapter-typescript";
import { testCompilerOptions } from "@suss/test-project";

import type {
  CallAccountingOutcome,
  FunctionRoot,
} from "@suss/adapter-typescript";

/** One call the walk visited, resolved to where a person would look. */
export interface CallAccountingResult {
  readonly file: string;
  readonly line: number;
  readonly callee: string;
  readonly outcome: CallAccountingOutcome;
}

type RootBucket = "function" | "method" | "arrow" | "expression";

interface RootSpec {
  readonly bucket: RootBucket;
  readonly include: (node: Node, inScope: boolean) => boolean;
}

const UNIT_ROOT_SPECS: ReadonlyMap<SyntaxKind, RootSpec> = new Map([
  [
    SyntaxKind.FunctionDeclaration,
    { bucket: "function", include: (node) => hasBody(node) },
  ],
  [
    SyntaxKind.MethodDeclaration,
    { bucket: "method", include: (node) => hasBody(node) },
  ],
  [
    SyntaxKind.ArrowFunction,
    { bucket: "arrow", include: (_node, inScope) => !inScope },
  ],
  [
    SyntaxKind.FunctionExpression,
    { bucket: "expression", include: (_node, inScope) => !inScope },
  ],
]);

/**
 * Shared `ts-morph` project configuration for call-accounting fixtures and
 * package worker shards.
 */
export function createCallAccountingProject(paths: readonly string[]): Project {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipLoadingLibFiles: true,
    compilerOptions: {
      ...testCompilerOptions,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      types: [],
    },
  });
  project.addSourceFilesAtPaths([...paths]);
  return project;
}

/**
 * Every function-shaped root the invocation walk treats as its own
 * unit: a named function or method, and an arrow or function expression
 * with no function of its own around it. A nested arrow is read only
 * through its enclosing root, since that root's own descent reaches it.
 */
function unitRootsIn(sourceFile: SourceFile): FunctionRoot[] {
  const buckets: Record<RootBucket, FunctionRoot[]> = {
    function: [],
    method: [],
    arrow: [],
    expression: [],
  };

  function visit(node: Node, inScope: boolean): void {
    const spec = UNIT_ROOT_SPECS.get(node.getKind());
    if (spec !== undefined) {
      if (spec.include(node, inScope)) {
        buckets[spec.bucket].push(node as FunctionRoot);
      }
      node.forEachChild((child) => visit(child, true));
      return;
    }
    const childInScope = inScope || startsItsOwnScope(node);
    node.forEachChild((child) => visit(child, childInScope));
  }

  sourceFile.forEachChild((child) => visit(child, false));
  return [
    ...buckets.function,
    ...buckets.method,
    ...buckets.arrow,
    ...buckets.expression,
  ];
}

/** Every call the invocation walk visits across every unit root in `sourceFile`. */
export function accountForFile(sourceFile: SourceFile): CallAccountingResult[] {
  const file = sourceFile.getFilePath();
  const results: CallAccountingResult[] = [];

  for (const root of unitRootsIn(sourceFile)) {
    const { callAccounting } = extractRawBranches(
      root,
      GENERIC_TERMINALS,
      [],
      [],
      NO_BARRIERS,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    for (const entry of callAccounting ?? []) {
      results.push({
        file,
        line: entry.line,
        callee: entry.callee,
        outcome: entry.outcome,
      });
    }
  }

  return results;
}

/** The same, over every source file in a project. */
export function accountForProject(
  sourceFiles: readonly SourceFile[],
): CallAccountingResult[] {
  return sourceFiles.flatMap((sourceFile) => accountForFile(sourceFile));
}

/** Where a result points, for an exemption list and a failure message. */
export function keyOf(result: CallAccountingResult): string {
  return `${result.file}:${result.line}:${result.callee}`;
}

/**
 * Every result the walk dropped: reached, but neither recorded nor
 * matched as a terminal, and not one of `exempt`'s known cases.
 */
export function unaccountedCalls(
  results: readonly CallAccountingResult[],
  exempt: ReadonlySet<string> = new Set(),
): CallAccountingResult[] {
  return results.filter(
    (result) => result.outcome === "unrecorded" && !exempt.has(keyOf(result)),
  );
}

/** One line per dropped call, for a failing assertion's message. */
export function describeDrops(
  dropped: readonly CallAccountingResult[],
): string {
  return dropped.map((result) => keyOf(result)).join("\n");
}
