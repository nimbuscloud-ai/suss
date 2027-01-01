import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  discoverGoProject,
  withFiles as withGoFiles,
  withoutTestFiles as withoutGoTests,
} from "@suss/adapter-go/project-files";
import {
  discoverRustProject,
  withoutTestFiles as withoutRustTests,
  withFiles as withRustFiles,
} from "@suss/adapter-rust/project-files";
import {
  findNearestTsconfig,
  pathFromRun,
  placeOutsideRun,
  readIncludeSet,
  workspaceRootFor,
} from "@suss/adapter-typescript/project-files";
import {
  describeJavaScriptLeftOut,
  describeJavaScriptRead,
  dropIdleReceivers,
  isTestFile,
  readServedBesideMetadata,
  readTestMetadata,
  readWrapperMetadata,
  SUMMARY_SCHEMA_VERSION,
  withAppliedWrappers,
  withRewrittenPaths,
  withServedBesideMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";
import {
  isSameOrUnder,
  pathInProject,
  projectNameOf,
} from "@suss/behavioral-ir/files";
import { formatProfile, profileEvaluationAsync } from "@suss/datalog";
import {
  cachePlaceFor,
  evaluatePackHealth,
  FileNotOpened,
  formatPackHealth,
  leftOutCheck,
  NOTHING_UNREAD,
  packConfigCheck,
  packPathCheck,
  SkippedFiles,
  storedPathsOfFolder,
  tsconfigCheck,
  withFoldersSkipped,
} from "@suss/extractor";
import {
  ADAPTER_SIDES,
  EVERY_PACK_SIDE,
  languageLabel,
  packSides,
} from "@suss/ir-core";

import { testFilesListedIn } from "./coveringTests.js";
import { renderDiagnosis } from "./diagnosis.js";
import { feedbackFor } from "./feedback/feedbackFor.js";
import {
  FinishedFile,
  type FinishedWith,
  finishedWithAt,
} from "./finishedFile.js";
import {
  filesOutsideNestedRepositories,
  formatMissingSubmodules,
  readSubmodules,
} from "./gitSubmodules.js";
import { packThatIncludes } from "./includedPacks.js";
import {
  javascriptOutsideOf,
  NO_JAVASCRIPT_OUTSIDE,
} from "./javascriptLeftOut.js";
import { writeSummaries } from "./jsonStream.js";
import {
  LANGUAGE_LABEL,
  LANGUAGES,
  languageOfProject,
  parseLanguage,
} from "./language.js";
import { LANGUAGE_ADAPTERS } from "./languageAdapters.js";
import { checkOneTsMorph, formatSecondCopies } from "./oneTsMorph.js";
import { packageCodeHash } from "./packageCode.js";
import { splitSpec } from "./packSpec.js";
import { forgetOwnHosts } from "./projectHosts.js";
import { projectModules } from "./projectModules.js";
import { hasFileIn, whyFolderIsLeftOut } from "./projectSource.js";
import {
  formatProjectsBelow,
  hasManifest,
  projectsBelow,
} from "./projectsBelow.js";
import { stampRepository } from "./repositoryRecord.js";
import {
  retiredOptionRefusal,
  retiredOptionsUsed,
  retiredOptionWarning,
} from "./retiredOptions.js";
import { labelRouters } from "./routerLabels.js";
import {
  formatHandlersNotFound,
  formatManifestsUnread,
  formatSkippedFiles,
} from "./skippedLines.js";
import {
  assertStubsReadable,
  loadStubs,
  type StubOverlay,
  stubOnlyOptionRefusal,
  stubOnlyOptionsOf,
  stubOverlayOf,
  withStubOptions,
} from "./stubs.js";
import { foldersBelow } from "./unreadFormats.js";
import {
  loadedFilesSpelled,
  type ReadPlace,
  type ReadReturned,
  type ReadRoots,
  sidesOfRead,
  unreadPartsOfRun,
  writeUnreadNote,
} from "./unreadNotes.js";
import { UsageError } from "./usageError.js";

import type { GoProjectPack } from "@suss/adapter-go";
import type { PythonPack, UnreadManifest } from "@suss/adapter-python";
import type { RubyPack } from "@suss/adapter-ruby";
import type { RustPack } from "@suss/adapter-rust";
import type {
  TypeScriptAdapter,
  TypeScriptAdapterConfig,
} from "@suss/adapter-typescript";
import type { TsconfigRead } from "@suss/adapter-typescript/project-files";
import type {
  BehavioralSummary,
  JavaScriptLeftOut,
  RenderNode,
  ServedBesideEntry,
  ServedBesideMetadata,
  WrapperReference,
} from "@suss/behavioral-ir";
import type {
  CacheDiagnostic,
  CacheListeners,
  CachePlace,
  EmptyStage,
  ExtractionReport,
  OnFilesRead,
  OnStoredRun,
  PackConfigNeed,
  PackPathMissing,
  PatternPack,
  RunUnread,
  TimingReport,
  TsconfigProblem,
} from "@suss/extractor";
import type { PackDeclaration, PackLanguage, PackSide } from "@suss/ir-core";
import type { z } from "zod";
import type { Diagnosis } from "./diagnosis.js";
import type { Submodule } from "./gitSubmodules.js";
import type { JavaScriptOutsideTsconfig } from "./javascriptLeftOut.js";
import type { KeptAdapters } from "./keptAdapters.js";
import type { Language } from "./language.js";
import type { NamedPack } from "./libraryUse.js";

/** Each pack types its own options, so the CLI keeps them untyped. */
type PackFactory = (...args: never[]) => PatternPack;

/**
 * A loaded pack module. A pack that takes options exports
 * `optionsSchema` beside its factory, and the CLI checks a config file
 * against it. A pack without one gets its options unchecked.
 */
interface PackModule {
  default: PackFactory;
  optionsSchema?: z.ZodObject<z.ZodRawShape>;
  declares?: PackDeclaration;
}

export { UsageError };

function callPackFactory<T>(
  factory: PackFactory,
  options: unknown,
  name: string,
): T {
  try {
    return (factory as (options?: unknown) => T)(options);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new UsageError(
      [
        `The ${name} pack cannot read anything yet: ${message}`,
        `Write those values to a JSON file and name it: -f ${name}=<config.json>.`,
      ].join("\n"),
    );
  }
}

/**
 * Calls a pack's factory and stamps the result with a version for the
 * extraction cache to key on. `T` is the pack type of the pack's
 * language. Each of them declares an optional `version` field for this.
 */
function instantiatePack<T extends { version?: string }>(
  loaded: Pick<LoadedFactory, "factory" | "options" | "handedOver">,
  specifier: string,
  name: string,
): T {
  const pack = callPackFactory<T>(loaded.factory, loaded.handedOver, name);

  // Editing a pack's code or config changes what it reads without bumping
  // its version, so both go into the stamp. The config's directory does
  // not change what it reads, so the digest leaves it out.
  const stamp = [
    pack.version ?? "unset",
    packageCodeHash(specifier),
    loaded.options === undefined ? "" : digest(loaded.options),
  ].filter((part) => part.length > 0);
  return { ...pack, version: stamp.join("+") };
}

/**
 * Ignores key order, so reordering a config's keys keeps the cache entry.
 * A config that spells out paths in the checkout the command runs in
 * digests them relative to it, as the cache key does, so every worktree
 * of the repository shares the entry.
 */
function digest(options: unknown): string {
  const { paths } = storedPathsOfFolder(process.cwd());
  return createHash("sha256")
    .update(paths.keyText(canonicalize(options)))
    .digest("hex")
    .slice(0, 12);
}

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }

  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`);
    return `{${entries.join(",")}}`;
  }

  return JSON.stringify(value) ?? "undefined";
}

/**
 * What every bundled pack declares about itself: the libraries it reads,
 * and the line the packages page shows. `suss init` matches a project's
 * manifest against these, so it keeps no pack table of its own.
 */
export async function builtinDeclarations(): Promise<
  Array<{ name: string; declares: PackDeclaration }>
> {
  const { DECLARATIONS } = await import("@suss/packs/declarations");
  return Object.entries(BUILTIN_FRAMEWORKS).flatMap(([name, specifier]) => {
    const declares = DECLARATIONS[specifier];
    return declares === undefined ? [] : [{ name, declares }];
  });
}

/** A pack that doesn't declare itself could read anything. */
function sidesOf(declares: PackDeclaration | undefined): readonly PackSide[] {
  return declares === undefined ? EVERY_PACK_SIDE : packSides(declares);
}

/**
 * The sides each pack reads, by its `-f` name, for a process that knows a
 * read's packs without having loaded them, such as one whose read failed.
 * A pack suss doesn't ship could read anything.
 */
export async function packSidesByName(): Promise<
  (name: string) => readonly PackSide[]
> {
  const { DECLARATIONS } = await import("@suss/packs/declarations");
  return (name) => {
    const specifier = BUILTIN_FRAMEWORKS[name];
    return specifier === undefined
      ? EVERY_PACK_SIDE
      : sidesOf(DECLARATIONS[specifier]);
  };
}

/**
 * A pack missing from this table still loads through the dynamic import
 * fallback, but the error message's list of packs leaves it out. A test
 * checks that every pack the CLI depends on is here.
 */
export const BUILTIN_FRAMEWORKS: Record<string, string> = {
  "ts-rest": "@suss/packs/ts-rest",
  "react-router": "@suss/packs/react-router",
  express: "@suss/packs/express",
  fastify: "@suss/packs/fastify",
  hono: "@suss/packs/hono",
  nextjs: "@suss/packs/nextjs",
  react: "@suss/packs/react",
  "react-query": "@suss/packs/react-query",
  apollo: "@suss/packs/apollo",
  "nestjs-graphql": "@suss/packs/nestjs-graphql",
  "nestjs-microservices": "@suss/packs/nestjs-microservices",
  "nestjs-rest": "@suss/packs/nestjs-rest",
  "aws-lambda": "@suss/packs/aws-lambda",
  "aws-lambda-python": "@suss/packs/aws-lambda-python",
  "aws-lambda-ruby": "@suss/packs/aws-lambda-ruby",
  "cloudflare-workers": "@suss/packs/cloudflare-workers",
  prisma: "@suss/packs/prisma",
  drizzle: "@suss/packs/drizzle",
  mongoose: "@suss/packs/mongoose",
  typeorm: "@suss/packs/typeorm",
  "aws-sqs": "@suss/packs/aws-sqs",
  "aws-sns": "@suss/packs/aws-sns",
  "aws-eventbridge": "@suss/packs/aws-eventbridge",
  bullmq: "@suss/packs/bullmq",
  "aws-dynamodb": "@suss/packs/aws-dynamodb",
  "aws-s3": "@suss/packs/aws-s3",
  "aws-secrets-manager": "@suss/packs/aws-secrets-manager",
  "aws-ssm": "@suss/packs/aws-ssm",
  gcs: "@suss/packs/gcs",
  bigquery: "@suss/packs/bigquery",
  "bigquery-python": "@suss/packs/bigquery-python",
  pg: "@suss/packs/pg",
  redis: "@suss/packs/redis",
  zustand: "@suss/packs/zustand",
  vitest: "@suss/packs/vitest",
  fetch: "@suss/packs/fetch",
  axios: "@suss/packs/axios",
  "hey-api": "@suss/packs/hey-api",
  "openapi-fetch": "@suss/packs/openapi-fetch",
  "apollo-client": "@suss/packs/apollo-client",
  node: "@suss/packs/node",
  "package-exports": "@suss/packs/package-exports",
  fastapi: "@suss/packs/fastapi",
  "flask-restx": "@suss/packs/flask-restx",
  "graphql-ruby": "@suss/packs/graphql-ruby",
  sqlalchemy: "@suss/packs/sqlalchemy",
  sqlmodel: "@suss/packs/sqlmodel",
  celery: "@suss/packs/celery",
  pytest: "@suss/packs/pytest",
  activerecord: "@suss/packs/activerecord",
  activejob: "@suss/packs/activejob",
  sidekiq: "@suss/packs/sidekiq",
  "bigquery-ruby": "@suss/packs/bigquery-ruby",
  "pg-ruby": "@suss/packs/pg-ruby",
  rails: "@suss/packs/rails",
  axum: "@suss/packs/axum",
  rspec: "@suss/packs/rspec",
  "factory-bot": "@suss/packs/factory-bot",
  fabrication: "@suss/packs/fabrication",
  minitest: "@suss/packs/minitest",
  requests: "@suss/packs/requests",
  httpx: "@suss/packs/httpx",
  aiohttp: "@suss/packs/aiohttp",
  faraday: "@suss/packs/faraday",
  reqwest: "@suss/packs/reqwest",
  "net-http": "@suss/packs/net-http",
  "grpc-js": "@suss/packs/grpc-js",
  connect: "@suss/packs/connect",
  grpcio: "@suss/packs/grpcio",
  "grpc-ruby": "@suss/packs/grpc-ruby",
  "go-net-http": "@suss/packs/go-net-http",
  "go-http": "@suss/packs/go-http",
  "database-sql": "@suss/packs/database-sql",
  gin: "@suss/packs/gin",
  chi: "@suss/packs/chi",
  "gorilla-mux": "@suss/packs/gorilla-mux",
};

/**
 * Packs that read something other than TypeScript. One in a language the
 * CLI doesn't run yet has a row here too, and asking for it stops the run.
 */
export const PACK_LANGUAGE: Record<string, PackLanguage> = {
  fastapi: "python",
  "flask-restx": "python",
  "graphql-ruby": "ruby",
  sqlalchemy: "python",
  sqlmodel: "python",
  celery: "python",
  pytest: "python",
  "bigquery-python": "python",
  "aws-lambda-python": "python",
  "aws-lambda-ruby": "ruby",
  activerecord: "ruby",
  activejob: "ruby",
  sidekiq: "ruby",
  "bigquery-ruby": "ruby",
  "pg-ruby": "ruby",
  rails: "ruby",
  axum: "rust",
  rspec: "ruby",
  "factory-bot": "ruby",
  fabrication: "ruby",
  minitest: "ruby",
  requests: "python",
  httpx: "python",
  aiohttp: "python",
  faraday: "ruby",
  reqwest: "rust",
  "net-http": "ruby",
  grpcio: "python",
  "grpc-ruby": "ruby",
  "go-net-http": "go",
  "go-http": "go",
  "database-sql": "go",
  gin: "go",
  chi: "go",
  "gorilla-mux": "go",
};

/** Which language's adapter reads the code this pack describes. The CLI may not run that adapter yet. */
export function languageOfPack(name: string): PackLanguage {
  return PACK_LANGUAGE[name] ?? "typescript";
}

/** The language to run a pack in. A pack in a language the CLI doesn't run yet stops the run. */
function runLanguageOf(name: string): Language {
  const belongs = languageOfPack(name);
  const language = parseLanguage(belongs);
  if (language !== null) {
    return language;
  }

  const label = languageLabel(belongs);
  const read = listOf(LANGUAGES.map((one) => LANGUAGE_LABEL[one]));
  throw new UsageError(
    [
      `suss doesn't read ${label} yet, and the ${name} pack only reads ${label}.`,
      `suss reads ${read}. Take out -f ${name} and run it again.`,
    ].join("\n"),
  );
}

