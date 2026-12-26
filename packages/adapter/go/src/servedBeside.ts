/**
 * What a Go library serves beside the routes its route table reads,
 * written on every route its pack recognized. The checker reports a call
 * to a missing route only in a service whose routes all have this, so
 * what is listed here is what keeps a call from being reported.
 *
 * A mount the table could not follow serves every path under its own. A
 * static directory does too, and any path under a group, whose prefix
 * the scan here doesn't see. A fallback, such as gin's `NoRoute`, may
 * serve any path. All three are served where their router's routes are,
 * so a fallback on a router mounted under `/api` serves under `/api`.
 */

import { factValueOps } from "@suss/recognize/ops";

import { factSourceOf, goNodeAt } from "./factSource.js";
import { goModuleOps } from "./pack.js";
import { isUnserved, servedAt } from "./routerPlaces.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { CallOps, RouteSet, RouteTableDeclaration } from "@suss/extractor";
import type { RegisteredByImport } from "./libraryRouters.js";
import type { GoPackFile } from "./pack.js";
import type { RouterPlace } from "./routerPlaces.js";

/** What a pack says its library serves beside its routes. */
export interface GoServedBesideWords {
  /** Methods called on a router that serve any path no route matches, as gin's `NoRoute` and chi's `NotFound` do. */
  readonly fallbacks?: readonly string[];
  /** Methods called on a router that serve static files or a directory, each with the argument its path is at and `exact` when it serves only that path. */
  readonly statics?: Readonly<
    Record<string, { readonly at: number; readonly exact?: boolean }>
  >;
}

export interface ServedBesideContext {
  readonly words: GoServedBesideWords;
  readonly table: RouteTableDeclaration;
  readonly db: Database;
  /** A path the library writes, read the way its routes' paths are. */
  readonly readPath: (path: string) => string;
  /** Where the router a call builds is served. */
  readonly placesOf: (router: string) => readonly RouterPlace[];
}

/** The outermost router each router the table went into is under, by the calls that build them. */
type RootBySite = ReadonlyMap<string, string>;

/** What one route table's library serves beside the routes it read. */
export function servedBesideOf(
  set: RouteSet,
  files: readonly GoPackFile[],
  context: ServedBesideContext,
): ServedBesideEntry[] {
  const roots = rootsBySite(set);
  return [
    ...unfollowedEntries(set, roots, context),
    ...files.flatMap((file) => registeredEntries(file, roots, context)),
  ];
}

/**
 * What imported packages register on the library's own router, once for
 * each path that router is served under. An entry with no path would
 * cover every call to the service, so where the path isn't known the
 * entry has the one the package registers.
 */
export function importedEntries(
  byImport: readonly RegisteredByImport[],
  context: Pick<ServedBesideContext, "readPath"> & {
    readonly shownPath: (file: string) => string;
    /** Where the router an import registers on is served. */
    readonly placesOf: (one: RegisteredByImport) => readonly RouterPlace[];
  },
): ServedBesideEntry[] {
  const entries = byImport.flatMap((one): ServedBesideEntry[] => {
    const { file, line, written } = one;
    const path = context.readPath(one.path);
    const where = { file: context.shownPath(file), line, written };
    return entriesIn({ by: "mount", path }, context.placesOf(one), where).map(
      (entry) =>
        entry.path === undefined ? { by: "mount", path, ...where } : entry,
    );
  });
  const byPath = new Map<string, ServedBesideEntry>();
  for (const entry of entries) {
    const key = `${entry.written} ${entry.path}`;
    byPath.set(key, byPath.get(key) ?? entry);
  }
  return [...byPath.values()];
}

function rootsBySite(set: RouteSet): RootBySite {
  const paths = [...set.outcomes, ...set.gaps].map((one) =>
    "through" in one ? (one.through ?? []) : [],
  );
  return new Map(
    paths.flatMap(([root, ...inner]) => {
      const site = root?.site?.() ?? null;
      return site === null
        ? []
        : [
            ...inner.map((call) => [call.site?.() ?? "", site] as const),
            [site, site] as const,
          ];
    }),
  );
}

/** Each mount the table could not follow, and each entry it could not read. */
function unfollowedEntries(
  set: RouteSet,
  roots: RootBySite,
  context: ServedBesideContext,
): ServedBesideEntry[] {
  return set.gaps.flatMap((gap) => {
    const mount = gap.kind === "unread" ? gap.mount : undefined;
    const line = mount === undefined ? 1 : lineOf(mount.call, context.db);
    const where = { file: gap.file, line, written: gap.name };
    if (gap.kind !== "unread") {
      return [{ by: "unread" as const, ...where }];
    }
    const [built] = gap.through ?? [];
    const path =
      gap.at === undefined
        ? EVERYTHING
        : context.readPath(everythingUnder(gap.at));
    return entriesAt(
      { by: "mount", path },
      roots.get(built?.site?.() ?? "") ?? null,
      where,
      context,
    );
  });
}

interface WrittenAt {
  readonly file: string;
  readonly line: number;
  readonly written: string;
}

/** The path of an entry that may serve anything its router is reached with. */
const EVERYTHING = "/*";

/**
 * An entry at each place its router is served, or as registered when the
 * router isn't one the table read. One left with every path has no path,
 * since which of them it serves isn't known.
 */
function entriesAt(
  registered: Pick<ServedBesideEntry, "by" | "methods"> & {
    readonly path: string;
  },
  root: string | null,
  where: WrittenAt,
  context: Pick<ServedBesideContext, "placesOf">,
): ServedBesideEntry[] {
  const places: readonly RouterPlace[] =
    root === null ? [{ steps: [], inTests: false }] : context.placesOf(root);
  return entriesIn(registered, places, where);
}

