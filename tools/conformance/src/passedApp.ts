/**
 * Small servers that hand their app to a function in another file, each
 * one in another way. They are in `frameworks/passed-app/`, a folder per
 * framework and in it a folder per form. `recorded.json` has what each
 * form sends when it runs, and `bugs.json` has what suss gets wrong.
 *
 * suss reads all the forms of a framework as one project, and a route or
 * an entry for something unread belongs to the form whose folder its
 * file is in.
 */

import fs from "node:fs";
import path from "node:path";

import { readServedBesideMetadata } from "@suss/behavioral-ir";

import { readJson } from "./expectations.js";
import { FRAMEWORKS_DIR, pathFits } from "./frameworkApps.js";
import { servedRows } from "./project.js";
import { sortedSet } from "./rows.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { AppConfig } from "./frameworkApps.js";
import type { RouteRow, Status } from "./rows.js";

export const PASSED_APP_DIR = path.join(FRAMEWORKS_DIR, "passed-app");

export const PASSED_APP_FRAMEWORKS = [
  "express",
  "fastapi",
  "flask-restx",
  "hono",
] as const;

export type PassedAppFramework = (typeof PASSED_APP_FRAMEWORKS)[number];

/** Which part of a form nobody can know from its source. */
type Unknowable = "route" | "status";

export interface PassedAppConfig extends AppConfig {
  /** The forms that are right when suss says that part is unread, such as a route a library adds. */
  readonly mayBeUnread?: Readonly<Record<string, Unknowable>>;
}

/** The statuses a form sends, by route, such as `GET /notes`. */
export type Sent = Readonly<Record<string, readonly number[]>>;

export interface RecordedForms {
  /** The exact version of each package in `app.json`. */
  readonly packages: Readonly<Record<string, string>>;
  readonly sent: Readonly<Record<string, Sent>>;
}

export type Recorded = Readonly<Record<PassedAppFramework, RecordedForms>>;

/**
 * `in doubt` when suss says that something there is unread, and `silent`
 * when it leaves a route out and says nothing. `check` calls a silent
 * route a 404 for certain.
 */
type Verdict = "right" | "in doubt" | "silent" | "wrong";

export interface Grade {
  readonly verdict: Verdict;
  readonly detail: string;
}

export interface PassedAppBug extends Grade {
  readonly framework: PassedAppFramework;
  /** What suss doesn't do yet. */
  readonly bug: string;
  readonly forms: readonly string[];
}

const RIGHT: Grade = { verdict: "right", detail: "" };

export function frameworkDir(framework: PassedAppFramework): string {
  return path.join(PASSED_APP_DIR, framework);
}

export function readConfig(framework: PassedAppFramework): PassedAppConfig {
  return JSON.parse(
    fs.readFileSync(path.join(frameworkDir(framework), "app.json"), "utf8"),
  ) as PassedAppConfig;
}

export const RECORDED_FILE = path.join(PASSED_APP_DIR, "recorded.json");

export function readRecorded(): Recorded {
  const none = { packages: {}, sent: {} };
  return readJson<Recorded>(RECORDED_FILE, {
    express: none,
    fastapi: none,
    "flask-restx": none,
    hono: none,
  });
}

export function readBugs(framework: PassedAppFramework): PassedAppBug[] {
  const file = path.join(PASSED_APP_DIR, "bugs.json");
  return readJson<{ bugs: PassedAppBug[] }>(file, { bugs: [] }).bugs.filter(
    (bug) => bug.framework === framework,
  );
}

/** What `bugs.json` says suss gives for a form today. */
export function knownGrade(bugs: readonly PassedAppBug[], form: string): Grade {
  const bug = bugs.find((one) => one.forms.includes(form));
  return bug === undefined
    ? RIGHT
    : { verdict: bug.verdict, detail: bug.detail };
}

export function formsOf(framework: PassedAppFramework): string[] {
  return fs
    .readdirSync(frameworkDir(framework), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Copies what suss reads: everything but the file that starts the forms. */
export function copyForms(framework: PassedAppFramework, to: string): void {
  fs.cpSync(frameworkDir(framework), to, {
    recursive: true,
    filter: (from) => !path.basename(from).startsWith("serve."),
  });
}

/** What suss read in one form. */
export interface Reading {
  readonly routes: readonly RouteRow[];
  /** The path of each entry for something unread that serves requests, or null when it can be any path. */
  readonly unread: ReadonlyArray<string | null>;
}

function byForm<T>(
  items: readonly T[],
  fileOf: (item: T) => string,
): Map<string, T[]> {
  const found = new Map<string, T[]>();
  for (const item of items) {
    const [form = ""] = fileOf(item).split("/");
    found.set(form, [...(found.get(form) ?? []), item]);
  }
  return found;
}

export function readingsOf(
  summaries: readonly BehavioralSummary[],
): (form: string) => Reading {
  // Every route has the entries of the whole run.
  const [entries = []] = summaries.flatMap((summary) => {
    const beside = readServedBesideMetadata(summary);
    return beside === undefined ? [] : [beside.entries];
  });
  const unread = byForm(
    entries.filter((entry) => entry.by === "unread"),
    (entry) => entry.file,
  );
  const read = byForm(summaries, (summary) => summary.location.file);
  return (form) => ({
    routes: servedRows(read.get(form) ?? []),
    unread: (unread.get(form) ?? []).map((entry) => entry.path ?? null),
  });
}

function takes(row: RouteRow, method: string, url: string): boolean {
  return (
    (row.method === "*" || row.method === method) && pathFits(row.path, url)
  );
}

function statusProblems(
  route: string,
  sent: readonly number[],
  read: readonly Status[],
): string[] {
  return [
    ...sent
      .filter((status) => !read.includes(status) && !read.includes("unread"))
      .map((status) => `${route} lacks ${status}`),
    ...read
      .filter((status) => status !== "unread" && !sent.includes(status))
      .map((status) => `${route} also has ${status}`),
  ];
}

/** How what suss read in a form compares with what the form sends. */
export function gradeForm(
  sent: Sent,
  { routes, unread }: Reading,
  mayBeUnread?: Unknowable,
): Grade {
  const wrong: string[] = [];
  const silent: string[] = [];
  const inDoubt: string[] = [];
  const requests = Object.entries(sent).map(([route, statuses]) => {
    const [method = "", url = ""] = route.split(" ");
    return { route, method, url, statuses };
  });

  for (const row of routes) {
    if (!requests.some(({ method, url }) => takes(row, method, url))) {
      wrong.push(`extra ${row.method} ${row.path}`);
    }
  }

  for (const { route, method, url, statuses } of requests) {
    const rows = routes.filter((row) => takes(row, method, url));
    if (rows.length > 0) {
      const read = sortedSet(rows.flatMap((row) => row.statuses));
      wrong.push(...statusProblems(route, statuses, read));
      if (read.includes("unread") && mayBeUnread !== "status") {
        inDoubt.push(`${route} has a status that is unread`);
      }
      continue;
    }

    if (!unread.some((at) => at === null || pathFits(at, url))) {
      silent.push(`${route} is missing`);
      continue;
    }

    if (mayBeUnread !== "route") {
      inDoubt.push(`${route} is unread`);
    }
  }

  const detail = [...wrong, ...silent, ...inDoubt].join("; ");
  if (wrong.length > 0) {
    return { verdict: "wrong", detail };
  }

  if (silent.length > 0) {
    return { verdict: "silent", detail };
  }

  return inDoubt.length > 0 ? { verdict: "in doubt", detail } : RIGHT;
}