/** The `-f` names a run can use today. */
function packsToOffer(): string[] {
  return Object.keys(BUILTIN_FRAMEWORKS).filter(
    (name) => parseLanguage(languageOfPack(name)) !== null,
  );
}

/**
 * The spec with a relative config path resolved against `base`.
 * parseFrameworkSpec reads a relative path against the working directory,
 * which is what a user typing `-f` expects. A spec written in `suss.json`
 * is relative to the project root, and a run can start anywhere, so it
 * goes through here before it is loaded.
 */
export function packSpecFrom(base: string, spec: string): string {
  const { name, configPath } = splitSpec(spec);
  if (configPath === undefined || isInlineConfig(configPath)) {
    return spec;
  }
  return `${name}=${path.resolve(base, configPath)}`;
}

/**
 * A pack's config written in the spec itself, as in
 * `-f activerecord={"storageSystem":"postgresql"}`. A run with no
 * `suss.json` passes what `suss init` settles this way, and a path in it
 * is relative to the directory the run reads, as with no config file.
 */
export function isInlineConfig(configPath: string): boolean {
  return configPath.trimStart().startsWith("{");
}

function inlineOptions(name: string, written: string): unknown {
  try {
    return JSON.parse(written);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new UsageError(
      `The config given with -f ${name} is not JSON: ${message}`,
    );
  }
}

export function parseFrameworkSpec(spec: string): {
  name: string;
  options?: unknown;
  /** Absolute path of the file the options came from, when they came from one. */
  configFile?: string;
} {
  const { name, configPath } = splitSpec(spec);
  if (configPath === undefined) {
    return { name };
  }
  if (isInlineConfig(configPath)) {
    return { name, options: inlineOptions(name, configPath) };
  }

  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    throw new UsageError(
      `No pack config at ${resolved}, named by -f ${name}=${configPath}.`,
    );
  }

  try {
    return {
      name,
      options: JSON.parse(fs.readFileSync(resolved, "utf8")),
      configFile: resolved,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new UsageError(
      `The pack config at ${resolved} is not JSON: ${message}`,
    );
  }
}

/**
 * Adds `configDirectory` to the options a pack gets. A path option is
 * relative to its config file, or to the directory the run reads when
 * there is no config file. Which options are paths is up to the pack,
 * so it gets the directory and resolves them itself. Resolving against
 * the working directory would fail without an error: the project's routes
 * file would look missing and every field would look unwired.
 */
function optionsForFactory(
  options: unknown,
  configFile: string | undefined,
  projectRoot: string | undefined,
  schema: z.ZodObject<z.ZodRawShape> | undefined,
): unknown {
  const directory =
    configFile !== undefined ? path.dirname(configFile) : projectRoot;
  if (
    directory === undefined ||
    !takesConfigDirectory(schema, configFile) ||
    Array.isArray(options) ||
    (options !== undefined && (options === null || typeof options !== "object"))
  ) {
    return options;
  }
  const given = options as Record<string, unknown> | undefined;
  return { ...given, configDirectory: directory };
}

/**
 * The path options in a config file where nothing exists. A relative path
 * is read against the config file, so a config kept outside the project
 * points at a directory that is not there. The pack still runs, every
 * class lookup through it comes back empty, and the run reports gaps for
 * classes the project does have. The pack declares which options are
 * paths, and the check costs one stat per path.
 */
function missingPathsOf(
  name: string,
  declares: PackDeclaration | undefined,
  options: unknown,
  configFile: string | undefined,
  projectRoot: string | undefined,
): PackPathMissing[] {
  const paths = declares?.configuration?.paths ?? [];
  if (
    configFile === undefined ||
    paths.length === 0 ||
    options === null ||
    typeof options !== "object"
  ) {
    return [];
  }

  const given = options as Record<string, unknown>;
  return paths.flatMap((option) =>
    pathValuesOf(given[option]).flatMap((value) => {
      const resolved = path.resolve(path.dirname(configFile), value);
      if (pathExists(resolved)) {
        return [];
      }
      const inProject =
        projectRoot === undefined || path.isAbsolute(value)
          ? undefined
          : path.resolve(projectRoot, value);
      return [
        {
          pack: name,
          option,
          value,
          configFile,
          resolved,
          ...(inProject !== undefined && pathExists(inProject)
            ? { inProject }
            : {}),
        },
      ];
    }),
  );
}

function pathValuesOf(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.filter((one): one is string => typeof one === "string");
  }
  return [];
}

/**
 * Whether a path exists, or for a pattern with a `*` in a segment, the
 * directory the pattern starts from. A pattern that matches no entry
 * under a directory that is there is the project's own business.
 */
function pathExists(pattern: string): boolean {
  const segments = pattern.split(path.sep);
  const wildcard = segments.findIndex((segment) => segment.includes("*"));
  if (wildcard === -1) {
    return fs.existsSync(pattern);
  }
  return fs.existsSync(segments.slice(0, wildcard).join(path.sep) || path.sep);
}

/**
 * A pack without a schema does not declare whether it reads the
 * directory. It gets one when there is a config file, and none without
 * one, since a strict factory would refuse the extra key.
 */
function takesConfigDirectory(
  schema: z.ZodObject<z.ZodRawShape> | undefined,
  configFile: string | undefined,
): boolean {
  if (schema === undefined) {
    return configFile !== undefined;
  }
  return "configDirectory" in schema.shape;
}

interface LoadedFactory {
  name: string;
  /** The config file's options, plus any stub statements. The cache key reads these. */
  options: unknown;
  /** The same options, plus `configDirectory` when the pack reads it. The factory gets these. */
  handedOver: unknown;
  /** What the pack says it takes, for checking the stub statements added to its options. */
  optionsSchema: z.ZodObject<z.ZodRawShape> | undefined;
  factory: PackFactory;
  specifier: string;
  /** Whether the pack takes a `files` list, as a test pack does. */
  takesFiles: boolean;
  /** What the pack says about the config it needs, for a run that gave it none. */
  unmetConfig: PackConfigNeed | null;
  /** Path options in the config file where nothing exists. */
  missingPaths: PackPathMissing[];
  /** What the pack declares about itself, from the module the run uses. */
  declares: PackDeclaration | undefined;
  /** The sides of boundaries it reads, by the same declaration. */
  sides: readonly PackSide[];
  /** The `-f` names of the packs whose patterns this one has too. */
  includes: readonly string[];
}

/**
 * The module specifier each pack in this process was imported from. The
 * ts-morph check uses it to find which copy each pack resolves to. That
 * depends on the run, so it is recorded here, where the imports happen.
 */
const loadedFrom = new Map<string, string>();

export function packsLoadedSoFar(): Array<{
  name: string;
  specifier: string;
}> {
  return [...loadedFrom].map(([name, specifier]) => ({ name, specifier }));
}

/**
 * The config with any retired key removed, after warning about it. suss
 * now reads what those keys stated from the project itself, so the run
 * gives the same answer with or without them and does not need to fail.
 */
function withoutRetired(name: string, options: unknown): unknown {
  if (options === null || typeof options !== "object") {
    return options;
  }
  const entries = Object.entries(options as Record<string, unknown>);
  const used = retiredOptionsUsed(
    name,
    entries.map(([key]) => key),
  );
  if (used.length === 0) {
    return options;
  }
  process.stderr.write(retiredOptionWarning(name, used));
  return Object.fromEntries(entries.filter(([key]) => !used.includes(key)));
}

/**
 * Refuses a config the pack could not read, before the factory runs.
 * Otherwise a misspelled key is dropped, the run exits 0, and the only
 * sign is a boundary that never appears.
 */
function assertOptionsArePackable(
  name: string,
  mod: PackModule,
  options: unknown,
  configFile: string | undefined,
): void {
  const declared = mod.optionsSchema;
  if (declared === undefined || options === undefined) {
    return;
  }

  const schema = whatAConfigFileMaySay(name, declared);
  const parsed = schema.safeParse(withoutRetired(name, options));
  if (parsed.success) {
    return;
  }

  throw new UsageError(
    [
      `The ${name} pack cannot read ${configFile ?? `the config given to -f ${name}`}:`,
      ...parsed.error.issues.flatMap((issue) =>
        optionProblems(name, issue).map((line) => `  ${line}`),
      ),
      whatThePackTakes(name, schema),
    ].join("\n"),
  );
}

/**
 * The pack's schema without the keys a config file may not set (#673).
 * Stubs write the stub-only keys into the options the factory gets, and
 * the CLI adds `configDirectory` itself. The factory's schema declares
 * both so it can read them, and this schema refuses them in a project's
 * own config file.
 */
function whatAConfigFileMaySay(
  name: string,
  declared: z.ZodObject<z.ZodRawShape>,
): z.ZodObject<z.ZodRawShape> {
  const supplied = [...stubOnlyOptionsOf(name), "configDirectory"].filter(
    (key) => key in declared.shape,
  );
  if (supplied.length === 0) {
    return declared;
  }
  return declared.omit(Object.fromEntries(supplied.map((key) => [key, true])));
}

