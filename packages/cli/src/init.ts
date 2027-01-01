/**
 * `suss init` works out which packs a project needs and prints the
 * commands to run them.
 *
 * Picking packs by hand means reading the pack list, matching it against
 * the project's dependencies, and knowing that a SAM template needs one
 * contract reader while a Prisma schema needs another. Everything needed
 * to decide is already on disk. The dependency manifests list the
 * frameworks and clients, and spec files point to the contract sources.
 *
 * This module writes and installs nothing. Its output is a list of
 * commands, which a user can paste, put in CI, or adapt.
 */

import fs from "node:fs";
import path from "node:path";

import {
  findNearestTsconfig,
  TSCONFIG_NAMES,
} from "@suss/adapter-typescript/project-files";
import {
  describeJavaScriptLeftOut,
  describeJavaScriptRead,
  describeSourceOutside,
  isLeftOutWorthSaying,
} from "@suss/behavioral-ir";
import { describesOperations, describesTypes } from "@suss/contract-graphql";
import { openApiDocumentTitle } from "@suss/contract-openapi";
import {
  isConfigurationFile,
  wranglerFileToSummaries,
} from "@suss/contract-wrangler";
import { commonDirectoryOf } from "@suss/extractor";

import { sampleContract } from "./contract.js";
import {
  contentByBoundary,
  contractsCoveredByAnother,
} from "./contractCopies.js";
import { databasesDeclaredIn } from "./declaredDatabase.js";
import {
  readGoDependencies,
  readPythonDependencies,
  readRubyDependencies,
  readRustDependencies,
} from "./dependencyManifests.js";
import { builtinDeclarations } from "./extract.js";
import {
  clientGeneratedFrom,
  generatedClientsUnder,
} from "./generatedClients.js";
import { readSubmodules } from "./gitSubmodules.js";
import { withoutIncludedPacks } from "./includedPacks.js";
import {
  javascriptOutsideAt,
  NO_JAVASCRIPT_OUTSIDE,
} from "./javascriptLeftOut.js";
import {
  detectLanguages,
  isSkippedDirectory,
  LANGUAGE_LABEL,
  LANGUAGES,
  languageOfEcosystem,
  projectFilesOf,
} from "./language.js";
import {
  extractReadsAnything,
  firstSourceMatching,
  headOf,
  PROJECT_WALK_DEPTH,
  TEST_DIRECTORIES,
  whyFolderIsLeftOut,
} from "./projectSource.js";
import { bold, cyan, dim, green, yellow } from "./style.js";
import { dependenciesThroughLocalPackages } from "./workspaces.js";

import type {
  JavaScriptLeftOut,
  JavaScriptRead,
  SourceOutsideProjects,
} from "@suss/behavioral-ir";
import type {
  Ecosystem,
  PackConfiguration,
  PackDeclaration,
  PackSide,
  ProjectValues,
} from "@suss/ir-core";
import type { ContractSource } from "./contract.js";
import type { ContentByBoundary } from "./contractCopies.js";
import type {
  DeclaredDependencies,
  UnreadDependencies,
} from "./dependencyManifests.js";
import type { Language } from "./language.js";
import type { NamedPack } from "./libraryUse.js";

export type { PackConfiguration };

export interface PackSuggestion {
  /** The `-f` name, or the `--from` name for a contract source. */
  name: string;
  /** The npm package to install. */
  packageName: string;
  /** The dependency or file in the project that led to this suggestion. */
  because: string;
  /**
   * What this pack contributes. An `effects` pack recognises calls inside
   * units that another pack found, so run on its own it finds nothing.
   */
  kind: "framework" | "client" | "contract" | "effects";
  /** For a contract source, the file to read. */
  file?: string;
  /** For an OpenAPI document, the folder of a client generated from it, through which the code calls the service it describes. */
  calledThrough?: string;
  /** Which language's code this pack reads. Contract sources have none. */
  language?: Language;
  /**
   * True when the pack reads a library that comes with the language.
   * Every project in that language can use it, and none declares it.
   */
  shippedWithLanguage?: boolean;
  /**
   * For a pack that comes with the language, a file that calls the
   * library. With one, the pack is a reason to set the project up.
   */
  calledIn?: string;
  configuration?: PackConfiguration;
  /** True when a package of this repository the project depends on declares the library, rather than the project itself. */
  throughLocalPackage?: boolean;
  /** The folder below the project, relative to it, whose manifest lists the library when the project has none that does. */
  listedIn?: string;
}

/** A folder below a project, relative to it, with a manifest for `language` that the project's own code goes by. */
export interface ManifestBelow {
  language: Language;
  directory: string;
}

export interface InitReport {
  root: string;
  /** Null when the project has no tsconfig. */
  tsconfig: string | null;
  suggestions: PackSuggestion[];
  /** Every language suss found source for here. */
  languages?: Language[];
  /** Manifests suss could not read, so the report does not look like a project with no dependencies. */
  unread?: UnreadDependencies[];
  /** Frameworks the project depends on that suss recognises but has no pack for. */
  recognizedWithoutPack?: string[];
  /** Contract files whose reader found nothing in them, so no command reads them. Only `withReadableContracts` fills it. */
  emptyContracts?: EmptyContract[];
  /** Contract files whose every boundary another file here, or in another project `init` sets up, also declares. Only `withReadableContracts` and `withContractsReadOnce` fill it. */
  coveredContracts?: CoveredContract[];
  /** Languages whose extract would have no file to read here, so no command reads them. Only `withReadableCode` fills it. */
  emptyExtracts?: EmptyExtract[];
  /** JavaScript here that an extract reads although its tsconfig doesn't include it, with paths relative to the root. Only `withReadableCode` fills it. */
  javascriptRead?: JavaScriptRead;
  /** JavaScript here that an extract would leave out because of its tsconfig, with paths relative to the root. Only `withReadableCode` fills it. */
  javascriptLeftOut?: JavaScriptLeftOut;
  /** Source here that is in no folder with a manifest, by language, with paths relative to the root. Only `findInitTargets` fills it, for the folder init ran in. */
  sourceOutside?: SourceOutside[];
  /** Set for a workspace package with no entry point of its own, which the packages that import it read. Only `withSharedLibraries` fills it. */
  sharedLibrary?: SharedLibrary;
}

export interface SourceOutside extends SourceOutsideProjects {
  language: Language;
}

export interface SharedLibrary {
  /** The packs an extract of it alone would have run. */
  packs: string[];
  /** The folders whose reads follow calls into it, relative to where init ran. */
  readBy: string[];
}

export interface EmptyContract {
  name: string;
  because: string;
  /** The file, relative to this project. */
  file: string;
  reason: string;
  /** What the reader said while it read, such as a `$ref` it could not follow. */
  warnings: string[];
}

export interface CoveredContract {
  name: string;
  because: string;
  /** The file, relative to this project, whose command reads the same boundaries. */
  coveredBy: string;
}

export interface EmptyExtract {
  language: Language;
  /** The packs the extract would have run. */
  packs: string[];
  reason: string;
}

const REST_PROVIDER: PackSide = { semantics: "rest", role: "provider" };
const STORAGE_CONSUMER: PackSide = { semantics: "storage", role: "consumer" };

/**
 * Frameworks and clients that no pack reads yet. The report mentions
 * each one the project depends on, including when other packs
 * matched: a Django app whose only match is `requests` would otherwise
 * look fully read (#229).
 */
