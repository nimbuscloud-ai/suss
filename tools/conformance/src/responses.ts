/**
 * Runs framework apps and writes down what they send, for the suite to
 * compare suss with:
 *
 *   npm run -w @suss/conformance responses express nextjs
 *
 * For each version of an app it copies the source to a temporary folder,
 * installs the packages there, starts the app, sends every request in
 * `requests.json`, and writes the status each route gave to
 * `responses/`. It needs a network, so CI doesn't run it. Run it when
 * an app or its requests change, and again for a new major version.
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  copySource,
  FRAMEWORKS_DIR,
  isGraphqlRequest,
  isQueueRequest,
  pathFits,
  readFrameworkApp,
  responsesFile,
} from "./frameworkApps.js";
import { INSTALLERS } from "./installers.js";
import { sortedSet } from "./rows.js";
import { sqlAccesses } from "./sqlAccesses.js";
import { accessRows, endRows, withSent } from "./storeApps.js";
import { removeRunDirectory, runDirectory } from "./suss.js";

import type { ChildProcess } from "node:child_process";
import type {
  AppRequest,
  FrameworkApp,
  GraphqlRequest,
  QueueRequest,
  ResolverResponses,
  Responses,
  RouteRequest,
  RouteResponses,
  SendResponses,
  WorkerResponses,
} from "./frameworkApps.js";
import type { FailureRow, ResolverOutcome, ResultRow } from "./rows.js";
import type { SqlAccess } from "./sqlAccesses.js";
import type { UnitRun } from "./storeApps.js";

const HOST = "127.0.0.1";
const START_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 120_000;

// The app runs packages from a public registry, so it gets what it needs
// to start and none of the tokens a shell may have set.
const PASSED_ON = ["PATH", "HOME", "TMPDIR", "LANG", "NODE_OPTIONS"];

function appEnvironment(
  app: FrameworkApp,
  port: number,
  redisPort?: number,
): NodeJS.ProcessEnv {
  const kept = PASSED_ON.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  });
  return {
    ...Object.fromEntries(kept),
    ...app.config.env,
    PORT: String(port),
    ...(redisPort === undefined
      ? {}
      : {
          REDIS_PORT: String(redisPort),
          REDIS_URL: `redis://${HOST}:${redisPort}`,
        }),
  };
}

function findRedisServer(appName: string): { binary: string; version: string } {
  const candidates = [
    "redis-server",
    "/opt/homebrew/bin/redis-server",
    "/usr/local/bin/redis-server",
  ];
  for (const binary of candidates) {
    const check = spawnSync(binary, ["--version"], { encoding: "utf8" });
    if (check.status === 0) {
      const version = /v=([0-9.]+)/.exec(check.stdout)?.[1] ?? "unknown";
      return { binary, version };
    }
  }
  throw new Error(
    `redis-server is not installed or not on PATH. Recording responses for frameworks/${appName} needs Redis; the tests comparing suss with recorded responses do not need Redis.`,
  );
}

interface RunningRedis {
  port: number;
  version: string;
  stop: () => Promise<void>;
}

const STOP_TIMEOUT_MS = 3_000;

async function startRedis(
  appName: string,
  onStart: (cleanup: () => Promise<void>) => void,
): Promise<RunningRedis> {
  const { binary, version } = findRedisServer(appName);
  const port = await freePort();
  const dir = runDirectory(path.join(os.tmpdir(), "suss-redis"), appName);
  const child = spawn(
    binary,
    [
      "--port",
      String(port),
      "--bind",
      HOST,
      "--save",
      "",
      "--appendonly",
      "no",
      "--dir",
      dir,
    ],
    {
      stdio: ["ignore", "ignore", "inherit"],
      detached: true,
    },
  );
  let cleaning: Promise<void> | undefined;
  const cleanup = () => {
    if (cleaning === undefined) {
      cleaning = (async () => {
        await stop(child);
        removeRunDirectory(dir);
      })();
    }
    return cleaning;
  };
  onStart(cleanup);
  try {
    await waitUntilOpen(child, port);
    return { port, version, stop: cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, resolve);
  });
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === "string") {
    throw new Error("The system didn't give a port to listen on.");
  }

  return address.port;
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, HOST);
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** A child that a signal ended has no exit code. */
function hasEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitUntilOpen(child: ChildProcess, port: number): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (hasEnded(child)) {
      throw new Error("The app stopped before it was ready.");
    }

    if (await accepts(port)) {
      return;
    }

    await sleep(200);
  }
  throw new Error(`The app did not listen on ${port} in time.`);
}

