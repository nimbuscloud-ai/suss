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

export interface DependencySink {
  /** Absolute paths of the other files read along the way. */
  files: Set<string>;
  /** Mount prefixes consumed, by mounted router node id, "" included. */
  mountPrefixes: Map<string, string>;
  /** Units this walk claimed, for a partial run to replay. */
  claims: { key: string; pack: string }[];
  /** Registration helpers this walk matched a call to, for a partial run to replay. */
  helpers: { pack: string; helper: string }[];
  /** Whether a pack's hook threw along the way, which keeps a later run from serving the result. */
  hookThrew: boolean;
}

export function createDependencySink(): DependencySink {
  return {
    files: new Set(),
    mountPrefixes: new Map(),
    claims: [],
    helpers: [],
    hookThrew: false,
  };
}

let activeSink: DependencySink | null = null;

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
 * Run `fn` and give back the files it read and whether a hook threw, which
 * still go to whichever sink is active, so work that is not repeated can
 * report them again.
 */
export function withReadsNoted<T>(fn: () => T): {
  value: T;
  files: string[];
  hookThrew: boolean;
} {
  const outer = activeSink;
  const noted = createDependencySink();
  activeSink = noted;
  let value: T;
  try {
    value = fn();
  } finally {
    activeSink = outer;
    // An error can cut the work short after a hook threw in it.
    if (noted.hookThrew) {
      recordHookThrow();
    }
  }
  if (outer !== null) {
    for (const filePath of noted.files) {
      outer.files.add(filePath);
    }
    for (const [childId, prefix] of noted.mountPrefixes) {
      outer.mountPrefixes.set(childId, prefix);
    }
    outer.claims.push(...noted.claims);
    outer.helpers.push(...noted.helpers);
  }
  return { value, files: [...noted.files], hookThrew: noted.hookThrew };
}

export function recordFileDependency(filePath: string): void {
  activeSink?.files.add(filePath);
}

export function recordMountPrefix(childId: string, prefix: string): void {
  activeSink?.mountPrefixes.set(childId, prefix);
}

export function recordUnitClaim(key: string, pack: string): void {
  activeSink?.claims.push({ key, pack });
}

export function recordHelperMatch(pack: string, helper: string): void {
  activeSink?.helpers.push({ pack, helper });
}

export function recordHookThrow(): void {
  if (activeSink !== null) {
    activeSink.hookThrew = true;
  }
}