const RECOGNIZED_WITHOUT_A_PACK: Array<{
  ecosystem: Ecosystem;
  dependency: string;
  /** What to call it, when the package name is not what people call it. */
  label?: string;
  /** The sides of boundaries code that uses it could be. */
  sides: readonly PackSide[];
}> = [
  { ecosystem: "pypi", dependency: "flask", sides: [REST_PROVIDER] },
  { ecosystem: "pypi", dependency: "quart", sides: [REST_PROVIDER] },
  {
    ecosystem: "pypi",
    dependency: "django",
    sides: [REST_PROVIDER, STORAGE_CONSUMER],
  },
  {
    ecosystem: "pypi",
    dependency: "djangorestframework",
    label: "Django REST framework",
    sides: [REST_PROVIDER],
  },
  { ecosystem: "pypi", dependency: "bottle", sides: [REST_PROVIDER] },
  { ecosystem: "npm", dependency: "koa", sides: [REST_PROVIDER] },
  { ecosystem: "npm", dependency: "@hapi/hapi", sides: [REST_PROVIDER] },
  // A tRPC call is none of the kinds of boundary suss reads.
  { ecosystem: "npm", dependency: "@trpc/server", label: "tRPC", sides: [] },
  {
    ecosystem: "npm",
    dependency: "@angular/common",
    label: "Angular's HttpClient",
    sides: [{ semantics: "rest", role: "consumer" }],
  },
  { ecosystem: "rubygems", dependency: "sinatra", sides: [REST_PROVIDER] },
  { ecosystem: "rubygems", dependency: "grape", sides: [REST_PROVIDER] },
  // A Go library is listed without the major version at the end of its path.
  {
    ecosystem: "go",
    dependency: "github.com/labstack/echo",
    label: "Echo",
    sides: [REST_PROVIDER],
  },
  {
    ecosystem: "go",
    dependency: "github.com/gofiber/fiber",
    label: "Fiber",
    sides: [REST_PROVIDER],
  },
  {
    ecosystem: "go",
    dependency: "gorm.io/gorm",
    label: "GORM",
    sides: [STORAGE_CONSUMER],
  },
  {
    ecosystem: "go",
    dependency: "github.com/jmoiron/sqlx",
    label: "sqlx",
    sides: [STORAGE_CONSUMER],
  },
  {
    ecosystem: "crates",
    dependency: "actix-web",
    label: "Actix Web",
    sides: [REST_PROVIDER],
  },
  {
    ecosystem: "crates",
    dependency: "rocket",
    label: "Rocket",
    sides: [REST_PROVIDER],
  },
  { ecosystem: "crates", dependency: "warp", sides: [REST_PROVIDER] },
  { ecosystem: "crates", dependency: "sqlx", sides: [STORAGE_CONSUMER] },
  {
    ecosystem: "crates",
    dependency: "diesel",
    label: "Diesel",
    sides: [STORAGE_CONSUMER],
  },
  {
    ecosystem: "crates",
    dependency: "sea-orm",
    label: "SeaORM",
    sides: [STORAGE_CONSUMER],
  },
];

/**
 * The libraries `init` recognizes as having no pack yet, with the name
 * reports spell them under and the language their ecosystem uses.
 */
export function recognizedWithoutPackEntries(): ReadonlyArray<{
  name: string;
  dependency: string;
  language: Language | null;
}> {
  return RECOGNIZED_WITHOUT_A_PACK.map((entry) => ({
    name: entry.label ?? entry.dependency,
    dependency: entry.dependency,
    language: languageOfEcosystem(entry.ecosystem),
  }));
}

/** From version 2 on, a Go module's path ends in its major version, as in `chi/v5`. */
const GO_MAJOR_VERSION = /\/v\d+$/;

function libraryWithoutPack(library: DeclaredLibrary) {
  const name =
    library.ecosystem === "go"
      ? library.name.replace(GO_MAJOR_VERSION, "")
      : library.name;
  return RECOGNIZED_WITHOUT_A_PACK.find(
    (entry) =>
      entry.ecosystem === library.ecosystem && entry.dependency === name,
  );
}

/** The sides code that uses a library without a pack could be, by the name init reports it under. */
export function sidesOfLibraryWithoutPack(name: string): readonly PackSide[] {
  return (
    RECOGNIZED_WITHOUT_A_PACK.find(
      (entry) => (entry.label ?? entry.dependency) === name,
    )?.sides ?? []
  );
}

const BY_FILE: Array<{
  matches: (filename: string, file: string) => boolean;
  name: string;
  packageName: string;
  /** Suggest one command for the directory instead of one per file. */
  perDirectory?: boolean;
  describe: (relativePath: string) => string;
}> = [
  {
    matches: (f) => f === "template.yaml" || f === "template.yml",
    name: "cloudformation",
    packageName: "@suss/contract-cloudformation",
    describe: (p) => `a SAM template at ${p}`,
  },
  {
    // The CloudFormation reader leaves AppSync to its own reader, which
    // links each field through its resolver to the Lambda behind it.
    matches: (f, file) =>
      (f === "template.yaml" || f === "template.yml") && declaresAppSync(file),
    name: "appsync",
    packageName: "@suss/contract-appsync",
    describe: (p) => `an AppSync API in ${p}`,
  },
  {
    matches: (f) => f === "serverless.yml" || f === "serverless.yaml",
    name: "serverless",
    packageName: "@suss/contract-serverless",
    describe: (p) => `a Serverless Framework service at ${p}`,
  },
  {
    matches: (f, file) =>
      isConfigurationFile(f) && declaresWranglerWorker(file),
    name: "wrangler",
    packageName: "@suss/contract-wrangler",
    describe: (p) => `a Cloudflare Worker at ${p}`,
  },
  {
    matches: (f) => f === "schema.prisma",
    name: "prisma",
    packageName: "@suss/contract-prisma",
    describe: (p) => `a Prisma schema at ${p}`,
  },
  {
    matches: (f, file) => isGraphqlFile(f) && declaresTypes(file),
    name: "graphql",
    packageName: "@suss/contract-graphql",
    describe: (p) => `a GraphQL schema at ${p}`,
  },
  {
    // Projects write one operations file per screen, so the reader takes
    // the whole directory.
    matches: (f, file) =>
      isGraphqlFile(f) && !declaresTypes(file) && declaresOperations(file),
    name: "graphql-documents",
    packageName: "@suss/contract-graphql",
    perDirectory: true,
    describe: (p) => `GraphQL operations under ${p}`,
  },
  {
    // The OpenAPI reader also reads Swagger 2.0, and a Swagger project
    // usually calls its file swagger.json. A spec named after the product
    // is found by the version line at its top.
    matches: (f, file) =>
      /^(openapi|swagger)\.(ya?ml|json)$/.test(f) ||
      (/\.(ya?ml|json)$/.test(f) && declaresOpenApiVersion(file)),
    name: "openapi",
    packageName: "@suss/contract-openapi",
    describe: (p) => `an OpenAPI document at ${p}`,
  },
  {
    // Projects write one stories file per component, so the reader takes
    // the whole directory.
    matches: (f) => f.endsWith(".stories.tsx") || f.endsWith(".stories.ts"),
    name: "storybook",
    packageName: "@suss/contract-storybook",
    perDirectory: true,
    describe: (p) => `Storybook stories under ${p}`,
  },
];

const isGraphqlFile = (filename: string): boolean =>
  (filename.endsWith(".graphql") || filename.endsWith(".gql")) &&
  !filename.includes(".test.");

/** Tells a schema, which declares types, from a project's operations file, which does not. */
function declaresTypes(file: string): boolean {
  return describesTypes(textOf(file));
}

/**
 * Whether a document contains an operation. A file of fragments alone
 * gets inlined by codegen into the operations that spread them, and
 * reading it by itself does not turn up a boundary.
 */
function declaresOperations(file: string): boolean {
  return describesOperations(textOf(file));
}

/** How much of a JSON or YAML file to read when looking for an OpenAPI version. */
const SPEC_HEAD_BYTES = 4096;

/**
 * Whether the start of a JSON or YAML file says which OpenAPI or Swagger
 * version it follows. Every spec starts with that key or has it near the
 * top, so the rest of the file is not read.
 */