const stopPromises = new WeakMap<ChildProcess, Promise<void>>();

/** Stops the app and what it started, escalating to SIGKILL after a time limit. */
function stop(child: ChildProcess): Promise<void> {
  const inFlight = stopPromises.get(child);
  if (inFlight !== undefined) {
    return inFlight;
  }

  const promise = (async () => {
    if (child.pid === undefined || hasEnded(child)) {
      return;
    }

    const pid = child.pid;
    const exited = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      return;
    }
    const timedOut = await Promise.race([
      exited.then(() => false),
      sleep(STOP_TIMEOUT_MS).then(() => true),
    ]);
    if (timedOut && !hasEnded(child)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        return;
      }
      await exited;
    }
  })();
  stopPromises.set(child, promise);
  return promise;
}

function routeOf(request: RouteRequest): { method: string; path: string } {
  const [method = "", routePath = ""] = request.route.split(" ");
  if (!pathFits(routePath, request.url)) {
    throw new Error(`${request.url} does not fit its route, ${request.route}.`);
  }

  if (method === "*" && request.method === undefined) {
    throw new Error(`A request to ${request.route} has to give its method.`);
  }

  return { method, path: routePath };
}

function payloadOf(request: RouteRequest): {
  headers: Record<string, string>;
  body?: string;
} {
  if (request.form !== undefined) {
    return {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(request.form).toString(),
    };
  }

  if (request.body !== undefined) {
    return {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request.body),
    };
  }

  return request.text === undefined
    ? { headers: {} }
    : { headers: {}, body: request.text };
}

