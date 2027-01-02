/**
 * Pairs runtime-config providers, such as a Lambda's declared
 * environment or an ECS task definition, with the config reads in the
 * code each runtime runs: `process.env.X` in Node, `env.X` on a Worker.
 * A read the runtime does not provide is `boundaryFieldUnknown`, a
 * declared variable nothing reads is `boundaryFieldUnused`, and a
 * runtime whose code cannot be placed is `runtimeScopeUnknown`.
 *
 * A read pairs with the runtime its deployable unit says it runs in.
 * Code with no unit falls back to the runtime's code scope, and only
 * when one runtime's scope alone contains the file. The stub layer adds
 * platform variables such as AWS_REGION to what a runtime provides. The
 * runtime-config README covers the rest.
 */

import path from "node:path";

import {
  contestedFiles,
  entryFileAmong,
  inScopeDirectory,
  isRuntimeConfigProvider,
  type LibraryEnvReads,
  placeRuntimes,
  readCodeScope,
  readLibraryEnvReads,
  readRuntimeContractMetadata,
  runsIn,
  sameProject,
  summaryFileKey,
  summaryIdentifier,
  unitsByFile,
} from "@suss/behavioral-ir";
import {
  LANGUAGE_READ_ENV_VARS,
  PLATFORM_READ_ENV_VARS,
  WRAPPER_SCRIPT_ENV_VAR,
} from "@suss/ir-core";

import { functionOf } from "../calls/callFacts.js";
import { markedLowForEach, sideReason } from "../confidence.js";
import { makeSide } from "../coverage/responseMatch.js";
import { chargeRuntimes, type RuntimeCharge } from "./chargedReads.js";
import { readsThatCannotRun } from "./unsetConditions.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Effect,
  EnvVarSource,
  Finding,
  PlacedRuntime,
  Placement,
  Predicate,
  RuntimeConfigSemantics,
  Transition,
  UnitScope,
  UnitsByFile,
} from "@suss/behavioral-ir";
import type {
  InteractionIndex,
  InteractionRecord,
} from "../interactions/dispatcher.js";
import type { ComparedPair } from "../pairing/comparedPair.js";

interface ScopedRuntime {
  runtime: BehavioralSummary;
  binding: BoundaryBinding;
  provided: string[];
  sources: Record<string, EnvVarSource>;
  /**
   * Names read by code under this runtime's directory, whether or not
   * the code could be placed in this runtime, so a variable read there
   * is never reported as unused.
   */
  readNames: Set<string>;
  /**
   * Names the platform or a language reads itself. They are never
   * unused, and they don't show that any code here was read.
   */
  readByPlatformOrLanguage: ReadonlySet<string>;
  /**
   * The entry file the runtime says it runs, when no file in the run
   * matches it. A build step usually writes it, and what it bundles from
   * outside the source can read any of the variables.
   */
  unreadEntry: string | undefined;
}

export interface EnvVarRead {
  name: string;
  /** The summary whose effects mentioned the read. */
  summary: BehavioralSummary;
  transitionId: string;
  /** The code supplies a fallback, so an absent value is not a defect. */
  defaulted: boolean;
  /** How the source spelled the read, so a Python finding does not say `process.env`. */
  spelling?: string;
  /**
   * The binding the read itself records, which says no deployment. A
   * read found in a call's arguments, with no config-read effect, has none.
   */
  binding?: BoundaryBinding;
  /** What has to be true for the read to run: the conditions of its transition, and its own. */
  conditions?: readonly Predicate[];
}

/** Every environment read in the code, and where each runtime's code is. */
interface PlacedCode {
  byFile: UnitsByFile;
  reads: EnvVarRead[];
  sawConfigReadEffect: boolean;
  placement: Placement;
  /** Files several runtimes' directories contain, which no runtime claims, keyed by `summaryFileKey`. */
  contested: ReadonlySet<string>;
  /** What each placed runtime runs, by function. */
  charges: ReadonlyMap<PlacedRuntime, RuntimeCharge>;
}

function placeCode(
  summaries: BehavioralSummary[],
  index: InteractionIndex | undefined,
): PlacedCode {
  // A runtime-config provider declares variables and never reads them,
  // so every other summary counts as code.
  const code = summaries.filter((s) => !isRuntimeConfigProvider(s));
  const collected = collectEnvVarReads(code, index);
  const byFile = unitsByFile(summaries);
  const placement = placeRuntimes(summaries);
  const contested = contestedFiles(
    collected.reads.map((r) => r.summary),
    placement.placed.map((p) => p.scope),
    byFile,
  );
  return {
    byFile,
    reads: collected.reads,
    sawConfigReadEffect: collected.sawConfigReadEffect,
    placement,
    contested,
    charges:
      collected.reads.length === 0
        ? new Map()
        : chargeRuntimes(code, placement.placed, byFile, contested),
  };
}