function whatThePackTakes(
  name: string,
  schema: z.ZodObject<z.ZodRawShape>,
): string {
  const keys = Object.keys(schema.shape);
  if (keys.length === 0) {
    return `The ${name} pack does not take any option from a config file.`;
  }
  return `The ${name} pack takes: ${keys.join(", ")}.`;
}

/** One line per problem, starting with the key the user has to fix. */
function optionProblems(name: string, issue: z.core.$ZodIssue): string[] {
  if (issue.code === "unrecognized_keys") {
    const stubOnly = new Set(stubOnlyOptionsOf(name));
    const routed = issue.keys.filter((key) => stubOnly.has(key));
    const retired = retiredOptionsUsed(name, issue.keys);
    const unknown = issue.keys.filter(
      (key) => !stubOnly.has(key) && !retired.includes(key),
    );
    return [
      ...(routed.length > 0 ? [stubOnlyOptionRefusal(routed, name)] : []),
      ...retiredOptionRefusal(name, retired),
      ...(unknown.length > 0 ? [unknownKeys(unknown)] : []),
    ];
  }

  const at = issue.path.length === 0 ? "the config" : issue.path.join(".");
  if (issue.code === "invalid_value") {
    const allowed = issue.values.map((value) => JSON.stringify(value));
    return [`${at} has to be one of ${allowed.join(", ")}.`];
  }

  return [`${at}: ${issue.message}`];
}

function unknownKeys(keys: readonly string[]): string {
  const quoted = keys.map((key) => `"${key}"`).join(", ");
  if (keys.length > 1) {
    return `${quoted} are not options this pack takes.`;
  }
  return `${quoted} is not an option this pack takes.`;
}

async function loadPackFactory(
  spec: string,
  projectRoot?: string,
): Promise<LoadedFactory> {
  const { name, options, configFile } = parseFrameworkSpec(spec);
  const loaded = (mod: PackModule, specifier: string): LoadedFactory => {
    assertOptionsArePackable(name, mod, options, configFile);
    const resolvedOptions =
      options === undefined && projectRoot !== undefined
        ? mod.declares?.configuration?.readFromProject?.(projectRoot)?.values
        : options;
    loadedFrom.set(name, specifier);
    return {
      name,
      options: resolvedOptions,
      handedOver: optionsForFactory(
        resolvedOptions,
        configFile,
        projectRoot,
        mod.optionsSchema,
      ),
      optionsSchema: mod.optionsSchema,
      factory: mod.default,
      specifier,
      takesFiles: mod.optionsSchema?.shape.files !== undefined,
      unmetConfig: unmetConfigOf(name, mod, resolvedOptions),
      missingPaths: missingPathsOf(
        name,
        mod.declares,
        resolvedOptions,
        configFile,
        projectRoot,
      ),
      declares: mod.declares,
      sides: sidesOf(mod.declares),
      includes: mod.declares?.includes ?? [],
    };
  };

  const builtin = BUILTIN_FRAMEWORKS[name];
  if (builtin !== undefined) {
    return loaded((await import(builtin)) as PackModule, builtin);
  }

  const candidates = looksLikeAPackage(name)
    ? [name]
    : [`@suss/packs/${name}`, `@suss/framework-${name}`, `@suss/${name}`];
  for (const specifier of candidates) {
    const mod = await importPack(specifier);
    if (mod !== null) {
      return loaded(mod, specifier);
    }
  }

  throw new UsageError(
    [
      `Unknown pack: "${name}".`,
      `Tried to import ${candidates.map((c) => `"${c}"`).join(" and ")}.`,
      `Built in: ${packsToOffer().join(", ")}`,
    ].join("\n"),
  );
}

/**
 * The option a pack cannot read anything without, when it declares its
 * config required and the run gave it none. A config file that is there
 * and wrong still fails the run, since that is a mistake to fix.
 */
function unmetConfigOf(
  name: string,
  mod: PackModule,
  options: unknown,
): PackConfigNeed | null {
  const configuration = mod.declares?.configuration;
  if (options !== undefined || configuration?.required !== true) {
    return null;
  }

  const firstMissing = mod.optionsSchema?.safeParse({}).error?.issues[0]
    ?.path[0];
  const option = String(firstMissing ?? Object.keys(configuration.example)[0]);
  const value =
    configuration.defaults?.[option] ?? configuration.example[option];
  return { pack: name, option, example: JSON.stringify({ [option]: value }) };
}

/**
 * The packs a run asked for that it reads with. One that needs an option
 * the run did not give is reported by the pack health block instead of
 * stopping the run, along with any path a config file gives where nothing
 * exists. One that another pack includes is left out, with a line saying so.
 */
async function packsToReadWith(
  specs: readonly string[],
  language: Language,
  projectRoot: string,
): Promise<{ configured: string[] } & PacksOfRun> {
  const asked: Array<{ spec: string; loaded: LoadedFactory }> = [];
  for (const spec of specs) {
    const loaded = await loadPackFactory(spec, projectRoot);
    assertPackLanguage(loaded.name, language);
    asked.push({ spec, loaded });
  }

  // A pack still waiting for its config reads nothing, so it can't stand
  // in for the one it includes.
  const reading = asked
    .map((one) => one.loaded)
    .filter((loaded) => loaded.unmetConfig === null);
  const configured: string[] = [];
  const needs: PackConfigNeed[] = [];
  const missingPaths: PackPathMissing[] = [];
  const sides = new Map<string, readonly PackSide[]>();
  for (const { spec, loaded } of asked) {
    sides.set(loaded.name, loaded.sides);
    const outer = packThatIncludes(loaded.name, reading);
    if (outer !== undefined) {
      process.stderr.write(
        `Left out the ${loaded.name} pack, because the ${outer.name} pack reads everything it reads.\n`,
      );
      continue;
    }

    missingPaths.push(...loaded.missingPaths);
    if (loaded.unmetConfig === null) {
      configured.push(spec);
      continue;
    }
    needs.push(loaded.unmetConfig);
  }
  const declared = asked.flatMap(({ loaded: { name, declares } }) =>
    declares === undefined ? [] : [{ name, declares }],
  );
  return { configured, needs, missingPaths, sides, declared };
}

/** What the run's packs said before it read anything. */
interface PacksOfRun {
  needs: PackConfigNeed[];
  missingPaths: PackPathMissing[];
  /** The sides each pack reads, by its name, whether or not the run left it out. */
  sides: ReadonlyMap<string, readonly PackSide[]>;
  /** What each of them declares, for one that declares itself. */
  declared: readonly NamedPack[];
}

function assertPackLanguage(name: string, language: Language): void {
  const belongs = runLanguageOf(name);
  if (belongs === language) {
    return;
  }
  throw new UsageError(
    [
      `The ${name} pack reads ${LANGUAGE_LABEL[belongs]}, and this run is reading ${LANGUAGE_LABEL[language]}.`,
      `Read the ${LANGUAGE_LABEL[belongs]} code in its own run: suss extract --lang ${belongs} --dir <directory> -f ${name}`,
    ].join("\n"),
  );
}

/**
 * Loads a pack from its `-f` spec. `projectRoot` is the directory the
 * run reads. When the options did not come from a config file, a pack
 * resolves a relative path option against that directory.
 */
export type PackResolver<T> = (
  spec: string,
  stubOverlay?: StubOverlay,
  projectRoot?: string,
  testFiles?: readonly string[],
) => Promise<T>;

function packResolver<T extends { version?: string }>(
  language: Language,
): PackResolver<T> {
  return async (spec, stubOverlay, projectRoot, testFiles) => {
    const loaded = await loadPackFactory(spec, projectRoot);
    assertPackLanguage(loaded.name, language);
    return instantiatePack<T>(
      withTestFiles(withStubbedOptions(loaded, stubOverlay), testFiles),
      loaded.specifier,
      loaded.name,
    );
  };
}

export const resolveFramework = packResolver<PatternPack>("typescript");
export const resolvePythonPack = packResolver<PythonPack>("python");
export const resolveRubyPack = packResolver<RubyPack>("ruby");
export const resolveGoPack = packResolver<GoProjectPack>("go");
export const resolveRustPack = packResolver<RustPack>("rust");

/**
 * The test files the PRDs list, handed to a pack that takes `files` and
 * was given none. Both copies of the options get them, so the cache key
 * changes when the list does.
 */
function withTestFiles(
  loaded: LoadedFactory,
  testFiles: readonly string[] | undefined,
): LoadedFactory {
  const given = (loaded.options ?? {}) as Record<string, unknown>;
  if (testFiles === undefined || !loaded.takesFiles || "files" in given) {
    return loaded;
  }
  const files = [...testFiles];
  return {
    ...loaded,
    options: { ...given, files },
    handedOver: {
      ...((loaded.handedOver ?? {}) as Record<string, unknown>),
      files,
    },
  };
}

/**
 * The loaded factory with stub statements added to both copies of its
 * options. The factory needs them in `handedOver`, and the cache digest
 * needs them in `options` so that editing a stub invalidates the cache.
 */
function withStubbedOptions(
  loaded: LoadedFactory,
  overlay: StubOverlay | undefined,
): LoadedFactory {
  if (overlay === undefined || !overlay.has(loaded.name)) {
    return loaded;
  }
  assertStubsReadable(loaded.name, loaded.optionsSchema, overlay);
  return {
    ...loaded,
    options: withStubOptions(loaded.name, loaded.options, overlay),
    handedOver: withStubOptions(loaded.name, loaded.handedOver, overlay),
  };
}

/** A scoped name or a path is a package specifier. Anything else is a pack's short name. */
const looksLikeAPackage = (name: string): boolean =>
  name.startsWith("@") || name.includes("/");

async function importPack(specifier: string): Promise<PackModule | null> {
  try {
    return (await import(specifier)) as PackModule;
  } catch {
    return null;
  }
}

export interface ExtractOptions {
  /**
   * Path to the tsconfig covering the code to read. Without one, suss
   * uses the nearest tsconfig or jsconfig at or above `dir`, reading only
   * the files under `dir`, or reads the directory when there is none.
   */
  tsconfig?: string;
  /** Directory to read when no tsconfig is given. Defaults to cwd. */
  dir?: string;
  /** The language to read. When left out, suss detects it from the directory. */
  lang?: Language;
  frameworks: string[];
  files?: string[];
  output?: string;
  /**
   * What to do with gaps. `permissive` (the default) and `strict` record
   * the same gaps, and `strict` also exits non-zero when there are any.
   * `silent` skips gap detection and records none.
   */
  gaps?: "strict" | "permissive" | "silent";
  /** Print the per-phase wall-clock breakdown to stderr. */
  timing?: boolean;
  /**
   * Print where datalog evaluation spent the run. Off by default, since
   * collecting it costs a timestamp per rule attempt.
   */
  datalogProfile?: boolean;
  /** Skip the on-disk extraction cache for this run. */
  noCache?: boolean;
  /** The project whose `suss.json`, or whose workspace, says what to read here. Left out, the user said it. */
  askedBy?: string;
  /**
   * Print the extraction funnel even when the run produced summaries.
   * A run that produced nothing prints it either way.
   */
  explain?: boolean;
  /**
   * Let a run that produced no summaries exit 0. Without it, the run
   * fails. Set this when an empty run is expected.
   */
  allowEmpty?: boolean;
  /**
   * Skip the "Wrote N summaries to <file>" line, for a caller that writes
   * to a temporary file and says what it read itself.
   */
  quiet?: boolean;
  /** Exit non-zero when a pack threw while it was reading. */
  failOnPackError?: boolean;
  /**
   * A directory of intent documents. A test pack reads only the test
   * files its PRDs list under `coveredBy`, instead of every test.
   */
  intent?: string;
  /**
   * Adapters an earlier run in this process left, for a process that
   * reads the same project after every edit. Without it every run starts
   * from nothing.
   */
  kept?: KeptAdapters;
  /** Gets every file whose change can make the next run read something again, unless the cache is off. */
  onFilesRead?: OnFilesRead;
}

/**
 * Where the code to read comes from. A tsconfig is preferred when one
 * exists, because it has the path aliases. A tsconfig found above the
 * directory asked for may include the whole repository below it, so the
 * run walks only that directory's files and loads the rest on demand.
 */
