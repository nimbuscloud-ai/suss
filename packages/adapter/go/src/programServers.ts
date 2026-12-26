/**
 * Every server production code starts, and the program each one is in,
 * for telling where each program's own copy of net/http's default
 * ServeMux is served. A server started in a helper is one server for each
 * caller, since `serve(nil)` in one program and `serve(mux)` in another
 * serve different things.
 */

import { handlerlessServers, nothingIn } from "./bareServers.js";
import { nodeKey } from "./facts/names.js";
import { fileOfKey, isSetAgain } from "./handlerReads.js";
import { importsOf } from "./nameUses.js";
import {
  handedToServe,
  isServingName,
  placeAt,
  placesThrough,
  stepBehind,
} from "./routerPlaces.js";
import { functionRun } from "./routerTypes.js";

import type { Database } from "@suss/datalog";
import type { Bareness } from "./bareServers.js";
import type { HandlerReading, ReadAt } from "./handlerReads.js";
import type { LostAt } from "./lostRouters.js";
import type { NameUses } from "./nameUses.js";
import type { GoPackFile, GoRoutePattern } from "./pack.js";
import type { PlaceStep, RouterPlace } from "./routerPlaces.js";
import type { GoRouterTypes } from "./routerTypes.js";

/** One server, with what it does for the library's own router. */
export interface ServerSeen {
  /** The file that starts it, and the files its handler comes through. A program has the server when it is built with all of them. */
  readonly files: readonly string[];
  /** What starts it and where, for a reason that points at it. */
  readonly startedAt: LostAt;
  /** Where it serves the library's own router. */
  readonly places: readonly RouterPlace[];
  readonly bare: Bareness;
  /** The server itself, for an entry that says suss can't tell what it serves. */
  readonly step: PlaceStep;
  /** The step through it, when suss couldn't follow its handler. */
  readonly unfollowed: PlaceStep | null;
}

/** How many callers a handler is followed back through. */
const DEPTH = 8;

/** A call that starts a server with the router it is made on, as gin's `r.Run(":80")` does. */
export interface LibraryServer {
  readonly file: string;
  readonly site: string;
  readonly written: string;
}

/** Every server that production code starts, with what each does for the router `shared`. */
export function serversSeen(
  files: readonly GoPackFile[],
  shared: string,
  fromLibraries: readonly LibraryServer[],
  reading: HandlerReading,
): ServerSeen[] {
  const production = files.filter((file) => file.parsed.testCode === null);
  const byRoot = new Map(
    production.map(({ parsed }) => [parsed.root.id, parsed.path]),
  );
  const given = handedToServe(files, reading).flatMap((one) =>
    eachCaller(one.handler, [fileOfKey(one.site)], byRoot, reading).map(
      ({ handler, files }): ServerSeen => {
        const { places, unfollowed } = placesThrough(
          { ...one, handler },
          reading,
        );
        return {
          files,
          startedAt: startOf(one.written, one.site, reading.db),
          places: places.flatMap(([router, place]) =>
            router === shared ? [place] : [],
          ),
          bare: nothingIn(handler, reading),
          step: stepBehind(one, reading),
          unfollowed,
        };
      },
    ),
  );
  return [
    ...given,
    ...handlerlessServers(production, reading).map(({ file, site, bare }) => ({
      files: [file],
      startedAt: startOf("http.Server", site, reading.db),
      places: [],
      bare,
      step: stepBehind({ written: "http.Server", site }, reading),
      unfollowed: null,
    })),
    ...fromLibraries.map(({ file, site, written }) => ({
      files: [file],
      startedAt: startOf(written, site, reading.db),
      places: [],
      bare: "no" as const,
      step: stepBehind({ written, site }, reading),
      unfollowed: null,
    })),
  ];
}

function startOf(written: string, site: string, db: Database): LostAt {
  return { what: `\`${written}\``, at: placeAt(site, db) };
}

interface HandlerFrom {
  readonly handler: ReadAt;
  readonly files: readonly string[];
}

/** A handler as each caller writes it, when it is a parameter, with the files it comes through. */
function eachCaller(
  handler: ReadAt,
  through: readonly string[],
  byRoot: ReadonlyMap<number, string>,
  reading: HandlerReading,
): HandlerFrom[] {
  const isParameter =
    handler.node?.type === "identifier" && !isSetAgain(handler);
  const passed =
    isParameter && through.length <= DEPTH
      ? (reading.handed?.(handler.value) ?? [])
      : [];
  const from = passed.flatMap((one) => {
    const file = byRoot.get(one.node?.tree.rootNode.id ?? -1);
    return file === undefined ? [] : [{ handler: one, file }];
  });
  return from.length === 0 || from.length < passed.length
    ? [{ handler, files: through }]
    : from.flatMap(({ handler, file }) =>
        eachCaller(handler, [...through, file], byRoot, reading),
      );
}

/** The servers a library's own router starts, by the methods its pack says start one. */
export function libraryServers(
  patterns: readonly Pick<GoRoutePattern, "startsServer">[],
  uses: NameUses,
  types: Pick<GoRouterTypes, "typeOf" | "isRouter">,
): LibraryServer[] {
  const names = new Set(patterns.flatMap((one) => one.startsServer ?? []));
  return [...names].flatMap((name) =>
    (uses.calls.get(name) ?? []).flatMap(({ node, file }) => {
      const callee = node.childForFieldName("function");
      const on = callee?.childForFieldName("operand") ?? null;
      const type = on === null ? null : types.typeOf(on, file.path);
      const site = nodeKey(file.path, node);
      return type === null || !types.isRouter(type)
        ? []
        : [{ file: file.path, site, written: callee?.text ?? name }];
    }),
  );
}

/** The files that call another library as they would net/http and pass it nil, as `graceful.ListenAndServe(":80", nil)` does. It may serve the default ServeMux as net/http would. */
export function filesServingNilElsewhere(
  uses: NameUses,
  db: Database,
): ReadonlySet<string> {
  const calls = [...uses.calls].flatMap(([name, written]) =>
    isServingName(name) ? written : [],
  );
  return new Set(
    calls.flatMap(({ node, file }) => {
      const callee = node.childForFieldName("function");
      const from = importsOf(
        callee?.childForFieldName("operand") ?? null,
        file.path,
        db,
      );
      const passesNil = node
        .childForFieldName("arguments")
        ?.namedChildren.some((one) => one.type === "nil");
      const isOther =
        from.length > 0 &&
        !from.includes("net/http") &&
        functionRun(nodeKey(file.path, node), db) === null;
      return isOther && passesNil === true ? [file.path] : [];
    }),
  );
}