/** A read a runtime's code may make that the pass did not judge, and why. */
export interface UncheckedRead {
  /** The runtime's summary id. */
  runtime: string;
  /** The summary id of the code that reads it. */
  reader: string;
  variable: string;
  /**
   * `notReached` when the read is in a file the runtime loads and no call
   * from where the runtime starts reaches it. `possibleCall` when only a
   * call that takes its function from a table reaches it.
   */
  reason: "notReached" | "possibleCall";
}

/** The reads one runtime is charged with, and the ones it may make that went unjudged. */
interface ChargedReads {
  charged: EnvVarRead[];
  unchecked: Array<{ read: EnvVarRead; reason: UncheckedRead["reason"] }>;
}

/**
 * Split the reads in a runtime's code into the ones a call from where it
 * starts reaches, which are charged, and the rest it may make, which go
 * unjudged. A read in a contested file that a call reaches is charged,
 * since the call says which runtime runs it.
 */
function chargedReadsOf(placed: PlacedRuntime, code: PlacedCode): ChargedReads {
  const charge = code.charges.get(placed);
  const result: ChargedReads = { charged: [], unchecked: [] };
  for (const read of code.reads) {
    const fn = functionOf(read.summary);
    if (charge?.charged.has(fn) === true) {
      result.charged.push(read);
      continue;
    }
    if (charge?.possibly.has(fn) === true) {
      result.unchecked.push({ read, reason: "possibleCall" });
      continue;
    }
    if (
      runsIn(read.summary, placed.scope, code.byFile) &&
      !code.contested.has(summaryFileKey(read.summary))
    ) {
      result.unchecked.push({ read, reason: "notReached" });
    }
  }
  return result;
}

/** A runtime the set declares, and the reads the pairing checks against it. */
export interface RuntimeReads {
  runtime: BehavioralSummary;
  binding: BoundaryBinding;
  reads: EnvVarRead[];
}

/**
 * The environment reads of the code each placed runtime runs, charged
 * the way the pairing charges them: a read a call from where the
 * runtime starts reaches. A diff reads this, so a function that starts
 * reading a variable is reported for the same functions this pass
 * would report it missing from.
 */
export function runtimeReads(summaries: BehavioralSummary[]): RuntimeReads[] {
  const code = placeCode(summaries, undefined);
  return code.placement.placed.map((placed) => ({
    runtime: placed.runtime,
    binding: placed.binding,
    reads: chargedReadsOf(placed, code).charged,
  }));
}

/**
 * Run the runtime-config pairing pass over every summary in the set.
 * Provider runtimes pair against in-scope code reads; findings record
 * the boundary the runtime exposes and the consumer summary the read
 * lives in.
 */