async function statusOfRequest(
  request: RouteRequest,
  port: number,
): Promise<number> {
  const { method } = routeOf(request);
  const { headers, ...payload } = payloadOf(request);
  const response = await fetch(`http://${HOST}:${port}${request.url}`, {
    method: request.method ?? method,
    redirect: "manual",
    headers: { ...headers, ...request.headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...payload,
  });
  await response.arrayBuffer();
  return response.status;
}

/** One request at a time, in the order they are written, because an app may keep state. */
async function sendAll(
  app: FrameworkApp,
  port: number,
): Promise<{ routes: RouteResponses[]; unserved: RouteResponses[] }> {
  const byRoute = new Map<string, RouteResponses>();
  const byUnserved = new Map<string, RouteResponses>();
  for (const request of app.requests) {
    if (isGraphqlRequest(request) || isQueueRequest(request)) {
      throw new Error(
        `Request is not an HTTP route request in an HTTP app: ${JSON.stringify(request)}`,
      );
    }

    const status = await statusOfRequest(request, port);
    if (request.unserved === true) {
      if (status !== 404) {
        throw new Error(
          `Unserved route ${request.route} returned ${status} for ${request.url}, expected 404.`,
        );
      }
      const earlier = byUnserved.get(request.route)?.statuses ?? [];
      byUnserved.set(request.route, {
        ...routeOf(request),
        statuses: sortedSet([...earlier, status]),
      });
      console.log(`unserved ${request.route}  ${request.url}  ${status}`);
      continue;
    }

    const earlier = byRoute.get(request.route);
    byRoute.set(request.route, {
      ...routeOf(request),
      statuses: [],
      ...earlier,
      ...withStatus(request, status, earlier),
    });
    console.log(`${request.route}  ${request.url}  ${status}`);
  }
  return { routes: [...byRoute.values()], unserved: [...byUnserved.values()] };
}

/** The column a request's status is recorded in, with that status added. */
function withStatus(
  request: RouteRequest,
  status: number,
  earlier: RouteResponses | undefined,
): Partial<RouteResponses> {
  return request.mayAlso === true
    ? { mayAlso: sortedSet([...(earlier?.mayAlso ?? []), status]) }
    : { statuses: sortedSet([...(earlier?.statuses ?? []), status]) };
}

const INTROSPECTION_QUERY = `
  query SussConformanceIntrospection {
    __schema {
      types {
        kind
        name
        fields(includeDeprecated: true) {
          name
          args {
            name
          }
        }
      }
    }
  }
`;

interface IntrospectedType {
  kind: string;
  name: string;
  fields?: ReadonlyArray<{
    name: string;
    args: ReadonlyArray<{ name: string }>;
  }> | null;
}

interface GraphqlEnvelope {
  data?: Record<string, unknown> | null;
  errors?: ReadonlyArray<{
    message?: string;
    path?: ReadonlyArray<string | number>;
  }>;
}

function sameGraphqlPath(
  a: ReadonlyArray<string | number> | undefined,
  b: ReadonlyArray<string | number>,
): boolean {
  return (
    a !== undefined &&
    a.length === b.length &&
    a.every((segment, index) => segment === b[index])
  );
}

export interface ProbeOutcome {
  outcome: ResolverOutcome;
  error?: string;
  typeNames?: string[];
}

function typeNamesOf(leaf: unknown): string[] {
  if (leaf === null || leaf === undefined || typeof leaf !== "object") {
    return [];
  }

  if (Array.isArray(leaf)) {
    const found: string[] = [];
    for (const item of leaf) {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        const name = (item as Record<string, unknown>).__typename;
        if (typeof name === "string") {
          found.push(name);
        }
      }
    }
    return sortedSet(found);
  }

  const name = (leaf as Record<string, unknown>).__typename;
  return typeof name === "string" ? [name] : [];
}

/**
 * Classifies one GraphQL probe response at `targetPath` and returns the
 * matching error message when it failed. For a non-null field, `null` at
 * an ancestor in `data` with an error at `targetPath` counts as `"error"`.
 */
export function probeOutcomeAtPath(
  envelope: GraphqlEnvelope,
  field: string,
  targetPath: ReadonlyArray<string | number>,
): ProbeOutcome {
  const matchedError = (envelope.errors ?? []).find((err) =>
    sameGraphqlPath(err.path, targetPath),
  );
  if (matchedError !== undefined) {
    return {
      outcome: "error",
      ...(matchedError.message === undefined
        ? {}
        : { error: matchedError.message }),
    };
  }

  if (envelope.data === null || envelope.data === undefined) {
    throw new Error(
      `Probe for ${field} returned no data and no error at ${JSON.stringify(targetPath)}: ${JSON.stringify(envelope.errors ?? [])}`,
    );
  }

  let cursor: unknown = envelope.data;
  for (const segment of targetPath.slice(0, -1)) {
    if (cursor === null || cursor === undefined || typeof cursor !== "object") {
      throw new Error(
        `Probe for ${field} never reached ${JSON.stringify(targetPath)} because an ancestor resolved to null without an error at ${JSON.stringify(targetPath)}.`,
      );
    }
    cursor = (cursor as Record<string | number, unknown>)[segment];
  }

  if (cursor === null || cursor === undefined || typeof cursor !== "object") {
    throw new Error(
      `Probe for ${field} never reached ${JSON.stringify(targetPath)} because its parent resolved to null.`,
    );
  }

  const leafKey = targetPath.at(-1);
  if (leafKey === undefined) {
    throw new Error(`Probe for ${field} has an empty path.`);
  }

  const leaf = (cursor as Record<string | number, unknown>)[leafKey];
  if (leaf === undefined) {
    throw new Error(
      `Probe for ${field} did not select ${JSON.stringify(targetPath)}.`,
    );
  }

  if (leaf === null) {
    return { outcome: "null" };
  }

  const typeNames = typeNamesOf(leaf);
  return {
    outcome: "value",
    ...(typeNames.length === 0 ? {} : { typeNames }),
  };
}

