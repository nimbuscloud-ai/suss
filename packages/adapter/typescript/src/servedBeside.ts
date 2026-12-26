/**
 * What a framework serves besides its routes, read the way its pack's
 * `servedBeside` says, and written on every route the pack recognized.
 * The checker reports a call to a missing route only in a service whose
 * routes all carry one. Static directories and page files are listed
 * from where they are, the config file and the middleware matcher are
 * read through the module ops, and the mounts come from the mount index.
 */

import fs from "node:fs";
import path from "node:path";

import picomatch from "picomatch";
import { Node } from "ts-morph";

import {
  boundaryKey,
  pathsUnder,
  restBinding,
  wrapperIndex,
} from "@suss/behavioral-ir";
import {
  type RunReads,
  type ServesInFront,
  servesInFront,
  stampServedBeside,
  staticDirectoryEntries,
} from "@suss/extractor";
import { fileOfKey } from "@suss/resolution";

import { projectWithoutTsconfig } from "./bootstrap/noTsconfigProject.js";
import { checkerReads } from "./bootstrap/sourceFileLookup.js";
import { withReadsNoted } from "./depTracking.js";
import { hookCallOf } from "./discovery/appHooks.js";
import { moduleOpsFor } from "./discovery/declared.js";
import {
  routePathFromFile,
  routingDirectoryOf,
} from "./discovery/filenameRoute.js";
import { fromPackage } from "./discovery/registeredFunctions.js";
import {
  type ExpandedRegistrations,
  expandedAtCallSites,
  looksForRegistrations,
  methodsRegisteredOn,
  registrationMethodsOf,
  registrationSubjectsOf,
} from "./discovery/registrationCall.js";
import { ResolutionStore } from "./facts/store.js";
import { opsOverFacts } from "./resolve/opsOverFacts.js";
import { runReadsOf } from "./runReads.js";
import { configEntries } from "./servedConfig.js";
import {
  anyPathEntry,
  firstLine,
  inFile,
  patternEntry,
  type Syntax,
} from "./servedPatterns.js";

import type { BehavioralSummary, ServedBesideEntry } from "@suss/behavioral-ir";
import type {
  BindingExtraction,
  DiscoveryPattern,
  ModuleOps,
  PatternPack,
  RegistrationUnread,
  ServedBesideDeclaration,
  ServedMiddleware,
  ValueOps,
  WrapperMethodRegistration,
} from "@suss/extractor";
import type { CallExpression, Project, SourceFile } from "ts-morph";
import type { MountBeside } from "./discovery/mountPrefix.js";
import type { FileMiddlewareReader } from "./fileMiddleware.js";
import type { OpenedFile } from "./servedConfigChain.js";

export interface ServedBesideRun {
  frameworks: readonly PatternPack[];
  project: Project;
  store: ResolutionStore;
  /** The project's root, which the pack's files and directories are read from. */
  root: string | undefined;
  sourceFiles: readonly SourceFile[];
  /** What each pack's mount calls serve beside its routes, by pack. */
  mounts: ReadonlyMap<string, readonly MountBeside[]>;
  /** By pack, the creation site of every app and router it builds. */
  servers: ReadonlyMap<string, ReadonlySet<string>>;
  /** The literals of each list whose every router a loop mounted, so storing a router there hides no route. */
  listedMounts: ReadonlySet<string>;
  /** The calls that register a plugin suss followed, or one of a package that adds no route, by node id. */
  pluginsFollowed: ReadonlySet<string>;
  /** The registrations inside project helpers that their call sites fill in. */
  helpers: ExpandedRegistrations;
  fileMiddleware: Pick<FileMiddlewareReader, "functionsOf">;
}

/** Writes, on each route of every pack that states it, what the pack read beside its routes. */
export function stampServedBesideOn(
  summaries: readonly BehavioralSummary[],
  run: ServedBesideRun,
): void {
  const { root } = run;
  if (root === undefined) {
    return;
  }
  const reads = runReadsOf(run.project);
  const stamped = withReadsNoted(() =>
    stampFrom(summaries, { ...run, root, reads }),
  );
  for (const file of stamped.reads.files()) {
    reads.file(file);
  }
}

/** A run whose root is known, with where to say what it reads. */
interface ReadableRun extends ServedBesideRun {
  root: string;
  reads: RunReads;
}

