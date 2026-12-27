/**
 * `suss infer stub <package>` drafts a stub for a package suss cannot
 * read, from how the project uses it. An author then fills in the blanks
 * from the package's own source.
 *
 * What counts as use differs by language. In TypeScript it is each call
 * into the package, with the arguments seen there. In Python it is each
 * import of the package or one of its submodules, because a Python pack
 * matches a wrapper module by its exact name. In Ruby it is each
 * `require` of the package and each class whose superclass comes from it,
 * because `baseClassNames` matches a superclass by the name written in
 * the source. Drafts go to `suss/stubs/`, where the stub loader reads.
 */

import fs from "node:fs";
import path from "node:path";

import { findNearestTsconfig } from "@suss/adapter-typescript/project-files";
import { hideSecrets } from "@suss/behavioral-ir";

import { resolveSource } from "./extract.js";
import { LANGUAGE_LABEL, languageOfProject } from "./language.js";
import { LANGUAGE_ADAPTERS } from "./languageAdapters.js";
import { saysLeftAlone } from "./leftAlone.js";
import { rubyRootClassNames } from "./stubs.js";
import { UsageError } from "./usageError.js";

import type { PythonImportEvidence } from "@suss/adapter-python";
import type { RubyStubEvidence } from "@suss/adapter-ruby";
import type { StubCallEvidence } from "@suss/adapter-typescript";
import type { EffectArg } from "@suss/extractor";
import type { Language } from "./language.js";

export interface StubDraftOptions {
  package: string;
  tsconfig?: string;
  dir?: string;
  /** Write here instead of `suss/stubs/`; `-` prints to stdout. */
  output?: string;
}

type ReadArg = NonNullable<EffectArg>;

const ARG_RENDERERS: {
  [K in ReadArg["kind"]]: (arg: Extract<ReadArg, { kind: K }>) => string;
} = {
  string: (arg) => JSON.stringify(arg.value),
  number: (arg) => String(arg.value),
  boolean: (arg) => String(arg.value),
  null: () => "null",
  undefined: () => "undefined",
  object: (arg) => `{${Object.keys(arg.fields).join(", ")}}`,
  keywords: (arg) =>
    Object.keys(arg.fields)
      .map((name) => `${name}=...`)
      .join(", "),
  array: (arg) => `[${arg.items.length} items]`,
  template: (arg) => arg.sourceText,
  identifier: (arg) => arg.name,
  call: (arg) => `${arg.callee}(...)`,
};

/** A `?` marks an argument the adapter could not read, which a written `null` is not. */
function renderArg(arg: EffectArg): string {
  if (arg === null) {
    return "?";
  }
  const renderer = ARG_RENDERERS[arg.kind] as (one: ReadArg) => string;
  return renderer(arg);
}

const SITES_SHOWN = 3;

function statementLines(one: StubCallEvidence): string[] {
  const name = one.exportPath.join(".");
  const count = one.calls.length;
  const lines = [
    `  # ${name}: ${count} ${count === 1 ? "call" : "calls"}`,
    ...one.calls.slice(0, SITES_SHOWN).map((call) => {
      // `set("password", "...")` passes a password, which only the callee can say.
      const shown = hideSecrets({ callee: name, args: call.args });
      const args = shown.args.map(renderArg).join(", ");
      return `  #   ${call.file}:${call.line}  (${args})`;
    }),
    "  - kind: performs-call",
    `    export: ${JSON.stringify(name)}`,
    `    system: ""  # what the call reaches: aws.sqs, aws.events, axios`,
    "    spec: {}  # aws.sqs and aws.events take { subject: { at: 0 }, payload: { at: 1 } }; axios takes {}",
  ];
  return lines;
}

/** The lines every draft starts with, whichever language it was drafted from. */
function draftHeader(firstLine: string, packageName: string): string[] {
  return [
    `# ${firstLine}`,
    "# Fill each blank from the package's own source, then delete the notes.",
    "# The statement kinds are in https://suss.sh/guides/teach-a-dependency.",
    `package: ${JSON.stringify(packageName)}`,
    `authored: ""  # who filled the blanks, e.g. agent`,
    `from: ""  # what the claims were read from, e.g. crate source at 1.4.2`,
    "statements:",
  ];
}

export function draftYaml(
  packageName: string,
  evidence: StubCallEvidence[],
): string {
  const sites = evidence.reduce((sum, one) => sum + one.calls.length, 0);
  const header = draftHeader(
    `Draft stub for ${packageName}, from ${sites} observed call sites.`,
    packageName,
  );
  return [...header, ...evidence.flatMap(statementLines), ""].join("\n");
}