export function checkRuntimeConfig(
  summaries: BehavioralSummary[],
  // `checkAll` passes its index so every pairing pass shares one walk.
  index?: InteractionIndex,
  /** Where to record what this pass compared; see `ComparedPair`. */
  compared?: ComparedPair[],
  /** Where to record the reads a runtime may make that went unjudged. */
  unchecked?: UncheckedRead[],
): Finding[] {
  const findings: Finding[] = [];

  const code = placeCode(summaries, index);
  const {
    byFile,
    reads: codeReads,
    sawConfigReadEffect,
    placement,
    contested,
  } = code;
  for (const { runtime, binding } of placement.unplaced) {
    findings.push(makeScopeUnknownFinding(runtime, binding));
  }
  const placed = placement.placed;
  const cannotRun = readsThatCannotRun(codeReads);

  const scoped: ScopedRuntime[] = [];
  const chargedSomewhere = new Set<BehavioralSummary>();
  for (const one of placed) {
    const { runtime, binding, scope } = one;
    const inScope = codeReads.filter((r) => runsIn(r.summary, scope, byFile));
    const provided = readProvidedEnvVars(runtime);
    const providedSet = new Set(provided);
    const reads = chargedReadsOf(one, code);
    recordCompared(compared, runtime, binding, reads.charged);
    // A read with a fallback may be left undeclared on purpose, so only
    // a read that would have been a finding is worth listing as unjudged.
    const mayBeIncomplete = unlistedVariablesReasons(runtime, binding).some(
      (reason) => reason !== null,
    );
    const wouldFind = (read: EnvVarRead): boolean =>
      !read.defaulted &&
      !providedSet.has(read.name) &&
      (mayBeIncomplete || !cannotRun(read, (name) => providedSet.has(name)));
    for (const { read, reason } of reads.unchecked) {
      if (wouldFind(read)) {
        unchecked?.push({
          runtime: summaryIdentifier(runtime),
          reader: summaryIdentifier(read.summary),
          variable: read.name,
          reason,
        });
      }
    }

    // Every runtime and transition gives the same finding for one read,
    // and dedupe keeps one with the runtimes in its sources.
    for (const read of reads.charged) {
      chargedSomewhere.add(read.summary);
      if (wouldFind(read)) {
        findings.push(makeUnprovidedFinding(runtime, binding, read));
      }
    }

    const sources = readEnvVarSources(runtime);
    scoped.push({
      runtime,
      binding,
      provided,
      sources,
      readNames: new Set(inScope.map((r) => r.name)),
      readByPlatformOrLanguage: readByPlatformOrLanguage(
        one,
        provided.filter((name) => sources[name] !== "platform"),
        summaries,
        byFile,
      ),
      unreadEntry: unreadEntryOf(runtime, summaries),
    });
  }

  // Dynamic imports and require calls are not in the module graph, so
  // a read outside every closure may still run. Its name counts as read
  // everywhere, so it is never reported as unused.
  for (const name of unclaimedReadNames(codeReads, placed, byFile)) {
    for (const s of scoped) {
      s.readNames.add(name);
    }
  }

  // A pack-declared library reads its variables from inside
  // node_modules, so a declared name a marker covers counts as read.
  const markers = summaries
    .map(readLibraryEnvReads)
    .filter((m): m is LibraryEnvReads => m !== undefined);
  if (markers.length > 0) {
    for (const s of scoped) {
      for (const name of s.provided) {
        if (markers.some((m) => libraryReads(m, name))) {
          s.readNames.add(name);
        }
      }
    }
  }

  findings.push(...unusedFindings(scoped, sawConfigReadEffect));
  findings.push(
    ...contestedFindings(
      codeReads.filter((read) => !chargedSomewhere.has(read.summary)),
      contested,
      placed,
      byFile,
    ),
  );

  return findings;
}

/**
 * One entry per file whose reads this runtime was asked about, not one
 * per variable: a file reading four variables was compared once.
 */
function recordCompared(
  compared: ComparedPair[] | undefined,
  runtime: BehavioralSummary,
  binding: BoundaryBinding,
  inScope: EnvVarRead[],
): void {
  if (compared === undefined) {
    return;
  }
  const semantics = binding.semantics;
  const key =
    semantics.name === "runtime-config"
      ? `runtime-config:${semantics.instanceName}`
      : `runtime-config:${runtime.identity.name}`;
  const provider = summaryIdentifier(runtime);
  const seen = new Set<string>();
  for (const read of inScope) {
    const consumer = summaryIdentifier(read.summary);
    if (seen.has(consumer)) {
      continue;
    }
    seen.add(consumer);
    compared.push({ key, provider, consumer });
  }
}

function libraryReads(marker: LibraryEnvReads, name: string): boolean {
  if (marker.names?.includes(name) === true) {
    return true;
  }
  return marker.prefixes?.some((prefix) => name.startsWith(prefix)) === true;
}

/** Every name that some language reads itself. */
const READ_BY_SOME_LANGUAGE: ReadonlySet<string> = new Set(
  Object.values(LANGUAGE_READ_ENV_VARS).flat(),
);

/**
 * The names that the runtime's platform reads itself, and the ones that
 * the languages of the files it runs read. With none of its code in the
 * run, it may run any language, so every language's names count.
 */
function readByPlatformOrLanguage(
  { binding, scope }: PlacedRuntime,
  declared: readonly string[],
  summaries: BehavioralSummary[],
  byFile: UnitsByFile,
): ReadonlySet<string> {
  const { deploymentTarget } = binding.semantics as RuntimeConfigSemantics;
  const ofPlatform =
    deploymentTarget === undefined
      ? []
      : PLATFORM_READ_ENV_VARS[deploymentTarget];
  // Most runtimes declare no such name, and finding the files one runs
  // goes over every summary.
  if (!declared.some((name) => READ_BY_SOME_LANGUAGE.has(name))) {
    return new Set(ofPlatform);
  }

  const ofLanguagesRun = new Set(
    summaries
      .filter((summary) => runsIn(summary, scope, byFile))
      .map((summary) => path.extname(summary.location.file))
      .filter((ending) => ending in LANGUAGE_READ_ENV_VARS)
      .map((ending) => LANGUAGE_READ_ENV_VARS[ending]),
  );
  return new Set([
    ...ofPlatform,
    ...(ofLanguagesRun.size === 0
      ? READ_BY_SOME_LANGUAGE
      : [...ofLanguagesRun].flat()),
  ]);
}