function stampFrom(
  summaries: readonly BehavioralSummary[],
  run: ReadableRun,
): void {
  const { root, reads } = run;
  const recognized = new Set(
    summaries.map((summary) => summary.identity.boundaryBinding?.recognition),
  );
  for (const pack of run.frameworks) {
    const declared = pack.servedBeside;
    if (declared === undefined || !recognized.has(pack.name)) {
      continue;
    }
    const syntax = declared.patternSyntax ?? "routePath";
    const open = fileOpener(run);
    const read = (file: string): ModuleOps | null => {
      const opened = open(file);
      return opened === null
        ? null
        : moduleOpsFor(opened.sourceFile, opened.store);
    };
    const configFile = firstExisting(run, declared.config?.files ?? []);
    const inProgram = run.sourceFiles.map((one) => one.getFilePath());
    const leftOut = filesTheProgramLeavesOut(pack, declared, inProgram, run);
    const entries = [
      ...pageEntries(declared, [...inProgram, ...leftOut], root),
      ...unreadRouteFiles(pack, summaries, run, read),
      ...routeFilesLeftOut(pack, leftOut, root),
      ...staticDirectoryEntries(root, declared.staticDirectories ?? [], reads),
      ...(declared.config === undefined || configFile === null
        ? []
        : configEntries(declared.config, configFile, open(configFile), syntax)),
      ...(declared.middleware === undefined
        ? []
        : middlewareEntries(
            pack,
            declared.middleware,
            summaries,
            run,
            read,
            syntax,
          )),
      ...mountEntries(run.mounts.get(pack.name) ?? []),
      ...heldEntries(pack, declared, run),
    ];
    stampServedBeside(summaries, pack.name, entries, declared.otherMethods);
  }
}

/**
 * Each call on an app a pack builds that the pack says it doesn't read. An app with no route suss read has no summary to say this on.
 */
export function registrationsUnreadIn(
  run: Pick<
    ServedBesideRun,
    "frameworks" | "servers" | "store" | "pluginsFollowed"
  >,
): RegistrationUnread[] {
  return run.frameworks.flatMap((pack) => {
    const methods = new Set(pack.registersUnread ?? []);
    const hooks = new Map(
      pack.discovery.flatMap(({ wraps }) =>
        wraps !== undefined && "method" in wraps && wraps.events !== undefined
          ? [[wraps.method, wraps] as const]
          : [],
      ),
    );
    const servers = run.servers.get(pack.name);
    if (servers === undefined || methods.size + hooks.size === 0) {
      return [];
    }

    const uses = [...run.store.heldUsesOf([...servers]).values()];
    return uses.flatMap(({ calls }) =>
      calls.flatMap(({ call, method }) => {
        const node = run.store.factAccess().nodeOf(call);
        if (
          node === undefined ||
          !Node.isCallExpression(node) ||
          run.pluginsFollowed.has(call)
        ) {
          return [];
        }

        const written = writtenWhenUnread(node, {
          always: methods.has(method),
          hook: hooks.get(method),
          store: run.store,
        });
        if (written === null) {
          return [];
        }

        return [
          {
            pack: pack.name,
            written: (written.split("\n")[0] ?? "").slice(0, 200),
            file: node.getSourceFile().getFilePath(),
            line: node.getStartLineNumber(),
          },
        ];
      }),
    );
  });
}

/** How the run's list spells a call the pack doesn't read, or null for one it needn't list. */
function writtenWhenUnread(
  call: CallExpression,
  {
    always,
    hook,
    store,
  }: {
    always: boolean;
    hook: WrapperMethodRegistration | undefined;
    store: ResolutionStore;
  },
): string | null {
  if (always) {
    return call.getExpression().getText();
  }

  const read =
    hook?.events === undefined
      ? null
      : hookCallOf(call, hook, hook.events, store);
  return read?.kind === "unread" ? read.written : null;
}

/**
 * Where each app or router the pack builds meets code suss does not
 * read: a method the pack neither registers with nor lists as inert, a
 * library call it is handed to that is not a runner, an object it is
 * stored on, or a member of it put to either use. Each may serve any
 * path. A call into the project's own code is followed, not counted.
 */
