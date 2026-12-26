/**
 * One small app per framework, compared with what the framework itself
 * does when it runs. `responses/` records the runtime output for each
 * request in `requests.json`, and `bugs.json` lists what suss doesn't
 * read yet.
 *
 * An app is run and read once for each major version of its framework
 * that `app.json` lists, and each version is a `FrameworkApp` here. Only
 * the `responses` script runs an app. The comparison reads files.
 */

import fs from "node:fs";
import path from "node:path";

import { channelsPair } from "@suss/ir-core";

import { changesKind, rowProblems, whatEntrySays } from "./compare.js";
import { expectedRows, readJson } from "./expectations.js";

import type { RowChange } from "./expectations.js";
import type { LanguageRunner } from "./languages.js";
import type {
  AccessRow,
  ConformanceRow,
  EndRow,
  FailureRow,
  FindingRow,
  ResolverOutcome,
  ResultRow,
} from "./rows.js";

/** `app.json`: how suss reads the app, and how the script runs it. */
export interface AppConfig extends LanguageRunner {
  readonly protocol?: "http" | "graphql" | "queue" | "store";
  readonly endpoint?: string;
  readonly redis?: boolean;
  /** Any part of the framework's runtime behavior the recording harness does not cover. */
  readonly note?: string;
  readonly install: "npm" | "pip" | "bundler" | "go";
  /** The command that starts the app on the port in `PORT`. */
  readonly start: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** The packages whose exact versions are recorded with the responses. */
  readonly packages: readonly string[];
  /** The major versions of the framework the app is read for. */
  readonly versions: readonly string[];
  /** Findings `check` is expected to report when suss reads the app without bugs. */
  readonly expectedFindings?: readonly (FindingRow & OnVersions)[];
  /** Whether `check` also compares the app with the document `contractOf` writes. */
  readonly contract?: true;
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
  /** Sent as it's written, such as a body that no parser accepts. */
  readonly text?: string;
  /** When true, the route is expected not to be served (404), and is recorded under `unserved`. */
  readonly unserved?: true;
  /** When true, the app's code doesn't settle whether the route sends this status, and it's recorded under `mayAlso`. */
  readonly mayAlso?: true;
}

export interface GraphqlRequest extends OnVersions {
  readonly field: string;
  /** Path in `data` and `errors[].path`, `[fieldName]` when left out. */
  readonly at?: ReadonlyArray<string | number>;
  readonly query: string;
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly url?: string;
}

/** One call of a unit in a queue app or a store app. */
export interface QueueRequest extends OnVersions {
  /** In a store app, the unit's name the way its summary has it, such as `CreateOrderJob#perform`. */
  readonly producer: string;
  readonly args?: readonly unknown[];
  readonly url?: string;
  /** In a queue app, says that the producer runs and no job goes out. */
  readonly sendsNothing?: true;
}

export type AppRequest = RouteRequest | GraphqlRequest | QueueRequest;

export function isGraphqlRequest(
  request: AppRequest,
): request is GraphqlRequest {
  return "field" in request;
}

export function isQueueRequest(request: AppRequest): request is QueueRequest {
  return "producer" in request;
}

/** Whether an app is compared by the statuses a library may send, which most apps leave out. */
export function recordsMayAlso(app: FrameworkApp): boolean {
  return app.requests.some(
    (request) => "mayAlso" in request && request.mayAlso === true,
  );
}

export interface RouteResponses {
  readonly method: string;
  readonly path: string;
  readonly statuses: number[];
  readonly mayAlso?: number[];
}

export interface ResolverResponses {
  readonly type: string;
  readonly field: string;
  readonly args: string[];
  /** Left out when no probe request covered this resolver. */
  readonly outcomes?: ResolverOutcome[];
  readonly errors?: string[];
  /** Left out when no probe selected `__typename` on this resolver. */
  readonly types?: string[];
}

