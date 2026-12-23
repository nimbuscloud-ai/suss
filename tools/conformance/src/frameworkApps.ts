/**
 * One small app per web framework, compared with what the framework
 * itself sent back. `responses/` has the statuses the running app gave
 * for each request in `requests.json`, and `bugs.json` lists what suss
 * doesn't read yet. suss has to give the routes those two add up to, and
 * `check` can't report anything about the app's own client, which
 * handles every status, unless `bugs.json` lists that too.
 *
 * An app is run and read once for each major version of its framework
 * that `app.json` lists, and each version is a `FrameworkApp` here. Only
 * the `responses` script runs an app. The comparison reads files.
 */

import fs from "node:fs";
import path from "node:path";

import { changesKind, rowProblems, whatEntrySays } from "./compare.js";
import { expectedRows, readJson } from "./expectations.js";

import type { RowChange } from "./expectations.js";
import type { LanguageRunner } from "./languages.js";
import type { ConformanceRow } from "./rows.js";

/** `app.json`: how suss reads the app, and how the script runs it. */
export interface AppConfig extends LanguageRunner {
  readonly install: "npm" | "pip" | "bundler";
  /** The command that starts the app on the port in `PORT`. */
  readonly start: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** The packages whose exact versions are recorded with the responses. */
  readonly packages: readonly string[];
  /** The major versions of the framework the app is read for. */
  readonly versions: readonly string[];
}

/** What a request or a bug can be limited to. */
interface OnVersions {
  /** Left out when it is about every version of the app. */
  readonly versions?: readonly string[];
}

/** One request, and the route that takes it, such as `GET /books/{}`. */
export interface RouteRequest extends OnVersions {
  readonly route: string;
  /** Needed for a `*` route, which takes every method. */
  readonly method?: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Sent as JSON. */
  readonly body?: unknown;
  /** Sent as the fields of a form. */
  readonly form?: Readonly<Record<string, string>>;
}

export interface RouteResponses {
  readonly method: string;
  readonly path: string;
  readonly statuses: number[];
}

export interface Responses {
  /** The exact version of each package in `app.json`. */
  readonly packages: Readonly<Record<string, string>>;
  readonly routes: readonly RouteResponses[];
}

export interface FrameworkBug extends RowChange, OnVersions {
  /** What suss reads wrongly, or doesn't read, and what the framework does. */
  readonly bug: string;
}