/** `@acme/kit` becomes `acme-kit.yaml`. */
function stubFileName(packageName: string): string {
  return `${packageName.replace(/^@/, "").replace(/\//g, "-")}.yaml`;
}

const FLASK_RESTX_NAMES = new Set([
  "Namespace",
  "Resource",
  "Api",
  "fields",
  "reqparse",
  "abort",
  "marshal_with",
]);
const FASTAPI_NAMES = new Set([
  "APIRouter",
  "FastAPI",
  "Depends",
  "HTTPException",
  "Query",
  "Body",
  "Path",
]);

/** The framework every name imported from a module belongs to, or "" when the names do not all come from one of the two. */
function pythonReExportGuess(names: readonly string[]): string {
  if (names.length > 0 && names.every((name) => FLASK_RESTX_NAMES.has(name))) {
    return "flask_restx";
  }
  if (names.length > 0 && names.every((name) => FASTAPI_NAMES.has(name))) {
    return "fastapi";
  }
  return "";
}

function pythonStatementLines(evidence: PythonImportEvidence): string[] {
  const names = [
    ...new Set(
      evidence.sites
        .map((site) => site.name)
        .filter((name): name is string => name !== null),
    ),
  ];
  const guess = pythonReExportGuess(names);
  const count = evidence.sites.length;
  return [
    `  # ${count} ${count === 1 ? "import" : "imports"}`,
    ...evidence.sites
      .slice(0, SITES_SHOWN)
      .map((site) =>
        site.name === null
          ? `  #   ${site.file}:${site.line}`
          : `  #   ${site.file}:${site.line}  (${site.name})`,
      ),
    "  - kind: re-exports",
    guess === ""
      ? '    of: ""  # what this re-exports: fastapi, flask_restx'
      : `    of: ${guess}`,
  ];
}

/** A stub matches one module by its exact name, so each imported module gets its own draft. */
export function draftPythonYaml(
  moduleName: string,
  evidence: PythonImportEvidence,
): string {
  const header = draftHeader(
    `Draft stub for ${moduleName}, from ${evidence.sites.length} observed import sites.`,
    moduleName,
  );
  return [...header, ...pythonStatementLines(evidence), ""].join("\n");
}

/** `myapp.routing.namespace` becomes `myapp-routing-namespace.yaml`. */
function pythonStubFileName(moduleName: string): string {
  return `${moduleName.replaceAll(".", "-")}.yaml`;
}

/**
 * The superclasses a stub could change anything for. A pack's ancestry
 * walk stops at its own root classes without recording them, so
 * `baseClassNames` never matches a root class, and a stub that lists one
 * does nothing. Only a wrapper class outside that set is drafted.
 */
function actionableExtendsSites(
  evidence: RubyStubEvidence,
  rootClassNames: ReadonlySet<string>,
): RubyStubEvidence["extendsSites"] {
  return evidence.extendsSites.filter(
    (site) => !rootClassNames.has(site.superclassName),
  );
}

/** Only the package's source can say which root a wrapper descends from, so every draft leaves it blank and lists the choices. */
function blankExtendsLine(rootClassNames: ReadonlySet<string>): string {
  return `    extends: ""  # the class this ultimately extends, e.g. ${[...rootClassNames].join(", ")}`;
}

function rubyBlankStatementLines(
  evidence: RubyStubEvidence,
  rootClassNames: ReadonlySet<string>,
): string[] {
  const direct = evidence.extendsSites.filter((site) =>
    rootClassNames.has(site.superclassName),
  );
  const comment =
    direct.length > 0
      ? [
          `  # ${direct.length} ${direct.length === 1 ? "class extends" : "classes extend"} a pack's own base directly, which a stub can't add to baseClassNames`,
          ...direct
            .slice(0, SITES_SHOWN)
            .map(
              (site) =>
                `  #   ${site.file}:${site.line}  (${site.className} < ${site.superclassName})`,
            ),
        ]
      : [
          `  # ${evidence.requires.length} ${evidence.requires.length === 1 ? "require" : "requires"}, no class found extending it directly`,
          ...evidence.requires
            .slice(0, SITES_SHOWN)
            .map(
              (site) =>
                `  #   ${site.file}:${site.line}  (require "${site.target}")`,
            ),
        ];
  return [
    ...comment,
    "  - kind: extends-base",
    '    class: ""  # the package class a project spells as its superclass',
    blankExtendsLine(rootClassNames),
  ];
}