export function outcomeAtPath(
  envelope: GraphqlEnvelope,
  field: string,
  targetPath: ReadonlyArray<string | number>,
): ResolverOutcome {
  return probeOutcomeAtPath(envelope, field, targetPath).outcome;
}

async function postGraphql(
  port: number,
  endpoint: string,
  body: Record<string, unknown>,
  headers: Readonly<Record<string, string>> = {},
): Promise<GraphqlEnvelope> {
  const response = await fetch(`http://${HOST}:${port}${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return (await response.json()) as GraphqlEnvelope;
}

async function fetchSchemaResolvers(port: number): Promise<Set<string>> {
  const response = await fetch(`http://${HOST}:${port}/__suss_resolvers`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `GET /__suss_resolvers exited with status ${response.status}.`,
    );
  }
  const body = (await response.json()) as { resolvers: string[] };
  return new Set(body.resolvers);
}

async function introspectResolvers(
  port: number,
  endpoint: string,
  ownResolvers: ReadonlySet<string>,
): Promise<Map<string, { type: string; field: string; args: string[] }>> {
  const envelope = await postGraphql(port, endpoint, {
    query: INTROSPECTION_QUERY,
  });
  const schema = envelope.data?.__schema as
    | { types?: readonly IntrospectedType[] }
    | undefined;
  if (schema?.types === undefined) {
    throw new Error(
      `Introspection failed at ${endpoint}: ${JSON.stringify(envelope.errors ?? [])}`,
    );
  }

  const byField = new Map<
    string,
    { type: string; field: string; args: string[] }
  >();
  for (const type of schema.types) {
    if (type.kind !== "OBJECT" || type.name.startsWith("__")) {
      continue;
    }

    for (const field of type.fields ?? []) {
      const key = `${type.name}.${field.name}`;
      if (ownResolvers.has(key)) {
        byField.set(key, {
          type: type.name,
          field: field.name,
          args: sortedSet(field.args.map((arg) => arg.name)),
        });
      }
    }
  }

  for (const key of ownResolvers) {
    if (!byField.has(key)) {
      throw new Error(
        `Running schema listed resolver ${key}, which introspection did not return.`,
      );
    }
  }
  return byField;
}

function targetPathOf(request: GraphqlRequest): ReadonlyArray<string | number> {
  if (request.at !== undefined) {
    return request.at;
  }

  const [, fieldName = ""] = request.field.split(".");
  return [fieldName];
}