/** The entries at the places something in the program may reach. */
function entriesIn(
  { by, path: own, methods = ["*"] }: Parameters<typeof entriesAt>[0],
  places: readonly RouterPlace[],
  where: WrittenAt,
): ServedBesideEntry[] {
  const inUse = places.filter((place) => !place.inTests && !isUnserved(place));
  return inUse.flatMap((place): ServedBesideEntry[] => {
    if (place.unread !== undefined) {
      return [{ by: "unread", ...where }];
    }
    const served = methods.flatMap((method) => {
      const at = servedAt({ path: own, method }, place);
      return "unreached" in at ? [] : [at];
    });
    const [first] = served;
    if (first === undefined) {
      return [];
    }
    if (first.path === null || first.path === EVERYTHING) {
      return [{ by: "unread", ...where }];
    }
    const taken = served.map(({ method }) => method);
    return [
      {
        by,
        path: first.path,
        ...(taken.includes("*") ? {} : { methods: taken }),
        ...where,
      },
    ];
  });
}

/** The fallbacks and static directories one file registers on a router of the table's library. */
function registeredEntries(
  file: GoPackFile,
  roots: RootBySite,
  context: ServedBesideContext,
): ServedBesideEntry[] {
  const { fallbacks = [], statics = {} } = context.words;
  const methods = [...fallbacks, ...Object.keys(statics)];
  const from = context.table.from ?? [];
  const text = file.parsed.root.text;
  if (
    file.parsed.testCode !== null ||
    !file.parsed.imports.some((one) => from.includes(one.path)) ||
    !methods.some((method) => text.includes(`.${method}(`))
  ) {
    return [];
  }
  return goModuleOps(file.parsed, context.db)
    .calls("file")
    .filter(
      (call) =>
        methods.includes(call.method() ?? "") &&
        maybeOnRouter(call, from, context.db),
    )
    .flatMap((call) => {
      const method = call.method() ?? "";
      const where = {
        file: file.displayPath,
        line: lineOf(call, context.db),
        written: call.calleeText(),
      };
      const on = routerBehind(call, roots);
      if (fallbacks.includes(method)) {
        const anything = { by: "mount" as const, path: EVERYTHING };
        return entriesAt(anything, on?.root ?? null, where, context);
      }
      const staticAt = statics[method];
      return staticAt === undefined
        ? []
        : staticEntries(call, staticAt, on, where, context);
    });
}

/** The router an entry is made on, once any groups and calls that hand the router back are gone through. */
interface RouterBehind {
  /** The outermost router it is under. */
  readonly root: string;
  /** Whether the entry is made on that router itself, so nothing is in front of the entry's path. */
  readonly isRoot: boolean;
}

function routerBehind(call: CallOps, roots: RootBySite): RouterBehind | null {
  const passed = new Set<string>();
  let on = call.receiver();
  while (on !== null) {
    const site = on.site?.() ?? "";
    if (passed.has(site)) {
      return null;
    }
    const root = roots.get(site);
    if (root !== undefined) {
      return { root, isRoot: root === site && passed.size === 0 };
    }
    passed.add(site);
    on = on.receiver();
  }
  return null;
}

/**
 * Whether a call may be made on one of the library's routers. It isn't
 * when it is made on a package, as `http.NotFound(w, r)` is, when it runs
 * a function of the project's, or when what it is made on is declared as
 * another library's type. A receiver suss can't place counts, since a
 * fallback left out would let a call it serves be reported.
 */
function maybeOnRouter(
  call: CallOps,
  from: readonly string[],
  db: Database,
): boolean {
  const callee = db.lookup("call", 0, call.site?.() ?? "")[0]?.[1];
  const receiver =
    callee === undefined
      ? undefined
      : db.lookup("readsProperty", 0, String(callee))[0]?.[1];
  if (
    receiver === undefined ||
    db.lookup("imports", 0, String(receiver)).length > 0
  ) {
    return false;
  }
  const source = factSourceOf(db);
  const runs = factValueOps(String(callee), source).function?.() ?? null;
  const type = source.declaredTypeOf(String(receiver));
  const isLibrarys =
    source.valueTypedAs?.(String(receiver), {
      origin: "typed",
      importedFrom: from,
    }) === true;
  return runs === null && (type?.type !== "qualified_type" || isLibrarys);
}

/** A static directory serves for GET and HEAD, under its prefix when the outermost router registers it and anywhere under that router otherwise. */
function staticEntries(
  call: CallOps,
  spec: { readonly at: number; readonly exact?: boolean },
  on: RouterBehind | null,
  where: WrittenAt,
  context: ServedBesideContext,
): ServedBesideEntry[] {
  const prefix = call.valueAt(spec.at)?.text() ?? null;
  const path =
    prefix === null || on === null || !on.isRoot
      ? EVERYTHING
      : context.readPath(
          spec.exact === true
            ? exactStaticPath(prefix)
            : everythingUnder(prefix),
        );
  const methods = ["GET", "HEAD"];
  return entriesAt(
    { by: "static", path, methods },
    on?.root ?? null,
    where,
    context,
  );
}

function lineOf(call: CallOps, db: Database): number {
  const site = call.site?.() ?? null;
  const node = site === null ? null : goNodeAt(db, site);
  return node === null ? 1 : node.startPosition.row + 1;
}

function rootedPath(written: string): string {
  // A prefix that starts with a hole starts with the deployment's base.
  return /^($|[/{])/.test(written) ? written : `/${written}`;
}

function exactStaticPath(written: string): string {
  return written === "" ? "/" : rootedPath(written);
}

/** Every path under a prefix, as a route path whose last segment takes the rest. */
function everythingUnder(prefix: string): string {
  const trimmed = prefix.replace(/\/+$/, "");
  return `${rootedPath(trimmed)}/*`;
}
