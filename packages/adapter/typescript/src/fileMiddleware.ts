/**
 * fileMiddleware.ts: the function a file exports for the framework to
 * run in front of the routes beside that file, as Next.js runs the one
 * in `proxy.ts`.
 *
 * No code registers such a function, so each file route is matched with
 * it by where the two files are and by the matcher the file exports. A
 * route it covers gets a reference to it, and composition puts what it
 * sends beside the route's own responses. A file with no function suss
 * can follow leaves a reference to nothing and a gap, so a reader knows
 * that the route may send more than the summary says.
 */

import path from "node:path";

import { recordFileDependency } from "./depTracking.js";
import { moduleOpsFor } from "./discovery/declared.js";
import { discoverFileConventions } from "./discovery/fileConvention.js";
import { askedOnce } from "./readOnce.js";
import { matcherWrittenIn } from "./servedBeside.js";
import { pathToRegexpSource } from "./servedPatterns.js";

import type { UnfollowedCall, WrapperReference } from "@suss/behavioral-ir";
import type { FileMiddleware, PatternPack } from "@suss/extractor";
import type { Project, SourceFile } from "ts-morph";
import type { DiscoveredUnit } from "./discovery/shared.js";
import type { ResolutionStore } from "./facts/store.js";

/** What a file route has in front of it. */
export interface InFrontOfRoute {
  /** Outermost first. */
  references: WrapperReference[];
  /** Set when suss couldn't follow the file's export to a function. */
  unfollowed?: UnfollowedCall;
}

/** The route a request is for, and where its file is. */
export interface FileRoute {
  /** The directory its path is measured from. */
  directory: string;
  /** What the convention calls that directory, `app` for Next.js's `app/api/items/route.ts`. */
  root: string;
  /** Its path, with parameters as `{id}`, `{rest+}` and `{rest*}`. */
  path: string;
}

export interface FileMiddlewareReader {
  inFrontOf(route: FileRoute, pack: PatternPack): InFrontOfRoute | null;
  /**
   * The functions a middleware file exports, outermost first, or null
   * when the pack reads no function from a file with that name.
   */
  functionsOf(
    file: string,
    pack: PatternPack,
  ): readonly WrapperReference[] | null;
}

type Runs = "always" | "never" | { maybe: string };

/** One middleware file, read once however many routes it covers. */
interface ReadFile extends InFrontOfRoute {
  runsFor: (routePath: string) => Runs;
}

interface Declared {
  match: Parameters<typeof discoverFileConventions>[1] & {
    runsInFrontOf: FileMiddleware;
  };
  kind: string;
}

export function createFileMiddlewareReader(
  project: Project,
  resolution: ResolutionStore,
): FileMiddlewareReader {
  const answers = new Map<string, () => ReadFile>();
  const read = (file: string, declared: Declared): ReadFile =>
    askedOnce(answers, file, () =>
      readMiddlewareFile(file, declared, project, resolution),
    );
  const host = project.getFileSystem();
  const exists = (file: string): boolean =>
    project.getSourceFile(file) !== undefined || host.fileExistsSync(file);
  return {
    inFrontOf(route, pack) {
      for (const declared of middlewareDeclaredBy(pack)) {
        const { runsInFrontOf } = declared.match;
        if (!runsInFrontOf.directories.includes(route.root)) {
          continue;
        }
        for (const name of runsInFrontOf.files) {
          const file = path.join(path.dirname(route.directory), name);
          // A file that isn't there is recorded too, since adding it later
          // changes this route.
          recordFileDependency(file);
          if (exists(file)) {
            return placedOn(route, read(file, declared));
          }
        }
      }
      return null;
    },
    functionsOf(file, pack) {
      const name = path.basename(file);
      const declared = middlewareDeclaredBy(pack).find(({ match }) =>
        match.runsInFrontOf.files.includes(name),
      );
      return declared === undefined ? null : read(file, declared).references;
    },
  };
}

function middlewareDeclaredBy(pack: PatternPack): Declared[] {
  return pack.discovery.flatMap(({ kind, match }) =>
    match.type === "fileConvention" && match.runsInFrontOf !== undefined
      ? [{ kind, match: { ...match, runsInFrontOf: match.runsInFrontOf } }]
      : [],
  );
}