async function sendAllGraphql(
  app: FrameworkApp,
  port: number,
): Promise<ResolverResponses[]> {
  const defaultEndpoint = app.config.endpoint ?? "/graphql";
  const ownResolvers = await fetchSchemaResolvers(port);
  const schemaFields = await introspectResolvers(
    port,
    defaultEndpoint,
    ownResolvers,
  );
  const outcomesByField = new Map<string, ResolverOutcome[]>();
  const errorsByField = new Map<string, string[]>();
  const typesByField = new Map<string, string[]>();

  for (const request of app.requests) {
    if (!isGraphqlRequest(request)) {
      throw new Error(
        `Request is not a GraphQL probe in a GraphQL app: ${JSON.stringify(request)}`,
      );
    }

    if (!schemaFields.has(request.field)) {
      throw new Error(
        `Request targets ${request.field}, which is not a resolver on the running schema.`,
      );
    }

    const targetPath = targetPathOf(request);
    const envelope = await postGraphql(
      port,
      request.url ?? defaultEndpoint,
      {
        query: request.query,
        ...(request.variables === undefined
          ? {}
          : { variables: request.variables }),
      },
      request.headers,
    );
    const { outcome, error, typeNames } = probeOutcomeAtPath(
      envelope,
      request.field,
      targetPath,
    );
    const earlier = outcomesByField.get(request.field) ?? [];
    outcomesByField.set(request.field, sortedSet([...earlier, outcome]));
    if (error !== undefined) {
      const earlierErrors = errorsByField.get(request.field) ?? [];
      errorsByField.set(request.field, sortedSet([...earlierErrors, error]));
    }
    if (typeNames !== undefined && typeNames.length > 0) {
      const earlierTypes = typesByField.get(request.field) ?? [];
      typesByField.set(
        request.field,
        sortedSet([...earlierTypes, ...typeNames]),
      );
    }
    console.log(
      `${request.field}  ${JSON.stringify(targetPath)}  ${outcome}${error === undefined ? "" : ` (${error})`}${typeNames === undefined ? "" : ` [${typeNames.join(", ")}]`}`,
    );
  }

  return [...schemaFields.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, meta]) => {
      const outcomes = outcomesByField.get(key);
      const errors = errorsByField.get(key);
      const types = typesByField.get(key);
      return {
        ...meta,
        ...(outcomes === undefined ? {} : { outcomes }),
        ...(errors === undefined ? {} : { errors }),
        ...(types === undefined ? {} : { types }),
      };
    });
}

function unitRequest(request: AppRequest): QueueRequest {
  if (!isQueueRequest(request)) {
    throw new Error(
      `Request doesn't give a producer to run: ${JSON.stringify(request)}`,
    );
  }

  return request;
}

/** Runs one unit of a queue or store app, and returns what the app's `serve` file reports about it. */
async function triggerUnit(
  request: QueueRequest,
  port: number,
): Promise<unknown> {
  const response = await fetch(
    `http://${HOST}:${port}${request.url ?? "/__suss_trigger"}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        producer: request.producer,
        args: request.args ?? [],
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(
      `POST /__suss_trigger for ${request.producer} exited with status ${response.status}: ${await response.text()}`,
    );
  }
  return response.json();
}

/** Adds the sends of one request. Requests that send the same job share an entry with the payload fields of both. */
function addSends(
  bySend: Map<string, SendResponses>,
  sends: readonly SendResponses[],
): void {
  for (const send of sends) {
    const key = `${send.messageBus}|${send.producer}|${send.channel}|${send.job ?? ""}`;
    const earlier = bySend.get(key);
    bySend.set(key, {
      messageBus: send.messageBus,
      producer: send.producer,
      channel: send.channel,
      ...(send.job === undefined ? {} : { job: send.job }),
      payload: sortedSet([...(earlier?.payload ?? []), ...send.payload]),
    });
    console.log(
      `${send.producer}  ${send.channel}${send.job === undefined ? "" : ` (${send.job})`}  ${JSON.stringify(send.payload)}`,
    );
  }
}

function inKeyOrder<T>(byKey: ReadonlyMap<string, T>): T[] {
  return [...byKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, one]) => one);
}

interface QueueTriggerResult {
  broker?: string;
  sends: SendResponses[];
  delivered?: WorkerResponses[];
  /** What the jobs that ran got from the results of other jobs. */
  results?: Array<Omit<ResultRow, "kind">>;
}

async function sendAllQueue(
  app: FrameworkApp,
  port: number,
  redisVersion?: string,
): Promise<{
  broker?: string;
  sends: SendResponses[];
  sendsNothing?: string[];
  workers: WorkerResponses[];
  results?: Array<Omit<ResultRow, "kind">>;
}> {
  const workersResponse = await fetch(`http://${HOST}:${port}/__suss_workers`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!workersResponse.ok) {
    throw new Error(
      `GET /__suss_workers exited with status ${workersResponse.status}.`,
    );
  }
  const initial = (await workersResponse.json()) as {
    broker?: string;
    workers: WorkerResponses[];
  };
  let broker =
    redisVersion !== undefined ? `redis ${redisVersion}` : initial.broker;
  const byWorker = new Map<string, WorkerResponses>();
  for (const worker of initial.workers) {
    const key = `${worker.channel}|${worker.handler}`;
    byWorker.set(key, {
      messageBus: worker.messageBus,
      channel: worker.channel,
      handler: worker.handler,
      receives: sortedSet(worker.receives),
    });
  }

  const bySend = new Map<string, SendResponses>();
  const byResult = new Map<string, Omit<ResultRow, "kind">>();
  const silent: string[] = [];
  for (const request of app.requests.map(unitRequest)) {
    const result = (await triggerUnit(request, port)) as QueueTriggerResult;
    const sentNothing = result.sends.length === 0;
    if (sentNothing !== (request.sendsNothing === true)) {
      throw new Error(
        `${request.producer} sent ${result.sends.length} jobs, and its request ${request.sendsNothing ? "has" : "doesn't have"} "sendsNothing": true.`,
      );
    }

    if (sentNothing) {
      silent.push(request.producer);
    }

    if (broker === undefined && result.broker !== undefined) {
      broker = result.broker;
    }

    addSends(bySend, result.sends);
    for (const one of result.results ?? []) {
      byResult.set(`${one.channel}|${one.from}`, one);
    }

    for (const delivered of result.delivered ?? []) {
      const placeholderKey = `${delivered.channel}|`;
      const exactKey = `${delivered.channel}|${delivered.handler}`;
      const earlier = byWorker.get(exactKey) ?? byWorker.get(placeholderKey);
      if (delivered.handler !== "" && byWorker.has(placeholderKey)) {
        byWorker.delete(placeholderKey);
      }
      byWorker.set(exactKey, {
        messageBus: delivered.messageBus || earlier?.messageBus || "",
        channel: delivered.channel,
        handler: delivered.handler || earlier?.handler || "",
        receives: sortedSet([
          ...(earlier?.receives ?? []),
          ...delivered.receives,
        ]),
      });
    }
  }

  return {
    ...(broker === undefined ? {} : { broker }),
    sends: inKeyOrder(bySend),
    ...(silent.length === 0 ? {} : { sendsNothing: sortedSet(silent) }),
    workers: inKeyOrder(byWorker),
    ...(byResult.size === 0 ? {} : { results: inKeyOrder(byResult) }),
  };
}

