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

/**
 * Which paths get a slash in front when they're written without one below
 * a mount. Hono puts one in front of every path. Express compares a route
 * with the rest of the URL, which starts with a slash, so there only a path
 * that starts with a wildcard can match. Left out, a prefix and a path are
 * joined as they're written, as Fastify does.
 */
export type SlashBefore = "everyPath" | "wildcard";

const GETS_SLASH: Readonly<Record<SlashBefore, (path: string) => boolean>> = {
  everyPath: () => true,
  // Express 5 writes `{*rest}` for a wildcard that may match nothing.
  wildcard: (path) => /^\{?\*/.test(path),
};

export interface MountEdge {
  parentId: string;
  /** Null when the mount writes a prefix that doesn't come to one string. */
  prefix: string | null;
  /** The framework's rule for this prefix, and for the paths written on the child. */
  slashBefore?: SlashBefore;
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
  /** The rule to join a path written on the router with, from the mounts of the router itself. */
  slashBefore?: SlashBefore;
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
export function joinMountedPath(
  prefix: string,
  path: string,
  slashBefore?: SlashBefore,
): string {
  if (path === "" || path.startsWith("/")) {
    return withoutLastSlash(prefix) + path;
  }

  const slash =
    prefix.endsWith("/") ||
    (slashBefore !== undefined && GETS_SLASH[slashBefore](path));
  return slash ? `${withoutLastSlash(prefix)}/${path}` : prefix + path;
}

function withoutLastSlash(prefix: string): string {
  return prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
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
  for (const { parentId, prefix, slashBefore, doubt = null } of own) {
    const parent = pathsOf(edges, memo, parentId, visiting);
    unread ||= parent.unread || prefix === null;
    if (prefix === null) {
      continue;
    }

    for (const parentPath of parent.paths) {
      const path = joinMountedPath(parentPath, prefix, slashBefore);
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
  const slashBefore = own.find((edge) => edge.slashBefore)?.slashBefore;
  const result: MountedPaths = {
    paths: kept.map(([path]) => path),
    unread: unread || composed.size > PATHS_CAP,
    ...(slashBefore !== undefined ? { slashBefore } : {}),
    ...(doubted.length > 0 ? { doubts: new Map(doubted) } : {}),
  };
  memo.set(childId, result);
  return result;
}