/** One app on one version of its framework. */
export interface FrameworkApp {
  readonly name: string;
  readonly version: string;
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

/**
 * Writes the app's source for its version into a folder: `app/`, and
 * over it the files in `app-<version>/`, which are the ones that version
 * needs in another form. The manifest is always one of them.
 */
export function copySource(app: FrameworkApp, to: string): void {
  fs.cpSync(path.join(app.dir, "app"), to, { recursive: true });
  const own = path.join(app.dir, `app-${app.version}`);
  if (fs.existsSync(own)) {
    fs.cpSync(own, to, { recursive: true });
  }
}

export function responsesFile(app: FrameworkApp): string {
  return path.join(app.dir, "responses", `${app.version}.json`);
}

function isFor(version: string): (one: OnVersions) => boolean {
  return (one) => one.versions === undefined || one.versions.includes(version);
}

/** The app once for each version it lists. */
export function readFrameworkApp(dir: string): FrameworkApp[] {
  const file = (name: string) => path.join(dir, name);
  const config = JSON.parse(
    fs.readFileSync(file("app.json"), "utf8"),
  ) as AppConfig;
  const { requests } = readJson<{ requests: RouteRequest[] }>(
    file("requests.json"),
    { requests: [] },
  );
  const { bugs } = readJson<{ bugs: FrameworkBug[] }>(file("bugs.json"), {
    bugs: [],
  });
  return config.versions.map((version) => {
    const app = {
      name: path.basename(dir),
      version,
      dir,
      config,
      requests: requests.filter(isFor(version)),
      responses: { packages: {}, routes: [] },
      bugs: bugs.filter(isFor(version)),
    };
    return {
      ...app,
      responses: readJson<Responses>(responsesFile(app), app.responses),
    };
  });
}

export function readFrameworkApps(root: string): FrameworkApp[] {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .flatMap((name) => readFrameworkApp(path.join(root, name)));
}

/** The text as a pattern that matches it and nothing else. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
}

/**
 * Whether a URL or a client's path can go to a route's path, where `{}`
 * is any text. suss leaves the slash off the end of a path, so a URL
 * can have one the route doesn't.
 */
export function pathFits(routePath: string, url: string): boolean {
  const [pathname = ""] = url.split("?");
  const pattern = routePath.split("{}").map(escapeRegExp).join(".+");
  return new RegExp(`^${pattern}/?$`).test(pathname);
}

/** The rows a framework app is compared by. */
export const FRAMEWORK_ROWS = ["route", "call", "finding"] as const;

type FrameworkRow = (typeof FRAMEWORK_ROWS)[number];

/** The rows of an app that suss reads without a mistake. */
const WITHOUT_BUGS: Record<
  FrameworkRow,
  (app: FrameworkApp) => ConformanceRow[]
> = {
  route: (app) =>
    app.responses.routes.map((route) => ({ kind: "route", ...route })),
  call: (app) =>
    app.responses.routes.map(({ method, path: served }) => ({
      kind: "call",
      method,
      path: served,
    })),
  finding: () => [],
};

function bugsAbout(app: FrameworkApp, kind: FrameworkRow): FrameworkBug[] {
  return app.bugs.filter((entry) => changesKind(entry, kind));
}

/** `GET /books/{}` for each route the app has, or the client calls, with the bugs in it. */
function routesIn(app: FrameworkApp, kind: "route" | "call"): string[] {
  const { rows } = expectedRows(WITHOUT_BUGS[kind](app), bugsAbout(app, kind));
  return rows.flatMap((row) =>
    row.kind === "route" || row.kind === "call"
      ? [`${row.method} ${row.path}`]
      : [],
  );
}

/**
 * What `check` says about the run itself. It pairs a route with the
 * client when suss reads both sides at the same path.
 */
export function expectedRun(app: FrameworkApp): string[] {
  const called = new Set(routesIn(app, "call"));
  return routesIn(app, "route").some((route) => called.has(route))
    ? []
    : ["nothingPaired"];
}

/**
 * How the rows suss gave differ from the ones it would give without a
 * mistake, once each entry in `bugs.json` has made its change.
 */
export function frameworkProblems(
  app: FrameworkApp,
  kind: FrameworkRow,
  rows: readonly ConformanceRow[],
): string[] {
  return rowProblems(
    WITHOUT_BUGS[kind](app),
    bugsAbout(app, kind),
    rows.filter((row) => row.kind === kind),
    {
      outOfDate: (entry) =>
        `bugs.json lists this bug, and suss now reads the app as if it were fixed: ${entry.bug} Take the entry out, or limit it to the versions that still have the bug.`,
      idle: (entry) =>
        `An entry in bugs.json changes nothing, because its row is not in ${recorded(app)} or already reads that way: ${whatEntrySays(entry)}`,
    },
  );
}

/** A row for each recorded route that a client call suss read goes to. */
export function calledRows(
  app: FrameworkApp,
  calls: ReadonlyArray<{ method: string; path: string }>,
): ConformanceRow[] {
  return WITHOUT_BUGS.call(app).filter(
    (row) =>
      row.kind === "call" &&
      calls.some(
        (call) =>
          (row.method === "*" || row.method === call.method) &&
          pathFits(row.path, call.path),
      ),
  );
}

/** The routes that are requested and have no recorded response, or the other way round. */
export function routesOutOfStep(app: FrameworkApp): string[] {
  const requested = new Set(app.requests.map((request) => request.route));
  const sent = new Set(
    app.responses.routes.map((route) => `${route.method} ${route.path}`),
  );
  return [
    ...[...requested].filter((route) => !sent.has(route)),
    ...[...sent].filter((route) => !requested.has(route)),
  ].sort();
}

function recorded(app: FrameworkApp): string {
  return `responses/${app.version}.json`;
}

function howToRecord(app: FrameworkApp): string {
  return `\`npm run -w @suss/conformance responses ${app.name}\``;
}

/** The message a failing comparison prints above its lines. */
export function frameworkHeading(app: FrameworkApp, kind: string): string {
  return `suss gives ${kind} rows for frameworks/${app.name} other than the ones ${recorded(app)} and bugs.json add up to. What suss gets wrong goes in bugs.json until it is fixed. If the app can send a status ${recorded(app)} lacks, add the request that gets it to requests.json and run ${howToRecord(app)}.`;
}

/** The message for an app whose recorded responses are for other requests. */
export function outOfStepHeading(app: FrameworkApp): string {
  return `requests.json and ${recorded(app)} of frameworks/${app.name} have different routes. Run ${howToRecord(app)}.`;
}