export interface SendResponses {
  readonly messageBus: string;
  readonly producer: string;
  readonly channel: string;
  readonly job?: string;
  readonly payload: string[];
  /** Whether the unit sends the job each time it runs. Store apps alone have this. */
  readonly sent?: "always" | "sometimes";
}

export interface WorkerResponses {
  readonly messageBus: string;
  readonly channel: string;
  readonly handler: string;
  readonly receives: string[];
}

export interface Responses {
  /** The exact version of each package in `app.json`. */
  readonly packages: Readonly<Record<string, string>>;
  /** Broker version or stand-in used while recording a queue app. */
  readonly broker?: string;
  readonly routes: readonly RouteResponses[];
  /** Routes that `requests.json` probes as unserved (expected to respond 404). */
  readonly unserved?: readonly RouteResponses[];
  readonly resolvers?: readonly ResolverResponses[];
  readonly sends?: readonly SendResponses[];
  /** Producers of a queue app that ran and sent no job. */
  readonly sendsNothing?: readonly string[];
  readonly workers?: readonly WorkerResponses[];
  /** What the workers of a queue app got from the results of other jobs. */
  readonly results?: ReadonlyArray<Omit<ResultRow, "kind">>;
  /** What the units of a store app did to its tables. */
  readonly accesses?: ReadonlyArray<Omit<AccessRow, "kind">>;
  /** How the units of a store app ended. */
  readonly ends?: ReadonlyArray<Omit<EndRow, "kind">>;
  /** What the job library did about the errors of a store app's jobs. */
  readonly failures?: ReadonlyArray<Omit<FailureRow, "kind">>;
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
  readonly requests: readonly AppRequest[];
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
 * Files in `runtime/` are copied only when `includeRuntimeOnly` is true
 * (when recording against the live server), never when handing source to suss.
 */
export function copySource(
  app: FrameworkApp,
  to: string,
  options: { readonly includeRuntimeOnly?: boolean } = {},
): void {
  fs.cpSync(path.join(app.dir, "app"), to, { recursive: true });
  const own = path.join(app.dir, `app-${app.version}`);
  if (fs.existsSync(own)) {
    fs.cpSync(own, to, { recursive: true });
  }
  if (options.includeRuntimeOnly === true) {
    const runtime = path.join(app.dir, "runtime");
    if (fs.existsSync(runtime)) {
      fs.cpSync(runtime, to, { recursive: true });
    }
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
  const { requests } = readJson<{ requests: AppRequest[] }>(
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

/** Every folder that has an `app.json`. The forms in `passed-app/` have a comparison of their own. */
export function readFrameworkApps(root: string): FrameworkApp[] {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(path.join(root, name, "app.json")))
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

export const GRAPHQL_FRAMEWORK_ROWS = [
  "resolver",
  "operation",
  "finding",
] as const;

export const QUEUE_FRAMEWORK_ROWS = [
  "send",
  "worker",
  "result",
  "finding",
] as const;

export const STORE_FRAMEWORK_ROWS = [
  "access",
  "end",
  "failure",
  "send",
  "finding",
] as const;

export type FrameworkRow =
  | (typeof FRAMEWORK_ROWS)[number]
  | (typeof GRAPHQL_FRAMEWORK_ROWS)[number]
  | (typeof QUEUE_FRAMEWORK_ROWS)[number]
  | (typeof STORE_FRAMEWORK_ROWS)[number];

export function frameworkRowsFor(app: FrameworkApp): readonly FrameworkRow[] {
  if (app.config.protocol === "graphql") {
    return GRAPHQL_FRAMEWORK_ROWS;
  }

  if (app.config.protocol === "queue") {
    return QUEUE_FRAMEWORK_ROWS;
  }

  if (app.config.protocol === "store") {
    return STORE_FRAMEWORK_ROWS;
  }

  return FRAMEWORK_ROWS;
}

const GRAPHQL_ROOT_TYPES = new Set(["Query", "Mutation", "Subscription"]);

function hasGraphqlConsumerPack(app: FrameworkApp): boolean {
  return app.config.packs.some(
    (pack) => pack === "apollo-client" || pack.startsWith("apollo-client="),
  );
}

/**
 * For Celery and Sidekiq, suss records a send without the queue declared on
 * the job/task class (`packages/ir-core/README.md`). A send whose recorded
 * `queue#subject` matches a declared worker went to the default declared queue
 * and is compared by bare subject; a send to another queue is a per-call
 * override and keeps its prefix.
 */
function expectedSendChannel(
  channel: string,
  workerChannels: ReadonlySet<string>,
): string {
  const hash = channel.indexOf("#");
  if (hash !== -1 && workerChannels.has(channel)) {
    return channel.slice(hash + 1);
  }
  return channel;
}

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
  resolver: (app) =>
    (app.responses.resolvers ?? []).map(
      ({ outcomes, errors, types, ...resolver }) => ({
        kind: "resolver",
        ...resolver,
        ...(outcomes === undefined ? {} : { outcomes, errors: errors ?? [] }),
        ...(types === undefined ? {} : { types }),
      }),
    ),
  operation: (app) =>
    hasGraphqlConsumerPack(app)
      ? (app.responses.resolvers ?? [])
          .filter(
            (resolver) =>
              resolver.outcomes !== undefined &&
              GRAPHQL_ROOT_TYPES.has(resolver.type),
          )
          .map(({ type, field }) => ({ kind: "operation", type, field }))
      : [],
  send: (app) => {
    const workerChannels = new Set(
      (app.responses.workers ?? []).map((worker) => worker.channel),
    );
    return (app.responses.sends ?? []).map(({ job, channel, ...send }) => ({
      kind: "send",
      ...send,
      channel: expectedSendChannel(channel, workerChannels),
      ...(job === undefined ? {} : { job }),
    }));
  },
  worker: (app) =>
    (app.responses.workers ?? []).map((worker) => ({
      kind: "worker",
      ...worker,
    })),
  result: (app) =>
    (app.responses.results ?? []).map((result) => ({
      kind: "result",
      ...result,
    })),
  access: (app) =>
    (app.responses.accesses ?? []).map((access) => ({
      kind: "access",
      ...access,
    })),
  end: (app) =>
    (app.responses.ends ?? []).map((end) => ({ kind: "end", ...end })),
  failure: (app) =>
    (app.responses.failures ?? []).map((failure) => ({
      kind: "failure",
      ...failure,
    })),
  finding: (app) =>
    (app.config.expectedFindings ?? [])
      .filter(isFor(app.version))
      .map(({ versions: _, ...finding }) => finding),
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
 * client when suss reads both sides at the same path, and pairs a
 * GraphQL operation when a client operation and a root resolver meet.
 */
export function expectedRun(app: FrameworkApp): string[] {
  if (app.config.protocol === "graphql") {
    const operations = new Set(
      expectedRows(
        WITHOUT_BUGS.operation(app),
        bugsAbout(app, "operation"),
      ).rows.flatMap((row) =>
        row.kind === "operation" ? [`${row.type}.${row.field}`] : [],
      ),
    );
    if (operations.size === 0) {
      return ["nothingPaired"];
    }

    const { rows } = expectedRows(
      WITHOUT_BUGS.resolver(app),
      bugsAbout(app, "resolver"),
    );
    return rows.some(
      (row) =>
        row.kind === "resolver" && operations.has(`${row.type}.${row.field}`),
    )
      ? []
      : ["nothingPaired"];
  }

  if (app.config.protocol === "queue") {
    const sends = expectedRows(
      WITHOUT_BUGS.send(app),
      bugsAbout(app, "send"),
    ).rows;
    const workers = expectedRows(
      WITHOUT_BUGS.worker(app),
      bugsAbout(app, "worker"),
    ).rows;
    const paired = sends.some(
      (send) =>
        send.kind === "send" &&
        send.channel !== "unread" &&
        workers.some(
          (worker) =>
            worker.kind === "worker" &&
            worker.channel !== "unread" &&
            channelsPair(send.channel, worker.channel),
        ),
    );
    return paired ? [] : ["nothingPaired"];
  }

  const called = new Set(routesIn(app, "call"));
  return routesIn(app, "route").some((route) => called.has(route))
    ? []
    : ["nothingPaired"];
}

/** On GraphQL resolvers, drops `outcomes`/`errors` when unprobed and `types` when no probe selected `__typename`. */
function comparableActualRows(
  app: FrameworkApp,
  kind: FrameworkRow,
  rows: readonly ConformanceRow[],
): ConformanceRow[] {
  const ofKind = rows.filter((row) => row.kind === kind);
  if (kind === "resolver") {
    const resolvers = app.responses.resolvers ?? [];
    const unrecorded = new Set(
      resolvers
        .filter((resolver) => resolver.outcomes === undefined)
        .map((resolver) => `${resolver.type}.${resolver.field}`),
    );
    const typed = new Set(
      resolvers
        .filter((resolver) => resolver.types !== undefined)
        .map((resolver) => `${resolver.type}.${resolver.field}`),
    );
    return ofKind.map((row) => {
      if (row.kind !== "resolver") {
        return row;
      }

      const key = `${row.type}.${row.field}`;
      const { outcomes, errors, types, ...base } = row;
      return {
        ...base,
        ...(unrecorded.has(key) ? {} : { outcomes, errors }),
        ...(typed.has(key) ? { types: types ?? [] } : {}),
      };
    });
  }

  return ofKind;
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
    comparableActualRows(app, kind, rows),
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
  const routes = WITHOUT_BUGS.call(app).filter(
    (row): row is Extract<ConformanceRow, { kind: "call" }> =>
      row.kind === "call",
  );
  const fitsDirect = (
    row: { method: string; path: string },
    call: { method: string; path: string },
  ) =>
    (row.method === "*" || row.method === call.method) &&
    pathFits(row.path, call.path);
  const fallbackCalls = calls.filter(
    (call) => !routes.some((row) => fitsDirect(row, call)),
  );
  return routes.filter(
    (row) =>
      calls.some((call) => fitsDirect(row, call)) ||
      fallbackCalls.some(
        (call) =>
          (row.method === "*" || row.method === call.method) &&
          pathFits(call.path, row.path),
      ),
  );
}

function inOneListOnly(
  requested: readonly string[],
  recorded: readonly string[],
): string[] {
  return [
    ...new Set([
      ...requested.filter((one) => !recorded.includes(one)),
      ...recorded.filter((one) => !requested.includes(one)),
    ]),
  ];
}

/** The routes or resolvers that are requested and have no recorded response, or the other way round. */
export function routesOutOfStep(app: FrameworkApp): string[] {
  if (app.config.protocol === "graphql") {
    const requested = new Set(
      app.requests.filter(isGraphqlRequest).map((request) => request.field),
    );
    const resolvers = app.responses.resolvers ?? [];
    const probed = new Set(
      resolvers
        .filter((resolver) => resolver.outcomes !== undefined)
        .map((resolver) => `${resolver.type}.${resolver.field}`),
    );
    const unrecorded = resolvers
      .filter(
        (resolver) =>
          resolver.type !== "Subscription" && resolver.outcomes === undefined,
      )
      .map((resolver) => `${resolver.type}.${resolver.field}`);
    return sortedOutOfStep([
      ...[...requested].filter((field) => !probed.has(field)),
      ...[...probed].filter((field) => !requested.has(field)),
      ...unrecorded,
    ]);
  }

  if (app.config.protocol === "queue") {
    const requests = app.requests.filter(isQueueRequest);
    return sortedOutOfStep([
      ...inOneListOnly(
        requests.filter((one) => !one.sendsNothing).map((one) => one.producer),
        (app.responses.sends ?? []).map((send) => send.producer),
      ),
      ...inOneListOnly(
        requests.filter((one) => one.sendsNothing).map((one) => one.producer),
        app.responses.sendsNothing ?? [],
      ),
    ]);
  }

  if (app.config.protocol === "store") {
    const requested = new Set(
      app.requests.filter(isQueueRequest).map((request) => request.producer),
    );
    const ended = new Set((app.responses.ends ?? []).map((end) => end.unit));
    return sortedOutOfStep([
      ...[...requested].filter((unit) => !ended.has(unit)),
      ...[...ended].filter((unit) => !requested.has(unit)),
    ]);
  }

  const httpRequests = app.requests.filter(
    (request): request is RouteRequest =>
      !isGraphqlRequest(request) && !isQueueRequest(request),
  );
  const requested = new Set(
    httpRequests
      .filter((request) => request.unserved !== true)
      .map((request) => request.route),
  );
  const sent = new Set(
    app.responses.routes.map((route) => `${route.method} ${route.path}`),
  );
  const requestedUnserved = new Set(
    httpRequests
      .filter((request) => request.unserved === true)
      .map((request) => request.route),
  );
  const recordedUnserved = app.responses.unserved ?? [];
  const sentUnserved = new Set(
    recordedUnserved.map((route) => `${route.method} ${route.path}`),
  );
  const wrongUnservedStatus = recordedUnserved
    .filter((route) => route.statuses.length !== 1 || route.statuses[0] !== 404)
    .map(
      (route) =>
        `unserved ${route.method} ${route.path} (${route.statuses.join(", ")})`,
    );
  return sortedOutOfStep([
    ...[...requested].filter((route) => !sent.has(route)),
    ...[...sent].filter((route) => !requested.has(route)),
    ...[...requestedUnserved]
      .filter((route) => !sentUnserved.has(route))
      .map((route) => `unserved ${route}`),
    ...[...sentUnserved]
      .filter((route) => !requestedUnserved.has(route))
      .map((route) => `unserved ${route}`),
    ...wrongUnservedStatus,
  ]);
}

/** An OpenAPI document with every route in the recorded responses, and the unserved ones too. */
export function contractOf(app: FrameworkApp): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of [
    ...app.responses.routes,
    ...(app.responses.unserved ?? []),
  ]) {
    let parameters = 0;
    const template = route.path.replaceAll("{}", () => {
      parameters += 1;
      return `{part${parameters}}`;
    });
    paths[template] = {
      ...paths[template],
      [route.method.toLowerCase()]: {
        responses: Object.fromEntries(
          route.statuses.map((status) => [status, { description: "" }]),
        ),
      },
    };
  }

  return {
    openapi: "3.0.3",
    info: { title: app.name, version: "1.0.0" },
    paths,
  };
}

/** The operations of that document that `check` has to report as unimplemented, and no others. */
export function unimplementedOperations(app: FrameworkApp): string[] {
  return (app.responses.unserved ?? [])
    .map((route) => `${route.method} ${route.path}`)
    .sort();
}

function sortedOutOfStep(items: readonly string[]): string[] {
  return [...new Set(items)].sort();
}

function recorded(app: FrameworkApp): string {
  return `responses/${app.version}.json`;
}

function howToRecord(app: FrameworkApp): string {
  return `\`npm run -w @suss/conformance responses ${app.name}\``;
}

export function frameworkHeading(app: FrameworkApp, kind: string): string {
  return `suss gives ${kind} rows for frameworks/${app.name} other than the ones ${recorded(app)} and bugs.json add up to. What suss gets wrong goes in bugs.json until it is fixed. If the app can send a status ${recorded(app)} lacks, add the request that gets it to requests.json and run ${howToRecord(app)}.`;
}

export function outOfStepHeading(app: FrameworkApp): string {
  return `requests.json and ${recorded(app)} of frameworks/${app.name} have different routes. Run ${howToRecord(app)}.`;
}
