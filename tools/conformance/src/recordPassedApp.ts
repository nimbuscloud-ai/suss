/**
 * Runs the forms in `frameworks/passed-app/` and writes what they send to
 * `recorded.json`:
 *
 *   npm run -w @suss/conformance passed-app:record
 *
 * It installs each framework in a temporary folder, so it needs a
 * network, and CI doesn't run it. Run it when a form changes.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  formsOf,
  frameworkDir,
  PASSED_APP_FRAMEWORKS,
  RECORDED_FILE,
  readConfig,
} from "./passedApp.js";
import { responsesOf } from "./responses.js";
import { removeRunDirectory, runDirectory } from "./suss.js";

import type { FrameworkApp, RouteResponses } from "./frameworkApps.js";
import type { PassedAppFramework, RecordedForms, Sent } from "./passedApp.js";

const REQUESTS = [
  "GET /orders",
  "GET /notes",
  "POST /notes",
  "GET /n",
  "GET /two",
  "GET /api/items",
];

/** A guard may send its own status for a path without a route, so each app is asked for one. */
const NO_ROUTE = ["GET /nothing-here", "POST /nothing-here"];

const METHOD_NOT_ALLOWED = 405;

/** A form with two apps says so in its name, such as `guarded-two-apps`. */
function appsIn(form: string): number[] {
  return /two.apps/.test(form) ? [0, 1] : [0];
}

function asFrameworkApp(framework: PassedAppFramework): FrameworkApp {
  const config = readConfig(framework);
  const [version = ""] = config.versions;
  return {
    name: `passed-app-${framework}`,
    version,
    dir: frameworkDir(framework),
    config,
    requests: formsOf(framework).flatMap((form) =>
      appsIn(form).flatMap((place) =>
        [...REQUESTS, ...NO_ROUTE].map((request) => {
          const [method = "", url = ""] = request.split(" ");
          const at = `/${form}/${place}${url}`;
          return { route: `${method} ${at}`, url: at };
        }),
      ),
    ),
    responses: { packages: {}, routes: [] },
    bugs: [],
  };
}

/** The routes of one form, over the apps it has. */
function sentBy(form: string, routes: readonly RouteResponses[]): Sent {
  const sent: Record<string, readonly number[]> = {};
  for (const place of appsIn(form)) {
    const statusOf = (request: string): number | undefined => {
      const [method = "", url = ""] = request.split(" ");
      return routes.find(
        (route) =>
          route.method === method && route.path === `/${form}/${place}${url}`,
      )?.statuses[0];
    };
    const withoutRoute = new Set([
      METHOD_NOT_ALLOWED,
      ...NO_ROUTE.map(statusOf),
    ]);
    for (const request of REQUESTS) {
      const status = statusOf(request);
      if (status !== undefined && !withoutRoute.has(status)) {
        sent[request] = [status];
      }
    }
  }
  return sent;
}

async function record(framework: PassedAppFramework): Promise<RecordedForms> {
  const root = path.join(os.tmpdir(), "suss-responses");
  const dir = runDirectory(root, `passed-app-${framework}`);
  try {
    fs.cpSync(frameworkDir(framework), dir, { recursive: true });
    const { packages, routes } = await responsesOf(
      asFrameworkApp(framework),
      dir,
    );
    return {
      packages,
      sent: Object.fromEntries(
        formsOf(framework).map((form) => [form, sentBy(form, routes)]),
      ),
    };
  } finally {
    removeRunDirectory(dir);
  }
}

const recorded: Partial<Record<PassedAppFramework, RecordedForms>> = {};
for (const framework of PASSED_APP_FRAMEWORKS) {
  recorded[framework] = await record(framework);
}
fs.writeFileSync(RECORDED_FILE, `${JSON.stringify(recorded, null, 2)}\n`);
spawnSync("npx", ["biome", "format", "--write", RECORDED_FILE], {
  stdio: "inherit",
});
