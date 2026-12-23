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
  pathFits,
  readFrameworkApp,
  responsesFile,
} from "./frameworkApps.js";
import { INSTALLERS } from "./installers.js";
import { sortedSet } from "./rows.js";
import { removeRunDirectory, runDirectory } from "./suss.js";

import type { ChildProcess } from "node:child_process";
import type {
  FrameworkApp,
  Responses,
  RouteRequest,
  RouteResponses,
} from "./frameworkApps.js";

const HOST = "127.0.0.1";
const START_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 120_000;

// The app runs packages from a public registry, so it gets what it needs
// to start and none of the tokens a shell may have set.
const PASSED_ON = ["PATH", "HOME", "TMPDIR", "LANG", "NODE_OPTIONS"];

function appEnvironment(app: FrameworkApp, port: number): NodeJS.ProcessEnv {
  const kept = PASSED_ON.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  });
  return {
    ...Object.fromEntries(kept),
    ...app.config.env,
    PORT: String(port),
  };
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

/** Stops the app and what it started, which share the process group the script made for them. */
async function stop(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || hasEnded(child)) {
    return;
  }

  const exited = new Promise((resolve) => child.once("exit", resolve));
  process.kill(-child.pid, "SIGTERM");
  await exited;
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

  return { headers: {} };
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
): Promise<RouteResponses[]> {
  const byRoute = new Map<string, RouteResponses>();
  for (const request of app.requests) {
    const status = await statusOfRequest(request, port);
    const earlier = byRoute.get(request.route)?.statuses ?? [];
    byRoute.set(request.route, {
      ...routeOf(request),
      statuses: sortedSet([...earlier, status]),
    });
    console.log(`${request.route}  ${request.url}  ${status}`);
  }
  return [...byRoute.values()];
}

/** By path and then method, so the file comes out the same whatever order the requests are in. */
function inPathOrder(routes: readonly RouteResponses[]): RouteResponses[] {
  const key = (route: RouteResponses) => `${route.path} ${route.method}`;
  return [...routes].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

async function responsesOf(app: FrameworkApp, dir: string): Promise<Responses> {
  const installer = INSTALLERS[app.config.install];
  installer.install(dir);
  const port = await freePort();
  const [command = "", ...args] = app.config.start;
  const child = spawn(command, args, {
    cwd: dir,
    env: appEnvironment(app, port),
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
  // A terminal's Ctrl-C doesn't reach the app, which is in a group of its
  // own. Stopping the app fails the request in progress, and the script
  // then cleans up and exits as it does after any error.
  const interrupted = () => {
    void stop(child);
  };
  process.once("SIGINT", interrupted);
  try {
    await waitUntilOpen(child, port);
    const routes = await sendAll(app, port);
    return {
      packages: Object.fromEntries(
        app.config.packages.map((name) => [
          name,
          installer.installed(dir, name),
        ]),
      ),
      routes: inPathOrder(routes),
    };
  } finally {
    process.off("SIGINT", interrupted);
    await stop(child);
  }
}

function writeResponses(app: FrameworkApp, responses: Responses): void {
  const file = responsesFile(app);
  const lines = responses.routes.map((route) => JSON.stringify(route));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `{\n"packages": ${JSON.stringify(responses.packages)},\n"routes": [\n${lines.join(",\n")}\n]\n}\n`,
  );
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
    copySource(app, dir);
    writeResponses(app, await responsesOf(app, dir));
  } finally {
    removeRunDirectory(dir);
  }
}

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