function rubyExtendsStatementLines(
  superclassName: string,
  sites: RubyStubEvidence["extendsSites"],
  rootClassNames: ReadonlySet<string>,
): string[] {
  const count = sites.length;
  return [
    `  # ${count} ${count === 1 ? "class" : "classes"} extending ${superclassName}`,
    ...sites
      .slice(0, SITES_SHOWN)
      .map((site) => `  #   ${site.file}:${site.line}  (${site.className})`),
    "  - kind: extends-base",
    `    class: ${JSON.stringify(superclassName)}`,
    blankExtendsLine(rootClassNames),
  ];
}

function rubyStatementLines(
  evidence: RubyStubEvidence,
  rootClassNames: ReadonlySet<string>,
): string[] {
  const bySuperclass = new Map<string, RubyStubEvidence["extendsSites"]>();
  for (const site of actionableExtendsSites(evidence, rootClassNames)) {
    const sites = bySuperclass.get(site.superclassName) ?? [];
    sites.push(site);
    bySuperclass.set(site.superclassName, sites);
  }
  if (bySuperclass.size === 0) {
    return rubyBlankStatementLines(evidence, rootClassNames);
  }
  return [...bySuperclass.entries()].flatMap(([superclassName, sites]) =>
    rubyExtendsStatementLines(superclassName, sites, rootClassNames),
  );
}

export function draftRubyYaml(
  packageName: string,
  evidence: RubyStubEvidence,
  rootClassNames: ReadonlySet<string>,
): string {
  const sites = evidence.extendsSites.length + evidence.requires.length;
  const header = draftHeader(
    `Draft stub for ${packageName}, from ${sites} observed sites.`,
    packageName,
  );
  return [...header, ...rubyStatementLines(evidence, rootClassNames), ""].join(
    "\n",
  );
}

function rubyStubFileName(packageName: string): string {
  return `${packageName.replaceAll("_", "-")}.yaml`;
}

export interface StubDraft {
  yaml: string;
  /** Where the draft belongs, under the resolved source root. */
  target: string;
}

export interface StubDraftResult {
  language: Language;
  drafts: StubDraft[];
  /** Exports covered for TypeScript, imported modules for Python, distinct superclasses for Ruby. */
  exports: number;
  sites: number;
}

function detectStubLanguage(
  options: Pick<StubDraftOptions, "tsconfig" | "dir">,
): Language {
  if (options.tsconfig !== undefined) {
    return "typescript";
  }
  const root = path.resolve(options.dir ?? process.cwd());
  const detected = languageOfProject(root, {
    coveredByTsconfig: findNearestTsconfig(root) !== null,
  });
  if ("cannotTell" in detected) {
    throw new UsageError(detected.cannotTell);
  }
  return detected.language;
}

async function typeScriptDraftResult(
  options: Pick<StubDraftOptions, "package" | "tsconfig" | "dir">,
): Promise<StubDraftResult | null> {
  const { stubEvidence } = await LANGUAGE_ADAPTERS.typescript();
  const source = resolveSource(options);
  const evidence = stubEvidence({
    packageName: options.package,
    ...(source.kind === "tsconfig"
      ? { tsConfigFilePath: source.path }
      : { directory: source.root }),
  });
  if (evidence.length === 0) {
    return null;
  }

  return {
    language: "typescript",
    drafts: [
      {
        yaml: draftYaml(options.package, evidence),
        target: path.join(
          source.root,
          "suss",
          "stubs",
          stubFileName(options.package),
        ),
      },
    ],
    exports: evidence.length,
    sites: evidence.reduce((sum, one) => sum + one.calls.length, 0),
  };
}

async function pythonDraftResult(
  options: Pick<StubDraftOptions, "package" | "dir">,
): Promise<StubDraftResult | null> {
  const { pythonImportEvidence } = await LANGUAGE_ADAPTERS.python();
  const root = path.resolve(options.dir ?? process.cwd());
  const evidence = await pythonImportEvidence({
    packageName: options.package,
    directory: root,
  });
  if (evidence.length === 0) {
    return null;
  }

  return {
    language: "python",
    drafts: evidence.map((one) => ({
      yaml: draftPythonYaml(one.module, one),
      target: path.join(root, "suss", "stubs", pythonStubFileName(one.module)),
    })),
    exports: evidence.length,
    sites: evidence.reduce((sum, one) => sum + one.sites.length, 0),
  };
}

