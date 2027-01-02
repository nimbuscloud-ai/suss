/**
 * What Go's syntax adds to the facts so that the functions a run reaches
 * become units: how a call is written, a function's branches, where its
 * calls are on them, and what packs recognize in its body.
 */

import { functionCallBinding } from "@suss/behavioral-ir";
import {
  conditionsPassed,
  moduleInitStructure,
  rawConditionToPredicate,
  withPreconditions,
} from "@suss/extractor";

import { factSourceOf, goNodeAt } from "../factSource.js";
import { nodeKey } from "../facts/names.js";
import { functionsIn } from "../functionNames.js";
import { goDeclaredEffectsAt, goReadSites } from "../pack.js";
import {
  bodyReadingIn,
  goBodyPaths,
  unitConditionReader,
} from "../paths/bodyPaths.js";
import { firstLineOf, linesOf } from "../paths/syntax.js";
import { functionBranches } from "../paths/unitBranches.js";
import { testsInFrontOf } from "../presence.js";
import { conditionOnVariables } from "../stdlib/readConditions.js";
import { askAhead } from "./askAhead.js";
import { callSitesIn, type SiteAt } from "./callSites.js";
import { writtenCallAt } from "./writtenCall.js";

import type { DeclaredAt, Effect, Predicate } from "@suss/behavioral-ir";
import type {
  BodyPlaces,
  PackTally,
  RawCodeStructure,
  ReachedCode,
  RecognizedEffect,
} from "@suss/extractor";
import type { CallReach } from "@suss/resolution";
import type { GoFileNames } from "../facts/names.js";
import type { NamedFunction } from "../functionNames.js";
import type { GoPack, GoPackFile } from "../pack.js";
import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";

export interface GoReachOptions {
  readonly packs: readonly GoPack[];
  /** Each pack's tally, which a hook that throws is charged to. */
  readonly tallies?: ReadonlyMap<string, PackTally> | undefined;
}

export function goReachedCode(
  run: GoRun,
  files: readonly GoPackFile[],
  options: GoReachOptions,
): ReachedCode {
  const reader = new GoReachReader(run, files, options);
  return {
    db: run.db,
    askAhead: (bodies) => reader.askAhead(bodies),
    placeOf: (key) => reader.placeOf(key),
    writtenCall: (call) => reader.writtenCall(call),
    unitOf: (body) => reader.unitOf(body),
    placesIn: (body, parts, calls) => reader.placesIn(body, parts, calls),
  };
}

/** A node the facts key, and the file it is in. */
interface Located {
  readonly node: GoNode;
  readonly file: GoPackFile;
  readonly names: GoFileNames;
}

class GoReachReader {
  private readonly byPath: ReadonlyMap<string, GoPackFile>;
  private readonly functionsByPath = new Map<
    string,
    ReadonlyMap<number, NamedFunction>
  >();
  private readonly predicateOf: (expression: GoNode) => Predicate;

  constructor(
    private readonly run: GoRun,
    files: readonly GoPackFile[],
    private readonly options: GoReachOptions,
  ) {
    this.byPath = new Map(files.map((file) => [file.parsed.path, file]));
    this.predicateOf = predicateReader(run);
  }

  askAhead(bodies: readonly string[]): void {
    askAhead(
      this.run.db,
      bodies.flatMap((body) =>
        this.byPath.has(body) ? [] : (this.located(body) ?? []),
      ),
    );
  }

  placeOf(key: string): DeclaredAt | null {
    const found = this.located(key);
    return found === null
      ? null
      : { file: found.file.displayPath, span: spanOf(found.node) };
  }

  writtenCall(call: CallReach) {
    const found = this.located(call.call);
    if (found === null) {
      return null;
    }
    const source = factSourceOf(this.run.db);
    return writtenCallAt(found.node, call, {
      names: found.names,
      argOf: (key) => source.argOf(key),
      nameOfLiteral: (literal) => this.functionAt(found, literal)?.name ?? "",
    });
  }

  unitOf(body: string): RawCodeStructure | null {
    const loaded = this.byPath.get(body);
    if (loaded !== undefined) {
      return loadedUnit(loaded);
    }
    const found = this.located(body);
    if (found === null) {
      return null;
    }
    const named = this.functionAt(found, found.node);
    const reading = bodyReadingIn(this.run, found.file.parsed.path);
    return named === undefined || reading === null
      ? null
      : {
          identity: {
            name: named.name,
            nameKind: "binding",
            kind: "library",
            file: found.file.displayPath,
            range: linesOf(found.node),
            span: spanOf(found.node),
            exportName: named.path[0] ?? named.name,
            exportPath: [...named.path],
          },
          boundaryBinding: functionCallBinding({
            transport: "in-process",
            recognition: "reachable",
          }),
          parameters: [],
          branches: functionBranches(
            found.node,
            goBodyPaths(found.node, reading),
            this.run.db,
          ),
          bodyContent: "statements",
          dependencyCalls: [],
          declaredContract: null,
        };
  }