function heldEntries(
  pack: PatternPack,
  declared: ServedBesideDeclaration,
  run: ServedBesideRun,
): ServedBesideEntry[] {
  const servers = run.servers.get(pack.name);
  if (servers === undefined || servers.size === 0) {
    return [];
  }
  const uses = [...run.store.heldUsesOf([...servers]).values()];
  const inert = new Set(declared.inert ?? []);
  const known = new Set([
    ...methodsRegisteredOn(pack.discovery),
    ...inert,
    // The mount index sorted each plugin already.
    ...(pack.plugins === undefined ? [] : [pack.plugins.method]),
  ]);
  const onServers = new Set(
    uses.flatMap((one) =>
      one.calls.filter((c) => known.has(c.method)).map((c) => c.call),
    ),
  );
  const runs = runnerTest(declared, run.store);
  const at = unreadEntryAt(run.store);
  const routeCalls = uses.flatMap((one) => one.calls);
  const entries = uses.flatMap((one) => {
    const runnerReads = new Set(
      one.partArguments.filter((p) => runs(p.call)).map((p) => p.read),
    );
    const handedOn = one.arguments.filter(
      (call) => !one.into.has(call) && !onServers.has(call) && !runs(call),
    );
    return [
      ...handedOn.flatMap((call) =>
        goesToPackage(call, run.store)
          ? at(call)
          : at(call).map((entry) => ({ ...entry, routerUnread: true })),
      ),
      ...[
        ...one.calls.filter((c) => !known.has(c.method)).map((c) => c.call),
        ...one.stored.filter((object) => !run.listedMounts.has(object)),
        ...one.partCalls.filter((p) => !inert.has(p.member)).map((p) => p.call),
        ...one.partsPassed
          .filter((p) => !inert.has(p.member) && !runnerReads.has(p.read))
          .map((p) => p.read),
      ].flatMap(at),
    ];
  });
  return [
    ...new Map(
      [
        ...entries,
        ...routesNotRead(pack, routeCalls, run.store, run.helpers),
      ].map((one) => [JSON.stringify(one), one]),
    ).values(),
  ];
}

/**
 * Routes in files discovery doesn't read, such as one outside the walked
 * directory. A route that a helper's call sites fill in isn't included.
 */
function routesNotRead(
  pack: PatternPack,
  calls: readonly { call: string; method: string }[],
  store: ResolutionStore,
  helpers: ExpandedRegistrations,
): ServedBesideEntry[] {
  const patterns = pack.discovery.flatMap((pattern) =>
    pattern.match.type === "registrationCall" ? [pattern.match] : [],
  );
  const verbs = new Set(patterns.flatMap(registrationMethodsOf));
  const readIn = new Map<SourceFile, boolean>();
  const looked = (file: SourceFile): boolean => {
    const known = readIn.get(file);
    if (known !== undefined) {
      return known;
    }
    const reads = patterns.some((match) =>
      looksForRegistrations(
        file,
        match,
        registrationSubjectsOf(
          file,
          match.importModule,
          match.importName,
          store,
        ),
        store,
      ),
    );
    readIn.set(file, reads);
    return reads;
  };
  return calls.flatMap(({ call, method }) => {
    const node = verbs.has(method)
      ? store.factAccess().nodeOf(call)
      : undefined;
    // `app.get("env")` with no handler reads a setting.
    if (
      node === undefined ||
      !Node.isCallExpression(node) ||
      node.getArguments().length < 2 ||
      looked(node.getSourceFile()) ||
      expandedAtCallSites(node, method, helpers)
    ) {
      return [];
    }
    return [
      {
        by: "unread" as const,
        ...(method === "all" ? {} : { methods: [method.toUpperCase()] }),
        file: node.getSourceFile().getFilePath(),
        line: node.getStartLineNumber(),
        written: node.getExpression().getText(),
      },
    ];
  });
}

/** Whether the call at a key is one of the pack's runners, which serve an app as it is. */
function runnerTest(
  declared: ServedBesideDeclaration,
  store: ResolutionStore,
): (key: string) => boolean {
  const runners = declared.runners ?? [];
  const originatesFrom = (value: Node, module: string): boolean =>
    store.originatesFrom(value, module);
  return (key) => {
    const node = store.factAccess().nodeOf(key);
    if (
      runners.length === 0 ||
      node === undefined ||
      !(Node.isCallExpression(node) || Node.isNewExpression(node))
    ) {
      return false;
    }
    const ops = opsOverFacts(node, { resolution: store, originatesFrom });
    return runners.some((origin) => ops.isFrom(origin));
  };
}