export type Source =
  | { kind: "tsconfig"; path: string; root: string; walkedDirectory?: string }
  | { kind: "directory"; root: string };

export function resolveSource(
  options: Pick<ExtractOptions, "tsconfig" | "dir">,
): Source {
  if (options.tsconfig !== undefined) {
    const resolved = path.resolve(options.tsconfig);
    if (!fs.existsSync(resolved)) {
      throw new Error(
        `No tsconfig at ${resolved}. Leave -p off to read the current directory instead.`,
      );
    }
    return options.dir === undefined
      ? { kind: "tsconfig", path: resolved, root: path.dirname(resolved) }
      : tsconfigSource(resolved, path.resolve(options.dir));
  }

  const root = path.resolve(options.dir ?? process.cwd());
  const nearest = findNearestTsconfig(root);
  if (nearest === null) {
    return { kind: "directory", root };
  }
  return tsconfigSource(nearest, root);
}

/**
 * A tsconfig's files, walking only those under `walked`. A directory at or
 * above the tsconfig's own narrows nothing, so the run walks every file.
 */
function tsconfigSource(tsconfig: string, walked: string): Source {
  const tsconfigRoot = path.dirname(tsconfig);
  return isSameOrUnder(tsconfigRoot, walked)
    ? { kind: "tsconfig", path: tsconfig, root: tsconfigRoot }
    : {
        kind: "tsconfig",
        path: tsconfig,
        root: tsconfigRoot,
        walkedDirectory: walked,
      };
}

/** Where an extract's cache goes, unless `--no-cache` turned it off. */
export function cachePlaceOf(
  language: string,
  options: Pick<ExtractOptions, "tsconfig" | "dir" | "askedBy">,
): CachePlace {
  const folder = cachedFolderOf(language, options);
  return folder === null
    ? { kind: "own" }
    : cachePlaceFor(folder, options.askedBy ?? folder);
}

/**
 * The folder an adapter keeps the cache for, or null when it keeps none:
 * for TypeScript with a tsconfig that isn't there.
 */
function cachedFolderOf(
  language: string,
  options: Pick<ExtractOptions, "tsconfig" | "dir">,
): string | null {
  if (language !== "typescript") {
    return path.resolve(options.dir ?? process.cwd());
  }

  const { tsconfig } = options;
  if (tsconfig !== undefined && !fs.existsSync(path.resolve(tsconfig))) {
    return null;
  }
  const source = resolveSource(options);
  return source.kind === "directory"
    ? source.root
    : (source.walkedDirectory ?? source.root);
}

type CacheSetting = Pick<TypeScriptAdapterConfig, "cacheDir">;

/** What the adapters take. Without a setting, each one puts the cache in its usual place. */
const CACHE_SETTING: {
  [K in CachePlace["kind"]]: (
    place: Extract<CachePlace, { kind: K }>,
  ) => CacheSetting;
} = {
  own: () => ({}),
  inProject: ({ dir }) => ({ cacheDir: dir }),
  none: () => ({ cacheDir: null }),
};

function cacheSettingFor(place: CachePlace): CacheSetting {
  return (CACHE_SETTING[place.kind] as (place: CachePlace) => CacheSetting)(
    place,
  );
}

/** The part of the adapter's config that says which files it reads. */
export function adapterSourceOf(
  source: Source,
): Pick<
  TypeScriptAdapterConfig,
  "tsConfigFilePath" | "walkedDirectory" | "directory"
> {
  if (source.kind === "directory") {
    return { directory: source.root };
  }
  return source.walkedDirectory === undefined
    ? { tsConfigFilePath: source.path }
    : {
        tsConfigFilePath: source.path,
        walkedDirectory: source.walkedDirectory,
      };
}

interface LanguageRun extends JavaScriptOutsideTsconfig {
  summaries: BehavioralSummary[];
  /** The directory summary paths are written relative to. */
  root: string;
  /** How many source files the adapter was given. */
  filesRead: number;
  timingReport: TimingReport | null;
  cacheDiagnostic: CacheDiagnostic | null;
  extractionReport: ExtractionReport | null;
  /**
   * True when every pack in the run recognizes calls inside boundaries
   * and none of them discovers boundaries, so the run cannot produce a
   * summary whatever the code does.
   */
  recognizersOnly: boolean;
  /** Packs the run asked for and left out, because an option they need was not given. */
  packsNeedingConfig: PackConfigNeed[];
  /** Paths in the packs' config files where nothing exists. */
  packPathsMissing: PackPathMissing[];
  /** Errors TypeScript reported reading the run's tsconfig, with absolute paths so two packages' `tsconfig.json` stay apart. */
  tsconfigProblems: TsconfigProblem[];
  /** Why the run had no file to read, when its folder has none of the tsconfig's files. */
  folderLeftOut: string | null;
  /** What the walk of the files couldn't read, reported again when the cache serves the run. */
  unread: RunUnread;
  /** Manifests read in part. */
  unreadManifests: ReadReturned["unreadManifests"];
  /** Source files the adapter couldn't open or parse. */
  unreadFiles: ReadReturned["unreadFiles"];
  /** How many test files the run found and left out, in a language whose tests suss doesn't read yet. */
  testFilesLeftOut: number;
  packSides: ReadonlyMap<string, readonly PackSide[]>;
}

/** What the adapter's callbacks reported during the current run, and who hears about its cache entry. */
interface AdapterReports {
  timing: TimingReport | null;
  cache: CacheDiagnostic | null;
  tsconfig: TsconfigRead | null;
  extraction: ExtractionReport | null;
  unread: RunUnread | null;
  onStoredRun: OnStoredRun | undefined;
}

interface ReportingAdapter {
  adapter: TypeScriptAdapter;
  reports: AdapterReports;
}

/** A kept adapter reports into the same object each run, so each run starts it empty. */
function clearReports(
  reports: Partial<AdapterReports>,
  { onStoredRun }: CacheListeners,
): AdapterReports {
  reports.timing = null;
  reports.cache = null;
  reports.tsconfig = null;
  reports.extraction = null;
  reports.unread = null;
  reports.onStoredRun = onStoredRun;
  return reports as AdapterReports;
}

/** The test files the PRDs list, when the run was given an intent directory. */
function testFilesFor(options: ExtractOptions): string[] | undefined {
  return options.intent === undefined
    ? undefined
    : testFilesListedIn(options.intent);
}

/** `--gaps strict` asks for a run that fails when suss can't read something, so an error on one file ends it. */
function skipsFailedFiles({ gaps }: ExtractOptions): boolean {
  return gaps !== "strict";
}

/**
 * What the run hears from its cache. `root` is the folder the paths in its
 * summaries start from. A listener is absent when nobody asked, so the
 * cache doesn't make its list.
 */
function cacheListenersOf(
  { options: { onFilesRead }, finishedFile }: LanguageRunOptions,
  root: string,
): CacheListeners {
  return {
    ...(onFilesRead === undefined ? {} : { onFilesRead }),
    ...(finishedFile === null
      ? {}
      : { onStoredRun: finishedFile.listener(root) }),
  };
}

interface LanguageRunOptions {
  options: ExtractOptions;
  /** The directory the command was pointed at. */
  root: string;
  submodules: readonly Submodule[];
  /** Gets the folders the system doesn't let the run's walk list. */
  foldersSkipped: SkippedFiles;
  cachePlace: CachePlace;
  /** Null for a run whose caller needs the summaries themselves. */
  finishedFile: FinishedFile | null;
}

/**
 * A file given on the command line is read whatever repository it is in.
 * A walk of the directory keeps only this project's own files.
 */
function filesToRead(
  { options, root, foldersSkipped }: LanguageRunOptions,
  findFiles: (root: string, skipped: SkippedFiles) => string[],
  submodules: readonly Submodule[],
): string[] {
  if (options.files !== undefined && options.files.length > 0) {
    return options.files.map((file) => path.resolve(file));
  }
  return filesOutsideNestedRepositories(
    findFiles(root, foldersSkipped),
    root,
    submodules,
  );
}

async function runTypeScript(
  runOptions: LanguageRunOptions,
): Promise<LanguageRun> {
  const { options } = runOptions;
  const typescript = await LANGUAGE_ADAPTERS.typescript();
  const source = resolveSource(options);
  // Ids and the written summaries' paths are both relative to this root,
  // so a reader can rebuild an id from a summary's own fields.
  const runRoot = workspaceRootFor(source.root);
  const stubOverlay = await stubOverlayOf(loadStubs(runRoot));
  const testFiles = testFilesFor(options);
  const { configured, ...packConfig } = await packsToReadWith(
    options.frameworks,
    "typescript",
    runRoot,
  );
  const packs = await Promise.all(
    configured.map((one) =>
      resolveFramework(one, stubOverlay, runRoot, testFiles),
    ),
  );
  process.stderr.write(formatSecondCopies(checkOneTsMorph(packsLoadedSoFar())));

  const extractorOptions =
    options.gaps !== undefined ? { gapHandling: options.gaps } : undefined;
  const modules = projectModules(source.root);
  const listeners = cacheListenersOf(runOptions, runRoot);

  const make = (): ReportingAdapter => {
    const reports = clearReports({}, listeners);
    const adapter = typescript.createTypeScriptAdapter({
      ...adapterSourceOf(source),
      projectRoot: runRoot,
      frameworks: packs,
      modules,
      skipFailedFiles: skipsFailedFiles(options),
      ...(extractorOptions !== undefined ? { extractorOptions } : {}),
      ...cacheSettingFor(runOptions.cachePlace),
      ...listeners,
      onStoredRun: {
        unchanged: (run) => reports.onStoredRun?.unchanged(run) ?? false,
        written: (run) => reports.onStoredRun?.written(run),
      },
      onTiming: (report) => {
        reports.timing = report;
      },
      onCacheDiagnostic: (diag) => {
        reports.cache = diag;
      },
      onTsconfigRead: (read) => {
        reports.tsconfig = read;
      },
      onExtractionReport: (report) => {
        reports.extraction = report;
      },
      onRunUnread: (unread) => {
        reports.unread = unread;
      },
    });
    return { adapter, reports };
  };
  const { kept } = options;
  // Each directory read under one tsconfig keeps its own adapter. The key
  // has everything else that changes what the adapter was built from, and
  // a pack's version stamp covers its code, its config and its stubs.
  const { adapter, reports } =
    kept === undefined
      ? make()
      : kept.keep(
          `typescript ${JSON.stringify(adapterSourceOf(source))}`,
          JSON.stringify({
            runRoot,
            packs: packs.map((pack) => [pack.name, pack.version]),
            modules,
            gaps: options.gaps ?? null,
            cachePlace: runOptions.cachePlace,
          }),
          make,
          ({ adapter: held }) => held.loadProgram(),
        );
  clearReports(reports, listeners);
  if (kept !== undefined) {
    adapter.refresh(kept.changedPaths());
  }

  const namedFiles = options.files ?? [];
  const summaries =
    namedFiles.length > 0
      ? await adapter.extractFromFiles(namedFiles.map((f) => path.resolve(f)))
      : await adapter.extractAll();
  const { timing: timingReport, cache: cacheDiagnostic } = reports;
  const extractionReport: ExtractionReport | null = reports.extraction;

  return {
    summaries,
    root: runRoot,
    filesRead: extractionReport?.filesWalked ?? 0,
    timingReport,
    cacheDiagnostic,
    extractionReport,
    recognizersOnly:
      packs.length > 0 && packs.every((p) => p.discovery.length === 0),
    packsNeedingConfig: packConfig.needs,
    packPathsMissing: packConfig.missingPaths,
    ...tsconfigLimits(source, runRoot, {
      read: reports.tsconfig,
      kept,
      packs: packConfig.declared,
    }),
    unread: reports.unread ?? NOTHING_UNREAD,
    unreadManifests: [],
    unreadFiles: [],
    testFilesLeftOut: 0,
    packSides: packConfig.sides,
  };
}

/**
 * What the run's tsconfig kept it from reading. `read` is null for a run
 * given its files by name, which read what it was asked to. `kept` gets
 * the config files, for a server to watch.
 */