interface StoreTriggerResult {
  /** The statements the unit sent, in their order, the ones about transactions included. */
  sql: string[];
  sends: SendResponses[];
  /** The class of the error the unit raised, or null. */
  error: string | null;
  /** What the job library did about the error, when the app runs the unit through one. */
  failure?: Pick<FailureRow, "runs" | "outcome">;
  /** True when code around the unit left it out, so its body never ran. */
  skipped?: boolean;
}

interface StoreTable {
  /** What a summary calls the table. Some packs use the model's name. */
  name: string;
  columns: string[];
}

async function tablesOf(port: number): Promise<Record<string, StoreTable>> {
  const response = await fetch(`http://${HOST}:${port}/__suss_tables`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `GET /__suss_tables exited with status ${response.status}.`,
    );
  }
  const { tables } = (await response.json()) as {
    tables: Record<string, StoreTable>;
  };
  return tables;
}

/** The access as a summary has it: under the summary's name for the table, and without columns when a read asks for all of them. */
function asSummarised(
  access: SqlAccess,
  tables: Readonly<Record<string, StoreTable>>,
): SqlAccess {
  const table = tables[access.table];
  if (table === undefined) {
    throw new Error(`/__suss_tables doesn't list ${access.table}.`);
  }

  const readsAll =
    access.access === "read" &&
    table.columns.every((column) => access.columns.includes(column));
  return {
    ...access,
    table: table.name,
    columns: readsAll ? [] : access.columns,
  };
}

async function runAllStore(
  app: FrameworkApp,
  port: number,
): Promise<
  Required<Pick<Responses, "accesses" | "ends" | "sends">> &
    Pick<Responses, "failures">