/**
 * Whether the call at a key runs a package's function, such as
 * `Sentry.setupExpressErrorHandler(app)`. A package may add a page of its
 * own to the app, and none of the project's routes.
 */
function goesToPackage(key: string, store: ResolutionStore): boolean {
  let called = store.factAccess().nodeOf(key);
  while (
    Node.isCallExpression(called) ||
    Node.isNewExpression(called) ||
    Node.isPropertyAccessExpression(called)
  ) {
    called = called.getExpression();
  }
  return called !== undefined && fromPackage(called, store);
}

/** An entry saying what is at a key may serve any path. */
function unreadEntryAt(
  store: ResolutionStore,
): (key: string) => ServedBesideEntry[] {
  return (key) => {
    const node = store.factAccess().nodeOf(key);
    if (node === undefined) {
      return [{ by: "unread", file: fileOfKey(key), line: 1 }];
    }
    const written =
      Node.isCallExpression(node) || Node.isNewExpression(node)
        ? node.getExpression().getText()
        : node.getText();
    return [
      {
        by: "unread",
        file: node.getSourceFile().getFilePath(),
        line: node.getStartLineNumber(),
        written: firstLine(written),
      },
    ];
  };
}

/** Each page file's path, which serves GET. */
function pageEntries(
  declared: ServedBesideDeclaration,
  files: readonly string[],
  root: string,
): ServedBesideEntry[] {
  return (declared.pages ?? []).flatMap((pages) => {
    const matches = picomatch(pages.filePattern, { dot: true });
    return files.flatMap((file) => {
      const served = matches(file)
        ? routePathFromFile(file, pages.path, root)
        : null;
      if (served === null) {
        return [];
      }
      const suffix =
        pages.suffixed === true && served !== "/" ? "{suffix*}" : "";
      return [
        {
          by: "page" as const,
          path: `${served}${suffix}`,
          methods: ["GET", "HEAD"],
          file,
          line: 1,
        },
      ];
    });
  });
}

type FileRoutePattern = DiscoveryPattern & {
  match: Extract<DiscoveryPattern["match"], { type: "fileConvention" }>;
  bindingExtraction: BindingExtraction & {
    path: Extract<BindingExtraction["path"], { type: "fromFilename" }>;
  };
};

/**
 * Each route file the run didn't read a route from, and each method a
 * route file exports that didn't give a route, such as a handler
 * re-exported from another module. The framework still serves them, so
 * such a file covers its path for every method, and such an export
 * covers its own method there.
 */
function unreadRouteFiles(
  pack: PatternPack,
  summaries: readonly BehavioralSummary[],
  { sourceFiles, root }: ReadableRun,
  read: (file: string) => ModuleOps | null,
): ServedBesideEntry[] {
  const served = boundariesOf(summaries, pack.name);
  return pack.discovery.filter(isFileRoute).flatMap((pattern) => {
    const matches = picomatch(pattern.match.filePattern, { dot: true });
    return sourceFiles.flatMap((sourceFile) => {
      const file = sourceFile.getFilePath();
      const path = matches(file)
        ? routePathFromFile(file, pattern.bindingExtraction.path, root)
        : null;
      if (path === null) {
        return [];
      }
      const servesMethod = (method: string): boolean => {
        const key = fileRouteKey(pack, method, path);
        return key !== null && served.has(key);
      };
      const unread = { by: "unread" as const, path, file, line: 1 };
      if (!methodsOf(pattern).some(servesMethod)) {
        return [{ ...unread, written: "a route file suss did not read" }];
      }
      return exportedMethods(pattern, file, read)
        .filter((method) => !servesMethod(method))
        .map((method) => ({
          ...unread,
          methods: [method],
          written: `the ${method} export`,
        }));
    });
  });
}

function isFileRoute(pattern: DiscoveryPattern): pattern is FileRoutePattern {
  return (
    pattern.match.type === "fileConvention" &&
    pattern.bindingExtraction?.path.type === "fromFilename"
  );
}

/** The boundary of each summary the pack recognized. */
function boundariesOf(
  summaries: readonly BehavioralSummary[],
  pack: string,
): Set<string> {
  const served = new Set<string>();
  for (const summary of summaries) {
    const binding = summary.identity.boundaryBinding;
    const key = binding?.recognition === pack ? boundaryKey(binding) : null;
    if (key !== null) {
      served.add(key);
    }
  }
  return served;
}

