/**
 * One small app per web framework, compared with what the framework
 * itself sent back. `responses.json` has the statuses the running app
 * gave for each request in `requests.json`, and `bugs.json` lists what
 * suss doesn't read yet. suss has to give the routes those two files add
 * up to, and `check` can't report anything about the app's own client,
 * which handles every status, unless `bugs.json` lists that too.
 *
 * Only the `responses` script runs an app. The comparison reads files.
 */

import fs from "node:fs";
import path from "node:path";

import { changesKind, rowProblems, whatEntrySays } from "./compare.js";
import { readJson } from "./expectations.js";

import type { RowChange } from "./expectations.js";
import type { LanguageRunner } from "./languages.js";
import type { ConformanceRow } from "./rows.js";

/** `app.json`: how suss reads the app, and how the script runs it. */
export interface AppConfig extends LanguageRunner {
  readonly install: "npm";
  /** The command that starts the app on the port in `PORT`. */
  readonly start: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** The packages whose versions the responses depend on. */
  readonly versions: readonly string[];
}

/** One request, and the route that takes it, such as `GET /books/{}`. */
export interface RouteRequest {
  readonly route: string;
  /** Needed for a `*` route, which takes every method. */
  readonly method?: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export interface RouteResponses {
  readonly method: string;
  readonly path: string;
  readonly statuses: number[];
}

export interface Responses {
  readonly versions: Readonly<Record<string, string>>;
  readonly routes: readonly RouteResponses[];
}

export interface FrameworkBug extends RowChange {
  /** What suss reads wrongly, or doesn't read, and what the framework does. */
  readonly bug: string;
}

export interface FrameworkApp {
  readonly name: string;
  readonly dir: string;
  readonly config: AppConfig;
  readonly requests: readonly RouteRequest[];
  readonly responses: Responses;
  readonly bugs: readonly FrameworkBug[];
}

export const FRAMEWORKS_DIR = path.resolve(
  import.meta.dirname,
  "../frameworks",
);

export function sourceDir(app: FrameworkApp): string {
  return path.join(app.dir, "app");
}

export function readFrameworkApp(dir: string): FrameworkApp {
  const file = (name: string) => path.join(dir, name);
  return {
    name: path.basename(dir),
    dir,
    config: JSON.parse(fs.readFileSync(file("app.json"), "utf8")) as AppConfig,
    requests: readJson<{ requests: RouteRequest[] }>(file("requests.json"), {
      requests: [],
    }).requests,
    responses: readJson<Responses>(file("responses.json"), {
      versions: {},
      routes: [],
    }),
    bugs: readJson<{ bugs: FrameworkBug[] }>(file("bugs.json"), { bugs: [] })
      .bugs,
  };
}

export function readFrameworkApps(root: string): FrameworkApp[] {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readFrameworkApp(path.join(root, entry.name)))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

const LITERAL_CHARACTERS = /[.*+?^$()|[\]\\]/g;

/** Whether a URL or a client's path can go to a route's path, where `{}` is any text. */
export function pathFits(routePath: string, url: string): boolean {
  const [pathname = ""] = url.split("?");
  const pattern = routePath
    .split("{}")
    .map((literal) => literal.replace(LITERAL_CHARACTERS, "\\$&"))
    .join(".+");
  return new RegExp(`^${pattern}$`).test(pathname);
}

/**
 * How the rows suss gave differ from the routes in `responses.json`, or,
 * for findings, from an empty list, once each entry in `bugs.json` has
 * made its change.
 */
export function frameworkProblems(
  app: FrameworkApp,
  kind: "route" | "finding",
  rows: readonly ConformanceRow[],
): string[] {
  const sent: ConformanceRow[] = app.responses.routes.map((route) => ({
    kind: "route",
    ...route,
  }));
  return rowProblems(
    sent.filter((row) => row.kind === kind),
    app.bugs.filter((entry) => changesKind(entry, kind)),
    rows.filter((row) => row.kind === kind),
    {
      outOfDate: (entry) =>
        `bugs.json lists this bug, and suss now reads the app as if it were fixed: ${entry.bug} Take the entry out.`,
      idle: (entry) =>
        `An entry in bugs.json changes nothing, because its row is not in responses.json or already reads that way: ${whatEntrySays(entry)}`,
    },
  );
}

/** The routes in `responses.json` that no client call suss read goes to. `check` can't say anything about those. */
export function routesNotCalled(
  app: FrameworkApp,
  calls: ReadonlyArray<{ method: string; path: string }>,
): string[] {
  return app.responses.routes
    .filter(
      (route) =>
        !calls.some(
          (call) =>
            (route.method === "*" || route.method === call.method) &&
            pathFits(route.path, call.path),
        ),
    )
    .map((route) => `${route.method} ${route.path}`);
}

/** The routes `requests.json` has and `responses.json` lacks, or the other way round. */
export function routesOutOfStep(app: FrameworkApp): string[] {
  const requested = new Set(app.requests.map((request) => request.route));
  const recorded = new Set(
    app.responses.routes.map((route) => `${route.method} ${route.path}`),
  );
  return [
    ...[...requested].filter((route) => !recorded.has(route)),
    ...[...recorded].filter((route) => !requested.has(route)),
  ].sort();
}

const HOW_TO_RECORD = "npm run -w @suss/conformance responses";

/** The message a failing comparison prints above its lines. */
export function frameworkHeading(app: FrameworkApp, kind: string): string {
  const about = Object.entries(app.responses.versions)
    .map(([name, version]) => `${name} ${version}`)
    .join(", ");
  return `suss gives ${kind} rows for frameworks/${app.name} other than the ones responses.json (${about}) and bugs.json add up to. What suss gets wrong goes in bugs.json until it is fixed. If the app can send a status responses.json lacks, add the request that gets it to requests.json and run \`${HOW_TO_RECORD} ${app.name}\`.`;
}

/** The message for an app whose recorded responses are for other requests. */
export function outOfStepHeading(app: FrameworkApp): string {
  return `requests.json and responses.json of frameworks/${app.name} have different routes. Run \`${HOW_TO_RECORD} ${app.name}\`.`;
}