> {
  const tables = await tablesOf(port);
  const bySend = new Map<string, SendResponses>();
  const byFailure = new Map<string, Omit<FailureRow, "kind">>();
  const runs: UnitRun[] = [];
  for (const request of app.requests) {
    const trigger = unitRequest(request);
    const unit = trigger.producer;
    const result = (await triggerUnit(trigger, port)) as StoreTriggerResult;
    addSends(bySend, result.sends);
    const accesses = sqlAccesses(result.sql).map((access) =>
      asSummarised(access, tables),
    );
    const channels = result.sends.map((send) => send.channel);
    const skipped = result.skipped === true;
    runs.push({ unit, accesses, channels, error: result.error, skipped });
    if (result.error !== null && result.failure !== undefined) {
      const failure = { unit, error: result.error, ...result.failure };
      byFailure.set(`${unit}|${result.error}`, failure);
      console.log(
        `${unit}  ran ${failure.runs} times on ${failure.error}, then ${failure.outcome}`,
      );
    }

    const end = result.error ?? (skipped ? "skipped" : "returns");
    console.log(`${unit}  ${end}  ${result.sql.join("; ")}`);
  }
  return {
    accesses: accessRows(runs).map(({ kind: _, ...access }) => access),
    ends: endRows(runs).map(({ kind: _, ...end }) => end),
    ...(byFailure.size === 0 ? {} : { failures: inKeyOrder(byFailure) }),
    sends: withSent(inKeyOrder(bySend), runs),
  };
}

/** By path and then method, so the file comes out the same whatever order the requests are in. */
function inPathOrder(routes: readonly RouteResponses[]): RouteResponses[] {
  const key = (route: RouteResponses) => `${route.path} ${route.method}`;
  return [...routes].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

export async function responsesOf(
  app: FrameworkApp,
  dir: string,
): Promise<Responses> {
  const installer = INSTALLERS[app.config.install];
  installer.install(dir);
  let child: ChildProcess | undefined;
  let stopRedis: (() => Promise<void>) | undefined;
  let aborted = false;
  // Register before starting Redis or the app so Ctrl-C during startup still cleans up.
  const interrupted = () => {
    aborted = true;
    if (child !== undefined) {
      void stop(child);
    }
    if (stopRedis !== undefined) {
      void stopRedis();
    }
  };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    const redis =
      app.config.redis === true
        ? await startRedis(app.name, (cleanup) => {
            stopRedis = cleanup;
            if (aborted) {
              void cleanup();
            }
          })
        : undefined;
    if (aborted) {
      throw new Error("Recording interrupted.");
    }
    const port = await freePort();
    const [command = "", ...args] = app.config.start;
    child = spawn(command, args, {
      cwd: dir,
      env: appEnvironment(app, port, redis?.port),
      stdio: ["ignore", "inherit", "inherit"],
      detached: true,
    });
    if (aborted) {
      throw new Error("Recording interrupted.");
    }
    await waitUntilOpen(child, port);
    const packages = Object.fromEntries(
      app.config.packages.map((name) => [name, installer.installed(dir, name)]),
    );
    if (app.config.protocol === "graphql") {
      return {
        packages,
        routes: [],
        resolvers: await sendAllGraphql(app, port),
      };
    }

    if (app.config.protocol === "queue") {
      const queue = await sendAllQueue(app, port, redis?.version);
      return {
        packages,
        ...(queue.broker === undefined ? {} : { broker: queue.broker }),
        routes: [],
        sends: queue.sends,
        ...(queue.sendsNothing === undefined
          ? {}
          : { sendsNothing: queue.sendsNothing }),
        workers: queue.workers,
        ...(queue.results === undefined ? {} : { results: queue.results }),
      };
    }

    if (app.config.protocol === "store") {
      return { packages, routes: [], ...(await runAllStore(app, port)) };
    }

    const { routes, unserved } = await sendAll(app, port);
    return {
      packages,
      routes: inPathOrder(routes),
      ...(unserved.length === 0 ? {} : { unserved: inPathOrder(unserved) }),
    };
  } finally {
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    if (child !== undefined) {
      await stop(child);
    }
    if (stopRedis !== undefined) {
      await stopRedis();
    }
  }
}