/** The boundary a route the pack reads from a file has, as its discovery binds one. */
function fileRouteKey(
  pack: PatternPack,
  method: string,
  path: string,
): string | null {
  return boundaryKey(
    restBinding({
      transport: pack.protocol,
      recognition: pack.name,
      method,
      path,
    }),
  );
}

/** Every method a route the pattern finds can be bound to. */
function methodsOf(pattern: FileRoutePattern): readonly string[] {
  const { method } = pattern.bindingExtraction;
  return method.type === "literal" ? [method.value] : pattern.match.exportNames;
}

/**
 * The methods a route file exports, for a pattern that takes the method
 * from the export's name and so has one export per method.
 */
function exportedMethods(
  pattern: FileRoutePattern,
  file: string,
  read: (file: string) => ModuleOps | null,
): string[] {
  if (pattern.bindingExtraction.method.type !== "fromExportName") {
    return [];
  }
  const methods = new Set(pattern.match.exportNames);
  return (read(file)?.exports() ?? [])
    .map((exported) => exported.name)
    .filter((name) => methods.has(name));
}

/**
 * The files on disk in each routing directory the program has a route
 * or a page in, `app` or `pages`, that the program leaves out, such as a
 * `.js` route in a project whose tsconfig includes only TypeScript.
 * Discovery never sees them, so they are read here by where they are.
 */
function filesTheProgramLeavesOut(
  pack: PatternPack,
  declared: ServedBesideDeclaration,
  inProgram: readonly string[],
  { root: runRoot, reads }: ReadableRun,
): string[] {
  const conventions = [
    ...pack.discovery.filter(isFileRoute).map((pattern) => ({
      filePattern: pattern.match.filePattern,
      root: pattern.bindingExtraction.path.root,
    })),
    ...(declared.pages ?? []).map((pages) => ({
      filePattern: pages.filePattern,
      root: pages.path.root,
    })),
  ];
  const directories = new Set<string>();
  for (const { filePattern, root } of conventions) {
    const matches = picomatch(filePattern, { dot: true });
    for (const file of inProgram) {
      const directory = matches(file)
        ? routingDirectoryOf(file, root, runRoot)
        : null;
      if (directory !== null && !directory.includes("/node_modules/")) {
        directories.add(directory);
      }
    }
  }
  const known = new Set(inProgram);
  const onDisk = new Set(
    [...directories]
      .flatMap((directory) => reads.list(path.join(directory, "**")))
      .map((entry) => entry.path),
  );
  return [...onDisk].filter((file) => !known.has(file)).sort();
}

/** Each route file the program leaves out, which covers its path for every method. */
function routeFilesLeftOut(
  pack: PatternPack,
  leftOut: readonly string[],
  root: string,
): ServedBesideEntry[] {
  return pack.discovery.filter(isFileRoute).flatMap((pattern) => {
    const matches = picomatch(pattern.match.filePattern, { dot: true });
    return leftOut.flatMap((file) => {
      const served = matches(file)
        ? routePathFromFile(file, pattern.bindingExtraction.path, root)
        : null;
      return served === null
        ? []
        : [
            {
              by: "unread" as const,
              path: served,
              file,
              line: 1,
              written: "a route file the program leaves out",
            },
          ];
    });
  });
}

/** The items of a list the source writes out, or null for anything else. */
function listItems(value: ValueOps): readonly ValueOps[] | null {
  const written = value.writtenItems?.() ?? null;
  if (written === null || written.some((item) => item.startsWith("..."))) {
    return null;
  }
  return value.items();
}

/**
 * What the middleware serves without a route: every path it runs for, or
 * nothing when it only refuses requests and hands them on.
 */
function middlewareEntries(
  pack: PatternPack,
  declared: ServedMiddleware,
  summaries: readonly BehavioralSummary[],
  run: ReadableRun,
  read: (file: string) => ModuleOps | null,
  syntax: Syntax,
): ServedBesideEntry[] {
  const file = firstExisting(run, declared.files);
  if (file === null) {
    return [];
  }
  const functions = run.fileMiddleware.functionsOf(file, pack);
  const inFront: ServesInFront =
    functions === null
      ? { serves: "yes" }
      : servesInFront(
          functions,
          wrapperIndex(summaries),
          declared.rewriteCalls ?? [],
        );
  if (inFront.serves === "no") {
    return [];
  }
  const entries = pathsRunFor(declared, file, read(file), syntax);
  return inFront.serves === "yes"
    ? entries
    : entries.map((entry) => ({ ...entry, mayNotServe: inFront.why }));
}