/** The entry a runtime states when no file of its project that the run read matches it. */
function unreadEntryOf(
  runtime: BehavioralSummary,
  summaries: BehavioralSummary[],
): string | undefined {
  const { entry, workspace } = readCodeScope(runtime);
  if (entry === undefined) {
    return undefined;
  }
  const filesRead = summaries
    .filter((summary) => sameProject(summary.location.workspace, workspace))
    .map((summary) => summary.location.file);
  return entryFileAmong(entry, filesRead) === undefined ? entry : undefined;
}

/**
 * Whether the code may be part of what the runtime deploys: it's under
 * the runtime's directory, or in its project when the template doesn't
 * give a directory.
 */
function mayBeDeployedWith(code: BehavioralSummary, scope: UnitScope): boolean {
  return scope.codeScope === undefined
    ? sameProject(code.location.workspace, scope.workspace)
    : inScopeDirectory(code, scope);
}

/**
 * Names read in files that a placed runtime may deploy but that are
 * inside none of their scopes, which can only happen once a closure
 * narrows a scope below what the runtime deploys.
 */
function unclaimedReadNames(
  codeReads: EnvVarRead[],
  placed: PlacedRuntime[],
  byFile: UnitsByFile,
): Set<string> {
  const names = new Set<string>();
  if (!placed.some((p) => p.scope.closure !== undefined)) {
    return names;
  }

  for (const read of codeReads) {
    if (
      read.summary.identity.deployableUnit !== undefined ||
      byFile.has(summaryFileKey(read.summary))
    ) {
      continue;
    }

    const deployedSomewhere = placed.some((p) =>
      mayBeDeployedWith(read.summary, p.scope),
    );
    const inSomeScope = placed.some((p) =>
      runsIn(read.summary, p.scope, byFile),
    );
    if (deployedSomewhere && !inSomeScope) {
      names.add(read.name);
    }
  }
  return names;
}

/**
 * Joins a document path to a variable name for a set key. The ASCII
 * unit separator cannot appear in either half, so the two can never
 * run together.
 */
const DOCUMENT_NAME_SEPARATOR = "\u001f";

/**
 * One finding per summary whose reads went unpaired because several
 * runtimes declare a directory that contains its file. It says what
 * could not be worked out, and blames nothing in the code.
 */
function contestedFindings(
  codeReads: EnvVarRead[],
  contested: ReadonlySet<string>,
  placed: PlacedRuntime[],
  byFile: UnitsByFile,
): Finding[] {
  const findings: Finding[] = [];
  const seen = new Set<BehavioralSummary>();
  for (const read of codeReads) {
    if (
      !contested.has(summaryFileKey(read.summary)) ||
      seen.has(read.summary)
    ) {
      continue;
    }
    seen.add(read.summary);
    const candidates = placed.filter((p) =>
      runsIn(read.summary, p.scope, byFile),
    );
    if (candidates.length === 0) {
      continue;
    }
    findings.push(makeContestedScopeFinding(candidates, read.summary));
  }
  return findings;
}

/**
 * One `boundaryFieldUnused` per runtime and variable that nothing
 * reads. A variable the platform injects, such as AWS_REGION, is part
 * of the runtime contract and is never reported. A variable that a
 * document-level default supplies is judged over every runtime the
 * document declares, and reported once, against the first of them.
 */
function unusedFindings(
  scoped: ScopedRuntime[],
  sawConfigReadEffect: boolean,
): Finding[] {
  // With no config-read effect in the run, either nothing reads the
  // environment or the recognizer was not run. One finding per document
  // says so, instead of one per variable.
  if (!sawConfigReadEffect) {
    return recognizerAbsentFindings(scoped);
  }
  const findings: Finding[] = [];
  const readPerDocument = readNamesPerDocument(scoped);
  const judged = new Set<string>();

  for (const entry of scoped) {
    if (entry.unreadEntry !== undefined) {
      findings.push(...unreadEntryFindings(entry, entry.unreadEntry));
      continue;
    }
    const document = entry.runtime.location.file;
    for (const name of entry.provided) {
      if (isReadOrInjected(entry, name)) {
        continue;
      }
      if (entry.sources[name] !== "globals") {
        findings.push(makeUnusedFinding(entry.runtime, entry.binding, name));
        continue;
      }
      const key = `${document}${DOCUMENT_NAME_SEPARATOR}${name}`;
      const readHere = readPerDocument.get(document) ?? new Set<string>();
      // A document whose runtimes matched no code gives no evidence
      // that the variable goes unread.
      if (readHere.size === 0 || readHere.has(name)) {
        continue;
      }
      if (judged.has(key)) {
        continue;
      }
      judged.add(key);
      const documentEntries = scoped.filter(
        (other) => other.runtime.location.file === document,
      );
      if (documentEntries.some((e) => e.readByPlatformOrLanguage.has(name))) {
        continue;
      }
      findings.push(
        makeDocumentUnusedFinding(
          entry.runtime,
          entry.binding,
          name,
          documentEntries,
        ),
      );
    }
  }

  return findings;
}