  placesIn(
    body: string,
    parts: readonly string[],
    calls: readonly string[],
  ): BodyPlaces {
    const nodes = new Map(
      calls.flatMap((key) => {
        const node = goNodeAt(this.run.db, key);
        return node === null ? [] : [[key, node] as const];
      }),
    );
    const recognized = parts.flatMap((part) => this.recognizedIn(part));
    const siteAt = this.siteReader(body, [
      ...nodes.values(),
      ...recognized.map((one) => one.node),
    ]);
    return {
      siteOf: (call) => {
        const node = nodes.get(call);
        return node === undefined ? { line: 0 } : siteAt(node);
      },
      recognized: recognized.map(
        ({ node, call, effect }): RecognizedEffect => ({
          call,
          effect: this.withConditions(effect, node, { body, siteAt }),
          site: siteAt(node),
        }),
      ),
    };
  }

  private located(key: string): Located | null {
    const path = pathOfKey(key);
    const node = goNodeAt(this.run.db, key);
    const file = this.byPath.get(path);
    const names = this.run.facts.files.get(path);
    return node === null || file === undefined || names === undefined
      ? null
      : { node, file, names };
  }

  /** The unit name of a function in a file, by its node. */
  private functionAt({ file }: Located, fn: GoNode): NamedFunction | undefined {
    const { path, root } = file.parsed;
    const known =
      this.functionsByPath.get(path) ??
      new Map(functionsIn(root).map((one) => [one.fn.id, one]));
    this.functionsByPath.set(path, known);
    return known.get(fn.id);
  }

  /** What packs read in the function's own body. A file's package variables are read with the file. */
  private recognizedIn(
    part: string,
  ): (Omit<RecognizedEffect, "site"> & { readonly node: GoNode })[] {
    const root = this.byPath.has(part) ? null : goNodeAt(this.run.db, part);
    const path = pathOfKey(part);
    const { packs, tallies } = this.options;
    return (root === null ? [] : goReadSites(root)).flatMap((node) =>
      goDeclaredEffectsAt(node, path, packs, this.run.db, tallies).map(
        (effect) => ({
          node,
          call: node.type === "call_expression" ? nodeKey(path, node) : null,
          effect,
        }),
      ),
    );
  }

  /** A read of a variable with the conditions it runs under. Every other effect comes back as it is. */
  private withConditions(
    effect: Effect,
    node: GoNode,
    { body, siteAt }: { readonly body: string; readonly siteAt: SiteAt },
  ): Effect {
    if (
      effect.type !== "interaction" ||
      effect.interaction.class !== "config-read"
    ) {
      return effect;
    }
    const source = factSourceOf(this.run.db);
    const predicateOf = (test: GoNode): Predicate =>
      conditionOnVariables(test, pathOfKey(body), source);
    return withPreconditions(effect, [
      ...(siteAt(node, predicateOf).preconditions ?? []).map(
        rawConditionToPredicate,
      ),
      ...conditionsPassed(testsInFrontOf(node), predicateOf),
    ]);
  }

  private siteReader(body: string, nodes: readonly GoNode[]): SiteAt {
    const found = this.byPath.has(body) ? null : this.located(body);
    return found === null
      ? (node) => ({ line: firstLineOf(node) })
      : callSitesIn(found.node, nodes, {
          names: found.names,
          predicateOf: this.predicateOf,
        });
  }
}

/** What a file's package variables run as the program starts. */
function loadedUnit({ parsed, displayPath }: GoPackFile): RawCodeStructure {
  return moduleInitStructure({
    name: displayPath.split("/").at(-1) ?? displayPath,
    file: displayPath,
    range: linesOf(parsed.root),
    effects: [],
  });
}

/** Reads a condition's predicate once, since every call under a guard asks for it. */
function predicateReader(run: GoRun): (expression: GoNode) => Predicate {
  const read = unitConditionReader(run.db);
  return (expression) =>
    read({
      sourceText: expression.text,
      polarity: "positive",
      source: "explicit",
      expression,
    }).structured ?? {
      type: "opaque",
      sourceText: expression.text,
      reason: "complexExpression",
    };
}

function pathOfKey(key: string): string {
  return /^(.*):\d+-\d+$/.exec(key)?.[1] ?? key;
}

function spanOf(node: GoNode): { start: number; end: number } {
  return { start: node.startIndex, end: node.endIndex };
}