function tsconfigLimits(
  source: Source,
  runRoot: string,
  {
    read,
    kept,
    packs,
  }: {
    read: TsconfigRead | null;
    kept: KeptAdapters | undefined;
    packs: readonly NamedPack[];
  },
): Pick<LanguageRun, "tsconfigProblems" | "folderLeftOut"> &
  JavaScriptOutsideTsconfig {
  if (source.kind === "directory") {
    return {
      tsconfigProblems: [],
      folderLeftOut: null,
      ...NO_JAVASCRIPT_OUTSIDE,
    };
  }

  const { problems, configFiles } = read ?? readIncludeSet(source.path);
  kept?.configFiles.note(source.path, configFiles);
  return {
    tsconfigProblems: problems,
    folderLeftOut: read === null ? null : folderWithoutFile(source, read),
    ...(read === null
      ? NO_JAVASCRIPT_OUTSIDE
      : javascriptOutsideOf(
          read,
          (file) => pathInProject(file, runRoot),
          packs,
        )),
  };
}

/** Null too for a tsconfig that doesn't include any file at all, which has its own message. */
function folderWithoutFile(
  { path: tsconfig, walkedDirectory }: Extract<Source, { kind: "tsconfig" }>,
  { fileNames }: TsconfigRead,
): string | null {
  return walkedDirectory === undefined ||
    fileNames.length === 0 ||
    hasFileIn(fileNames, walkedDirectory)
    ? null
    : whyFolderIsLeftOut(walkedDirectory, tsconfig);
}

/** What a run in any language but TypeScript hands its adapter. */
interface AdapterInput<P> {
  readonly packs: P[];
  readonly gapHandling?: NonNullable<ExtractOptions["gaps"]>;
  readonly onTiming: (report: TimingReport) => void;
  readonly onExtractionReport: (report: ExtractionReport) => void;
  readonly onCacheDiagnostic: (diagnostic: CacheDiagnostic) => void;
}

/** What only some languages' runs return. A run in another language leaves these out. */
type OfSomeLanguages = "unreadManifests" | "unreadFiles" | "testFilesLeftOut";

type LanguageRead = Pick<LanguageRun, "summaries" | "filesRead" | "unread"> &
  Partial<Pick<LanguageRun, OfSomeLanguages>>;

/**
 * How a run reads one language. TypeScript has a function of its own,
 * because its root comes from a tsconfig and it keeps its adapter from
 * one run to the next.
 */
interface LanguageReader<P> {
  readonly resolvePack: PackResolver<P>;
  /** Whether a pack finds units to summarize, rather than only calls inside them. */
  readonly findsUnits: (pack: P) => boolean;
  readonly read: (
    runOptions: LanguageRunOptions,
    input: AdapterInput<P>,
  ) => Promise<LanguageRead>;
}

function runWith<P>(
  language: Language,
  { resolvePack, findsUnits, read }: LanguageReader<P>,
): (runOptions: LanguageRunOptions) => Promise<LanguageRun> {
  return async (runOptions) => {
    const { options, root } = runOptions;
    const stubOverlay = await stubOverlayOf(loadStubs(root));
    const testFiles = testFilesFor(options);
    const { configured, ...packConfig } = await packsToReadWith(
      options.frameworks,
      language,
      root,
    );
    const packs = await Promise.all(
      configured.map((one) => resolvePack(one, stubOverlay, root, testFiles)),
    );
    const reports = clearReports({}, {});
    const found = await read(runOptions, {
      packs,
      ...(options.gaps !== undefined ? { gapHandling: options.gaps } : {}),
      onTiming: (report) => {
        reports.timing = report;
      },
      onExtractionReport: (report) => {
        reports.extraction = report;
      },
      onCacheDiagnostic: (diagnostic) => {
        reports.cache = diagnostic;
      },
    });
    return {
      unreadManifests: [],
      unreadFiles: [],
      testFilesLeftOut: 0,
      ...found,
      root,
      recognizersOnly: packs.length > 0 && !packs.some(findsUnits),
      timingReport: reports.timing,
      extractionReport: reports.extraction,
      cacheDiagnostic: reports.cache,
      packsNeedingConfig: packConfig.needs,
      packPathsMissing: packConfig.missingPaths,
      tsconfigProblems: [],
      folderLeftOut: null,
      ...NO_JAVASCRIPT_OUTSIDE,
      packSides: packConfig.sides,
    };
  };
}

/** What the adapters that take a list of files and keep a cache are told about the run. */
function cachedReadOptions(runOptions: LanguageRunOptions) {
  const { options, root } = runOptions;
  return {
    projectRoot: root,
    modules: projectModules(root),
    skipFailedFiles: skipsFailedFiles(options),
    ...cacheOptionsOf(runOptions),
  };
}

/** Where a run's cache goes, and who hears about it. */
function cacheOptionsOf(runOptions: LanguageRunOptions) {
  return {
    ...cacheSettingFor(runOptions.cachePlace),
    ...cacheListenersOf(runOptions, runOptions.root),
  };
}

async function readPython(
  runOptions: LanguageRunOptions,
  input: AdapterInput<PythonPack>,
): Promise<LanguageRead> {
  const {
    extractPythonProject,
    findPythonFiles,
    keptPythonParses,
    parsePythonAhead,
  } = await LANGUAGE_ADAPTERS.python();
  // Each checked-out submodule becomes an import root, or imports into
  // the shared framework inside it do not resolve.
  const { root, submodules } = runOptions;
  const files = filesToRead(runOptions, findPythonFiles, submodules);
  const keptParses = keptParsesFor(
    runOptions,
    "python",
    files,
    keptPythonParses,
    parsePythonAhead,
  );
  const { summaries, roots, unread, unreadManifests } =
    await extractPythonProject({
      ...input,
      ...cachedReadOptions(runOptions),
      files,
      ...(keptParses !== undefined ? { keptParses } : {}),
      additionalRoots: submodules
        .filter((submodule) => submodule.checkedOut)
        .map((submodule) => submodule.directory),
    });
  process.stderr.write(formatUnreadManifests(unreadManifests, root, roots));
  return { summaries, filesRead: files.length, unread, unreadManifests };
}

/** Empty when every manifest was read. */
export function formatUnreadManifests(
  unread: readonly UnreadManifest[],
  projectRoot: string,
  roots: readonly string[],
): string {
  const searched = roots
    .map((dir) => path.relative(projectRoot, dir) || ".")
    .join(", ");
  return unread
    .map(
      ({ where, reason }) =>
        `[suss] Could not read ${where} to find where the Python sources are, because ${reason}.\n[suss] Absolute imports resolve against ${searched}.\n`,
    )
    .join("");
}

async function readRuby(
  runOptions: LanguageRunOptions,
  input: AdapterInput<RubyPack>,
): Promise<LanguageRead> {
  const { extractRubyProject, findRubyFiles, keptRubyParses, parseRubyAhead } =
    await LANGUAGE_ADAPTERS.ruby();
  // findRubyFiles skips .git directories but still walks the rest of a
  // nested repository, so filesToRead drops those files.
  const files = filesToRead(runOptions, findRubyFiles, runOptions.submodules);
  const keptParses = keptParsesFor(
    runOptions,
    "ruby",
    files,
    keptRubyParses,
    parseRubyAhead,
  );
  const { summaries, unread } = await extractRubyProject({
    ...input,
    ...cachedReadOptions(runOptions),
    files,
    ...(keptParses !== undefined ? { keptParses } : {}),
  });
  return { summaries, filesRead: files.length, unread };
}

/** The files and the manifests an adapter finds under a folder by itself. */
interface FoundProject {
  readonly root: string;
  readonly files: ReadonlyArray<{ readonly path: string }>;
  readonly unread: LanguageRun["unreadManifests"];
}

/** How the CLI reads a language whose adapter finds a project's modules and files itself. */
interface ProjectAdapter<Project extends FoundProject, P> {
  readonly discover: (root: string) => Project;
  readonly withFiles: (
    project: Project,
    keeps: (file: { readonly path: string }) => boolean,
  ) => Project;
  readonly withoutTestFiles: (project: Project) => Project;
  readonly extract: (
    input: AdapterInput<P> &
      ReturnType<typeof cacheOptionsOf> & { readonly project: Project },
  ) => Promise<Pick<LanguageRun, "summaries" | "unread" | "unreadFiles">>;
  /** Which files it reads, for the message about a file it doesn't. */
  readonly reads: string;
}

function readProject<Project extends FoundProject, P>(
  language: Language,
  adapter: ProjectAdapter<Project, P>,
): LanguageReader<P>["read"] {
  return async (runOptions, input) => {
    const asked = projectFilesToRead(runOptions, language, adapter);
    const project = adapter.withoutTestFiles(asked);
    process.stderr.write(formatPartlyReadManifests(project.unread));
    if (projectModules(runOptions.root).length > 0) {
      process.stderr.write(
        `[suss] suss.json lists modules, and suss doesn't use them for ${LANGUAGE_LABEL[language]} yet.\n`,
      );
    }

    return {
      ...(await adapter.extract({
        ...input,
        ...cacheOptionsOf(runOptions),
        project,
      })),
      filesRead: project.files.length,
      unreadManifests: project.unread,
      testFilesLeftOut: asked.files.length - project.files.length,
    };
  };
}

/** The project under the run's folder, with only the files the run asked for, tests included. */
function projectFilesToRead<Project extends FoundProject, P>(
  runOptions: LanguageRunOptions,
  language: Language,
  { discover, withFiles, reads }: ProjectAdapter<Project, P>,
): Project {
  const found = discover(runOptions.root);
  const wanted = new Set(
    filesToRead(
      runOptions,
      () => found.files.map((file) => file.path),
      runOptions.submodules,
    ),
  );
  const project = withFiles(found, (file) => wanted.has(file.path));

  const listed = new Set(project.files.map((file) => file.path));
  const missing = [...wanted].filter((file) => !listed.has(file));
  if (missing.length > 0) {
    throw new UsageError(
      `suss can't read ${listOf(missing)} as part of the ${LANGUAGE_LABEL[language]} project in ${found.root}. ${reads}`,
    );
  }
  return project;
}

/** Empty when every manifest was read. */
function formatPartlyReadManifests(unread: FoundProject["unread"]): string {
  return unread
    .map(
      ({ where, reason }) =>
        `[suss] Could not read all of ${where}, because ${reason}.\n[suss] suss can't follow an import that depends on it.\n`,
    )
    .join("");
}

/**
 * The parses a kept Python or Ruby read left. A tree depends only on
 * its file's text, so one holder serves every run over this directory
 * whatever the packs. After a run served from the cache, the holder
 * parses the files that run would have read, ahead of the next edit.
 */
function keptParsesFor<P>(
  runOptions: LanguageRunOptions,
  language: Language,
  files: string[],
  make: () => P,
  parseAhead: (files: readonly string[], parses: P) => Promise<void>,
): P | undefined {
  const kept = runOptions.options.kept;
  if (kept === undefined) {
    return undefined;
  }
  const held = kept.keep(
    `${language} ${runOptions.root}`,
    "",
    () => ({ parses: make(), files }),
    (value) => parseAhead(value.files, value.parses),
  );
  held.files = files;
  return held.parses;
}

const RUN_BY_LANGUAGE: Record<
  Language,
  (options: LanguageRunOptions) => Promise<LanguageRun>
> = {
  typescript: runTypeScript,
  python: runWith("python", {
    resolvePack: resolvePythonPack,
    findsUnits: (pack) =>
      pack.discovery.length > 0 || (pack.tests ?? []).length > 0,
    read: readPython,
  }),
  ruby: runWith("ruby", {
    resolvePack: resolveRubyPack,
    findsUnits: (pack) =>
      pack.discovery.length > 0 ||
      (pack.tests ?? []).length > 0 ||
      (pack.testClasses ?? []).length > 0,
    read: readRuby,
  }),
  go: runWith("go", {
    resolvePack: resolveGoPack,
    findsUnits: findsRoutesOrRequests,
    read: readProject("go", {
      discover: discoverGoProject,
      withFiles: withGoFiles,
      withoutTestFiles: withoutGoTests,
      extract: async (input) =>
        (await LANGUAGE_ADAPTERS.go()).extractGoProject(input),
      reads:
        "It reads the .go files under that folder, and leaves out the folders the go command leaves out, such as vendor.",
    }),
  }),
  rust: runWith("rust", {
    resolvePack: resolveRustPack,
    findsUnits: findsRoutesOrRequests,
    read: readProject("rust", {
      discover: discoverRustProject,
      withFiles: withRustFiles,
      withoutTestFiles: withoutRustTests,
      extract: async (input) =>
        (await LANGUAGE_ADAPTERS.rust()).extractRustProject(input),
      reads:
        "It reads the .rs files under that folder, and leaves out build scripts, the target folder and copies of other projects' crates.",
    }),
  }),
};