function placedOn(route: FileRoute, file: ReadFile): InFrontOfRoute | null {
  const runs = file.runsFor(route.path);
  if (runs === "never") {
    return null;
  }
  const { references, unfollowed } = file;
  return {
    references:
      runs === "always"
        ? references
        : references.map((one) => ({ ...one, mayNotRun: runs.maybe })),
    ...(unfollowed === undefined ? {} : { unfollowed }),
  };
}

function readMiddlewareFile(
  file: string,
  { match, kind }: Declared,
  project: Project,
  resolution: ResolutionStore,
): ReadFile {
  recordFileDependency(file);
  const sourceFile = project.getSourceFile(file);
  const references =
    sourceFile === undefined
      ? []
      : referencesTo(
          discoverFileConventions(sourceFile, match, kind, resolution),
        );
  const name = path.basename(file);
  return {
    runsFor: runsForPathsIn(sourceFile, match.runsInFrontOf, name, resolution),
    ...(references.length > 0
      ? { references }
      : {
          references: [
            { file, name: match.exportNames[0] ?? "default", unresolved: true },
          ],
          unfollowed: {
            callee: name,
            reason: "unreadBeforeRoute",
            wrapperKind: "middleware file",
          },
        }),
  };
}

/** The function the file exports, inside whatever wrappers its export is written with. */
function referencesTo(units: readonly DiscoveredUnit[]): WrapperReference[] {
  const unit = units.find((one) => one.factoryContinuation === undefined);
  if (unit === undefined || unit.func === null) {
    return [];
  }
  return [
    ...(unit.routeWrappers ?? []),
    { file: unit.func.getSourceFile().getFilePath(), name: unit.name },
  ];
}

function runsForPathsIn(
  sourceFile: SourceFile | undefined,
  { matcher }: FileMiddleware,
  name: string,
  resolution: ResolutionStore,
): (routePath: string) => Runs {
  const written =
    sourceFile === undefined
      ? "unread"
      : matcherWrittenIn(moduleOpsFor(sourceFile, resolution), matcher);
  if (written === "none") {
    return () => "always";
  }
  const spelled = `\`${matcher.export}.${matcher.property}\` in ${name}`;
  const unread = { maybe: `suss couldn't read ${spelled}` };
  if (written === "unread") {
    return () => unread;
  }
  const patterns = written.map(({ source, asksMore }) => ({
    asksMore,
    pattern: source === null ? null : patternOf(source),
  }));
  return (routePath) => {
    const requests = pathsServedAt(routePath);
    const covers = (asksMore: boolean) => (request: string) =>
      patterns.some(
        (one) => one.asksMore === asksMore && one.pattern?.test(request),
      );
    if (requests.every(covers(false))) {
      return "always";
    }
    if (patterns.some((one) => one.pattern === null)) {
      return unread;
    }
    if (requests.some(covers(true))) {
      return {
        maybe: `${spelled} also tests the request's headers, cookies, query or host on this route`,
      };
    }
    return requests.some(covers(false))
      ? {
          maybe: `${spelled} covers some of this route's paths and not others`,
        }
      : "never";
  };
}

function patternOf(source: string): RegExp | null {
  const pattern = pathToRegexpSource(source);
  if (pattern === null) {
    return null;
  }
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

/** What a parameter is filled with to try a matcher: a word, a number and an id. */
const EXAMPLES = ["example", "42", "3f2b9c1e-7a4d-4c55-9d2e-0b6f1a8c7e10"];

const CATCH_ALL = /\/\{[^{}]*[+*]\}/;

/**
 * Example requests a route serves, which a matcher either covers all of,
 * some of or none of. A path with no parameters is its own only example.
 */
function pathsServedAt(routePath: string): string[] {
  const catchAll = CATCH_ALL.exec(routePath)?.[0];
  const filled = (value: string, segments: number): string =>
    routePath
      .replace(CATCH_ALL, `/${value}`.repeat(segments))
      .replace(/\{[^{}]*\}/g, value) || "/";
  const lengths =
    catchAll === undefined ? [1] : catchAll.endsWith("*}") ? [0, 1, 2] : [1, 2];
  return [
    ...new Set(
      EXAMPLES.flatMap((value) =>
        lengths.map((segments) => filled(value, segments)),
      ),
    ),
  ];
}
