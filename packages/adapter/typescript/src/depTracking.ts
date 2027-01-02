/**
 * depTracking.ts: which other files went into a file's summaries.
 *
 * The per-file cache serves a file's summaries back without walking
 * it, so it has to know when another file's content shaped them. The
 * mechanisms that cross files are spread across the walk, discovery
 * and the resolution store, and threading a recorder through every
 * signature would touch all of them. Extraction is synchronous and
 * single-threaded, so an ambient recorder works: the walk pushes a
 * sink for the file it is on, and any code that reads another file
 * reports it to whichever sink is active. No sink active means no
 * caller is collecting, which is what `--no-cache` runs get.
 */

import { Reads } from "./reads.js";

import type { HandedInParameter } from "@suss/extractor";
import type { RouteCall } from "./discovery/routeCalls.js";
import type { WrapperAnswer } from "./discovery/wrapperAnswers.js";

/** A function by its offset key, and which of its parameters the platform fills. */
export interface HandedInTo {
  key: string;
  parameters: readonly HandedInParameter[];
}

export interface DependencySink {
  /** What was read along the way, up to now. */
  reads: Reads;
  /** Absolute paths of the other files read, and a `callersOf` for each file whose callers were looked for. Collected on each use. */
  readonly files: ReadonlySet<string>;
  /** See `Reads.hookThrew`. */
  readonly hookThrew: boolean;
  /** Mount prefixes consumed, by mounted router node id, "" included. */
  mountPrefixes: Map<string, string>;
  /** Units this walk claimed, for a partial run to replay. */
  claims: { key: string; pack: string }[];
  /** Functions this walk found the platform fills parameters of, for a partial run to state again. */
  handedIn: HandedInTo[];
  /** What this walk was told about the middleware around each unit. */
  wrapperAnswers: WrapperAnswer[];
  /** Registration helpers this walk matched a call to, for a partial run to replay. */
  helpers: { pack: string; helper: string }[];
  /** The calls this walk read routes from. */
  routeCalls: RouteCall[];
}

export function createDependencySink(): DependencySink {
  return {
    reads: new Reads(),
    get files() {
      return this.reads.files();
    },
    get hookThrew() {
      return this.reads.hookThrew;
    },
    mountPrefixes: new Map(),
    claims: [],
    handedIn: [],
    wrapperAnswers: [],
    helpers: [],
    routeCalls: [],
  };
}

let activeSink: DependencySink | null = null;

/** Whether an extraction run is currently collecting cross-file read dependencies. */
export function isTrackingReads(): boolean {
  return activeSink !== null;
}

export function withDependencySink<T>(sink: DependencySink, fn: () => T): T {
  const previous = activeSink;
  activeSink = sink;
  try {
    return fn();
  } finally {
    activeSink = previous;
  }
}

/**
 * Run `fn` and give back what it read, which still goes to whichever sink
 * is active, so work that is not repeated can report it again.
 */
export function withReadsNoted<T>(fn: () => T): { value: T; reads: Reads } {
  const outer = activeSink;
  const sink = outer ?? createDependencySink();
  const readBefore = sink.reads;
  const reads = new Reads();
  sink.reads = reads;
  activeSink = sink;
  try {
    return { value: fn(), reads };
  } finally {
    activeSink = outer;
    sink.reads = readBefore;
    // Also when an error cut the work short, since it had read them.
    readBefore.again(reads);
  }
}

/** Reports what something kept was read from, for work that uses it. */
export function recordReads(kept: Reads): void {
  activeSink?.reads.again(kept);
}

export function recordFileDependency(filePath: string): void {
  activeSink?.reads.file(filePath);
}

const CALLERS_OF = "callers of:";

/**
 * What a result depends on when it came from looking for the callers of a
 * file's functions or the subclasses of its classes. It goes among the
 * files a result was read from. A file that starts to import this one can
 * change the result, though nothing the result was read from has changed.
 */
export function callersOf(filePath: string): string {
  return CALLERS_OF + filePath;
}

/** Reports that the work under way looked for a file's callers. */
export function recordCallerSearch(filePath: string): void {
  recordFileDependency(callersOf(filePath));
}

/** The file whose callers a dependency is about, or null for a dependency on a file's own text. */
export function fileWithCallers(dependency: string): string | null {
  return dependency.startsWith(CALLERS_OF)
    ? dependency.slice(CALLERS_OF.length)
    : null;
}

const IMPORTERS_OF = "importers of:";

/**
 * Reports that the work under way looked for a file importing `module`,
 * such as one that patches a library, and found none. The first file to
 * import it changes the result.
 */
export function recordImporterSearch(module: string): void {
  recordFileDependency(IMPORTERS_OF + module);
}

/** The module whose importers a dependency is about, or null for any other dependency. */
export function moduleSearchedFor(dependency: string): string | null {
  return dependency.startsWith(IMPORTERS_OF)
    ? dependency.slice(IMPORTERS_OF.length)
    : null;
}

const LISTING_OF = "listing of:";

/**
 * Reports that the work under way read a folder listing matching `glob`,
 * such as a package's source folder expanded for a pattern export. A file
 * added or removed under that folder changes the result.
 */
export function recordListingDependency(glob: string): void {
  recordFileDependency(LISTING_OF + glob);
}

/** The glob whose listing a dependency is about, or null for any other dependency. */
export function listingOf(dependency: string): string | null {
  return dependency.startsWith(LISTING_OF)
    ? dependency.slice(LISTING_OF.length)
    : null;
}

const NOTHING_HANDED_IN = "no parameter filled by the platform";

/**
 * Reports that the work under way asked what the platform hands in while
 * no unit read so far took anything from it. The first unit that does can
 * change the result.
 */
export function recordNothingHandedIn(): void {
  recordFileDependency(NOTHING_HANDED_IN);
}

/** Whether a result was read while the platform filled no parameter. */
export function reliesOnNothingHandedIn(
  dependencies: readonly string[],
): boolean {
  return dependencies.includes(NOTHING_HANDED_IN);
}

export function recordMountPrefix(childId: string, prefix: string): void {
  activeSink?.mountPrefixes.set(childId, prefix);
}

export function recordUnitClaim(key: string, pack: string): void {
  activeSink?.claims.push({ key, pack });
}

export function recordHandedIn(handed: HandedInTo): void {
  activeSink?.handedIn.push(handed);
}

export function recordWrapperAnswer(answer: WrapperAnswer): void {
  activeSink?.wrapperAnswers.push(answer);
}

export function recordHelperMatch(pack: string, helper: string): void {
  activeSink?.helpers.push({ pack, helper });
}

export function recordRouteCall(call: RouteCall): void {
  activeSink?.routeCalls.push(call);
}

export function recordHookThrow(): void {
  activeSink?.reads.hookThrow();
}