function findsRoutesOrRequests(pack: GoProjectPack | RustPack): boolean {
  return (
    (pack.routes ?? []).length > 0 || (pack.requestRecognizers ?? []).length > 0
  );
}

export function languageOfRun(options: ExtractOptions): Language {
  if (options.lang !== undefined) {
    return options.lang;
  }
  if (options.tsconfig !== undefined) {
    return "typescript";
  }

  const asked = [...new Set(options.frameworks.map(specLanguage))];
  const only = asked.length === 1 ? asked[0] : undefined;
  if (only !== undefined && only !== "typescript") {
    return only;
  }

  // resolveSource reads a directory as TypeScript when a tsconfig is
  // above it, so detection has to take that same tsconfig into account.
  const root = path.resolve(options.dir ?? process.cwd());
  const detected = languageOfProject(root, {
    coveredByTsconfig: findNearestTsconfig(root) !== null,
  });
  if ("cannotTell" in detected) {
    throw new UsageError(detected.cannotTell);
  }
  return detected.language;
}

function specLanguage(spec: string): Language {
  return runLanguageOf(splitSpec(spec).name);
}

/** The manifests of projects below `root`, without the one `root` goes by itself, such as `install/requirements.txt`. */
async function projectsReadAsOne(
  root: string,
  language: Language,
): Promise<string[]> {
  const below = projectsBelow(root, language);
  if (below.length === 0 || hasManifest(root, language)) {
    return below;
  }

  const { sourceOutsideManifests } = await import("./sourceOutside.js");
  const goesBy = sourceOutsideManifests(
    root,
    language,
    await builtinDeclarations(),
  )?.manifests;
  return below.filter(
    (manifest) =>
      goesBy?.some(({ directory }) => directory === path.dirname(manifest)) !==
      true,
  );
}

/** Reads the project, writes its summaries to the output or stdout, and returns them. */
export async function extract(
  options: ExtractOptions,
): Promise<BehavioralSummary[]> {
  return (await runExtract(options, { summariesNeeded: true })).summaries;
}

/**
 * The same run for a caller that only needs the output. A project that
 * hasn't changed gets the file of the last run, and nothing reads the
 * summaries in it. Returns how many there are.
 */
export async function extractToOutput(
  options: ExtractOptions,
): Promise<number> {
  const { count } = await runExtract(options, {
    // The gaps that `strict` lists are in the summaries.
    summariesNeeded: options.gaps === "strict",
  });
  return count;
}

/** The steps that every summary goes through on its way out, whether the walk or the cache gave it. */
function finishSummaries(
  summaries: BehavioralSummary[],
  { root, inTests, ownHosts, repository }: FinishedWith,
): void {
  for (const summary of summaries) {
    const onDisk = path.resolve(root, summary.location.file);
    relativizeSummaryPaths(summary, root);
    markTestCodeItsPathHides(summary, inTests(onDisk));
    forgetOwnHosts(summary, ownHosts);
    summary.schemaVersion = SUMMARY_SCHEMA_VERSION;
  }
  dropIdleReceivers(summaries);
  stampRepository(summaries, repository);
  labelRouters(summaries, repository?.path);
}

async function runExtract(
  options: ExtractOptions,
  { summariesNeeded }: { summariesNeeded: boolean },
): Promise<{ summaries: BehavioralSummary[]; count: number }> {
  if (options.frameworks.length === 0) {
    throw new Error(
      "Pick at least one pack with -f, for example: -f express. Run `suss --help` for the built-in list.",
    );
  }

  const language = languageOfRun(options);
  const root = path.resolve(options.dir ?? process.cwd());

  const submodules = readSubmodules(root);
  process.stderr.write(formatMissingSubmodules(submodules));

  // Skip the warning about projects below when a tsconfig says what to
  // read, since that was the user's choice. The other languages have no
  // such file and always read the whole directory.
  if (
    language !== "typescript" ||
    resolveSource(options).kind === "directory"
  ) {
    process.stderr.write(
      formatProjectsBelow(await projectsReadAsOne(root, language), language),
    );
  }

  const foldersSkipped = new SkippedFiles(skipsFailedFiles(options));
  const cachePlace: CachePlace =
    options.noCache === true
      ? { kind: "none" }
      : cachePlaceOf(language, options);
  const outPath =
    options.output === undefined ? undefined : path.resolve(options.output);
  const finishedFile = outPath === undefined ? null : new FinishedFile(outPath);
  const runExtraction = (): Promise<LanguageRun> =>
    RUN_BY_LANGUAGE[language]({
      options,
      root,
      submodules,
      foldersSkipped,
      cachePlace,
      finishedFile: summariesNeeded ? null : finishedFile,
    }).catch((error) => {
      throw error instanceof FileNotOpened
        ? new UsageError(error.message)
        : error;
    });

  const profiled =
    options.datalogProfile === true
      ? await profileEvaluationAsync(runExtraction)
      : null;
  const finished = profiled === null ? await runExtraction() : profiled.result;
  const run: LanguageRun = {
    ...finished,
    unread: withFoldersSkipped(
      (options.files ?? []).length === 0
        ? finished.unread
        : inNamedFiles(finished.unread),
      foldersSkipped.list(),
    ),
  };
  const {
    summaries,
    timingReport,
    cacheDiagnostic,
    folderLeftOut,
    packsNeedingConfig,
    packPathsMissing,
    tsconfigProblems,
  } = run;
  // The counts of a run without a file would blame the code or the packs.
  const extractionReport = folderLeftOut === null ? run.extractionReport : null;

  const projectRoot = run.root;
  const givenBack = finishedFile?.givenBack ?? null;
  if (givenBack === null) {
    finishSummaries(
      summaries,
      finishedFile?.finishedWith(projectRoot) ?? finishedWithAt(projectRoot),
    );
  }
  const count = givenBack ?? summaries.length;

  if (finishedFile !== null && outPath !== undefined) {
    if (givenBack === null) {
      finishedFile.write(summaries);
    }
    writeUnreadRecord(incompletenessPathFor(outPath), run, {
      language,
      roots: { read: folderReadBy(options), run: projectRoot },
      submodules,
    });
    if (options.quiet !== true || count === 0) {
      process.stderr.write(
        count === 0
          ? `No summaries to write${formatTimingTotal(timingReport)}.\n`
          : `Wrote ${count} summar${count === 1 ? "y" : "ies"} to ${outPath}${formatTimingTotal(timingReport)}\n`,
      );
    }
  } else {
    await writeSummaries(summaries);
  }

  if (options.timing === true && timingReport !== null) {
    process.stderr.write(formatTimingBreakdown(timingReport));
  }
  if (profiled !== null) {
    process.stderr.write(`${formatProfile(profiled.profile)}\n`);
  }
  if (options.timing === true && cacheDiagnostic !== null) {
    process.stderr.write(formatCacheDiagnostic(cacheDiagnostic));
  }

  if (run.extractionReport === null && options.explain === true) {
    process.stderr.write(
      "These summaries came back from the cache, so there is no breakdown of where they came from. Run this again with --no-cache to walk the files and get one.\n",
    );
  }

  let saidLeftOut = false;
  if (extractionReport !== null) {
    const report = extractionReport as ExtractionReport;
    // With every pack left out, a funnel of zeroes would blame the code
    // for what the missing option caused, and the health block says it.
    const nothingRead = packsNeedingConfig.length === options.frameworks.length;
    if (options.explain === true || (report.summaries === 0 && !nothingRead)) {
      process.stderr.write(
        formatExtractionReport(
          report,
          run.recognizersOnly ? options.frameworks : undefined,
          run.javascriptLeftOut,
        ),
      );
      saidLeftOut = report.emptyStage === "tsconfig";
    }

    const threw = report.packs.filter((p) => p.failures.length > 0);
    if (options.failOnPackError === true && threw.length > 0) {
      process.stderr.write(
        `Failing because ${listOf(threw.map((p) => p.pack))} threw while reading (--fail-on-pack-error).\n`,
      );
      process.exitCode = 1;
    }
  }

  // Problems the user can fix always print. Problems only a pack's
  // author can fix print with `--explain`.
  process.stderr.write(
    formatPackHealth(
      [
        ...(extractionReport === null
          ? []
          : evaluatePackHealth(extractionReport)),
        packConfigCheck(packsNeedingConfig),
        packPathCheck(packPathsMissing),
        tsconfigCheck(tsconfigProblems),
        leftOutCheck(
          saidLeftOut ? null : run.javascriptLeftOut,
          run.unread.loadedFilesLeftOut.map((one) =>
            loadedFilesSpelled(one, run.root),
          ),
        ),
      ],
      options.explain === true ? ["run", "pack"] : ["run"],
    ),
  );
  if (run.javascriptRead !== null) {
    const lines = describeJavaScriptRead(run.javascriptRead);
    process.stderr.write(`${lines.join("\n")}\n`);
  }

  const { filesSkipped, functionsUnread, handlersNotFound, manifestsUnread } =
    run.unread;
  process.stderr.write(
    formatSkippedFiles(filesSkipped, run.root, functionsUnread),
  );
  process.stderr.write(formatHandlersNotFound(handlersNotFound, run.root));
  process.stderr.write(formatManifestsUnread(manifestsUnread, run.root));

  if (options.failOnPackError === true && packsNeedingConfig.length > 0) {
    process.stderr.write(
      `Failing because ${listOf(packsNeedingConfig.map((need) => need.pack))} could not read without an option (--fail-on-pack-error).\n`,
    );
    process.exitCode = 1;
  }

  if (options.failOnPackError === true && packPathsMissing.length > 0) {
    const packs = [...new Set(packPathsMissing.map((one) => one.pack))];
    process.stderr.write(
      `Failing because a path in the config for ${listOf(packs)} doesn't point at anything (--fail-on-pack-error).\n`,
    );
    process.exitCode = 1;
  }

  if (folderLeftOut !== null) {
    process.stderr.write(formatFolderLeftOut(folderLeftOut));
  } else if (extractionReport === null && count === 0) {
    process.stderr.write(
      formatEmptyLanguageRun(
        language,
        run.filesRead,
        options.frameworks,
        run.recognizersOnly,
      ),
    );
  }

  if (options.allowEmpty !== true && count === 0) {
    process.stderr.write(
      "Failing because the extract didn't produce any summaries. Pass --allow-empty when that is expected.\n",
    );
    process.exitCode = 1;
  }

  if (options.gaps === "strict") {
    const gapped = summaries.flatMap((summary) =>
      summary.gaps.map((gap) => ({ summary, gap })),
    );
    if (gapped.length > 0) {
      process.stderr.write(
        `Failing because ${gapped.length} gap${gapped.length === 1 ? "" : "s"} ${gapped.length === 1 ? "was" : "were"} recorded (--gaps strict).\n`,
      );
      const shown = gapped.slice(0, 5);
      for (const { summary, gap } of shown) {
        process.stderr.write(
          `  ${summary.location.file}:${summary.location.range.start} ${summary.identity.name}: ${gap.description}\n`,
        );
      }
      const remaining = gapped.length - shown.length;
      if (remaining > 0) {
        process.stderr.write(
          `  and ${remaining} more gap${remaining === 1 ? "" : "s"} not shown.\n`,
        );
      }
      process.exitCode = 1;
    }

    // A function whose calls suss couldn't follow has no gap on its summary.
    const count = functionsUnread.length;
    if (count > 0) {
      process.stderr.write(
        `Failing because suss threw an error on ${count} function${count === 1 ? "" : "s"} (--gaps strict).\n`,
      );
      process.exitCode = 1;
    }
  }

  return { summaries, count };
}