/** Whether something reads the name in this runtime, or the platform sets it, so nothing about it is reported. */
function isReadOrInjected(entry: ScopedRuntime, name: string): boolean {
  return (
    entry.readNames.has(name) ||
    entry.readByPlatformOrLanguage.has(name) ||
    entry.sources[name] === "platform"
  );
}

function readNamesPerDocument(
  scoped: ScopedRuntime[],
): Map<string, Set<string>> {
  const perDocument = new Map<string, Set<string>>();
  for (const entry of scoped) {
    const document = entry.runtime.location.file;
    const names = perDocument.get(document) ?? new Set<string>();
    for (const name of entry.readNames) {
      names.add(name);
    }
    perDocument.set(document, names);
  }
  return perDocument;
}

function readProvidedEnvVars(summary: BehavioralSummary): string[] {
  return readRuntimeContractMetadata(summary)?.envVars ?? [];
}

function readEnvVarSources(
  summary: BehavioralSummary,
): Record<string, EnvVarSource> {
  return readRuntimeContractMetadata(summary)?.envVarSources ?? {};
}

/**
 * The `config-read` interaction records in the index. Each one has the
 * variable name on it, so no argument needs walking.
 */
function lookupConfigReads(
  index: InteractionIndex,
): InteractionRecord<"config-read">[] {
  const byClass = index.interactionsByClass.get("config-read");
  if (byClass === undefined) {
    return [];
  }
  // Config reads use runtime-config semantics in practice, but the IR
  // allows others, so every semantics bucket is read.
  const out: InteractionRecord<"config-read">[] = [];
  for (const records of byClass.values()) {
    for (const record of records) {
      out.push(record as InteractionRecord<"config-read">);
    }
  }
  return out;
}

/**
 * The read an effect records, when it is a config read that says which
 * variable. A helper that reads `process.env[name]` records a read with
 * no name, and each call to it records its own read with the name it
 * passes, so the helper's read is left out of pairing.
 */
function namedRead(
  effect: Effect,
  summary: BehavioralSummary,
  transition: Transition,
): EnvVarRead | null {
  if (
    effect.type !== "interaction" ||
    effect.interaction.class !== "config-read" ||
    effect.interaction.name === null ||
    isCommandLineArgRead(effect.interaction.name, effect.callee)
  ) {
    return null;
  }
  return {
    name: effect.interaction.name,
    summary,
    transitionId: transition.id,
    defaulted: effect.interaction.defaulted === true,
    binding: effect.binding,
    conditions: [...transition.conditions, ...(effect.preconditions ?? [])],
    ...(effect.callee === undefined ? {} : { spelling: effect.callee }),
  };
}

/**
 * Command-line arguments (`process.argv` and `process.argv[N]`) stay in
 * the summary as config reads, but no deployment declares them in its
 * environment variables. An environment variable literally named `argv`
 * (`process.env.argv`, `env.argv`, `ENV["argv"]`) is still paired.
 */
function isCommandLineArgRead(
  name: string,
  callee: string | undefined,
): boolean {
  if (/^argv\[.*\]$/.test(name)) {
    return true;
  }
  if (name !== "argv" || callee === undefined) {
    return false;
  }
  return (
    callee === "argv" ||
    (callee.endsWith(".argv") &&
      callee !== "env.argv" &&
      !callee.endsWith(".env.argv"))
  );
}