/** The paths a middleware file runs for: what its matcher says, or every path when it states no matcher. */
function pathsRunFor(
  declared: ServedMiddleware,
  file: string,
  module: ModuleOps | null,
  syntax: Syntax,
): ServedBesideEntry[] {
  if (module === null) {
    return [anyPathEntry("middleware", inFile(file, "the middleware file"))];
  }
  const written = matcherWrittenIn(module, declared);
  if (written === "none") {
    return [{ by: "middleware", path: "/{path*}", file, line: 1 }];
  }
  if (written === "unread") {
    return [anyPathEntry("middleware", inFile(file, "the matcher"))];
  }
  return written.map(({ source }) =>
    source === null
      ? anyPathEntry(
          "middleware",
          inFile(file, "a matcher that is not one string"),
        )
      : patternEntry("middleware", source, inFile(file, source), syntax),
  );
}

/** One of the paths a middleware file says it runs for. */
export interface WrittenPath {
  /** The pattern, or null when the source doesn't write one string there. */
  source: string | null;
  /** Whether it also tests the request's headers, cookies, query or host. */
  asksMore: boolean;
}

/** What a middleware file's matcher says, or that the file states none or states one suss can't read. */
export function matcherWrittenIn(
  module: ModuleOps,
  at: { export: string; property: string },
): readonly WrittenPath[] | "none" | "unread" {
  const matcher =
    module.export([at.export])?.object?.()?.property(at.property) ?? null;
  if (matcher === null) {
    return "none";
  }
  const single = matcher.evaluated?.() ?? null;
  if (typeof single === "string") {
    return [{ source: single, asksMore: false }];
  }
  const items = listItems(matcher);
  return items === null || items.length === 0
    ? "unread"
    : items.map(writtenPathOf);
}

function writtenPathOf(item: ValueOps): WrittenPath {
  const written = item.object?.() ?? null;
  const source =
    item.evaluated?.() ?? written?.property("source")?.evaluated?.() ?? null;
  return {
    source: typeof source === "string" ? source : null,
    asksMore: ["has", "missing"].some(
      (key) => (written?.property(key) ?? null) !== null,
    ),
  };
}

function mountEntries(mounts: readonly MountBeside[]): ServedBesideEntry[] {
  return mounts.map((mount) => {
    const methods =
      mount.methods ?? (mount.by === "static" ? ["GET", "HEAD"] : null);
    return {
      by: mount.by,
      ...(mount.prefix === null ? {} : { path: pathsUnder(mount.prefix) }),
      ...(methods === null ? {} : { methods: [...methods] }),
      file: mount.file,
      line: mount.line,
      written: mount.written,
      ...(mount.routerUnread === true ? { routerUnread: true } : {}),
      ...(mount.mayNotServe === undefined
        ? {}
        : { mayNotServe: mount.mayNotServe }),
    };
  });
}

function firstExisting(
  { root, reads }: ReadableRun,
  files: readonly string[],
): string | null {
  for (const file of files) {
    const at = path.join(root, file);
    reads.file(at);
    if (fs.existsSync(at)) {
      return at;
    }
  }
  return null;
}

/**
 * Opens a file, loading it into the program when the project's own
 * config leaves it out. The checker cannot read a JavaScript file in a
 * program that does not allow JavaScript, so such a file, often the
 * framework's config, is read in a project of its own made the way a
 * codebase with no tsconfig is read.
 */
function fileOpener(run: ReadableRun): (file: string) => OpenedFile | null {
  let javascript: { project: Project; store: ResolutionStore } | null = null;
  return (file) => {
    run.reads.file(file);
    if (checkerReads(run.project, file)) {
      return openedIn(run.project, run.store, file);
    }
    javascript ??= {
      project: projectWithoutTsconfig(run.root),
      store: ResolutionStore.forPacks(run.frameworks),
    };
    return openedIn(javascript.project, javascript.store, file);
  };
}

function openedIn(
  project: Project,
  store: ResolutionStore,
  file: string,
): OpenedFile | null {
  let sourceFile = project.getSourceFile(file);
  if (sourceFile === undefined) {
    try {
      sourceFile = project.addSourceFileAtPath(file);
    } catch {
      return null;
    }
  }
  return { sourceFile, store };
}