/** What a run given its files by name couldn't read. A function in another file isn't one it was asked about. */
function inNamedFiles(unread: RunUnread): RunUnread {
  return {
    ...unread,
    handlersNotFound: unread.handlersNotFound.filter(
      ({ reason }) => reason === "noFunction",
    ),
  };
}

/** Enough unreadable files for the user to see the pattern. */
const UNREADABLE_FILES_SHOWN = 5;

/**
 * The incompleteness note goes in its own file beside the summaries,
 * because every reader of the summaries expects a bare array.
 */
export function incompletenessPathFor(summariesPath: string): string {
  const ext = path.extname(summariesPath);
  const base = summariesPath.slice(0, summariesPath.length - ext.length);
  return `${base}.incomplete${ext === "" ? ".json" : ext}`;
}

/**
 * Writes the parts of the run that weren't read into the note beside its
 * summaries. A read records them from its own folder, and a read of the
 * whole project moves them under that folder's place.
 */
function writeUnreadRecord(
  notePath: string,
  run: LanguageRun,
  read: {
    language: Language;
    roots: ReadRoots;
    submodules: readonly Submodule[];
  },
): void {
  const sidesOf = (pack: string): readonly PackSide[] =>
    run.packSides.get(pack) ?? EVERY_PACK_SIDE;
  const workspace =
    read.language === "typescript" ? projectNameOf(run.root) : null;
  const place: ReadPlace = {
    ...(workspace === null ? {} : { workspace }),
    directory: ".",
    language: read.language,
    sides: sidesOfRead(
      ADAPTER_SIDES[read.language],
      [...run.packSides.keys()],
      sidesOf,
    ),
  };
  const returned: ReadReturned = {
    packsNeedingConfig: run.packsNeedingConfig,
    packPathsMissing: run.packPathsMissing,
    tsconfigProblems: run.tsconfigProblems,
    javascriptLeftOut: run.javascriptLeftOut,
    folderLeftOut:
      run.folderLeftOut === null
        ? null
        : { packs: [...run.packSides.keys()], reason: run.folderLeftOut },
    unread: run.unread,
    unreadManifests: run.unreadManifests,
    unreadFiles: run.unreadFiles,
    testFilesLeftOut: run.testFilesLeftOut,
    missingSubmodules: read.submodules
      .filter((submodule) => !submodule.checkedOut)
      .map((submodule) => submodule.directory),
    formats: foldersBelow(read.roots.read).formats,
    packSides: sidesOf,
  };
  writeUnreadNote(
    notePath,
    { directory: "." },
    unreadPartsOfRun(returned, place, read.roots),
  );
}

/** The folder a read is pointed at: its `--dir`, or the folder of a tsconfig given without one. */
function folderReadBy(options: ExtractOptions): string {
  return options.dir === undefined && options.tsconfig !== undefined
    ? path.dirname(path.resolve(options.tsconfig))
    : path.resolve(options.dir ?? process.cwd());
}

const EMPTY_STAGE_COPY: Record<
  EmptyStage,
  (report: ExtractionReport) => Diagnosis
> = {
  tsconfig: () => ({
    problem: "That tsconfig doesn't match any source files.",
    fix: {
      advice:
        "Check its `include` and `files` patterns against where your source actually lives.",
    },
  }),
  gateResolution: (report) => {
    const blocked = report.packs.filter((p) => p.unresolvedGates.length > 0);
    const missing = [...new Set(blocked.flatMap((p) => p.unresolvedGates))];
    const files = blocked.reduce((sum, p) => sum + p.candidateFiles, 0);
    return {
      problem: `${files} ${files === 1 ? "file imports" : "files import"} ${listOf(missing)}, but ${missing.length === 1 ? "that package is" : "those packages are"} not installed here.`,
      cause: "suss cannot see what a call does without the package behind it.",
      fix: {
        advice:
          "Install this project's dependencies, then run the command again.",
      },
    };
  },
  candidateFiles: (report) => ({
    problem: `The project's files don't import anything ${listOf(report.packs.map((p) => p.pack))} looks for.`,
    cause:
      "suss follows the project's own imports to get there, through a barrel or a module that builds the client, and into a directory the library's generator wrote. So either this project does not use it, or the code reaches it in a way an import doesn't show.",
  }),
  discovery: (report) => ({
    problem: `suss read ${report.filesWalked} ${report.filesWalked === 1 ? "file" : "files"} but didn't recognize any boundaries in them.`,
    cause:
      "Your code probably declares its boundaries in a shape this pack does not describe yet.",
    fix: { advice: feedbackFor("missed-bug").offer },
  }),
  assembly: (report) => ({
    problem: `suss recognized ${totalUnits(report)} boundaries but didn't build any summaries from them.`,
    cause: "That is a bug in suss.",
    fix: {
      advice: feedbackFor("crash").offer,
    },
  }),
};

/**
 * Replaces the discovery-stage message when no pack in the run can
 * discover boundaries. The default message blames the code, but here the
 * code is fine: a recognizer-only pack reads what happens inside a
 * boundary that another pack has to find first. `packSpecs` are the
 * user's -f flags, so the suggested command is theirs with one pack added.
 */
function recognizersOnlyDiagnosis(
  packSpecs: ReadonlyArray<string>,
  example: string,
): Diagnosis {
  const kept = packSpecs.map((s) => `-f ${s}`).join(" ");
  const names = packSpecs.map((s) => s.split("=")[0]);
  return {
    problem: "There is no discovery pack loaded.",
    cause: `${listOf(names)} ${names.length === 1 ? "labels" : "label"} calls inside boundaries, and a discovery pack finds the boundaries.`,
    fix: {
      command: `suss extract -f ${example} ${kept}`,
      note: "`suss extract --help` lists the packs",
    },
  };
}

/** A pack per language that discovers boundaries, used in the suggested command. */
const EXAMPLE_DISCOVERY_PACK: Record<Language, string> = {
  typescript: "express",
  python: "fastapi",
  ruby: "graphql-ruby",
  go: "go-net-http",
  rust: "axum",
};

export function formatEmptyLanguageRun(
  language: Language,
  filesRead: number,
  packs: ReadonlyArray<string>,
  recognizersOnly = false,
): string {
  const label = LANGUAGE_LABEL[language];
  const diagnosis = emptyLanguageRunDiagnosis(
    language,
    label,
    filesRead,
    packs,
    recognizersOnly,
  );
  return [...renderDiagnosis(diagnosis), ""].join("\n");
}

/** What a run says in place of a breakdown when its folder has none of its tsconfig's files. */
export function formatFolderLeftOut(reason: string): string {
  const problem = `suss didn't read any file, because ${reason}. Set --dir (\`dir\` in suss.json) to a folder with that tsconfig's files, or -p (\`project\`) to a tsconfig that includes this folder.`;
  return [...renderDiagnosis({ problem }), ""].join("\n");
}

function emptyLanguageRunDiagnosis(
  language: Language,
  label: string,
  filesRead: number,
  packs: ReadonlyArray<string>,
  recognizersOnly: boolean,
): Diagnosis {
  if (filesRead === 0) {
    return {
      problem: `suss didn't find any ${label} files to read.`,
      fix: {
        advice:
          "Point it at the directory holding the source with --dir, or name the files with --files.",
      },
    };
  }

  if (recognizersOnly) {
    const base = recognizersOnlyDiagnosis(
      packs,
      EXAMPLE_DISCOVERY_PACK[language],
    );
    return {
      ...base,
      cause: `suss read ${filesRead} ${label} ${filesRead === 1 ? "file" : "files"}, and ${base.cause}`,
    };
  }

  return {
    problem: `suss read ${filesRead} ${label} ${filesRead === 1 ? "file" : "files"} and didn't recognize any boundaries in them.`,
    cause: `Either this project declares its boundaries in a shape ${listOf([...packs])} does not describe yet, or the code that does declare them sits somewhere the run did not read.`,
  };
}

function totalUnits(report: ExtractionReport): number {
  return report.packs.reduce((sum, p) => sum + p.unitsDiscovered, 0);
}