function declaresOpenApiVersion(file: string): boolean {
  const head = headOf(file, SPEC_HEAD_BYTES);
  return (
    /"(openapi"\s*:\s*"3|swagger"\s*:\s*"2)\./.test(head) ||
    /^(openapi:\s*["']?3|swagger:\s*["']?2)\./m.test(head)
  );
}

function declaresAppSync(file: string): boolean {
  return /AWS::AppSync::|AWS::Serverless::GraphQLApi/.test(textOf(file));
}

function declaresWranglerWorker(file: string): boolean {
  try {
    return wranglerFileToSummaries(file).length > 0;
  } catch {
    return true;
  }
}

function textOf(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** What suss can read in a project. `below` are manifests in folders below it to go by as well as its own. */
export async function inspectProject(
  root: string,
  below: readonly ManifestBelow[] = [],
): Promise<InitReport> {
  const resolved = path.resolve(root);
  const packs = await builtinDeclarations();
  const suggestions: PackSuggestion[] = [];
  const seen = new Set<string>();

  const add = (suggestion: PackSuggestion): void => {
    const key = `${suggestion.kind}:${suggestion.name}:${suggestion.file ?? ""}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    suggestions.push(suggestion);
  };

  const declared = declaredLibraries(resolved, below);
  for (const library of declared.named) {
    for (const pack of packs) {
      const dependency = pack.declares.dependencies.find(
        (candidate) =>
          candidate.ecosystem === library.ecosystem &&
          candidate.name === library.name,
      );
      const language = languageOfEcosystem(library.ecosystem);
      // A read finds units only in its own files, and recognises calls in
      // every body it walks, a sibling package's included.
      if (
        dependency === undefined ||
        language === null ||
        (library.inLocalPackage && pack.declares.kind !== "effects")
      ) {
        continue;
      }

      add({
        name: pack.name,
        packageName: pack.declares.package,
        because: `${library.name} in ${library.where}`,
        kind: pack.declares.kind,
        language,
        ...(pack.declares.configuration !== undefined
          ? { configuration: pack.declares.configuration }
          : {}),
        ...(library.inLocalPackage === true
          ? { throughLocalPackage: true }
          : {}),
        ...(library.listedIn === undefined
          ? {}
          : { listedIn: library.listedIn }),
      });
    }
  }

  const submodules = new Set(
    readSubmodules(resolved).map((submodule) => submodule.directory),
  );
  /** Matched files for each directory-level reader, keyed by reader name. */
  const walked = new Map<string, string[]>();
  for (const file of filesUnder(resolved, submodules)) {
    const relative = path.relative(resolved, file);
    const filename = path.basename(file);
    for (const rule of BY_FILE) {
      if (!rule.matches(filename, file)) {
        continue;
      }

      // A directory-level reader gets one command for all its files. Any
      // other reader gets a command per file, since two SAM templates in
      // one repository are two services.
      if (rule.perDirectory === true) {
        walked.set(rule.name, [...(walked.get(rule.name) ?? []), file]);
        continue;
      }

      add({
        name: rule.name,
        packageName: rule.packageName,
        because: rule.describe(relative),
        kind: "contract",
        file: relative,
      });
    }
  }

  for (const [name, files] of walked) {
    const rule = BY_FILE.find((candidate) => candidate.name === name);
    if (rule === undefined) {
      continue;
    }
    const directory =
      path.relative(resolved, commonDirectoryOf(files) ?? resolved) || ".";

    add({
      name,
      packageName: rule.packageName,
      because: rule.describe(directory),
      kind: "contract",
      file: directory,
    });
  }

  // Net::HTTP comes with Ruby and fetch with the runtime, so no manifest
  // lists them. Their packs are suggested whenever the project has
  // source in that language.
  const languages = detectLanguages(resolved);
  for (const pack of packs) {
    const language = languages.find(
      (detected) => detected === pack.declares.shippedWith,
    );
    if (language === undefined) {
      continue;
    }

    const calledIn = callOfShippedLibrary(
      resolved,
      language,
      pack.declares,
      suggestions,
    );
    const { configuration } = pack.declares;
    if (calledIn === null && configuration?.required === true) {
      continue;
    }

    add({
      name: pack.name,
      packageName: pack.declares.package,
      because:
        calledIn === null
          ? `${LANGUAGE_LABEL[language]} sources, and ${pack.name} reads what the language itself ships`
          : `${pack.name} is called in ${calledIn}`,
      kind: pack.declares.kind,
      language,
      shippedWithLanguage: true,
      ...(calledIn === null ? {} : { calledIn }),
      ...(configuration === undefined ? {} : { configuration }),
    });
  }

  for (const suggestion of [
    ...lambdaHandlerPacks(resolved, suggestions, languages),
    ...queueConsumerPacks(resolved, suggestions, languages, packs),
  ]) {
    add(suggestion);
  }

  const tsconfig = TSCONFIG_NAMES.map((name) => path.join(resolved, name)).find(
    (candidate) => fs.existsSync(candidate),
  );

  const recognizedWithoutPack = [
    ...new Set(
      declared.named.flatMap((library) => {
        const entry = libraryWithoutPack(library);
        return entry === undefined || library.inLocalPackage
          ? []
          : [entry.label ?? entry.dependency];
      }),
    ),
  ];

  return {
    root: resolved,
    tsconfig: tsconfig ?? null,
    suggestions: withoutIncludedPacks(
      withoutIdleShippedPacks(withGeneratedClients(resolved, suggestions)),
      (suggestion) => suggestion.name,
      packs,
    ),
    languages,
    unread: declared.unread,
    recognizedWithoutPack,
  };
}

/**
 * The suggestions with each OpenAPI document that has a client generated
 * from it in the project marked with where that client is. The code
 * calls the service such a document describes.
 */
function withGeneratedClients(
  root: string,
  suggestions: PackSuggestion[],
): PackSuggestion[] {
  const documentOf = (suggestion: PackSuggestion): string | null =>
    suggestion.kind === "contract" && suggestion.name === "openapi"
      ? (suggestion.file ?? null)
      : null;
  if (suggestions.every((suggestion) => documentOf(suggestion) === null)) {
    return suggestions;
  }

  const clients = generatedClientsUnder(root);
  if (clients.length === 0) {
    return suggestions;
  }
  return suggestions.map((suggestion) => {
    const file = documentOf(suggestion);
    const title =
      file === null ? null : openApiDocumentTitle(path.join(root, file));
    const client =
      title === null ? undefined : clientGeneratedFrom(clients, title);
    if (client === undefined) {
      return suggestion;
    }
    return {
      ...suggestion,
      because: `${suggestion.because}, with a client generated from it in ${client.directory}`,
      calledThrough: client.directory,
    };
  });
}

/** The pack that finds Lambda handlers in each language, or null when suss ships none. */
const LAMBDA_HANDLER_PACKS: Record<Language, string | null> = {
  typescript: "aws-lambda",
  python: "aws-lambda-python",
  ruby: "aws-lambda-ruby",
  go: null,
  rust: null,
};

/**
 * A Lambda need not import anything that marks it as one. A JavaScript
 * handler has no types to annotate it with, and a Python or Ruby one
 * none at all. So the SAM template or service file found next to the
 * source is what suggests the pack that finds its handlers.
 */
function lambdaHandlerPacks(
  root: string,
  suggestions: ReadonlyArray<PackSuggestion>,
  languages: readonly Language[],
): PackSuggestion[] {
  const manifest = functionManifestOf(suggestions);
  if (manifest?.file === undefined || !declaresFunctions(root, manifest)) {
    return [];
  }
  return languages.flatMap((language) => {
    const name = LAMBDA_HANDLER_PACKS[language];
    return name === null
      ? []
      : [
          {
            name,
            packageName: "@suss/framework-aws-lambda",
            because: `${LANGUAGE_LABEL[language]} sources, and Lambda functions in ${manifest.file}`,
            kind: "framework" as const,
            language,
          },
        ];
  });
}

/** The SAM template or Serverless service file found next to the source. */
function functionManifestOf(
  suggestions: ReadonlyArray<PackSuggestion>,
): PackSuggestion | undefined {
  return suggestions.find(
    (suggestion) =>
      suggestion.name === "cloudformation" || suggestion.name === "serverless",
  );
}

/** The pack that reads the message a queue-triggered handler decodes, or null in a language that has none. */
const QUEUE_CONSUMER_PACKS: Record<Language, string | null> = {
  typescript: "aws-sqs",
  python: null,
  ruby: null,
  go: null,
  rust: null,
};

/**
 * A handler that only drains a queue never imports the SQS client, and the
 * Lambda event types it may import say nothing about which events reach
 * it. So an SQS event source in the template or service file is what
 * suggests the pack that reads the message the handler decodes.
 */
function queueConsumerPacks(
  root: string,
  suggestions: ReadonlyArray<PackSuggestion>,
  languages: readonly Language[],
  packs: ReadonlyArray<{ name: string; declares: PackDeclaration }>,
): PackSuggestion[] {
  const manifest = functionManifestOf(suggestions);
  if (manifest?.file === undefined || !drainsAQueue(root, manifest)) {
    return [];
  }
  return languages.flatMap((language) => {
    const pack = packs.find(
      (candidate) => candidate.name === QUEUE_CONSUMER_PACKS[language],
    );
    return pack === undefined
      ? []
      : [
          {
            name: pack.name,
            packageName: pack.declares.package,
            because: `${LANGUAGE_LABEL[language]} sources, and a function an SQS queue triggers in ${manifest.file}`,
            kind: pack.declares.kind,
            language,
          },
        ];
  });
}

/**
 * Whether the manifest wires a function to an SQS queue: a SAM event of
 * type `SQS`, an event source mapping beside a queue the template
 * declares, or a Serverless `sqs` event.
 */
function drainsAQueue(root: string, manifest: PackSuggestion): boolean {
  const text = textOf(path.join(root, manifest.file ?? ""));
  if (manifest.name === "serverless") {
    return /^\s*-\s*sqs\s*:/m.test(text);
  }
  return (
    /^\s*Type:\s*["']?SQS["']?\s*$/m.test(text) ||
    (/AWS::Lambda::EventSourceMapping/.test(text) &&
      /AWS::SQS::Queue/.test(text))
  );
}

/** A service file always declares functions, and a template may declare none. */
function declaresFunctions(root: string, manifest: PackSuggestion): boolean {
  if (manifest.name !== "cloudformation" || manifest.file === undefined) {
    return true;
  }
  return /AWS::Serverless::Function|AWS::Lambda::Function/.test(
    textOf(path.join(root, manifest.file)),
  );
}

/**
 * A pack that comes with the language says nothing about a project in
 * which no pack of that language counts, so it is left out there.
 */
function withoutIdleShippedPacks(
  suggestions: ReadonlyArray<PackSuggestion>,
): PackSuggestion[] {
  const languagesThatCount = new Set(
    suggestions.filter(countsForProject).map(languageOf),
  );
  return suggestions.filter(
    (suggestion) =>
      suggestion.kind === "contract" ||
      languagesThatCount.has(languageOf(suggestion)),
  );
}

/**
 * The report with each contract whose reader finds nothing in its file
 * moved out of the suggestions, with why. The file looked like a contract
 * by its name or first lines, and only the reader can say whether anything
 * in it is readable.
 *
 * Only `init` asks this, because it prints commands for a person to run.
 * A bare `check` and `--out-dir` run the readers anyway and keep to a
 * time budget, so they take the report as `inspectProject` gives it.
 */
export async function withReadableContracts(
  report: InitReport,
): Promise<InitReport> {
  const [read] = await withContractsReadOnce(report.root, [report]);
  return read ?? report;
}

/**
 * Each report as `withReadableContracts` gives it, and with a file moved
 * out when a file in any of the reports declares its boundaries the same
 * way. The reports are of folders at or below `root`, whose summaries one
 * check reads together, so a spec copied into two of them would provide
 * every boundary twice.
 */
export async function withContractsReadOnce(
  root: string,
  reports: ReadonlyArray<InitReport>,
): Promise<InitReport[]> {
  const reads: ContractsRead[] = [];
  for (const report of reports) {
    reads.push(await readContractsOf(report));
  }

  const everyFile = new Map<RootContractFile, ContentByBoundary | null>();
  for (const [index, read] of reads.entries()) {
    const directory = path.relative(root, read.report.root);
    for (const { suggestion, file, content } of read.readable) {
      everyFile.set(
        {
          name: suggestion.name,
          file: path.join(directory, file),
          suggestion,
          index,
        },
        content,
      );
    }
  }
  const covered = contractsCoveredByAnother(root, everyFile);

  return reads.map((read, index) =>
    withContractsMovedOut(
      read,
      covered
        .filter(({ suggestion }) => suggestion.index === index)
        .map(({ suggestion, coveredBy }) => ({
          suggestion: suggestion.suggestion,
          coveredBy: path.relative(
            read.report.root,
            path.join(root, coveredBy),
          ),
        })),
    ),
  );
}

/** A contract file named by its path from the root every report is under. */
interface RootContractFile {
  name: string;
  file: string;
  suggestion: PackSuggestion;
  /** Which report the file is in. */
  index: number;
}

interface ContractsRead {
  report: InitReport;
  readable: Array<{
    suggestion: PackSuggestion;
    file: string;
    content: ContentByBoundary | null;
  }>;
  empty: Array<{ suggestion: PackSuggestion; entry: EmptyContract }>;
}

async function readContractsOf(report: InitReport): Promise<ContractsRead> {
  const read: ContractsRead = { report, readable: [], empty: [] };
  for (const suggestion of report.suggestions) {
    if (suggestion.kind !== "contract" || suggestion.file === undefined) {
      continue;
    }
    const result = await readForInit(
      suggestion.name as ContractSource,
      path.join(report.root, suggestion.file),
    );
    if ("content" in result) {
      read.readable.push({
        suggestion,
        file: suggestion.file,
        content: result.content,
      });
      continue;
    }
    read.empty.push({
      suggestion,
      entry: {
        name: suggestion.name,
        because: suggestion.because,
        file: suggestion.file,
        ...result,
      },
    });
  }
  return read;
}

function withContractsMovedOut(
  { report, empty }: ContractsRead,
  covered: ReadonlyArray<{ suggestion: PackSuggestion; coveredBy: string }>,
): InitReport {
  const dropped = new Set([
    ...empty.map(({ suggestion }) => suggestion),
    ...covered.map(({ suggestion }) => suggestion),
  ]);
  if (dropped.size === 0) {
    return report;
  }

  return {
    ...report,
    suggestions: withoutIdleShippedPacks(
      report.suggestions.filter((suggestion) => !dropped.has(suggestion)),
    ),
    emptyContracts: [
      ...(report.emptyContracts ?? []),
      ...empty.map(({ entry }) => entry),
    ],
    coveredContracts: [
      ...(report.coveredContracts ?? []),
      ...covered.map(({ suggestion, coveredBy }) => ({
        name: suggestion.name,
        because: suggestion.because,
        coveredBy,
      })),
    ],
  };
}

/** Why a contract file gives nothing, when its reader read it and found nothing it reads. */
export function readerFoundNothing(from: string): string {
  return `the ${from} reader didn't find anything it reads there`;
}

/**
 * What each boundary the reader gives says, or why it gives nothing.
 * What the reader would print on stderr is collected, since it belongs
 * to the `contract` run.
 */
async function readForInit(
  from: ContractSource,
  spec: string,
): Promise<
  { content: ContentByBoundary | null } | { reason: string; warnings: string[] }
> {
  const warnings: string[] = [];
  try {
    const { summaries, whole } = await sampleContract({ from, spec, warnings });
    if (summaries.length > 0) {
      // Part of a file cannot be compared with another file for copies.
      return { content: whole ? contentByBoundary(summaries) : null };
    }

    return { reason: readerFoundNothing(from), warnings };
  } catch (error) {
    return {
      reason: `the ${from} reader could not read it: ${error instanceof Error ? error.message : String(error)}`,
      warnings,
    };
  }
}

/**
 * The report with each language whose extract wouldn't find a file to
 * read moved out of the suggestions, with why. A folder without a
 * tsconfig of its own is read through the nearest one above it, and when
 * that one leaves the folder out, the extract reads nothing and fails.
 * The report also gains the JavaScript the tsconfig leaves out.
 */
export function withReadableCode(
  report: InitReport,
  packs: readonly NamedPack[] = [],
): InitReport {
  const code = report.suggestions.filter(
    (suggestion) => suggestion.kind !== "contract",
  );
  const languages = [...new Set(code.filter(countsForProject).map(languageOf))];
  const unreadable = languages.filter(
    (language) => !extractReadsAnything(report.root, language),
  );
  // A pack only a sibling package led to says nothing about this folder.
  const declared = new Set(
    code
      .filter(
        (suggestion) =>
          countsForProject(suggestion) &&
          suggestion.throughLocalPackage !== true,
      )
      .map(languageOf),
  );
  const { javascriptRead, javascriptLeftOut } = declared.has("typescript")
    ? javascriptOutsideAt(
        report.root,
        packs.filter(({ name }) => code.some((one) => one.name === name)),
      )
    : NO_JAVASCRIPT_OUTSIDE;
  const read: InitReport = {
    ...report,
    ...(javascriptRead === null ? {} : { javascriptRead }),
    ...(javascriptLeftOut === null ? {} : { javascriptLeftOut }),
  };
  if (unreadable.length === 0) {
    return read;
  }

  return {
    ...read,
    suggestions: report.suggestions.filter(
      (suggestion) =>
        suggestion.kind === "contract" ||
        !unreadable.includes(languageOf(suggestion)),
    ),
    emptyExtracts: [
      ...(report.emptyExtracts ?? []),
      ...unreadable
        .filter((language) => declared.has(language))
        .map((language) => ({
          language,
          packs: code
            .filter((suggestion) => languageOf(suggestion) === language)
            .map((suggestion) => suggestion.name),
          reason: whyNoFileIsRead(report.root, language),
        })),
    ],
  };
}

function whyNoFileIsRead(root: string, language: Language): string {
  const tsconfig = language === "typescript" ? findNearestTsconfig(root) : null;
  if (tsconfig === null) {
    return `there is no ${LANGUAGE_LABEL[language]} source here for an extract to read`;
  }

  if (path.dirname(tsconfig) === root) {
    return `${path.basename(tsconfig)} here doesn't include any source file`;
  }
  return whyFolderIsLeftOut(root, tsconfig);
}

interface DeclaredLibrary {
  ecosystem: Ecosystem;
  name: string;
  /** The manifest or field that listed it. */
  where: string;
  /** True when a package of this repository the project depends on listed it, rather than the project itself. */
  inLocalPackage?: boolean;
  /** The folder below the project whose manifest listed it, when that isn't the project's own. */
  listedIn?: string;
}

interface DeclaredLibraries {
  named: DeclaredLibrary[];
  unread: UnreadDependencies[];
}

const LIBRARIES_DECLARED: Record<
  Language,
  (root: string) => DeclaredLibraries
> = {
  typescript: (root) => ({ named: npmDependenciesOf(root), unread: [] }),
  python: (root) => librariesFrom("pypi", readPythonDependencies(root)),
  ruby: (root) => librariesFrom("rubygems", readRubyDependencies(root)),
  go: (root) => librariesFrom("go", readGoDependencies(root)),
  rust: (root) => librariesFrom("crates", readRustDependencies(root)),
};

function librariesFrom(
  ecosystem: Ecosystem,
  declared: DeclaredDependencies,
): DeclaredLibraries {
  return {
    named: declared.named.map((dependency) => ({ ecosystem, ...dependency })),
    unread: declared.unread,
  };
}

/**
 * The libraries every manifest in the project declares, and the places
 * suss could not read. A submodule that was never checked out counts as
 * unread, because it hides its dependencies the same way an unreadable
 * manifest does.
 */
function declaredLibraries(
  root: string,
  below: readonly ManifestBelow[] = [],
): DeclaredLibraries {
  const byLanguage = LANGUAGES.map((language) =>
    LIBRARIES_DECLARED[language](root),
  );
  const named = [
    ...byLanguage.flatMap((declared) => declared.named),
    ...below.flatMap((manifest) => librariesBelow(root, manifest)),
  ];
  const unread = byLanguage.flatMap((declared) => declared.unread);

  for (const submodule of readSubmodules(root)) {
    if (!submodule.checkedOut) {
      unread.push({
        where: submodule.declaredPath,
        reason:
          "this submodule is not checked out, so suss can read neither the code in it nor what it depends on. Run `git submodule update --init --recursive`.",
        aboutRepository: true,
      });
    }
  }

  return { named, unread };
}

/** The libraries a manifest below the project lists, with where each is written from the project. */
export function librariesBelow(
  root: string,
  { language, directory }: ManifestBelow,
): DeclaredLibrary[] {
  return LIBRARIES_DECLARED[language](path.join(root, directory)).named.map(
    (library) => ({
      ...library,
      where:
        language === "typescript"
          ? `${library.where} of ${path.join(directory, "package.json")}`
          : path.join(directory, library.where),
      listedIn: directory,
    }),
  );
}

/**
 * A file in the project that calls a library the language ships, or null.
 * The search is skipped when something else in that language led to a
 * pack, which keeps init fast on a large project that already has its
 * framework's pack. A pack that needs a config file is always searched
 * for, so init asks for the file only in a project that calls the library.
 */
function callOfShippedLibrary(
  root: string,
  language: Language,
  declares: PackDeclaration,
  suggestions: ReadonlyArray<PackSuggestion>,
): string | null {
  if (declares.sourcePattern === undefined) {
    return null;
  }

  // A pack only a sibling package led to leaves this folder's own calls to find.
  const languageAlreadyCounts = suggestions.some(
    (suggestion) =>
      suggestion.language === language &&
      countsForProject(suggestion) &&
      suggestion.throughLocalPackage !== true,
  );
  if (languageAlreadyCounts && declares.configuration?.required !== true) {
    return null;
  }

  return firstSourceMatching(root, language, declares.sourcePattern);
}

/**
 * The project's npm dependencies, with those of the sibling packages it
 * depends on. The project's read follows its calls into a sibling's code,
 * so it needs the packs that recognise what that code touches.
 */
function npmDependenciesOf(root: string): DeclaredLibrary[] {
  return dependenciesThroughLocalPackages(root).map((dependency) => ({
    ecosystem: "npm",
    name: dependency.name,
    where:
      dependency.through === null
        ? dependency.field
        : `${dependency.field} of ${dependency.through}`,
    ...(dependency.through === null ? {} : { inLocalPackage: true }),
  }));
}

function* filesUnder(
  dir: string,
  submodules: ReadonlySet<string>,
  depth = 0,
): Generator<string> {
  // Projects keep GraphQL operations next to the screens that send them,
  // well down the tree. A folder with its own package.json or repository
  // is skipped below, so the walk stays inside this project.
  if (depth > PROJECT_WALK_DEPTH) {
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (isSkippedDirectory(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (TEST_DIRECTORIES.has(entry.name)) {
        continue;
      }

      // A directory with its own package.json is a separate project.
      if (depth > 0 && fs.existsSync(path.join(full, "package.json"))) {
        continue;
      }
      // Skip a nested repository unless .gitmodules lists it. A listed
      // submodule contains code this project imports.
      if (
        depth > 0 &&
        fs.existsSync(path.join(full, ".git")) &&
        !submodules.has(path.resolve(full))
      ) {
        continue;
      }
      yield* filesUnder(full, submodules, depth + 1);
    } else {
      yield full;
    }
  }
}

/**
 * The output name for one contract command. When one reader gets several
 * files, each output name includes its source file, so the second
 * command does not overwrite the first command's output.
 */
function contractOutput(
  item: PackSuggestion,
  contracts: ReadonlyArray<PackSuggestion>,
): string {
  const sameReader = contracts.filter(
    (other) => other.name === item.name,
  ).length;
  if (sameReader < 2 || item.file === undefined) {
    return item.name;
  }
  return `${item.name}-${slugOf(item.file.replace(/\.[^./]+$/, ""))}`;
}

/**
 * Whether a pack is a reason to set the project up. A pack for a library
 * that comes with the language fits every project in it, so it counts
 * only once a file in the project calls that library.
 */
export function countsForProject(suggestion: PackSuggestion): boolean {
  return (
    suggestion.shippedWithLanguage !== true || suggestion.calledIn !== undefined
  );
}

/** The packs that something in this project led to. */
export function declaredPacks(report: InitReport): PackSuggestion[] {
  return report.suggestions.filter(countsForProject);
}

/** One `suss` command init prints and the guided form runs, from the directory init ran in. */
export interface ReadCommand {
  /** The arguments after `suss`. */
  args: string[];
  /** For an extract, the language it reads. */
  language?: Language;
  /**
   * True when every pack in an extract reads calls inside units that
   * another pack finds first, so run on its own it comes back empty.
   */
  effectsOnly: boolean;
  /** The config files the command passes, from the directory init ran in, which have to be written before it runs. */
  needsConfig: string[];
  /** The summaries file the command writes, from the directory init ran in. */
  output: string;
}

/**
 * The extract and contract commands for one project, written to run from
 * the directory init ran in: `directory` is where the project is from
 * there. Every output goes into one `summaries/` folder, named for the
 * project, so one `check` over that folder sees every side.
 */
export function readCommands(
  report: InitReport,
  directory = ".",
): ReadCommand[] {
  const prefix = directory === "." ? "" : `${slugOf(directory)}-`;
  const code = inReportOrder(
    report.suggestions.filter((s) => s.kind !== "contract"),
  );
  // A language gets a command once one of its packs counts. The other
  // packs in that language come along, since they read the same files.
  const languages = [...new Set(code.filter(countsForProject).map(languageOf))];
  const mixed = languages.length > 1 || (report.languages ?? []).length > 1;

  const extracts = languages.map((language): ReadCommand => {
    const items = code.filter((item) => languageOf(item) === language);
    const args = ["extract"];
    if (directory !== ".") {
      args.push("--dir", directory);
    }
    // A directory with more than one language is read as whichever its
    // manifest says, so each command says which one it wants.
    if (language !== "typescript" || mixed) {
      args.push("--lang", language);
    }
    const configs = items.flatMap((item) =>
      passesItsConfig(item, report.root)
        ? [{ item, file: path.join(directory, item.configuration?.file ?? "") }]
        : [],
    );
    for (const item of items) {
      const config = configs.find((one) => one.item === item);
      args.push(
        "-f",
        config === undefined ? item.name : `${item.name}=${config.file}`,
      );
    }
    const name = languages.length === 1 ? "code" : language;
    const output = `summaries/${prefix}${name}.json`;

    return {
      args: [...args, "-o", output],
      output,
      language,
      effectsOnly: !items.some(
        (item) => countsForProject(item) && item.kind !== "effects",
      ),
      needsConfig: configs.map((config) => config.file),
    };
  });

  const contracts = report.suggestions.filter((s) => s.kind === "contract");
  const contractCommands = contracts.flatMap((item): ReadCommand[] => {
    if (item.file === undefined) {
      return [];
    }

    const file = path.join(directory, item.file);
    const output = `summaries/${prefix}${contractOutput(item, contracts)}.json`;
    return [
      {
        args: ["contract", "--from", item.name, file, "-o", output],
        output,
        effectsOnly: false,
        needsConfig: [],
      },
    ];
  });

  return [...extracts, ...contractCommands];
}

/**
 * Whether a printed command passes the pack its config file. It does when
 * the file is there, or when the report above the command says what to
 * write to it, so every command runs once the report is followed. A pack
 * that runs on its own defaults gets no file.
 */
function passesItsConfig(item: PackSuggestion, projectRoot: string): boolean {
  const configuration = item.configuration;
  if (configuration === undefined) {
    return false;
  }
  return (
    configuration.required ||
    fs.existsSync(path.join(projectRoot, configuration.file)) ||
    settledValues(configuration, projectRoot, item.language, item.listedIn) !==
      null
  );
}

const KIND_ORDER: Record<PackSuggestion["kind"], number> = {
  framework: 0,
  client: 1,
  effects: 2,
  contract: 3,
};

/** The packs in the order the report lists them, so a command reads in the same order as the groups above it. */
function inReportOrder(
  suggestions: ReadonlyArray<PackSuggestion>,
): PackSuggestion[] {
  return [...suggestions].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind],
  );
}

function slugOf(text: string): string {
  return text.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * The printed report for one project. `directory` is where the project
 * is from the directory init ran in, and every path in the commands
 * starts from there, so a user can paste them without changing folder.
 */
export function formatInitReport(report: InitReport, directory = "."): string {
  const lines: string[] = [];
  const { suggestions } = report;

  if (declaredPacks(report).length === 0) {
    lines.push(...nothingToReadLines(report));
    lines.push(...notReadLines(report));
    return `${lines.join("\n")}\n`;
  }

  lines.push(
    `${green("✓")} Found ${bold(describeCount(suggestions.length, "thing"))} to read in ${report.root}`,
  );
  lines.push("");
  lines.push(...packGroupLines(report));
  lines.push(...setupStepLines([{ report, directory }]));

  const readsTypeScript = readCommands(report, directory).some(
    (command) => !command.effectsOnly && command.language === "typescript",
  );
  if (report.tsconfig === null && readsTypeScript) {
    lines.push("");
    lines.push(
      dim(
        "   No tsconfig here, so suss reads the directory. Pass -p to point it",
      ),
    );
    lines.push(dim("   at a particular one instead."));
  }

  lines.push(...notReadLines(report));

  return `${lines.join("\n")}\n`;
}

/** The packs a project needs, grouped by what each reads, with why each was picked. */
function packGroupLines(report: InitReport): string[] {
  const { suggestions } = report;
  const contracts = suggestions.filter((s) => s.kind === "contract");
  const lines: string[] = [];
  for (const group of [
    {
      label: "Your code",
      items: suggestions.filter(
        (s) => s.kind === "framework" || s.kind === "client",
      ),
    },
    {
      label: "What your code reaches",
      items: suggestions.filter((s) => s.kind === "effects"),
    },
    {
      label: "Declared contracts",
      items: contracts.filter((s) => s.calledThrough === undefined),
    },
    {
      label: "Contracts for services your code may call",
      items: contracts.filter((s) => s.calledThrough !== undefined),
    },
  ]) {
    if (group.items.length === 0) {
      continue;
    }
    lines.push(`  ${bold(group.label)}`);
    for (const item of group.items) {
      lines.push(`    ${cyan(item.name.padEnd(16))} ${dim(item.because)}`);
    }
    lines.push("");
  }
  return lines;
}

/**
 * Every pack ships inside the CLI, so the CLI is the only package to
 * install. The packs' own package names are private, and npm has old
 * copies of some of them that this version of suss would never load.
 */
export const SUSS_CLI_PACKAGE = "@suss/cli";
export const SUSS_INSTALL_COMMAND = `npm install --save-dev ${SUSS_CLI_PACKAGE}`;

/** A project and where it is from the directory init ran in. */
export interface ProjectAt {
  report: InitReport;
  directory: string;
}

/**
 * Install, read and compare, once for every project given, since they
 * all read into one `summaries/` folder that one check compares.
 */
export function setupStepLines(projects: ReadonlyArray<ProjectAt>): string[] {
  const lines = [
    bold("1. Install suss"),
    "",
    `   ${SUSS_INSTALL_COMMAND}`,
    "",
    bold("2. Read each side into one folder"),
    "",
  ];

  const commands = projects.map(({ report, directory }) => ({
    report,
    directory,
    commands: readCommands(report, directory),
  }));
  for (const { report, directory, commands: own } of commands) {
    const extracts = own.some(
      (command) => !command.effectsOnly && command.args[0] === "extract",
    );
    if (extracts) {
      lines.push(
        ...configurationLines(
          inReportOrder(
            report.suggestions.filter((s) => s.kind !== "contract"),
          ),
          report.root,
          directory,
        ),
      );
    }
  }
  // One extract per language, because each pack works with one
  // language's adapter.
  for (const { commands: own } of commands) {
    for (const command of own.filter((one) => !one.effectsOnly)) {
      lines.push(`   suss ${command.args.join(" ")}`);
    }
  }
  for (const { report, commands: own } of commands) {
    const effects = report.suggestions.filter((s) => s.kind === "effects");
    for (const command of own.filter((one) => one.effectsOnly)) {
      lines.push(...effectsOnlyLines(command, effects));
    }
  }

  return [
    ...lines,
    "",
    bold("3. Compare them"),
    "",
    "   suss check --dir summaries/",
    "",
    dim("   It exits non-zero on an error. These commands work as a CI step."),
    dim(
      "   A finding you accept goes in .sussignore, and check prints the rule to paste.",
    ),
  ];
}

/** The opening of a report with no command to print. */
function nothingToReadLines(report: InitReport): string[] {
  if (report.sharedLibrary !== undefined) {
    return [
      `${green("✓")} ${report.root} is shared code without an entry point.`,
    ];
  }

  if ((report.emptyExtracts ?? []).length > 0) {
    return [
      `${yellow("!")} Packs matched in ${report.root}, but an extract there wouldn't find a file to read.`,
    ];
  }

  return [
    `${yellow("!")} suss didn't find anything in ${report.root} that matches a pack.`,
    "",
    dim("  suss reads code through a pack per framework, client, or schema it"),
    dim(
      "  recognizes, and this project's dependencies don't include any of them.",
    ),
    dim("  Run `suss --help` for the built-in list."),
  ];
}

/** Everything init found and prints no command for, with why, and the JavaScript a command reads although the tsconfig doesn't include it. */
export function notReadLines(report: InitReport): string[] {
  return [
    ...recognizedWithoutPackLines(report),
    ...unreadLines(report),
    ...sharedLibraryLines(report),
    ...emptyExtractLines(report),
    ...javascriptReadLines(report),
    ...javascriptLeftOutLines(report),
    ...sourceOutsideLines(report),
    ...emptyContractLines(report),
    ...coveredContractLines(report),
    ...unnamedLanguageLines(report),
  ];
}

/** A suggestion's language, with TypeScript for a contract, which has none. */
export const languageOf = (suggestion: PackSuggestion): Language =>
  suggestion.language ?? "typescript";

/**
 * An effects pack run alone writes an empty file, so the report prints
 * the command unfinished with a warning in place of a runnable one.
 */
function effectsOnlyLines(
  command: ReadCommand,
  effects: ReadonlyArray<PackSuggestion>,
): string[] {
  const output = command.args.indexOf("-o");
  const unfinished =
    output === -1 ? command.args : command.args.slice(0, output);
  const named = effects.filter((item) => languageOf(item) === command.language);
  return [
    `   ${dim(`suss ${unfinished.join(" ")} ...`)}`,
    "",
    `   ${yellow("!")} ${listOfNames(named)} ${named.length === 1 ? "reads calls" : "read calls"} inside handlers and`,
    "     components that another pack finds first, so on its own it comes",
    "     back empty. Add the pack for whatever serves this project, and",
    "     see `suss --help` for the built-in list.",
  ];
}

/**
 * For each pack that takes config, the config `init --write` would write.
 * When the project does not say and the pack has no defaults, what the
 * pack needs and an example to fill in instead.
 */
function configurationLines(
  items: ReadonlyArray<PackSuggestion>,
  projectRoot: string,
  directory: string,
): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const configuration = item.configuration;
    if (configuration === undefined) {
      continue;
    }

    const said = packConfigurationLines(
      item,
      configuration,
      projectRoot,
      path.join(directory, configuration.file),
    );
    if (said.length > 0) {
      lines.push(...said, "");
    }
  }
  return lines;
}

/**
 * What to write to a pack's config file before the command that passes
 * it runs. Every value comes with where the project states it, since a
 * value init worked out is one the user should be able to check.
 */
function packConfigurationLines(
  item: PackSuggestion,
  configuration: PackConfiguration,
  projectRoot: string,
  shown: string,
): string[] {
  if (fs.existsSync(path.join(projectRoot, configuration.file))) {
    return [`   ${cyan(item.name)} reads ${shown}, which is already here.`];
  }

  const settled = settledValues(
    configuration,
    projectRoot,
    item.language,
    item.listedIn,
  );
  if (settled !== null) {
    return [
      `   ${cyan(item.name)} reads ${shown}.${settled.from === undefined ? "" : ` The value comes from ${settled.from}.`}`,
      ...(settled.choice === undefined
        ? []
        : [`   ${yellow("!")} ${settled.choice}`]),
      dim(`   Write this to ${shown}, or run \`suss init --write\`:`),
      dim(`     ${JSON.stringify(settled.values)}`),
    ];
  }

  if (!configuration.required) {
    return [];
  }
  return [
    `   ${cyan(item.name)} ${configurationNeed(configuration)} ${configuration.why}`,
    dim(`   Write that to ${shown}:`),
    dim(`     ${JSON.stringify(configuration.example)}`),
  ];
}

/** The values init writes for a pack, and where the project states them. */
export interface SettledValues {
  values: Record<string, unknown>;
  /** Where the project states them. Absent when they are the pack's own defaults. */
  from?: string;
  /** Set when the project declares more than one database: which one init took, in a sentence. */
  choice?: string;
}

/**
 * The values init writes for a pack: what the pack reads from the
 * project, then the database the project declares, over the pack's
 * defaults. Null when there is none of them. `language` keeps a
 * database driver another language's manifest lists out of the choice.
 */
export function settledValues(
  configuration: PackConfiguration,
  projectRoot: string,
  language?: Language,
  /** The folder of the manifest that led to the pack, when it's below the project. */
  listedIn?: string,
): SettledValues | null {
  const read = configuration.readFromProject?.(projectRoot) ?? null;
  const database = databaseFor(
    configuration,
    projectRoot,
    () => librariesIn(projectRoot, language, listedIn),
    read,
  );
  if (
    read === null &&
    database === null &&
    configuration.defaults === undefined
  ) {
    return null;
  }

  const from = read?.from ?? database?.from;
  return {
    values: {
      ...configuration.defaults,
      ...database?.values,
      ...read?.values,
    },
    ...(from === undefined ? {} : { from }),
    ...(database?.choice === undefined ? {} : { choice: database.choice }),
  };
}

export function valuesFor(
  configuration: PackConfiguration,
  projectRoot: string,
  language?: Language,
  listedIn?: string,
): Record<string, unknown> | null {
  return (
    settledValues(configuration, projectRoot, language, listedIn)?.values ??
    null
  );
}

/** The libraries the project declares in one language, or in every one. */
function librariesIn(
  projectRoot: string,
  language?: Language,
  listedIn?: string,
): DeclaredLibrary[] {
  if (language === undefined) {
    return declaredLibraries(projectRoot).named;
  }

  const below =
    listedIn === undefined ? [] : [{ language, directory: listedIn }];
  return declaredLibraries(projectRoot, below).named.filter(
    (library) => languageOfEcosystem(library.ecosystem) === language,
  );
}

/**
 * The database for a pack that takes one: what the pack read from the
 * library's own settings, else the first one the project declares.
 */
function databaseFor(
  configuration: PackConfiguration,
  projectRoot: string,
  libraries: () => readonly DeclaredLibrary[],
  read: ProjectValues | null,
): (ProjectValues & { choice?: string }) | null {
  const option = configuration.databaseOption;
  if (option === undefined) {
    return null;
  }

  const stated = read?.values[option];
  const found = [
    ...(typeof stated === "string" && read !== null
      ? [{ storageSystem: stated, from: read.from }]
      : []),
    ...databasesDeclaredIn(projectRoot, libraries()),
  ];
  const [picked, ...rest] = found;
  if (picked === undefined) {
    return null;
  }

  const others = rest.filter(
    (other, index) =>
      other.storageSystem !== picked.storageSystem &&
      rest.findIndex((one) => one.storageSystem === other.storageSystem) ===
        index,
  );
  return {
    values: { [option]: picked.storageSystem },
    from: picked.from,
    ...(others.length === 0
      ? {}
      : {
          choice: `The project declares more than one database, and init took ${picked.storageSystem} from ${picked.from} over ${others.map((other) => `${other.storageSystem} from ${other.from}`).join(" and ")}.`,
        }),
  };
}

/** How much a pack reads without its config, as the start of a sentence that `why` finishes. */
export function configurationNeed(configuration: PackConfiguration): string {
  return configuration.required
    ? "doesn't read anything until you tell it"
    : "reads more if you tell it";
}

function unreadLines(report: InitReport): string[] {
  const unread = report.unread ?? [];
  if (unread.length === 0) {
    return [];
  }

  const lines = ["", `  ${yellow("!")} ${bold("Unread")}`];
  for (const entry of unread) {
    lines.push(`    ${cyan(entry.where)}  ${dim(entry.reason)}`);
  }
  lines.push(
    dim(
      "    A library named only in one of these is a pack suss cannot suggest.",
    ),
  );
  return lines;
}

/** A skipped contract's reader warnings past this many are counted rather than listed. */
const WARNINGS_SHOWN = 3;

function emptyContractLines(report: InitReport): string[] {
  const empty = report.emptyContracts ?? [];
  if (empty.length === 0) {
    return [];
  }

  const lines = ["", `  ${yellow("!")} ${bold("Contracts left out")}`];
  const indent = `    ${"".padEnd(16)} `;
  for (const entry of empty) {
    lines.push(`    ${cyan(entry.name.padEnd(16))} ${dim(entry.because)}`);
    lines.push(`${indent}${dim(entry.reason)}`);
    for (const warning of entry.warnings.slice(0, WARNINGS_SHOWN)) {
      lines.push(`${indent}${dim(`  ${warning}`)}`);
    }
    const more = entry.warnings.length - WARNINGS_SHOWN;
    if (more > 0) {
      lines.push(`${indent}${dim(`  and ${more} more`)}`);
    }
  }
  lines.push(
    dim(
      "    suss doesn't print a command for these, since it wouldn't read anything.",
    ),
  );
  return lines;
}

function coveredContractLines(report: InitReport): string[] {
  const covered = report.coveredContracts ?? [];
  if (covered.length === 0) {
    return [];
  }

  const lines = [
    "",
    `  ${yellow("!")} ${bold("Contracts another file already declares")}`,
  ];
  const indent = `    ${"".padEnd(16)} `;
  for (const entry of covered) {
    lines.push(`    ${cyan(entry.name.padEnd(16))} ${dim(entry.because)}`);
    lines.push(
      `${indent}${dim(`${entry.coveredBy} describes every boundary in it the same way`)}`,
    );
  }
  lines.push(
    dim(
      "    suss doesn't print a command for these, since reading both would report each finding twice.",
    ),
  );
  return lines;
}

function sharedLibraryLines(report: InitReport): string[] {
  const library = report.sharedLibrary;
  if (library === undefined) {
    return [];
  }

  const indent = `    ${"".padEnd(16)} `;
  const readBy =
    library.readBy.length === 0
      ? "it isn't reached: the packages here that suss reads don't depend on it"
      : `read through ${joinNames(library.readBy)}, which depend on it`;
  return [
    "",
    `  ${bold("Shared code")}`,
    `    ${cyan(LANGUAGE_LABEL.typescript.padEnd(16))} ${dim(readBy)}`,
    `${indent}${dim(`without a separate extract, since its packs (${library.packs.join(", ")}) don't find a route or handler in it to start from`)}`,
  ];
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) {
    return names[0] ?? "";
  }
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function emptyExtractLines(report: InitReport): string[] {
  const empty = report.emptyExtracts ?? [];
  if (empty.length === 0) {
    return [];
  }

  const lines = ["", `  ${yellow("!")} ${bold("Code left out")}`];
  const indent = `    ${"".padEnd(16)} `;
  for (const entry of empty) {
    lines.push(
      `    ${cyan(LANGUAGE_LABEL[entry.language].padEnd(16))} ${dim(`would run ${entry.packs.join(", ")}`)}`,
    );
    lines.push(`${indent}${dim(entry.reason)}`);
  }
  lines.push(
    dim(
      "    suss doesn't print an extract for these, since it wouldn't read anything.",
    ),
  );
  return lines;
}

function javascriptReadLines({ javascriptRead }: InitReport): string[] {
  return javascriptRead === undefined
    ? []
    : [
        "",
        `  ${bold("JavaScript outside the tsconfig")}`,
        ...describeJavaScriptRead(javascriptRead).map(
          (line) => `    ${dim(line)}`,
        ),
      ];
}

function javascriptLeftOutLines(report: InitReport): string[] {
  const leftOut = report.javascriptLeftOut;
  if (leftOut === undefined || !isLeftOutWorthSaying(leftOut)) {
    return [];
  }

  const { problem, fix } = describeJavaScriptLeftOut(leftOut);
  return [
    "",
    `  ${yellow("!")} ${bold("JavaScript left out")}`,
    `    ${dim(problem)}`,
    `    ${dim(fix)}`,
  ];
}

/** The source outside every project in the languages that no pack reads from this folder. */
export function sourceLeftOut(report: InitReport): SourceOutside[] {
  const read = new Set(
    report.suggestions
      .filter((suggestion) => suggestion.kind !== "contract")
      .map(languageOf),
  );
  return (report.sourceOutside ?? []).filter(
    (outside) => !read.has(outside.language),
  );
}

function sourceOutsideLines(report: InitReport): string[] {
  return sourceLeftOut(report).flatMap((outside) => {
    const said = describeSourceOutside(outside, outside.language);
    return [
      "",
      `  ${yellow("!")} ${bold("Source left out")}`,
      `    ${dim(`${said.what}, because ${said.why}.`)}`,
      `    ${dim(said.remedy)}`,
    ];
  });
}

/** Languages with source in the project that no suggested pack reads. */
export function unnamedLanguages(report: InitReport): Language[] {
  const languages = report.languages ?? [];
  const covered = new Set([
    ...report.suggestions.map(languageOf),
    ...(report.emptyExtracts ?? []).map((entry) => entry.language),
  ]);
  return languages.filter(
    (language) =>
      !covered.has(language) &&
      // Ignore a stray script. A language counts when it has a project
      // file, or when it is the only language here.
      (languages.length === 1 ||
        projectFilesOf(report.root, language).length > 0),
  );
}

export function recognizedWithoutPackSentence(name: string): string {
  return `This project depends on ${name}, which suss knows and has no pack for yet, so the code built on it is not read.`;
}

function recognizedWithoutPackLines(report: InitReport): string[] {
  return (report.recognizedWithoutPack ?? []).flatMap((name) => [
    "",
    `${yellow("!")} ${recognizedWithoutPackSentence(name)}`,
  ]);
}

export function unnamedLanguageSentence(language: Language): string {
  return `There is ${LANGUAGE_LABEL[language]} code here and suss could not tell which packs read it.`;
}

function unnamedLanguageLines(report: InitReport): string[] {
  const uncovered = unnamedLanguages(report);
  if (uncovered.length === 0) {
    return [];
  }

  const lines = [""];
  for (const language of uncovered) {
    lines.push(`  ${yellow("!")} ${unnamedLanguageSentence(language)}`);
  }
  lines.push(
    dim("    Name one yourself with -f, and `suss --help` lists them all."),
  );
  return lines;
}

function describeCount(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function listOfNames(items: ReadonlyArray<PackSuggestion>): string {
  const names = items.map((item) => cyan(item.name));
  if (names.length <= 1) {
    return names[0] ?? "";
  }
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