function writeResponses(app: FrameworkApp, responses: Responses): void {
  const file = responsesFile(app);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (responses.resolvers !== undefined) {
    const lines = responses.resolvers.map((one) => JSON.stringify(one));
    fs.writeFileSync(
      file,
      `{\n"packages": ${JSON.stringify(responses.packages)},\n"routes": [],\n"resolvers": [\n${lines.join(",\n")}\n]\n}\n`,
    );
  } else if (responses.accesses !== undefined) {
    const list = (rows: readonly unknown[] = []) =>
      `[\n${rows.map((row) => JSON.stringify(row)).join(",\n")}\n]`;
    const failures =
      responses.failures === undefined
        ? ""
        : `"failures": ${list(responses.failures)},\n`;
    fs.writeFileSync(
      file,
      `{\n"packages": ${JSON.stringify(responses.packages)},\n"routes": [],\n"accesses": ${list(responses.accesses)},\n"ends": ${list(responses.ends)},\n${failures}"sends": ${list(responses.sends)}\n}\n`,
    );
  } else if (responses.sends !== undefined || responses.workers !== undefined) {
    const brokerLine =
      responses.broker === undefined
        ? ""
        : `"broker": ${JSON.stringify(responses.broker)},\n`;
    const silentLine =
      responses.sendsNothing === undefined
        ? ""
        : `"sendsNothing": ${JSON.stringify(responses.sendsNothing)},\n`;
    const sendLines = (responses.sends ?? []).map((one) => JSON.stringify(one));
    const workerLines = (responses.workers ?? []).map((one) =>
      JSON.stringify(one),
    );
    const resultBlock =
      responses.results === undefined
        ? ""
        : `,\n"results": ${JSON.stringify(responses.results)}`;
    fs.writeFileSync(
      file,
      `{\n"packages": ${JSON.stringify(responses.packages)},\n${brokerLine}"routes": [],\n"sends": [\n${sendLines.join(",\n")}\n],\n${silentLine}"workers": [\n${workerLines.join(",\n")}\n]${resultBlock}\n}\n`,
    );
  } else {
    const lines = responses.routes.map((route) => JSON.stringify(route));
    const unservedBlock =
      responses.unserved !== undefined && responses.unserved.length > 0
        ? `,\n"unserved": [\n${responses.unserved.map((route) => JSON.stringify(route)).join(",\n")}\n]`
        : "";
    fs.writeFileSync(
      file,
      `{\n"packages": ${JSON.stringify(responses.packages)},\n"routes": [\n${lines.join(",\n")}\n]${unservedBlock}\n}\n`,
    );
  }
  const formatted = spawnSync("npx", ["biome", "format", "--write", file], {
    stdio: "inherit",
  });
  if (formatted.status !== 0) {
    throw new Error(`Biome could not format ${file}.`);
  }
}

async function record(app: FrameworkApp): Promise<void> {
  const root = path.join(os.tmpdir(), "suss-responses");
  const dir = runDirectory(root, `${app.name}-${app.version}`);
  try {
    copySource(app, dir, { includeRuntimeOnly: true });
    writeResponses(app, await responsesOf(app, dir));
  } finally {
    removeRunDirectory(dir);
  }
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) ===
    path.resolve(import.meta.dirname, "responses.ts");

if (isMain) {
  const names = process.argv.slice(2);
  if (names.length === 0) {
    console.error(
      "Give the names of the apps under frameworks/ to run, such as express.",
    );
    process.exit(1);
  }

  for (const name of names) {
    for (const app of readFrameworkApp(path.join(FRAMEWORKS_DIR, name))) {
      await record(app);
    }
  }
}