function listOf(items: ReadonlyArray<string>): string {
  if (items.length <= 1) {
    return items[0] ?? "";
  }
  if (items.length === 2) {
    return `${items[0]} and ${items[1]}`;
  }
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

/** Why the run came back empty, more exactly than its stage alone says when the run knows more. */
function emptyStageDiagnosis(
  report: ExtractionReport,
  stage: EmptyStage,
  recognizerOnlyPacks: ReadonlyArray<string> | undefined,
  leftOut: JavaScriptLeftOut | null,
): Diagnosis {
  if (recognizerOnlyPacks !== undefined && stage === "discovery") {
    return recognizersOnlyDiagnosis(
      recognizerOnlyPacks,
      EXAMPLE_DISCOVERY_PACK.typescript,
    );
  }

  if (leftOut !== null && stage === "tsconfig") {
    const { problem, fix } = describeJavaScriptLeftOut(leftOut);
    return { problem, fix: { advice: fix } };
  }
  return EMPTY_STAGE_COPY[stage](report);
}

export function formatExtractionReport(
  report: ExtractionReport,
  recognizerOnlyPacks?: ReadonlyArray<string>,
  leftOut: JavaScriptLeftOut | null = null,
): string {
  const lines: string[] = [];

  if (report.emptyStage !== null) {
    const diagnosis = emptyStageDiagnosis(
      report,
      report.emptyStage,
      recognizerOnlyPacks,
      leftOut,
    );
    lines.push(...renderDiagnosis(diagnosis));
    lines.push("");
    lines.push("  Where it stopped:");
  } else {
    lines.push("  Where these came from:");
  }

  const rows: Array<[number, string]> = [];
  if (report.filesInProject !== null) {
    rows.push([report.filesInProject, "files in the tsconfig"]);
  }
  rows.push([report.filesWalked, "files read"]);

  for (const pack of report.packs) {
    const imports =
      pack.gates.length > 0
        ? `files importing ${listOf(pack.gates)}`
        : `files ${pack.pack} looked at`;
    rows.push([pack.candidateFiles, imports]);

    // A pack made only of recognizers discovers no boundary. The rows
    // below would print three zeros for it and make it look broken.
    if (!pack.discovers && pack.recognizes) {
      rows.push([
        pack.unitsInGatedFiles,
        `unit bodies ${pack.pack} could look inside`,
      ]);
      rows.push([pack.effectsRecognized, `effects ${pack.pack} recognized`]);
      continue;
    }

    rows.push([pack.unitsDiscovered, `boundaries recognized by ${pack.pack}`]);
    rows.push([pack.summariesProduced, `summaries from ${pack.pack}`]);
    rows.push([
      pack.summariesWithBehavior,
      `of those, summaries saying what ${pack.pack} does`,
    ]);
  }

  const width = Math.max(...rows.map(([count]) => String(count).length));
  for (const [count, label] of rows) {
    lines.push(`    ${String(count).padStart(width)}  ${label}`);
  }

  const unreadable = report.filesWithUnreadableExports;
  if (unreadable.length > 0) {
    lines.push("");
    lines.push(
      `  Warning: suss could not follow the re-exports of ${unreadable.length} ${unreadable.length === 1 ? "file" : "files"}, so it read them as files without exports. Anything reachable only through them is missing from the counts above.`,
    );
    for (const file of unreadable.slice(0, UNREADABLE_FILES_SHOWN)) {
      lines.push(`    ${file}`);
    }
    if (unreadable.length > UNREADABLE_FILES_SHOWN) {
      lines.push(`    and ${unreadable.length - UNREADABLE_FILES_SHOWN} more`);
    }
  }

  const degraded = report.packs.filter(
    (p) => p.unresolvedGates.length > 0 && p.summariesProduced > 0,
  );
  for (const pack of degraded) {
    lines.push("");
    const packages = listOf(pack.unresolvedGates.map((g) => `\`${g}\``));
    lines.push(
      `  Note: ${packages} ${pack.unresolvedGates.length === 1 ? "is" : "are"} not installed here, so the ${pack.pack} pack matched on import names alone. Installing dependencies may produce more detail.`,
    );
  }

  return `${lines.join("\n")}\n`;
}

export function formatCacheDiagnostic(diag: CacheDiagnostic): string {
  if (diag.kind === "hit") {
    return "  cache: hit (returned all summaries from the cache's shards)\n";
  }
  if (diag.kind === "partial") {
    const partial = diag.partial;
    if (partial === undefined) {
      return "  cache: partial\n";
    }
    const declined =
      partial.rootsDeclined > 0
        ? `, ${partial.rootsDeclined} never cached`
        : "";
    return `  cache: partial (${partial.rootsReused} files reused, ${partial.rootsReextracted} re-extracted after ${partial.filesChanged} changed, ${partial.summariesReused} summaries reused${declined})\n`;
  }
  return `  cache: miss (${diag.missReason ?? "unknown"})\n`;
}

function formatTimingTotal(report: TimingReport | null): string {
  if (report === null) {
    return "";
  }
  return ` in ${(report.totalMs / 1000).toFixed(2)}s`;
}

function formatTimingBreakdown(report: TimingReport): string {
  const lines: string[] = ["Timing:"];
  for (const phase of report.phases) {
    const ms = phase.durationMs.toFixed(0).padStart(6);
    const pct = ((phase.durationMs / report.totalMs) * 100)
      .toFixed(1)
      .padStart(5);
    const calls = phase.calls > 1 ? ` (${phase.calls} calls)` : "";
    lines.push(`  ${ms}ms  ${pct}%  ${phase.label}${calls}`);
  }
  lines.push(`  ${report.totalMs.toFixed(0).padStart(6)}ms  100.0%  total`);
  return `${lines.join("\n")}\n`;
}

/**
 * Says on the summary that its unit is test code, when the adapter read
 * the file as test code and the shortened `location.file` does not show
 * it, because the file's own project starts below the run's root. The
 * checker sees only the summary, and it has to leave out of pairing what
 * the adapter treated as a test's.
 */
export function markTestCodeItsPathHides(
  summary: BehavioralSummary,
  inTests: boolean,
): void {
  if (inTests && !isTestFile(summary.location.file)) {
    summary.location.inTests = true;
  }
}

/**
 * Rewrites a summary's paths relative to the project root. The adapter
 * writes every path absolute, and the written summaries are relative, so
 * every field that contains a path is rewritten here: the unit's file, the
 * boundary binding, render targets, module imports, wrappers and type refs.
 * A file outside the root is written the way `pathFromRun` writes it, and
 * a unit in such a file has its path in its own project, as its id does.
 */
export function relativizeSummaryPaths(
  summary: BehavioralSummary,
  projectRoot: string,
): void {
  summary.location.file = locationFileIn(projectRoot, summary.location.file);
  relativizeDerivedFrom(summary, projectRoot);
  const binding = summary.identity.boundaryBinding;
  if (binding !== null && binding !== undefined) {
    summary.identity.boundaryBinding = withRewrittenPaths(binding, (one) =>
      relativeIfAbsolute(projectRoot, one),
    );
  }
  for (const transition of summary.transitions) {
    if (transition.output.type === "render" && transition.output.root) {
      relativizeRenderTargets(transition.output.root, projectRoot);
    }
  }
  const moduleImports = summary.metadata?.moduleImports;
  if (Array.isArray(moduleImports)) {
    summary.metadata = {
      ...summary.metadata,
      moduleImports: moduleImports.map((file) =>
        typeof file === "string" ? relativeIfAbsolute(projectRoot, file) : file,
      ),
    };
  }
  relativizeWrapperPaths(summary, projectRoot);
  relativizeTypeRefs(summary, projectRoot);
  relativizeMockedModules(summary, projectRoot);
  relativizeReceiverClasses(summary, projectRoot);
  relativizeConstructions(summary, projectRoot);
  relativizeServedBeside(summary, projectRoot);
}

/** Each file a framework pack read what it serves besides its routes from. */
function relativizeServedBeside(
  summary: BehavioralSummary,
  projectRoot: string,
): void {
  const servedBeside = readServedBesideMetadata(summary);
  if (servedBeside === undefined) {
    return;
  }
  summary.metadata = withServedBesideMetadata(
    summary.metadata,
    relativeStatement(servedBeside, projectRoot),
  );
}

/** The last root each statement was rewritten for, and the result, because every route of a pack has the same statement. */
const relativeStatements = new WeakMap<
  ServedBesideMetadata,
  { projectRoot: string; relative: ServedBesideMetadata }
>();

function relativeStatement(
  statement: ServedBesideMetadata,
  projectRoot: string,
): ServedBesideMetadata {
  const known = relativeStatements.get(statement);
  if (known?.projectRoot === projectRoot) {
    return known.relative;
  }

  const relative = {
    ...statement,
    entries: statement.entries
      .map((entry) => ({
        ...entry,
        file: relativeIfAbsolute(projectRoot, entry.file),
      }))
      .sort(byPlace),
  };
  relativeStatements.set(statement, { projectRoot, relative });
  return relative;
}

/** The adapters list the entries in the order they read the files, which `files` in a tsconfig can change. */
function byPlace(a: ServedBesideEntry, b: ServedBesideEntry): number {
  if (a.file !== b.file) {
    return a.file < b.file ? -1 : 1;
  }

  if (a.line !== b.line) {
    return a.line - b.line;
  }
  return JSON.stringify(a) < JSON.stringify(b) ? -1 : 1;
}

/**
 * A construction is written `file:line:column`, and a reader matches a
 * call's receiver against a read's table by that text, so every one is
 * rewritten the way the unit's own file is.
 */
function relativizeConstructions(
  summary: BehavioralSummary,
  projectRoot: string,
): void {
  const rewrite = (ref: string): string => {
    const at = /^(.*):(\d+):(\d+)$/.exec(ref);
    return at === null
      ? ref
      : `${locationFileIn(projectRoot, at[1] as string)}:${at[2]}:${at[3]}`;
  };
  for (const transition of summary.transitions) {
    for (const effect of transition.effects ?? []) {
      if (effect.type === "interaction" && effect.containerByConstruction) {
        effect.containerByConstruction = Object.fromEntries(
          Object.entries(effect.containerByConstruction).map(
            ([ref, container]) => [rewrite(ref), container],
          ),
        );
      }
      if (effect.type === "invocation" && effect.receiverConstructions) {
        effect.receiverConstructions =
          effect.receiverConstructions.map(rewrite);
      }
    }
  }
}

/** A unit read from a wrapper's own behavior records the wrapper's file. */
function relativizeDerivedFrom(
  summary: BehavioralSummary,
  projectRoot: string,
): void {
  const derivedFrom = summary.metadata?.derivedFromWrapper;
  if (
    typeof derivedFrom !== "object" ||
    derivedFrom === null ||
    !("file" in derivedFrom) ||
    typeof derivedFrom.file !== "string"
  ) {
    return;
  }
  summary.metadata = {
    ...summary.metadata,
    derivedFromWrapper: {
      ...derivedFrom,
      file: relativeIfAbsolute(projectRoot, derivedFrom.file),
    },
  };
}

/** A call's receiver class is matched against the subject's file, so both are relative. */
function relativizeReceiverClasses(
  summary: BehavioralSummary,
  projectRoot: string,
): void {
  if (summary.receiverClass !== undefined) {
    summary.receiverClass = {
      ...summary.receiverClass,
      file: locationFileIn(projectRoot, summary.receiverClass.file),
    };
  }
  for (const transition of summary.transitions) {
    // A summary built by hand in a caller's test can leave the list out.
    for (const effect of transition.effects ?? []) {
      if (
        effect.type === "invocation" &&
        effect.receiverClass !== undefined &&
        path.isAbsolute(effect.receiverClass.file)
      ) {
        effect.receiverClass = {
          ...effect.receiverClass,
          file: relativeTo(projectRoot, effect.receiverClass.file),
        };
      }
    }
  }
}

/** A mocked module is a file the unit's own path is compared against, so both are relative. */
function relativizeMockedModules(
  summary: BehavioralSummary,
  projectRoot: string,
): void {
  const test = readTestMetadata(summary);
  if (test?.mocks === undefined) {
    return;
  }
  summary.metadata = {
    ...summary.metadata,
    test: {
      ...test,
      mocks: test.mocks.map((mock) =>
        mock.module !== undefined && path.isAbsolute(mock.module)
          ? { ...mock, module: relativeTo(projectRoot, mock.module) }
          : mock,
      ),
    },
  };
}

/**
 * A ref type records the file its type is declared in. Types appear in a
 * dozen places in a summary, such as inputs and effect payloads, so this
 * walks the whole summary instead of listing them.
 */
function relativizeTypeRefs(value: unknown, projectRoot: string): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      relativizeTypeRefs(item, projectRoot);
    }
    return;
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  const record = value as Record<string, unknown>;
  if (
    record.type === "ref" &&
    typeof record.from === "string" &&
    path.isAbsolute(record.from)
  ) {
    record.from = relativeTo(projectRoot, record.from);
  }
  for (const child of Object.values(record)) {
    relativizeTypeRefs(child, projectRoot);
  }
}

/** Rewrites the file of each wrapper around this unit, both on the unit and on the transitions a wrapper contributed. */
function relativizeWrapperPaths(
  summary: BehavioralSummary,
  projectRoot: string,
): void {
  const applied = readWrapperMetadata(summary)?.applied ?? [];
  if (applied.length > 0) {
    summary.metadata = withAppliedWrappers(
      summary.metadata,
      applied.map((wrapper) => relativizeWrapper(wrapper, projectRoot)),
    );
  }
  for (const transition of summary.transitions) {
    const recorded = readWrapperMetadata(transition);
    if (recorded?.from === undefined && recorded?.tested === undefined) {
      continue;
    }
    const { from, tested } = recorded;
    const relative = (reference: WrapperReference) =>
      relativizeWrapper(reference, projectRoot);
    transition.metadata = withWrapperMetadata(transition.metadata, {
      ...recorded,
      from: from && relative(from),
      tested: tested?.map((one) => ({ ...one, from: relative(one.from) })),
    });
  }
}

function relativizeWrapper(
  wrapper: WrapperReference,
  projectRoot: string,
): WrapperReference {
  return { ...wrapper, file: relativeIfAbsolute(projectRoot, wrapper.file) };
}

/**
 * A large run rewrites the same few thousand files tens of thousands of
 * times, and each answer costs a walk up the tree for a file outside the
 * root, so each one is remembered per root.
 */
function remembered<T>(
  compute: (file: string, projectRoot: string) => T,
): (projectRoot: string, file: string) => T {
  const byRoot = new Map<string, Map<string, T>>();
  return (projectRoot, file) => {
    let byFile = byRoot.get(projectRoot);
    if (byFile === undefined) {
      byFile = new Map();
      byRoot.set(projectRoot, byFile);
    }
    if (!byFile.has(file)) {
      byFile.set(file, compute(file, projectRoot));
    }
    return byFile.get(file) as T;
  };
}

// Looked up on each call, so a test that mocks the adapter still loads this module.
const relativeTo = remembered((file, root) => pathFromRun(file, root));
const outsidePlace = remembered((file, root) => placeOutsideRun(file, root));

/** A unit's own file, as its id spells it. */
function locationFileIn(projectRoot: string, file: string): string {
  if (!path.isAbsolute(file)) {
    return file;
  }
  return outsidePlace(projectRoot, file)?.file ?? relativeTo(projectRoot, file);
}

/**
 * Summaries and transitions share objects, such as one render subtree, so
 * the same path can come through twice. A path already relative stays put.
 */
function relativeIfAbsolute(projectRoot: string, file: string): string {
  return path.isAbsolute(file) ? relativeTo(projectRoot, file) : file;
}

export function relativizeRenderTargets(
  root: RenderNode,
  projectRoot: string,
): void {
  if (root.type === "conditional") {
    relativizeRenderTargets(root.whenTrue, projectRoot);
    if (root.whenFalse !== null) {
      relativizeRenderTargets(root.whenFalse, projectRoot);
    }
    return;
  }
  if (root.type !== "element") {
    return;
  }
  if (root.target !== undefined) {
    root.target.file = relativeIfAbsolute(projectRoot, root.target.file);
  }
  for (const child of root.children) {
    relativizeRenderTargets(child, projectRoot);
  }
}