async function rubyDraftResult(
  options: Pick<StubDraftOptions, "package" | "dir">,
): Promise<StubDraftResult | null> {
  const { rubyStubEvidence } = await LANGUAGE_ADAPTERS.ruby();
  const root = path.resolve(options.dir ?? process.cwd());
  const evidence = await rubyStubEvidence({
    packageName: options.package,
    directory: root,
  });
  if (evidence.requires.length === 0 && evidence.extendsSites.length === 0) {
    return null;
  }

  const rootClassNames = new Set(
    Object.values(await rubyRootClassNames()).flat(),
  );
  const distinctSuperclasses = new Set(
    actionableExtendsSites(evidence, rootClassNames).map(
      (site) => site.superclassName,
    ),
  );
  return {
    language: "ruby",
    drafts: [
      {
        yaml: draftRubyYaml(options.package, evidence, rootClassNames),
        target: path.join(
          root,
          "suss",
          "stubs",
          rubyStubFileName(options.package),
        ),
      },
    ],
    exports: Math.max(1, distinctSuperclasses.size),
    sites: evidence.requires.length + evidence.extendsSites.length,
  };
}

interface StubDrafter {
  /** Null when the project never calls, imports or extends the package. */
  draft: (
    options: Pick<StubDraftOptions, "package" | "tsconfig" | "dir">,
  ) => Promise<StubDraftResult | null>;
  noEvidence: (packageName: string) => string;
  summaryLine: (result: StubDraftResult, targets: string[]) => string;
}

/** How to draft a stub in each language, or null for one suss can't draft in yet. */
const DRAFTERS: Record<Language, StubDrafter | null> = {
  typescript: {
    draft: typeScriptDraftResult,
    noEvidence: (packageName) =>
      `No calls into ${packageName} found. ` +
      "A stub drafts from observed call sites, so there is nothing to draft.\n",
    summaryLine: (result, targets) =>
      `Drafted ${targets[0]}: ${result.exports} ${
        result.exports === 1 ? "export" : "exports"
      } from ${result.sites} call sites. Fill the blanks, then re-run extract.\n`,
  },
  python: {
    draft: pythonDraftResult,
    noEvidence: (packageName) =>
      `No imports of ${packageName} found. ` +
      "A stub drafts from observed import sites, so there is nothing to draft.\n",
    summaryLine: (result, targets) =>
      `Drafted ${targets.join(", ")}: ${result.exports} imported ${
        result.exports === 1 ? "module" : "modules"
      } from ${result.sites} import sites. Fill the blanks, then re-run extract.\n`,
  },
  ruby: {
    draft: rubyDraftResult,
    noEvidence: (packageName) =>
      `No require of ${packageName}, and no class extending it, found. ` +
      "A stub drafts from those, so there is nothing to draft.\n",
    summaryLine: (result, targets) =>
      `Drafted ${targets[0]}: ${result.sites} observed ${
        result.sites === 1 ? "site" : "sites"
      }. Fill the blanks, then re-run extract.\n`,
  },
  go: null,
  rust: null,
};

function drafterFor(
  options: Pick<StubDraftOptions, "tsconfig" | "dir">,
): StubDrafter {
  const language = detectStubLanguage(options);
  const drafter = DRAFTERS[language];
  if (drafter === null) {
    throw new UsageError(
      `suss can't draft a stub for a ${LANGUAGE_LABEL[language]} project yet.`,
    );
  }
  return drafter;
}

/** Returns null when the project never calls, imports or extends the package. */
export async function stubDraftResult(
  options: Pick<StubDraftOptions, "package" | "tsconfig" | "dir">,
): Promise<StubDraftResult | null> {
  return drafterFor(options).draft(options);
}

export async function stubDraft(options: StubDraftOptions): Promise<number> {
  const drafter = drafterFor(options);
  const result = await drafter.draft(options);
  if (result === null) {
    process.stderr.write(drafter.noEvidence(options.package));
    return 1;
  }

  if (options.output === "-") {
    process.stdout.write(
      result.drafts
        .map((draft) =>
          result.drafts.length > 1
            ? `# ${draft.target}\n${draft.yaml}`
            : draft.yaml,
        )
        .join("\n"),
    );
    return 0;
  }

  if (options.output !== undefined && result.drafts.length > 1) {
    throw new UsageError(
      `${options.package} drafts ${result.drafts.length} stub files, one per imported module, so -o cannot point at a single path. Drop -o to write them under suss/stubs/.`,
    );
  }

  const targets: string[] = [];
  for (const draft of result.drafts) {
    const target = options.output ?? draft.target;
    const file = path.resolve(target);
    if (saysLeftAlone(file)) {
      continue;
    }

    if (fs.existsSync(file)) {
      throw new UsageError(
        `${target} already exists. Move it aside, or pass -o for another path.`,
      );
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, draft.yaml);
    targets.push(target);
  }
  if (targets.length === 0) {
    return 1;
  }

  process.stdout.write(drafter.summaryLine(result, targets));
  return 0;
}