function collectEnvVarReads(
  summaries: BehavioralSummary[],
  index?: InteractionIndex,
): { reads: EnvVarRead[]; sawConfigReadEffect: boolean } {
  const reads: EnvVarRead[] = [];
  let sawConfigReadEffect = false;
  // The index covers every summary, so its records are narrowed to the
  // summaries passed in, which leaves out runtime-config providers.
  if (index !== undefined) {
    const allReads = lookupConfigReads(index);
    const summarySet = new Set(summaries);
    for (const record of allReads) {
      if (!summarySet.has(record.summary)) {
        continue;
      }
      const read = namedRead(record.effect, record.summary, record.transition);
      if (read !== null) {
        sawConfigReadEffect = true;
        reads.push(read);
      }
    }
  } else {
    for (const summary of summaries) {
      for (const transition of summary.transitions) {
        for (const effect of transition.effects) {
          const read = namedRead(effect, summary, transition);
          if (read !== null) {
            sawConfigReadEffect = true;
            reads.push(read);
          }
        }
      }
    }
  }
  // With no config-read effect anywhere, scan call arguments for
  // `process.env.X`, for summaries extracted without the node pack's
  // env-var recognizer.
  if (sawConfigReadEffect) {
    return { reads, sawConfigReadEffect };
  }
  for (const summary of summaries) {
    for (const transition of summary.transitions) {
      for (const effect of transition.effects) {
        if (effect.type !== "invocation") {
          continue;
        }
        collectFromInvocationLegacy(effect, summary, transition.id, reads);
      }
    }
  }
  return { reads, sawConfigReadEffect };
}

function collectFromInvocationLegacy(
  effect: Extract<Effect, { type: "invocation" }>,
  summary: BehavioralSummary,
  transitionId: string,
  out: EnvVarRead[],
): void {
  for (const arg of effect.args) {
    collectFromArgLegacy(arg, summary, transitionId, out);
  }
}

function collectFromArgLegacy(
  arg: unknown,
  summary: BehavioralSummary,
  transitionId: string,
  out: EnvVarRead[],
): void {
  if (typeof arg !== "object" || arg === null) {
    return;
  }
  const obj = arg as { kind?: string; name?: string; args?: unknown[] };
  if (obj.kind === "identifier" && typeof obj.name === "string") {
    const match = obj.name.match(/^process\.env\.(\w+)$/);
    if (match !== null) {
      out.push({ name: match[1], summary, transitionId, defaulted: false });
    }
    return;
  }
  if (obj.kind === "call" && Array.isArray(obj.args)) {
    for (const sub of obj.args) {
      collectFromArgLegacy(sub, summary, transitionId, out);
    }
  }
}

/**
 * How code on each deployment target writes a read. A Node process
 * reads `process.env`, and an edge worker gets its configuration as an
 * argument. A finding that told a worker's author to look at
 * `process.env` would point at something that does not exist.
 */
const CONFIG_READ_PREFIX: Record<DeploymentTarget, string> = {
  lambda: "process.env.",
  "ecs-task": "process.env.",
  container: "process.env.",
  "k8s-deployment": "process.env.",
  worker: "env.",
};

type DeploymentTarget = NonNullable<RuntimeConfigSemantics["deploymentTarget"]>;

type RuntimeLanguage = "python" | "ruby" | "go" | "node";

const LANGUAGE_READ_SPELLING: Record<
  RuntimeLanguage,
  (name: string) => string
> = {
  python: (name) => `os.environ["${name}"]`,
  ruby: (name) => `ENV["${name}"]`,
  go: (name) => `os.Getenv("${name}")`,
  node: (name) => `process.env.${name}`,
};

const RUNTIME_PREFIXES: ReadonlyArray<readonly [string, RuntimeLanguage]> = [
  ["python", "python"],
  ["ruby", "ruby"],
  ["go", "go"],
  ["node", "node"],
];

function languageFromRuntime(
  runtime: BehavioralSummary,
): RuntimeLanguage | undefined {
  const declared = readRuntimeContractMetadata(runtime)?.runtime?.toLowerCase();
  if (declared === undefined) {
    return undefined;
  }
  return RUNTIME_PREFIXES.find(([prefix]) => declared.startsWith(prefix))?.[1];
}

/**
 * The read as the runtime's deployment target and declared language
 * write it. Workers read `env.X`; Python reads `os.environ["X"]`; Ruby
 * reads `ENV["X"]`; Go reads `os.Getenv("X")`; Node and unspecified
 * runtimes read `process.env.X`.
 */
function readSpelling(
  runtime: BehavioralSummary,
  semantics: RuntimeConfigSemantics,
  name: string,
): string {
  const target = semantics.deploymentTarget;
  if (target === "worker") {
    return `${CONFIG_READ_PREFIX[target]}${name}`;
  }
  const language = languageFromRuntime(runtime);
  if (language !== undefined) {
    return LANGUAGE_READ_SPELLING[language](name);
  }
  const prefix =
    target === undefined ? "process.env." : CONFIG_READ_PREFIX[target];
  return `${prefix}${name}`;
}

