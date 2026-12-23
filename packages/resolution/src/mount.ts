/**
 * Mount composition, shared between adapters. An adapter states one
 * edge per mount call, however its language spells the call: Express's
 * `app.use(prefix, router)`, FastAPI's `app.include_router(router,
 * prefix=...)`. This module composes those edges into the full
 * prefixes a child's routes are served under.
 *
 * The composition is a function over the edge set rather than a
 * datalog rule because a rule head cannot build a new atom, and a
 * path-concatenating closure would not terminate on a mount cycle:
 * the string grows on every round. Here a cycle leaves a path unread.
 */

export interface MountEdge {
  parentId: string;
  /** Null when the mount writes a prefix that doesn't come to one string. */
  prefix: string | null;
  /** Why the prefix may be wrong, when the adapter worked it out from a guess. */
  doubt?: string;
}

/** Every mount edge, keyed by the mounted child. */
export type MountEdges = ReadonlyMap<string, readonly MountEdge[]>;

/** The prefixes a router's routes are served under. */
export interface MountedPaths {
  /** Each full prefix that reads, once each, in the order the mounts are stated. */
  paths: readonly string[];
  /** Whether the router is also mounted somewhere whose full prefix doesn't read. */
  unread: boolean;
  /** Why a path may be wrong, for each one that every chain of mounts reaches through a doubt. */
  doubts?: ReadonlyMap<string, string>;
}

/** Past this many prefixes for one router, the rest count as unread. */
const PATHS_CAP = 64;

const UNMOUNTED: MountedPaths = { paths: [""], unread: false };
const UNREAD: MountedPaths = { paths: [], unread: true };

/**
 * Join a mount prefix onto a path. A prefix loses its last slash unless
 * the path is written without one, so "/v1/" and "a" give "/v1/a".
 */
export function joinMountedPath(prefix: string, path: string): string {
  if (path !== "" && !path.startsWith("/") && prefix.endsWith("/")) {
    return prefix + path;
  }

  const trimmed = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return trimmed === "" ? path : trimmed + path;
}

/**
 * Every full prefix the child's mount chains compose to. An unmounted
 * child composes to the empty prefix. A cycle, a prefix that doesn't
 * read, and an ancestor with either one leave `unread` set, beside
 * whatever the child's other mounts compose to.
 */
export function mountedPathsOf(
  edges: MountEdges,
  childId: string,
): MountedPaths {
  return pathsOf(edges, new Map(), childId, new Set());
}

function pathsOf(
  edges: MountEdges,
  memo: Map<string, MountedPaths>,
  childId: string,
  visiting: Set<string>,
): MountedPaths {
  const cached = memo.get(childId);
  if (cached !== undefined) {
    return cached;
  }

  // Not remembered, since the child's other mounts are still being read.
  if (visiting.has(childId)) {
    return UNREAD;
  }

  const own = edges.get(childId);
  if (own === undefined || own.length === 0) {
    return UNMOUNTED;
  }

  visiting.add(childId);
  const composed = new Map<string, string | null>();
  let unread = false;
  for (const { parentId, prefix, doubt = null } of own) {
    const parent = pathsOf(edges, memo, parentId, visiting);
    unread ||= parent.unread || prefix === null;
    if (prefix === null) {
      continue;
    }

    for (const parentPath of parent.paths) {
      const path = joinMountedPath(parentPath, prefix);
      const why = parent.doubts?.get(parentPath) ?? doubt;
      // One chain with no doubt in it is enough to be sure of the path.
      composed.set(path, composed.get(path) === null ? null : why);
    }
  }
  visiting.delete(childId);

  const kept = [...composed].slice(0, PATHS_CAP);
  const doubted = kept.flatMap(([path, why]): [string, string][] =>
    why === null ? [] : [[path, why]],
  );
  const result: MountedPaths = {
    paths: kept.map(([path]) => path),
    unread: unread || composed.size > PATHS_CAP,
    ...(doubted.length > 0 ? { doubts: new Map(doubted) } : {}),
  };
  memo.set(childId, result);
  return result;
}
