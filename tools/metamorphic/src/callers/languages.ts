/** The programs of each language, the packs that read them, and how to tell a caller in a run. */

import path from "node:path";

import bigqueryFramework from "@suss/packs/bigquery-python";
import bullmqFramework from "@suss/packs/bullmq";
import celeryFramework from "@suss/packs/celery";
import expressFramework from "@suss/packs/express";
import fastapiFramework from "@suss/packs/fastapi";
import webFetchPack from "@suss/packs/fetch";
import netHttpClient from "@suss/packs/net-http";
import nodeRuntimePack from "@suss/packs/node";
import pgFramework from "@suss/packs/pg";
import pgRubyFramework from "@suss/packs/pg-ruby";
import railsFramework from "@suss/packs/rails";
import requestsClient from "@suss/packs/requests";
import sidekiqFramework from "@suss/packs/sidekiq";

import {
  BULLMQ_FILES,
  EXPRESS_FILES,
  PG_FILES,
} from "../indirection/library.js";
import {
  pythonReader,
  rubyReader,
  typescriptReader,
} from "../indirection/readers.js";
import { javascriptProgram } from "./javascript.js";
import { callerPath, programId, THING_KEYS, WAY_KEYS } from "./program.js";
import { pythonProgram } from "./python.js";
import { jobName, rubyFilesFor, rubyProgram } from "./ruby.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Language } from "../indirection/language.js";
import type { Program } from "../indirection/program.js";
import type { CallerName, Thing, Way } from "./program.js";

export interface CallerProgram {
  readonly id: string;
  readonly way: Way;
  readonly thing: Thing;
  readonly file: string;
  readonly text: string;
}

export interface CallerLanguage {
  readonly name: Language["name"];
  readonly programs: readonly CallerProgram[];
  /** Files that every program of the language needs. */
  readonly library: Program;
  readonly read: (program: Program) => Promise<BehavioralSummary[]>;
}

type Written = Pick<CallerProgram, "file" | "text">;

function programsWritten(
  write: (way: Way, thing: Thing, id: string) => Written | null,
): CallerProgram[] {
  return WAY_KEYS.flatMap((way) =>
    THING_KEYS.flatMap((thing) => {
      const id = programId(way, thing);
      const written = write(way, thing, id);
      return written === null ? [] : [{ id, way, thing, ...written }];
    }),
  );
}

function inFile(file: string, text: string | null): Written | null {
  return text === null ? null : { file, text };
}

const NODE_PACKS = typescriptReader(() => [
  expressFramework(),
  webFetchPack(),
  pgFramework(),
  bullmqFramework(),
  nodeRuntimePack(),
]);

const NODE_LIBRARY = { ...EXPRESS_FILES, ...PG_FILES, ...BULLMQ_FILES };

function nodeLanguage(name: "typescript" | "commonjs"): CallerLanguage {
  const isTyped = name === "typescript";
  return {
    name,
    programs: programsWritten((way, thing, id) =>
      inFile(
        `/app/${id}.${isTyped ? "ts" : "js"}`,
        javascriptProgram(way, thing, isTyped),
      ),
    ),
    library: NODE_LIBRARY,
    read: NODE_PACKS,
  };
}

const RUBY_PROGRAMS = programsWritten(rubyProgram);

export const CALLER_LANGUAGES: readonly CallerLanguage[] = [
  nodeLanguage("typescript"),
  nodeLanguage("commonjs"),
  {
    name: "python",
    programs: programsWritten((way, thing, id) =>
      inFile(`app/${id}.py`, pythonProgram(way, thing)),
    ),
    library: { "app/__init__.py": "" },
    read: pythonReader(() => [
      fastapiFramework(),
      requestsClient(),
      bigqueryFramework(),
      celeryFramework(),
    ]),
  },
  {
    name: "ruby",
    programs: RUBY_PROGRAMS,
    library: rubyFilesFor(
      RUBY_PROGRAMS.filter(({ thing }) => thing === "status").map(
        ({ id }) => id,
      ),
    ),
    read: rubyReader((root) => [
      railsFramework({
        root: path.join(root, "app"),
        routesFile: path.join(root, "config/routes.rb"),
      }),
      netHttpClient(),
      pgRubyFramework(),
      sidekiqFramework(),
    ]),
  },
];

/** The path of a summary about a REST route or request. */
export function restPath(summary: BehavioralSummary): string | undefined {
  const semantics = summary.identity.boundaryBinding?.semantics;
  return semantics?.name === "rest" ? (semantics.path ?? undefined) : undefined;
}

/** Whether this is the route or the job that starts one of a program's callers. */
export function isCaller(
  summary: BehavioralSummary,
  { id }: CallerProgram,
  caller: CallerName,
): boolean {
  return (
    (summary.kind === "handler" &&
      restPath(summary) === callerPath(id, caller)) ||
    summary.identity.name === `${jobName(id, caller)}#perform`
  );
}