/**
 * One finding about the read itself, for one runtime that runs it and
 * does not declare its variable. Every runtime gives the same finding,
 * since the read is both sides and the text mentions no runtime, so
 * `dedupeFindings` keeps one per read and lists the runtimes in
 * `sources`. A branch that adds a function that runs the read only adds
 * to that list, so `check --base` reports nothing new.
 */
function makeUnprovidedFinding(
  runtime: BehavioralSummary,
  binding: BoundaryBinding,
  read: EnvVarRead,
): Finding {
  const semantics = binding.semantics as RuntimeConfigSemantics;
  const runtimeRef = summaryIdentifier(runtime);
  const finding: Finding = {
    kind: "boundaryFieldUnknown",
    aspect: "read",
    boundary: read.binding ?? readSideBinding(binding),
    provider: makeSide(read.summary),
    consumer: makeSide(read.summary, undefined, read.name),
    description: `${read.spelling ?? readSpelling(runtime, semantics, read.name)} read by ${read.summary.identity.name} is not declared in the environment of a deployment that runs it. At runtime it resolves to undefined there, changing which execution paths the code takes.`,
    severity: "error",
    sources: [runtimeRef],
  };
  return markedLowForEach(finding, unlistedVariablesReasons(runtime, binding));
}

/** Why the runtime may have variables that suss's list for it doesn't have. Without a reason the list is complete. */
function unlistedVariablesReasons(
  runtime: BehavioralSummary,
  binding: BoundaryBinding,
): Array<string | null> {
  return [
    runtime.confidence.level === "low"
      ? sideReason(summaryIdentifier(runtime), runtime.confidence.reason)
      : null,
    wrapperReason(runtime, binding.semantics as RuntimeConfigSemantics),
  ];
}

/** Why a variable the template leaves out may be set after all, or null. */
function wrapperReason(
  runtime: BehavioralSummary,
  { deploymentTarget, instanceName }: RuntimeConfigSemantics,
): string | null {
  const wrapper =
    deploymentTarget === undefined
      ? undefined
      : WRAPPER_SCRIPT_ENV_VAR[deploymentTarget];
  return wrapper !== undefined && readProvidedEnvVars(runtime).includes(wrapper)
    ? `${instanceName} starts through the script in ${wrapper}, which suss doesn't read and which can set variables`
    : null;
}

/** Why a variable that no code suss read uses may be read after all, or null. */
function layersReason(runtimes: readonly BehavioralSummary[]): string | null {
  const layered = runtimes.find(
    (runtime) => readRuntimeContractMetadata(runtime)?.hasLayers === true,
  );
  return layered === undefined
    ? null
    : `${layered.identity.name} has Lambda layers, and suss doesn't read their code, which can read the variable`;
}

/** The runtime's binding with its deployment left out, as a read records one. */
function readSideBinding(binding: BoundaryBinding): BoundaryBinding {
  return { ...binding, semantics: { name: "runtime-config" } };
}

/**
 * One finding per document whose runtimes declare variables, saying the run
 * recorded no environment read anywhere rather than judging each variable.
 */
function recognizerAbsentFindings(scoped: ScopedRuntime[]): Finding[] {
  const findings: Finding[] = [];
  const reported = new Set<string>();
  for (const entry of scoped) {
    const document = entry.runtime.location.file;
    const declared = entry.provided.filter(
      (name) => entry.sources[name] !== "platform",
    );
    if (declared.length === 0 || reported.has(document)) {
      continue;
    }
    reported.add(document);
    findings.push({
      kind: "boundaryFieldUnused",
      boundary: entry.binding,
      provider: makeSide(entry.runtime),
      consumer: makeSide(entry.runtime),
      description: `${document} declares environment variables and these summaries have no environment read in them, so whether code reads them was not checked. If the code reads process.env, extract with the node pack in the framework list (-f node) so the reads are in the summaries.`,
      severity: "info",
    });
  }
  return findings;
}

function makeUnusedFinding(
  runtime: BehavioralSummary,
  binding: BoundaryBinding,
  varName: string,
): Finding {
  const semantics = binding.semantics as RuntimeConfigSemantics;
  const finding: Finding = {
    kind: "boundaryFieldUnused",
    boundary: binding,
    provider: makeSide(runtime),
    // No code reads it, so the runtime fills the required consumer side.
    consumer: makeSide(runtime),
    description: `${semantics.instanceName} declares environment variable ${varName} but its codeScope has no code that reads ${readSpelling(runtime, semantics, varName)}.`,
    severity: "warning",
  };
  return markedLowForEach(finding, [layersReason([runtime])]);
}

/**
 * One info finding for a runtime whose entry file the run never read,
 * listing the variables no code it did read uses. Calling them unused
 * would be a claim about the code that file bundles.
 */
function unreadEntryFindings(
  entry: ScopedRuntime,
  unreadEntry: string,
): Finding[] {
  const unseen = entry.provided
    .filter((name) => !isReadOrInjected(entry, name))
    .sort();
  if (unseen.length === 0) {
    return [];
  }
  const listed =
    unseen.length === 1
      ? unseen[0]
      : `${unseen.slice(0, -1).join(", ")} and ${unseen.at(-1)}`;
  const semantics = entry.binding.semantics as RuntimeConfigSemantics;
  return [
    {
      kind: "boundaryFieldUnused",
      boundary: entry.binding,
      provider: makeSide(entry.runtime),
      consumer: makeSide(entry.runtime),
      description: `${semantics.instanceName} runs ${unreadEntry}, which is not among the files this run read, so whether it reads ${listed} was not checked. A build step usually writes that file, and code it bundles from outside the source can read them.`,
      severity: "info",
    },
  ];
}

function makeDocumentUnusedFinding(
  runtime: BehavioralSummary,
  binding: BoundaryBinding,
  varName: string,
  documentEntries: readonly ScopedRuntime[],
): Finding {
  const spellings = new Set(
    documentEntries.map((entry) =>
      readSpelling(
        entry.runtime,
        entry.binding.semantics as RuntimeConfigSemantics,
        varName,
      ),
    ),
  );
  const readText = spellings.size === 1 ? [...spellings][0] : varName;
  const finding: Finding = {
    kind: "boundaryFieldUnused",
    boundary: binding,
    // The declaration belongs to the document rather than to any one
    // runtime, and a finding needs two sides, so it is reported
    // against the first runtime the document declares.
    provider: makeSide(runtime),
    consumer: makeSide(runtime),
    description: `${runtime.location.file} declares environment variable ${varName} for every runtime it holds, and their codeScopes have no code that reads ${readText}.`,
    severity: "warning",
  };
  return markedLowForEach(finding, [
    layersReason(documentEntries.map((entry) => entry.runtime)),
  ]);
}

/**
 * Where the candidate runtimes were declared, for a reader who wants to
 * go and narrow one of them. A stack that embeds others spreads its
 * runtimes over more templates than anyone wants listed in a sentence,
 * so past one it only says how many.
 */
function whereDeclared(candidates: PlacedRuntime[]): string {
  const files = new Set(candidates.map((c) => c.runtime.location.file));
  if (files.size === 1) {
    return `in ${[...files][0]}`;
  }
  return `across ${files.size} templates`;
}

function makeContestedScopeFinding(
  candidates: PlacedRuntime[],
  code: BehavioralSummary,
): Finding {
  // A finding needs a boundary and there are several, so it uses the
  // first candidate's and counts the rest in its description.
  const representative = candidates[0];
  return {
    kind: "runtimeScopeUnknown",
    boundary: representative.binding,
    provider: makeSide(representative.runtime),
    consumer: makeSide(code),
    description: `${candidates.length} runtimes declared ${whereDeclared(candidates)} name a source directory holding ${code.location.file}, and these summaries don't say which of them runs ${code.identity.name}. suss didn't check its process.env reads against any of them. Discovering ${code.identity.name} under a template entry, or giving each runtime a CodeUri of its own, would place it.`,
    severity: "info",
  };
}

function makeScopeUnknownFinding(
  runtime: BehavioralSummary,
  binding: BoundaryBinding,
): Finding {
  const semantics = binding.semantics as RuntimeConfigSemantics;
  return {
    kind: "runtimeScopeUnknown",
    boundary: binding,
    provider: makeSide(runtime),
    consumer: makeSide(runtime),
    description: `${semantics.instanceName} (${semantics.deploymentTarget}) has no codeScope, so suss cannot tell whether code in this runtime reads its declared environment variables. ${whyUnplaced(runtime)}`,
    severity: "info",
  };
}

/**
 * Why nothing placed this runtime, based on what it does declare. For a
 * unit that gives an image or an entry point, the template advice would
 * send the reader somewhere with nothing to change.
 */
function whyUnplaced(runtime: BehavioralSummary): string {
  const contract = readRuntimeContractMetadata(runtime);
  if (contract?.image !== undefined) {
    return `It runs the image ${contract.image}, which is built outside this repository, so suss doesn't know which code is its own.`;
  }
  if (contract?.entryPoint !== undefined) {
    return `Its entry point is ${contract.entryPoint}, which doesn't match any module in this run. Extracting the code the deployment packages would place it.`;
  }
  return "Add Metadata.SussCodeScope to the resource, or give it a SAM CodeUri, so its environment can be paired with the code that reads it.";
}
