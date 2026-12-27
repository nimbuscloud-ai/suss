/**
 * The project functions a library runs around a route, read from where
 * they are registered: a dependency on a route's parameter or decorator,
 * a dependency list on the app or a router, or a function decorated with
 * `@app.middleware(...)` or `@app.exception_handler(...)`. Each becomes a
 * unit of its own, and every route it reaches lists it, so the extractor
 * can fold its outcomes into the route's. DESIGN.md, under "What runs
 * around a route", lists which registrations are read.
 *
 * A registration on the app reaches every route of the pack in the run,
 * because the run treats a pack's app as the only one. A registration on
 * a router reaches its own routes, and with a mount call's own list it
 * reaches those below it when each router on the way is mounted once.
 */

import path from "node:path";

import { absentReading } from "@suss/extractor";
import {
  anyOf,
  type CallbackCallInfo,
  callbackCalls,
  callbackHandedOver,
  discoverDeclared,
  namesCalled,
} from "@suss/recognize";
import { factCallOps } from "@suss/recognize/ops";
import { fileOfKey, memberOf, noteKeyRead, noteLookup } from "@suss/resolution";

import {
  aliasValueOf,
  annotationTarget,
  genericFormOf,
  projectClassNamed,
} from "./annotations.js";
import {
  children,
  field,
  parameterNameAndType,
  rangeOf,
  spanOf,
  stripDecorators,
} from "./ast.js";
import { argumentFor } from "./constructions.js";
import { pythonModuleOps } from "./declaredDiscovery.js";
import {
  classifyDecorator,
  readCallArguments,
  unwrapDecorator,
} from "./decorators.js";
import {
  bodyContentOf,
  recognizedBodyEffects,
  returnBranch,
  returnedStatusExpression,
  withBodyEffects,
} from "./discovery.js";
import {
  caughtByStatus,
  classesListed,
  classPathsInPack,
} from "./exceptionClasses.js";
import { factSourceOf, inModule } from "./factSource.js";
import { pythonProgram } from "./facts/resolve.js";
import { callArguments, nameKeyIn, nodeId } from "./facts/values.js";
import {
  bodyTerminals,
  enumerateBodyBranches,
  returnStatements,
} from "./paths/bodyBranches.js";
import {
  bodyCalls,
  enclosingStatement,
  invocationSites,
} from "./paths/effects.js";
import { raisedResponses, statusNumberOf } from "./paths/raisedResponses.js";
import { callableOf, reachedFunctionOf } from "./reach/resolveCallee.js";
import { resolveName, scopeAt } from "./scope.js";
import {
  type ImportOrigin,
  importOriginsOf,
  moduleOf,
  nodeOfResolutionKey,
  resolutionKeyOf,
} from "./values/evaluator.js";
import { originOf } from "./values/origin.js";

import type { HandedError, WrapperReference } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  AstCapableValueOps,
  CallOps,
  DecoratedMatch,
  Decorator,
  EntryPick,
  ModuleOps,
  RawCodeStructure,
  SkippedFiles,
  ValueOps,
} from "@suss/extractor";
import type { Range } from "./ast.js";
import type { BoundPythonFile } from "./boundFiles.js";
import type { RouteDecorator } from "./discovery.js";
import type { RegisteredFor } from "./exceptionClasses.js";
import type { ImportedDefinitionLookup } from "./importedDefinitions.js";
import type {
  PyDecoratedWrapperForm,
  PyDependencyForm,
  PyRegisteringCall,
  PythonDiscoveryPattern,
  PythonPack,
  PyWrapperForm,
  PyWrapperRegistrar,
} from "./pack.js";
import type { PyNode } from "./parser.js";
import type {
  BodyTerminal,
  Continuation,
  TerminalBranch,
} from "./paths/bodyBranches.js";
import type { ReachedFunction } from "./reach/resolveCallee.js";
import type { DeclaredRouteIndex } from "./routeTables.js";
import type { ModuleBinding } from "./scope.js";
import type { StorageLookup } from "./storage.js";

export interface WrapperIndexOptions {
  packs: readonly PythonPack[];
  roots: string[];
  facts: Database | undefined;
  /** The function each function key was read from. */
  definitions: ReadonlyMap<string, PyNode>;
  storageFor: (file: BoundPythonFile) => StorageLookup | undefined;
  /** Where each router is mounted, so a dependency registered on the way reaches the routes below it. */
  routes?: DeclaredRouteIndex;
  /** Where a name a file imports is defined, so an annotation alias imported from another module can be read. */
  importedDefinition?: ImportedDefinitionLookup;
  /** A file's path the way a reason is to write it, the same on every machine. */
  pathInText: (file: string) => string;
}

/** The route asking which wrappers reach it: the decorator it was found by, and where that decorator was read. */
export interface RouteWrapperQuery {
  pack: PythonPack;
  pattern: PythonDiscoveryPattern;
  /** The absolute path of the file the route is written in. */
  file: string;
  module: ModuleBinding;
  classification: RouteDecorator;
  definitionNode: PyNode;
}

/** A wrapper the index has a unit for, and the form it was registered through. */
interface Registered {
  reference: WrapperReference;
  form: PyWrapperForm;
}

/** A middleware or an error handler registered on the app, and whether it may replace the response its continuation returned. */
export interface AppWrapper {
  reference: WrapperReference;
  mayReplaceResponse: boolean;
}

/**
 * The closure a project's decorator hands back, read with the route's
 * pattern. It runs the route's function where it calls the decorator's
 * parameter, `continuation`. No pack declares it, so it has no form.
 */
export interface DecoratorClosure {
  pack: PythonPack;
  pattern: PythonDiscoveryPattern;
  continuation: string;
}

/** A wrapper form with the pattern and pack that declare it. */
export interface FormOf {
  pack: PythonPack;
  pattern: PythonDiscoveryPattern;
  form: PyWrapperForm;
}

/** Which exceptions an exception handler's registration hands it, how its object picks among its handlers, and why it may not run. */
type HandlerRegistration = RegisteredFor &
  Pick<WrapperReference, "picksNearestClass" | "mayNotRun">;

/** What the app or a router registered for every route of a root of the route table. */
interface OnRoot {
  /** The construction key of the object it is registered on. */
  key: string;
  /** Whether that object is a root itself, or a router mounted on one. */
  isRoot: boolean;
  registered: Registered;
}

const EVERY_ROUTE = "wrapEvery ";
const OWN_ROUTES = "wrapOwn ";
const MOUNTED = "wrapMounted ";
const ON_ROOT = "wrapRoot ";
const DEP_SIGNATURE = "depSig ";
const KEY_SEPARATOR = "\u0000";

type PendingWrapperUnit =
  | { kind: "form"; target: ReachedFunction; declared: FormOf }
  | { kind: "closure"; target: ReachedFunction; closure: DecoratorClosure };

/** Why a handler registered on this object may not run for a route, by what the route table says. */
const ROOT_DOUBTS = {
  some: (on: string) =>
    `this route is also served without this error handler, which is registered on ${on}`,
  unread: (on: string) =>
    `suss couldn't tell whether this route is served through ${on}, which this error handler is registered on`,
} as const;

/** What a route's summary records of these, so a cached one is read again when a handler's classes change in another file. */
function describeRegistered(found: readonly Registered[] | undefined): string {
  return JSON.stringify((found ?? []).map(({ reference }) => reference));
}

export function buildWrapperIndex(
  files: readonly BoundPythonFile[],
  options: WrapperIndexOptions,
  skipped: SkippedFiles,
): PythonWrapperIndex {
  const forms = declaredForms(options.packs);
  const filesByPath = new Map(files.map((file) => [file.file, file]));
  const index = new PythonWrapperIndex(options, filesByPath);
  const facts = options.facts;
  if (forms.length > 0 && facts !== undefined) {
    const registerFile = (file: BoundPythonFile): void => {
      const module = pythonModuleOps(file, facts);
      for (const declared of forms) {
        registerFrom({ file, module, declared, index });
      }
    };
    for (const file of files) {
      skipped.read(file.file, () => registerFile(file), undefined);
    }
  }
  return index;
}

function declaredForms(packs: readonly PythonPack[]): FormOf[] {
  return packs.flatMap((pack) =>
    pack.discovery.flatMap((pattern) =>
      (pattern.wrappers ?? []).map((form) => ({ pack, pattern, form })),
    ),
  );
}

/** What every registration in the run reaches, asked once per route and then once per file for the wrapper units. */
export class PythonWrapperIndex {
  /** By pack name: what the app registered, in the order the forms are declared and then the order the files were read. */
  private readonly everyRoute = new Map<string, Registered[]>();
  /** By construction key: what a router or a blueprint registered. */
  private readonly ownRoutes = new Map<string, Registered[]>();
  /** By pack name: what a root or a router mounted on it registered for all the root's routes. */
  private readonly onRoots = new Map<string, OnRoot[]>();
  private readonly registeredKeys = new Set<string>();
  /** By pack name: the app constructions its routes run under. */
  private readonly appCalls = new Map<
    string,
    { call: PyNode; file: string }[]
  >();
  /** By wrapper reference: the function a dependency runs. */
  private readonly dependencies = new Map<string, ReachedFunction>();
  private readonly pendingByFile = new Map<string, PendingWrapperUnit[]>();
  private readonly signatures = new Map<string, string | null>();
  /** The wrapper references whose middleware may send something other than what its continuation returned. */
  private readonly replacing = new Set<string>();
  /** By pattern and router key: whether a form registers on that router for its own routes. */
  private readonly routersAsked = new Map<
    PythonDiscoveryPattern,
    Map<string, boolean>
  >();
  /** Top-level module or package names present under any configured project root. */
  private topPackages: ReadonlySet<string> | null = null;
  /**
   * Told about every registration, a pack's form or a project decorator's
   * closure, so a cache can repeat the ones a file's discovery made.
   */
  onRegistered:
    | ((target: ReachedFunction, how: FormOf | DecoratorClosure) => void)
    | null = null;

  constructor(
    readonly options: WrapperIndexOptions,
    readonly filesByPath: ReadonlyMap<string, BoundPythonFile>,
  ) {}

  /**
   * The same lookup `wrappersFor` noted under `id`, made again over this
   * index, or null when `id` is not one of these.
   */
  lookAgain(id: string): string | null {
    if (id.startsWith(EVERY_ROUTE)) {
      return describeRegistered(
        this.everyRoute.get(id.slice(EVERY_ROUTE.length)),
      );
    }
    if (id.startsWith(OWN_ROUTES)) {
      return describeRegistered(
        this.ownRoutes.get(id.slice(OWN_ROUTES.length)),
      );
    }
    if (id.startsWith(MOUNTED)) {
      const router = this.routerNoted(id.slice(MOUNTED.length));
      return describeRegistered(
        router === null
          ? []
          : this.registeredAbove(router.pack, router.pattern, router.key),
      );
    }
    if (id.startsWith(ON_ROOT)) {
      const router = this.routerNoted(id.slice(ON_ROOT.length));
      return describeRegistered(
        router === null
          ? []
          : this.registeredOnRoot(router.pack, router.pattern, router.key),
      );
    }
    if (id.startsWith(DEP_SIGNATURE)) {
      return this.signatureAt(id.slice(DEP_SIGNATURE.length));
    }
    return null;
  }

  /** The id a router's lookups are noted under: its pack, the place of its pattern there, and its key, empty for a route on no one router. */
  private routerId(query: RouteWrapperQuery, key: string): string {
    const position = query.pack.discovery.indexOf(query.pattern);
    return [query.pack.name, position, key].join(KEY_SEPARATOR);
  }

  private routerNoted(
    id: string,
  ): { pack: PythonPack; pattern: PythonDiscoveryPattern; key: string } | null {
    const [packName, position, key] = id.split(KEY_SEPARATOR);
    const pack = this.options.packs.find((one) => one.name === packName);
    const pattern = pack?.discovery[Number(position)];
    return pack === undefined || pattern === undefined || key === undefined
      ? null
      : { pack, pattern, key };
  }

  private noted(
    kind: string,
    key: string,
    found: readonly Registered[] | undefined,
  ): readonly Registered[] {
    const facts = this.options.facts;
    if (facts !== undefined) {
      noteLookup(facts, `${kind}${key}`, describeRegistered(found));
    }
    return found ?? [];
  }

  /**
   * The value a module-level name was assigned, in this file or the one it
   * is imported from, `CurrentUser = Annotated[User, Depends(f)]`, and the
   * file that value is written in.
   */
  aliasValueOf(file: string, name: string): WrittenValue | null {
    const bound = this.filesByPath.get(file);
    if (bound === undefined) {
      return null;
    }
    const alias = aliasValueOf(name, bound.module.moduleScope, {
      importedDefinition: this.options.importedDefinition ?? null,
    });
    return alias === null
      ? null
      : { node: alias.node, file: alias.file ?? file };
  }

  /** The project callable a module-level name in this file refers to, or null for anything else. */
  functionCalled(file: string, name: string): ReachedFunction | null {
    if (this.options.facts === undefined) {
      return null;
    }
    return callableOf(nameKeyIn(file, null, name), {
      filesByPath: this.filesByPath,
      roots: this.options.roots,
      facts: this.options.facts,
      definitions: this.options.definitions,
    });
  }

  register(
    covers: Coverage,
    target: ReachedFunction,
    declared: FormOf,
    handles?: HandlerRegistration,
  ): void {
    this.registerEntry(covers, this.registered(target, declared, handles));
  }

  registerEntry(covers: Coverage, registered: Registered): void {
    if (covers.kind === "everyRoute") {
      addTo(this.everyRoute, covers.pack, registered);
      return;
    }

    if (covers.kind === "ownRoutes") {
      addTo(this.ownRoutes, covers.key, registered);
      return;
    }
    const { pack, key, isRoot } = covers;
    addTo(this.onRoots, pack, { key, isRoot, registered });
  }

  /**
   * What a dependency registration resolves to: a project function or class
   * `__init__`, null for a validation-only model or library form, or an
   * unread wrapper reference when suss cannot follow what runs.
   */
  resolveDependency(
    entry: DependencyTarget,
    declared: FormOf,
  ): Registered | null {
    const fn =
      (entry.name === null
        ? null
        : this.functionCalled(entry.file, entry.name)) ??
      (entry.node === null ? null : this.reachedFunctionBehind(entry.node));
    if (fn !== null) {
      return this.registered(namedWrapperTarget(fn), declared);
    }
    const bound = this.filesByPath.get(entry.file);
    if (bound !== undefined && entry.name !== null) {
      const clsOutcome = this.projectClassDependency(
        bound,
        entry.name,
        declared,
      );
      if (clsOutcome !== null) {
        return clsOutcome.kind === "inert" ? null : clsOutcome.registered;
      }
      if (
        isCheckedLibraryDependency(bound, entry, declared, this.options.facts)
      ) {
        return null;
      }
    }
    const displayPath = bound?.displayPath ?? entry.file;
    return {
      reference: unreadDependencyReference(displayPath, entry.callee),
      form: declared.form,
    };
  }

  private reachedFunctionBehind(written: PyNode): ReachedFunction | null {
    const { facts, roots, definitions } = this.options;
    const key = resolutionKeyOf(written, facts);
    if (facts === undefined || key === null) {
      return null;
    }
    return callableOf(key, {
      filesByPath: this.filesByPath,
      roots,
      facts,
      definitions,
    });
  }

  private projectClassIn(
    bound: BoundPythonFile,
    name: string,
  ): { file: BoundPythonFile; node: PyNode } | null {
    const node = projectClassNamed(name, bound.module.moduleScope, {
      scopeMaps: [bound.module.scopeFor],
      importedDefinition: this.options.importedDefinition ?? null,
    });
    if (node === null) {
      return null;
    }
    const key = resolutionKeyOf(node, this.options.facts);
    const clsFile = key === null ? bound : this.filesByPath.get(fileOfKey(key));
    return clsFile === undefined ? null : { file: clsFile, node };
  }

  private projectClassDependency(
    bound: BoundPythonFile,
    name: string,
    declared: FormOf,
  ): { kind: "followed"; registered: Registered } | { kind: "inert" } | null {
    const { facts, definitions } = this.options;
    const cls = facts === undefined ? null : this.projectClassIn(bound, name);
    if (cls === null || facts === undefined) {
      return null;
    }
    noteKeyRead(facts, cls.file.file);
    const bases =
      "models" in declared.pattern && declared.pattern.models !== undefined
        ? declared.pattern.models.bases
        : [];
    if (this.hasUnreadExternalBase(cls, new Set(bases), new Set())) {
      return null;
    }
    const initKey = memberOf(
      facts,
      nodeId(cls.file.file, cls.node),
      "__init__",
      pythonProgram(facts),
    );
    if (initKey === null) {
      return { kind: "inert" };
    }
    const initNode = definitions.get(initKey);
    const initFile = this.filesByPath.get(fileOfKey(initKey));
    if (initNode === undefined || initFile === undefined) {
      return null;
    }
    noteKeyRead(facts, initFile.file);
    return {
      kind: "followed",
      registered: this.registered(
        namedWrapperTarget(reachedFunctionOf(initFile, initNode)),
        declared,
      ),
    };
  }

  private hasUnreadExternalBase(
    cls: { file: BoundPythonFile; node: PyNode },
    modelBases: ReadonlySet<string>,
    visited: Set<number>,
  ): boolean {
    if (visited.has(cls.node.id)) {
      return false;
    }
    visited.add(cls.node.id);
    if (definesOwnInit(cls.node)) {
      return false;
    }
    const superclasses = field(cls.node, "superclasses");
    if (superclasses === null) {
      return false;
    }
    for (const arg of children(superclasses)) {
      if (arg.type === "keyword_argument") {
        continue;
      }
      const base = arg.type === "subscript" ? field(arg, "value") : arg;
      if (base === null) {
        continue;
      }
      if (base.type === "identifier") {
        const parent = this.projectClassIn(cls.file, base.text);
        if (parent !== null) {
          if (this.hasUnreadExternalBase(parent, modelBases, visited)) {
            return true;
          }
          continue;
        }
      }
      const origin = originOf(base, cls.file.module);
      const full = origin === null ? null : `${origin.module}.${origin.name}`;
      if (
        full !== null &&
        (INERT_CLASS_BASES.has(full) || modelBases.has(full))
      ) {
        continue;
      }
      return true;
    }
    return false;
  }

  /**
   * The unit for a function, built once however many registrations point
   * at it, and the reference this registration makes, with what it says
   * about the exceptions that reach it when it is an exception handler.
   */
  registered(
    rawTarget: ReachedFunction,
    declared: FormOf,
    handles?: HandlerRegistration,
  ): Registered {
    const target = namedWrapperTarget(rawTarget);
    this.onRegistered?.(target, declared);
    const span = spanOf(target.node);
    const key = `${target.file.file}:${span.start}-${span.end}:${target.name}`;
    if (!this.registeredKeys.has(key)) {
      this.registeredKeys.add(key);
      addTo(this.pendingByFile, target.file.file, {
        kind: "form",
        target,
        declared,
      });
    }
    const reference: WrapperReference = {
      file: target.file.displayPath,
      name: target.name,
      ...(isThrowForm(declared.form) ? { onThrow: true, ...handles } : {}),
      ...raisedOutside(declared.form, this.options.facts),
    };
    if (
      declared.form.type === "decoratedWrapper" &&
      mayReplaceResponse(target.node, declared.form, this.options.facts)
    ) {
      this.replacing.add(referenceKey(reference));
    }
    if (declared.form.type === "dependency") {
      this.dependencies.set(referenceKey(reference), target);
    }
    return { reference, form: declared.form };
  }

  /**
   * The middleware and error handlers registered on the pack's app by a
   * decorator. The library runs them for a request no route matches too,
   * where a dependency runs only once a route has matched.
   */
  decoratedOnApp(pack: string): AppWrapper[] {
    const onRoots = (this.onRoots.get(pack) ?? []).flatMap((one) =>
      one.isRoot ? [one.registered] : [],
    );
    return [...(this.everyRoute.get(pack) ?? []), ...onRoots].flatMap(
      ({ form, reference }) =>
        form.type === "decoratedWrapper"
          ? [
              {
                reference,
                mayReplaceResponse: this.replacing.has(referenceKey(reference)),
              },
            ]
          : [],
    );
  }

  /**
   * The unit for the closure a project's decorator hands back, built once
   * however many routes the decorator is written on. Its name is what
   * calling the decorator writes, since the decorator may have a summary
   * of its own under its name.
   */
  registeredClosure(
    target: ReachedFunction,
    closure: DecoratorClosure,
  ): WrapperReference {
    this.onRegistered?.(target, closure);
    const span = spanOf(target.node);
    const key = `${target.file.file}:${span.start}-${span.end}`;
    if (!this.registeredKeys.has(key)) {
      this.registeredKeys.add(key);
      addTo(this.pendingByFile, target.file.file, {
        kind: "closure",
        target,
        closure,
      });
    }
    return { file: target.file.displayPath, name: target.name };
  }

  /**
   * The functions the dependencies among these wrappers run. The library
   * fills their parameters from the request and validates them, the same
   * as parameters the route declares.
   */
  dependenciesAmong(references: readonly WrapperReference[]): PyNode[] {
    return references.flatMap((reference) => {
      const found = this.dependencies.get(referenceKey(reference));
      return found === undefined ? [] : [this.readFrom(found)];
    });
  }

  /** The project callable an expression refers to, `f` or `Guard(403)` in `Depends(...)`, or null for anything else. */
  functionBehind(written: PyNode): PyNode | null {
    const found = this.reachedFunctionBehind(written);
    return found === null ? null : this.readFrom(found);
  }

  /** Whether a module path comes from outside every configured project root. */
  isExternalModule(module: string): boolean {
    if (module.startsWith(".") || this.filesByPath.has(module)) {
      return false;
    }
    const top = module.split(".")[0] ?? "";
    return top !== "" && !this.projectTopPackages().has(top);
  }

  /** Whether a callee expression resolves to a project function or class definition. */
  isProjectCallee(callee: PyNode): boolean {
    if (this.reachedFunctionBehind(callee) !== null) {
      return true;
    }
    const key = resolutionKeyOf(callee, this.options.facts);
    if (key === null || callee.type !== "identifier") {
      return false;
    }
    const bound = this.filesByPath.get(fileOfKey(key));
    return (
      bound !== undefined && this.projectClassIn(bound, callee.text) !== null
    );
  }

  private projectTopPackages(): ReadonlySet<string> {
    if (this.topPackages !== null) {
      return this.topPackages;
    }
    const names = new Set<string>();
    for (const file of this.filesByPath.keys()) {
      for (const root of this.options.roots) {
        const rel = path.relative(root, file);
        if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
          continue;
        }
        const [first] = rel.split(path.sep);
        if (first !== undefined && first !== "") {
          names.add(first.endsWith(".py") ? first.slice(0, -3) : first);
        }
      }
    }
    this.topPackages = names;
    return names;
  }

  /** The function's node, for a caller about to read its signature in the file that writes it. */
  private readFrom(found: ReachedFunction): PyNode {
    const facts = this.options.facts;
    if (facts !== undefined) {
      const id = `${found.file.file}${KEY_SEPARATOR}${found.exportPath.join(".")}`;
      const sig = this.signatureFor(id, found);
      if (sig === null) {
        noteKeyRead(facts, found.file.file);
      } else {
        noteLookup(facts, `${DEP_SIGNATURE}${id}`, sig);
      }
    }
    return found.node;
  }

  private signatureFor(id: string, found: ReachedFunction): string | null {
    const cached = this.signatures.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const target = findFunctionByExportPath(found.file, found.exportPath);
    const sig =
      target === found.node
        ? dependencySignature(found.file, found.node)
        : null;
    this.signatures.set(id, sig);
    return sig;
  }

  private signatureAt(id: string): string {
    const cached = this.signatures.get(id);
    if (cached !== undefined) {
      return cached ?? "";
    }
    const [file = "", pathText = ""] = id.split(KEY_SEPARATOR);
    const bound = this.filesByPath.get(file);
    const node =
      bound === undefined || pathText === ""
        ? null
        : findFunctionByExportPath(bound, pathText.split("."));
    const sig =
      bound === undefined || node === null
        ? null
        : dependencySignature(bound, node);
    this.signatures.set(id, sig);
    return sig ?? "";
  }

  wrappersFor(query: RouteWrapperQuery): WrapperReference[] {
    const file = this.filesByPath.get(query.file);
    const forms = (query.pattern.wrappers ?? []).map((form) => ({
      pack: query.pack,
      pattern: query.pattern,
      form,
    }));
    if (file === undefined) {
      return [];
    }
    const decorators = this.decoratorLayers(query, file);
    if (forms.length === 0) {
      return decorators;
    }

    const own = this.ownRoutesOf(query);
    const found: Registered[] = [
      ...this.noted(
        EVERY_ROUTE,
        query.pack.name,
        this.everyRoute.get(query.pack.name),
      ),
      ...this.onRootOf(query),
      ...(own === null ? [] : this.mountedAbove(query, own.key)),
      ...(own?.registered ?? []),
    ];
    const decorator = this.callAt(query.classification.key);
    for (const declared of forms) {
      if (declared.form.type !== "dependency") {
        continue;
      }
      const targets = [
        ...dependenciesListed(decorator, declared.form, file.file, this),
        ...parameterDependencies(
          query.definitionNode,
          declared.form,
          this,
          file,
        ),
      ];
      for (const entry of targets) {
        const resolved = this.resolveDependency(entry, declared);
        if (resolved !== null) {
          found.push(resolved);
        }
      }
    }

    // A wrapper registered twice on the way to a route, on the router and
    // on the route say, runs once at the outer registration. One function
    // may handle several errors, each through a registration of its own.
    const seen = new Set<string>();
    const ordered: WrapperReference[] = [];
    for (const wrapper of [...found].sort(
      (a, b) => runOrder(a.form) - runOrder(b.form),
    )) {
      const { reference } = wrapper;
      const key = JSON.stringify([
        referenceKey(reference),
        reference.onThrow === true,
        reference.catches,
        reference.catchesStatus?.status,
      ]);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      ordered.push(wrapper.reference);
    }
    // The function's own decorators wrap what the library calls, so they
    // run inside everything registered on the way to it.
    return [
      ...ordered.filter((one) => one.onThrow !== true),
      ...decorators,
      ...ordered.filter((one) => one.onThrow === true),
    ];
  }

  /**
   * The decorators written on the route's function below the one that
   * registers it, outermost first. Each wraps the function the library
   * calls. None has a summary: a library's has no body in the run, and a
   * project's own is not composed into the route yet, so a project
   * decorator goes by what calling it writes, `require_admin(fn)`, which
   * no summary is named. The decorators the packs read, such as the
   * route's own and the namespace's `@ns.doc`, are left out.
   */
  private decoratorLayers(
    query: RouteWrapperQuery,
    file: BoundPythonFile,
  ): WrapperReference[] {
    const decorated = query.definitionNode.parent;
    if (decorated === null || decorated.type !== "decorated_definition") {
      return [];
    }
    const written = stripDecorators(decorated).decorators;
    const routeAt = written.findIndex((decorator) =>
      sameRange(rangeOf(decorator), query.classification.range),
    );
    return written
      .slice(routeAt + 1)
      .flatMap((decorator) => this.decoratorLayer(decorator, query, file));
  }

  private decoratorLayer(
    decorator: PyNode,
    query: RouteWrapperQuery,
    file: BoundPythonFile,
  ): WrapperReference[] {
    const facts = this.options.facts;
    const direct = classifyDecorator(decorator, query.module, facts);
    const written = decoratorCallee(decorator);
    if (
      written === null ||
      (direct.module !== null && readByAPack(direct.module, this.options)) ||
      (direct.objectName !== null &&
        direct.objectName === query.classification.objectName) ||
      unwrapDecorator(decorator, facts) !== null
    ) {
      return [];
    }

    const project =
      written.type === "identifier"
        ? this.functionCalled(file.file, written.text)
        : null;
    if (project !== null) {
      if (facts !== undefined) {
        noteKeyRead(facts, project.file.file);
      }
      return [this.projectDecoratorLayer(project, query)];
    }
    return [{ file: direct.module ?? file.displayPath, name: written.text }];
  }

  /**
   * The layer a project's own decorator puts around the route. When it
   * hands back a closure written inside it that returns what calling the
   * function it was given returns, the closure is summarized and
   * composed into the route. Any other decorator, including one whose
   * closure keeps going after that call, goes by the same name with no
   * summary behind it.
   */
  private projectDecoratorLayer(
    decorator: ReachedFunction,
    query: RouteWrapperQuery,
  ): WrapperReference {
    const continuation = parameterNamesOf(decorator.node)[0] ?? "";
    const name = `${decorator.name}(${continuation})`;
    const closure = closureReturnedBy(decorator.node);
    const handsOn =
      closure === null || continuation === ""
        ? []
        : callsThrough(closure, continuation, this.options.facts);
    if (
      closure === null ||
      handsOn.length === 0 ||
      !handsOn.every((one) => returnsCallTo(one.statement, continuation))
    ) {
      return { file: decorator.file.displayPath, name };
    }
    return this.registeredClosure(
      { file: decorator.file, node: closure, name, exportPath: [] },
      { pack: query.pack, pattern: query.pattern, continuation },
    );
  }

  /**
   * What the mounts above the route's router register on the way down:
   * the dependencies an `include_router` call lists, and those of each
   * router it is mounted onto, outermost first, the order they run in.
   */
  private mountedAbove(
    query: RouteWrapperQuery,
    key: string,
  ): readonly Registered[] {
    return this.noted(
      MOUNTED,
      this.routerId(query, key),
      this.registeredAbove(query.pack, query.pattern, key),
    );
  }

  /** What is registered for every route of the root the route is served from. */
  private onRootOf(query: RouteWrapperQuery): readonly Registered[] {
    const key = query.classification.router ?? "";
    return (query.pattern.wrappers ?? []).some(reachesARoot)
      ? this.noted(
          ON_ROOT,
          this.routerId(query, key),
          this.registeredOnRoot(query.pack, query.pattern, key),
        )
      : [];
  }

  /**
   * The root's own registrations first, and then those of the routers
   * mounted on it. A later one for the same class takes the place of an
   * earlier one, or goes before it when the later one may not run.
   */
  private registeredOnRoot(
    pack: PythonPack,
    pattern: PythonDiscoveryPattern,
    router: string,
  ): Registered[] {
    const all = this.onRoots.get(pack.name) ?? [];
    const found: Registered[] = [];
    for (const one of [
      ...all.filter(({ isRoot }) => isRoot),
      ...all.filter(({ isRoot }) => !isRoot),
    ]) {
      const reached =
        this.options.routes?.servedFromRootOf(pattern, router, one) ?? "yes";
      if (reached === "no") {
        continue;
      }
      const registered =
        reached === "yes"
          ? one.registered
          : doubted(one.registered, ROOT_DOUBTS[reached](this.madeAt(one.key)));
      const earlier = found.findIndex((other) =>
        catchesTheSame(other.reference, registered.reference),
      );
      const replaces = registered.reference.mayNotRun === undefined ? 1 : 0;
      found.splice(
        earlier === -1 ? found.length : earlier,
        earlier === -1 ? 0 : replaces,
        registered,
      );
    }
    return found;
  }

  private registeredAbove(
    pack: PythonPack,
    pattern: PythonDiscoveryPattern,
    key: string,
  ): Registered[] {
    const hops = this.options.routes?.mountsAbove(pattern, key) ?? null;
    if (hops === null) {
      return [];
    }
    const forms = (pattern.wrappers ?? []).flatMap((form) =>
      form.type === "dependency" ? [{ pack, pattern, form }] : [],
    );
    const found: Registered[] = [];
    for (const hop of [...hops].reverse()) {
      found.push(
        ...(hop.parentKey === null
          ? []
          : (this.ownRoutes.get(hop.parentKey) ?? [])),
      );
      for (const declared of forms) {
        for (const entry of dependenciesListed(
          hop.mount,
          declared.form,
          hop.file,
          this,
        )) {
          const resolved = this.resolveDependency(entry, declared);
          if (resolved !== null) {
            found.push(resolved);
          }
        }
      }
    }
    return found;
  }

  private ownRoutesOf(
    query: RouteWrapperQuery,
  ): { key: string; registered: readonly Registered[] } | null {
    const key = this.ownRouterOf(query);
    return key === null
      ? null
      : {
          key,
          registered: this.noted(OWN_ROUTES, key, this.ownRoutes.get(key)),
        };
  }

  /**
   * The key of the router the route table says a route is declared on,
   * when one of the pattern's forms registers a wrapper on what built it
   * for its own routes: `APIRouter()`, and not the app's `FastAPI()`.
   */
  private ownRouterOf(query: RouteWrapperQuery): string | null {
    const { router } = query.classification;
    const call = router === null ? null : this.callAt(router);
    if (call === null || router === null) {
      return null;
    }
    const facts = this.options.facts;
    if (facts !== undefined) {
      noteKeyRead(facts, call.file?.() ?? router);
    }
    const asked = this.routersAsked.get(query.pattern) ?? new Map();
    this.routersAsked.set(query.pattern, asked);
    const owned =
      asked.get(router) ??
      (query.pattern.wrappers ?? []).some((form) => {
        const covers = registrarOf(call, form.registrars)?.covers;
        return covers === "ownRoutes" || covers === "mountedRootRoutes";
      });
    asked.set(router, owned);
    return owned ? router : null;
  }

  /** What was constructed at a key and where, "the `FastAPI` at app/main.py:6". */
  private madeAt(key: string): string {
    const node = nodeOfResolutionKey(key, this.options.facts);
    const file = this.callAt(key)?.file?.() ?? null;
    const callee = node === null ? null : field(node, "function");
    return node === null || callee === null || file === null
      ? "another object"
      : `the \`${callee.text}\` at ${this.options.pathInText(file)}:${rangeOf(node).start}`;
  }

  /** The call at a key, as the module ops read it. */
  private callAt(key: string): CallOps | null {
    const facts = this.options.facts;
    return facts === undefined ? null : factCallOps(key, factSourceOf(facts));
  }

  /** Records the app a pack's routes run under, for the keywords written on its construction. */
  recordApp(pack: string, call: PyNode, file: string): void {
    const calls = this.appCalls.get(pack) ?? [];
    if (!calls.some((one) => one.call === call)) {
      calls.push({ call, file });
    }
    this.appCalls.set(pack, calls);
  }

  /**
   * Every call that registers something for a route on the way to it:
   * the app's construction, the mount calls and the routers they mount
   * onto, and the route's own router. A caller reads a keyword off each.
   */
  callsAbove(query: RouteWrapperQuery): PyNode[] {
    const own = this.ownRouterOf(query);
    const hops =
      own === null
        ? []
        : (this.options.routes?.mountsAbove(query.pattern, own) ?? []);
    const nodeAt = (key: string | null): PyNode[] => {
      const node =
        key === null ? null : nodeOfResolutionKey(key, this.options.facts);
      return node === null ? [] : [node];
    };
    const files = [
      ...(this.appCalls.get(query.pack.name) ?? []).map((one) => one.file),
      ...hops.map((hop) => hop.file),
    ];
    if (this.options.facts !== undefined) {
      for (const file of files) {
        noteKeyRead(this.options.facts, file);
      }
    }
    return [
      ...(this.appCalls.get(query.pack.name) ?? []).map((one) => one.call),
      ...hops.map((hop) => hop.call),
      ...hops.flatMap((hop) => nodeAt(hop.parentKey)),
      ...nodeAt(own),
    ];
  }

  unitsIn(file: string): RawCodeStructure[] {
    return (this.pendingByFile.get(file) ?? []).map((entry) =>
      entry.kind === "form"
        ? wrapperUnit(entry.target, entry.declared, this.options)
        : closureUnit(entry.target, entry.closure, this.options),
    );
  }
}

function findFunctionByExportPath(
  bound: BoundPythonFile,
  exportPath: readonly string[],
): PyNode | null {
  const [first = "", second] = exportPath;
  const binding = bound.module.moduleScope.bindings.get(first);
  if (second === undefined) {
    return binding?.kind === "functionDef" ? binding.node : null;
  }
  const method =
    binding?.kind === "classDef"
      ? bound.module.scopeFor.get(binding.node.id)?.bindings.get(second)
      : undefined;
  return method?.kind === "functionDef" ? method.node : null;
}

/**
 * The dependency's parameter list and any imports it names, when nothing in
 * the signature refers to a local definition in the same file. Returning null
 * tells the caller to charge the whole file instead.
 */
function dependencySignature(
  bound: BoundPythonFile,
  definition: PyNode,
): string | null {
  const params = field(definition, "parameters");
  const scope = scopeAt(definition, bound.module);
  const imports = new Map<string, string>();
  const hasStarImports = bound.module.openImports.length > 0;
  const inspect = (node: PyNode | null): boolean => {
    if (node === null) {
      return true;
    }
    if (node.type === "string" || node.type === "concatenated_string") {
      return false;
    }
    if (node.type === "attribute") {
      return inspect(field(node, "object"));
    }
    if (node.type === "keyword_argument") {
      return inspect(field(node, "value"));
    }
    if (node.type === "identifier") {
      const binding = resolveName(scope, node.text);
      if (binding === null) {
        return !hasStarImports;
      }
      if (binding.kind === "import") {
        imports.set(
          node.text,
          `i:${binding.relativeLevel}:${binding.module}:${binding.localName}`,
        );
        return true;
      }
      if (binding.kind === "importFrom") {
        imports.set(
          node.text,
          `f:${binding.relativeLevel}:${binding.module}:${binding.importedName}`,
        );
        return true;
      }
      return false;
    }
    return children(node).every(inspect);
  };
  for (const param of children(params)) {
    if (!inspect(field(param, "type")) || !inspect(field(param, "value"))) {
      return null;
    }
  }
  return JSON.stringify([params?.text ?? "", [...imports].sort()]);
}

function referenceKey(reference: WrapperReference): string {
  return `${reference.file}::${reference.name}`;
}

function addTo<T>(table: Map<string, T[]>, key: string, one: T): void {
  const list = table.get(key) ?? [];
  list.push(one);
  table.set(key, list);
}

/** Whether one of the form's registrars registers for every route of a root. */
function reachesARoot(form: PyWrapperForm): boolean {
  return form.registrars.some(
    ({ covers }) => covers === "rootRoutes" || covers === "mountedRootRoutes",
  );
}

function doubted(registered: Registered, why: string): Registered {
  const { reference, form } = registered;
  return { reference: { mayNotRun: why, ...reference }, form };
}

/** Whether two error handlers are registered for the same class, which the later of the two then takes. */
function catchesTheSame(
  one: WrapperReference,
  other: WrapperReference,
): boolean {
  return (
    one.catches !== undefined &&
    JSON.stringify(one.catches) === JSON.stringify(other.catches) &&
    one.catchesStatus?.status === other.catchesStatus?.status &&
    one.mayCatchAny !== true &&
    other.mayCatchAny !== true
  );
}

/** Whether a pack in the run reads decorators from this module itself. */
function readByAPack(module: string, options: WrapperIndexOptions): boolean {
  return options.packs.some((pack) =>
    pack.discovery.some((pattern) => pattern.importModule.includes(module)),
  );
}

/** What a decorator calls, `limiter.limit` for `@limiter.limit("5/minute")`. */
function decoratorCallee(decorator: PyNode): PyNode | null {
  const written = decorator.namedChild(0);
  if (written === null) {
    return null;
  }
  return written.type === "call" ? field(written, "function") : written;
}

function sameRange(a: Range, b: Range): boolean {
  return a.start === b.start && a.end === b.end;
}

function parameterNamesOf(definition: PyNode): string[] {
  return children(field(definition, "parameters")).flatMap((parameter) => {
    const named = parameterNameAndType(parameter);
    return named === null ? [] : [named.name];
  });
}

function isThrowForm(form: PyWrapperForm): boolean {
  return form.type === "decoratedWrapper" && form.throwParam !== undefined;
}

/** For a wrapper the library runs outside its error handling, the classes whose handlers still get what it raises. */
function raisedOutside(
  form: PyWrapperForm,
  facts: Database | undefined,
): Pick<WrapperReference, "outsideErrorHandlers"> {
  const outside =
    form.type === "decoratedWrapper" ? form.outsideErrorHandlers : undefined;
  return outside === undefined
    ? {}
    : {
        outsideErrorHandlers: {
          exceptFor: classPathsInPack(outside.exceptFor, facts),
        },
      };
}

/**
 * Middleware wraps the routing itself, so it runs before any dependency
 * however either was registered. An error handler runs only after the
 * rest has raised. The sort is stable, so within a rank the wrappers keep
 * their registration order.
 */
function runOrder(form: PyWrapperForm): number {
  if (isThrowForm(form)) {
    return 2;
  }
  return form.type === "decoratedWrapper" ? 0 : 1;
}

/**
 * The first of the registrars whose construction the call is,
 * `FastAPI(...)` for the app's, or null for a call none of them makes.
 */
function registrarOf(
  call: CallOps,
  registrars: readonly PyWrapperRegistrar[],
): PyWrapperRegistrar | null {
  return registrars.find((registrar) => call.isFrom(registrar.made)) ?? null;
}

/** Which routes a registration reaches, as the index keeps it. */
type Coverage =
  | { kind: "everyRoute"; pack: string }
  | { kind: "ownRoutes"; key: string }
  | { kind: "onRoot"; pack: string; key: string; isRoot: boolean };

const COVERAGE: Readonly<
  Record<PyWrapperRegistrar["covers"], (pack: string, key: string) => Coverage>
> = {
  everyRoute: (pack) => ({ kind: "everyRoute", pack }),
  ownRoutes: (_pack, key) => ({ kind: "ownRoutes", key }),
  rootRoutes: (pack, key) => ({ kind: "onRoot", pack, key, isRoot: true }),
  mountedRootRoutes: (pack, key) => ({
    kind: "onRoot",
    pack,
    key,
    isRoot: false,
  }),
};

function coverageOf(
  registrar: PyWrapperRegistrar,
  construction: CallOps,
  pack: PythonPack,
): Coverage {
  return COVERAGE[registrar.covers](pack.name, construction.site?.() ?? "");
}

/** One file, its module ops, and one form to read its registrations through. */
interface Registering {
  file: BoundPythonFile;
  module: ModuleOps;
  declared: FormOf;
  index: PythonWrapperIndex;
}

/** Every registration one file writes, through every form the pack declares. */
function registerFrom(registering: Registering): void {
  const table: Record<PyWrapperForm["type"], () => void> = {
    dependency: () => registerConstructorDependencies(registering),
    decoratedWrapper: () => {
      registerDecorated(registering);
      registerHandedOver(registering);
    },
  };
  table[registering.declared.form.type]();
}

/**
 * `app = FastAPI(dependencies=[Depends(f)])` and `router =
 * APIRouter(dependencies=[Depends(f)])`, for each name the module binds
 * at its top level to a registrar's construction.
 */
function registerConstructorDependencies({
  file,
  module,
  declared,
  index,
}: Registering): void {
  const form = declared.form as PyDependencyForm;
  if (!mentionsARegistrar(module, form.registrars)) {
    return;
  }
  for (const { value } of module.exports()) {
    const call = value.asCall?.() ?? null;
    const registrar = call === null ? null : registrarOf(call, form.registrars);
    const node =
      call === null || registrar === null
        ? null
        : nodeOfResolutionKey(call.site?.() ?? "", index.options.facts);
    if (call === null || registrar === null || node === null) {
      continue;
    }
    if (registrar.covers === "everyRoute") {
      index.recordApp(declared.pack.name, node, file.file);
    }
    for (const entry of dependenciesListed(call, form, file.file, index)) {
      const resolved = index.resolveDependency(entry, declared);
      if (resolved !== null) {
        index.registerEntry(
          coverageOf(registrar, call, declared.pack),
          resolved,
        );
      }
    }
  }
}

/** Whether the file's text writes the name of a call that returns one of the registrars. */
function mentionsARegistrar(
  module: ModuleOps,
  registrars: readonly PyWrapperRegistrar[],
): boolean {
  return registrars.some((registrar) =>
    namesCalled(registrar.made).some((name) => module.mentions(name)),
  );
}

/**
 * `@app.middleware("http")` and the like, on a function written anywhere
 * in the file, as the `decorated` member finds it. A registration is read
 * on a name the file binds to a registrar's construction it writes
 * itself, so an app imported from another file, or handed to a function
 * as a parameter, registers nothing here.
 */
function registerDecorated({
  file,
  module,
  declared,
  index,
}: Registering): void {
  const form = declared.form as PyDecoratedWrapperForm;
  for (const unit of discoverDeclared(decoratedMatchOf(form), "", module)) {
    const by = unit.decoratedBy;
    const node = unit.func as PyNode;
    if (
      by === undefined ||
      node.type !== "function_definition" ||
      !builtIn(by.receiver, by.on, file)
    ) {
      continue;
    }
    const registrar = registrarOf(by.on, form.registrars);
    const caught = caughtByDecorator(
      by.decorator,
      declared,
      index.options.facts,
    );
    if (registrar === null || neverRuns(registrar, caught)) {
      continue;
    }
    index.register(
      coverageOf(registrar, by.on, declared.pack),
      { file, node, name: unit.name, exportPath: [unit.name] },
      declared,
      registeredFor(registrar, caught),
    );
  }
}

/** Whether a handler registered on this object for no class never gets an exception. */
function neverRuns(
  registrar: PyWrapperRegistrar,
  caught: RegisteredFor | undefined,
): boolean {
  return registrar.needsClass === true && caught === undefined;
}

/** The classes a registration lists, with what its registrar says about when the handler runs. */
function registeredFor(
  registrar: PyWrapperRegistrar,
  caught: RegisteredFor | undefined,
): HandlerRegistration {
  const { picksNearestClass, mayNotRun } = registrar;
  return {
    ...caught,
    ...(picksNearestClass === undefined ? {} : { picksNearestClass }),
    ...(mayNotRun === undefined ? {} : { mayNotRun }),
  };
}

/** The classes an exception handler's decorator lists, read as `caughtBy` reads them. */
function caughtByDecorator(
  decorator: Decorator,
  declared: FormOf,
  facts: Database | undefined,
): RegisteredFor | undefined {
  const form = declared.form as PyDecoratedWrapperForm;
  const site = decorator.form === "call" ? decorator.call.site?.() : undefined;
  const call =
    site === undefined || facts === undefined
      ? null
      : nodeOfResolutionKey(site, facts);
  const listed = (call === null ? [] : callArguments(call)).find(
    (one) => one.kind === "positional" && one.position === form.catchesArgument,
  );
  return caughtBy(listed?.node ?? null, declared, facts);
}

/**
 * The classes a registration lists for an exception handler, or what the
 * status it lists in their place means. Undefined for a handler that
 * catches anything, as when it lists nothing.
 */
function caughtBy(
  listed: PyNode | null,
  declared: FormOf,
  facts: Database | undefined,
): RegisteredFor | undefined {
  if (listed === null) {
    return undefined;
  }
  const { statusHandlers } = declared.form as PyDecoratedWrapperForm;
  const status =
    statusHandlers === undefined
      ? null
      : statusNumberOf(listed, {
          module: moduleOf(listed),
          facts,
          constants: declared.pattern.statusCodeConstants ?? {},
        });
  return statusHandlers === undefined || status === null
    ? classesListed([listed], facts)
    : caughtByStatus(status, statusHandlers, facts);
}

/**
 * `app.add_exception_handler(NotFound, handler)` and
 * `FastAPI(exception_handlers={NotFound: handler})`, written anywhere in
 * the file, an app factory's body included. Each registers a project
 * function the same way the form's decorator does, on a registrar whose
 * construction the file writes itself.
 */
function registerHandedOver({
  file,
  module,
  declared,
  index,
}: Registering): void {
  const form = declared.form as PyDecoratedWrapperForm;
  if (
    (form.registeringCalls === undefined &&
      form.registeringKeyword === undefined) ||
    !mentionsARegistrar(module, form.registrars)
  ) {
    return;
  }

  for (const call of module.calls("file")) {
    for (const handed of handedOverAt(call, form, file, index.options.facts)) {
      const target =
        handed.function.type === "identifier"
          ? index.functionCalled(file.file, handed.function.text)
          : null;
      const caught = caughtBy(handed.catches, declared, index.options.facts);
      if (target === null || neverRuns(handed.registrar, caught)) {
        continue;
      }
      index.register(
        coverageOf(handed.registrar, handed.construction, declared.pack),
        target,
        declared,
        registeredFor(handed.registrar, caught),
      );
    }
  }
}

/** A function one call hands to a registrar, and what the call says it catches. */
interface HandedOver {
  registrar: PyWrapperRegistrar;
  construction: CallOps;
  function: PyNode;
  catches: PyNode | null;
}

/** The functions a call registers through the form: one for a registering call, one per entry of the keyword's dictionary on a construction. */
function handedOverAt(
  call: CallOps,
  form: PyDecoratedWrapperForm,
  file: BoundPythonFile,
  facts: Database | undefined,
): HandedOver[] {
  const node = nodeOfResolutionKey(call.site?.() ?? "", facts);
  if (node === null) {
    return [];
  }
  const method = call.method();
  const registering =
    method === null ? undefined : form.registeringCalls?.[method];
  if (registering !== undefined) {
    return handedByCall(call, node, registering, form, file);
  }
  const registrar = registrarOf(call, form.registrars);
  return registrar === null ||
    form.registeringKeyword === undefined ||
    call.file?.() !== file.file
    ? []
    : handedByKeyword(node, form.registeringKeyword, registrar, call);
}

function handedByCall(
  call: CallOps,
  node: PyNode,
  registering: PyRegisteringCall,
  form: PyDecoratedWrapperForm,
  file: BoundPythonFile,
): HandedOver[] {
  const construction = call.receiver();
  const receiver = call.receiverValue?.() ?? null;
  const registrar =
    construction === null ? null : registrarOf(construction, form.registrars);
  const handed = argumentPicked(node, registering.function);
  if (
    construction === null ||
    receiver === null ||
    registrar === null ||
    handed === null ||
    !builtIn(receiver, construction, file)
  ) {
    return [];
  }
  return [
    {
      registrar,
      construction,
      function: handed,
      catches: argumentPicked(node, registering.catches ?? []),
    },
  ];
}

function handedByKeyword(
  node: PyNode,
  keyword: string,
  registrar: PyWrapperRegistrar,
  construction: CallOps,
): HandedOver[] {
  const listed = argumentFor(node, { name: keyword });
  if (listed?.type !== "dictionary") {
    return [];
  }
  return children(listed).flatMap((pair) => {
    const key = pair.type === "pair" ? field(pair, "key") : null;
    const value = pair.type === "pair" ? field(pair, "value") : null;
    return key === null || value === null
      ? []
      : [{ registrar, construction, function: value, catches: key }];
  });
}

/** The argument a call passes at the first of the picks it writes something at. */
function argumentPicked(
  call: PyNode,
  picks: readonly EntryPick[],
): PyNode | null {
  for (const pick of picks) {
    const found = argumentAtPick(call, pick);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

function argumentAtPick(call: PyNode, pick: EntryPick): PyNode | null {
  if ("at" in pick) {
    return argumentFor(call, { index: pick.at });
  }

  if ("keyword" in pick) {
    return argumentFor(call, { name: pick.keyword });
  }
  return null;
}

/** The `decorated` member that finds the form's decorator on any of its registrars. */
function decoratedMatchOf(form: PyDecoratedWrapperForm): DecoratedMatch {
  return {
    type: "decorated",
    on: anyOf(...form.registrars.map((registrar) => registrar.made)),
    named: { [form.attribute]: { kind: "middleware" } },
  };
}

/** Whether the receiver is a name, and the construction it comes to is written in the file. */
function builtIn(
  receiver: ValueOps,
  construction: CallOps,
  file: BoundPythonFile,
): boolean {
  return receiver.form?.() === "name" && construction.file?.() === file.file;
}

const INERT_CLASS_BASES: ReadonlySet<string> = new Set([
  "builtins.object",
  "abc.ABC",
  "typing.Generic",
  "typing_extensions.Generic",
]);

const LONGEST_DEPENDENCY_QUOTE = 120;

function oneLineDependency(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, LONGEST_DEPENDENCY_QUOTE);
}

function namedWrapperTarget(target: ReachedFunction): ReachedFunction {
  return target.exportPath.length > 1
    ? { ...target, name: target.exportPath.join(".") }
    : target;
}

function definesOwnInit(classNode: PyNode): boolean {
  const scope = moduleOf(classNode).scopeFor.get(classNode.id);
  return scope?.bindings.get("__init__")?.kind === "functionDef";
}

function isCheckedLibraryDependency(
  bound: BoundPythonFile,
  entry: DependencyTarget,
  declared: FormOf,
  facts: Database | undefined,
): boolean {
  const checked = declared.pattern.requestChecks?.checkedDependencies;
  const node = entry.node;
  if (checked === undefined || node === null) {
    return false;
  }
  const origins = importOriginsOf(node, facts);
  if (
    origins.some((origin) =>
      Object.hasOwn(checked, `${origin.module}.${origin.name}`),
    )
  ) {
    return true;
  }
  const origin = originOf(node, bound.module);
  return (
    origin !== null && Object.hasOwn(checked, `${origin.module}.${origin.name}`)
  );
}

function unreadDependencyReference(
  file: string,
  callee: string,
): WrapperReference {
  return {
    file,
    name: `dependency ${callee}`,
    unread: { callee, kind: "dependency", runs: "before" },
  };
}

/** One dependency expression and the file its names resolve in. */
interface DependencyTarget {
  file: string;
  name: string | null;
  node: PyNode | null;
  callee: string;
}

function astNodeOf(value: ValueOps): PyNode | null {
  const raw = (value as Partial<AstCapableValueOps>).ast?.();
  return (raw as PyNode | undefined) ?? null;
}

function targetFromValue(handed: ValueOps, file: string): DependencyTarget {
  const node = astNodeOf(handed);
  const rawText = handed.source?.() ?? node?.text ?? "Depends()";
  const name =
    handed.form?.() === "name" && /^[A-Za-z_]\w*$/.test(rawText.trim())
      ? rawText.trim()
      : node?.type === "identifier"
        ? node.text
        : null;
  return {
    file,
    name,
    node,
    callee: oneLineDependency(rawText),
  };
}

/**
 * The dependencies a list under the form's keyword hands over, `[Depends(a),
 * Security(b)]`, or the one call written there alone, each read through
 * the pack's callbacks chain.
 */
function dependenciesListed(
  call: CallOps | null,
  form: PyDependencyForm,
  file: string,
  index: PythonWrapperIndex,
): DependencyTarget[] {
  const listed = call?.keywordAt?.(form.keyword) ?? null;
  if (listed === null || listed.asArg()?.kind === "null") {
    return [];
  }
  const info = injectorInfoOf(form);
  const alone = listed.asCall?.() ?? null;
  if (alone !== null) {
    const handed = callbackHandedOver(form.handedTo, alone);
    if (handed !== null) {
      return [targetFromValue(handed, file)];
    }
    if (isKnownNonPackListCall(listed, alone, info, file, index)) {
      return [];
    }
    return [
      {
        file,
        name: null,
        node: astNodeOf(listed),
        callee: oneLineDependency(listed.source?.() ?? form.keyword),
      },
    ];
  }
  const items = listed.items();
  if (items.length === 0) {
    const listType = astNodeOf(listed)?.type;
    if (listType === "list" || listType === "tuple") {
      return [];
    }
    return [
      {
        file,
        name: null,
        node: astNodeOf(listed),
        callee: oneLineDependency(listed.source?.() ?? form.keyword),
      },
    ];
  }
  return items.flatMap((item): DependencyTarget[] => {
    const handing = item.asCall?.() ?? null;
    if (handing === null) {
      return [
        {
          file,
          name: null,
          node: astNodeOf(item),
          callee: oneLineDependency(item.source?.() ?? form.keyword),
        },
      ];
    }
    const handed = callbackHandedOver(form.handedTo, handing);
    if (handed !== null) {
      return [targetFromValue(handed, file)];
    }
    if (isKnownNonPackListCall(item, handing, info, file, index)) {
      return [];
    }
    return [
      {
        file,
        name: null,
        node: astNodeOf(item),
        callee: oneLineDependency(item.source?.() ?? form.keyword),
      },
    ];
  });
}

/**
 * Whether an unhanded call in a `dependencies` list is a `Depends`-like call
 * whose callee is known to come from another library or a project definition,
 * rather than from the pack or from an import suss could not resolve.
 */
function isKnownNonPackListCall(
  value: ValueOps,
  call: CallOps,
  info: CallbackCallInfo,
  file: string,
  index: PythonWrapperIndex,
): boolean {
  if (call.argumentCount() === 0) {
    return false;
  }
  const callNode = astNodeOf(value);
  const callee = callNode?.type === "call" ? field(callNode, "function") : null;
  if (callee === null) {
    return false;
  }
  const module = index.filesByPath.get(file)?.module ?? null;
  const method = call.method() ?? call.calleeText();
  const origins = injectorOriginsOf(callee, module, index.options.facts);
  if (
    !info.methods.has(method) &&
    !origins.some((origin) => info.methods.has(origin.name))
  ) {
    return false;
  }
  return classifyInjectorCallee(callee, info, module, index).kind === "none";
}

/** An expression, and the file it is written in, where the names inside it resolve. */
interface WrittenValue {
  node: PyNode;
  file: string;
}

const infoByForm = new WeakMap<PyDependencyForm, CallbackCallInfo>();

function injectorInfoOf(form: PyDependencyForm): CallbackCallInfo {
  const cached = infoByForm.get(form);
  if (cached !== undefined) {
    return cached;
  }
  const built = callbackCalls(form.handedTo);
  infoByForm.set(form, built);
  return built;
}

type FallbackTypeSource =
  | {
      kind: "parameter";
      annotation: PyNode | null;
      file: string;
      index: PythonWrapperIndex;
    }
  | { kind: "alias"; alias: WrittenValue };

function resolveFallbackType(source: FallbackTypeSource): WrittenValue | null {
  return source.kind === "alias"
    ? aliasTypeTarget(source.alias)
    : parameterTypeTarget(source.annotation, source.file, source.index);
}

/**
 * `user: User = Depends(f)`, `user: Annotated[User, Depends(f)]`, and
 * `user: CurrentUser` with `CurrentUser = Annotated[User, Depends(f)]`, in
 * parameter order, each with the file its expression is written in.
 */
function parameterDependencies(
  definitionNode: PyNode,
  form: PyDependencyForm,
  index: PythonWrapperIndex,
  routeFile: BoundPythonFile,
): DependencyTarget[] {
  const info = injectorInfoOf(form);
  return parameterDefaults(definitionNode).flatMap(({ value, annotation }) => {
    const paramFallback: FallbackTypeSource = {
      kind: "parameter",
      annotation,
      file: routeFile.file,
      index,
    };
    if (value !== null) {
      const fromDefault = findParameterInjector(
        { node: value, file: routeFile.file },
        info,
        index,
        paramFallback,
      );
      if (fromDefault !== null) {
        return [fromDefault];
      }
    }
    if (annotation !== null) {
      const fromAnnotation = findParameterInjector(
        { node: annotation, file: routeFile.file },
        info,
        index,
        paramFallback,
      );
      if (fromAnnotation !== null) {
        return [fromAnnotation];
      }
    }
    const aliasName = aliasNameOf(annotation);
    const alias =
      aliasName === null ? null : index.aliasValueOf(routeFile.file, aliasName);
    if (alias === null) {
      return [];
    }
    const fromAlias = findParameterInjector(alias, info, index, {
      kind: "alias",
      alias,
    });
    return fromAlias === null ? [] : [fromAlias];
  });
}

function findParameterInjector(
  written: WrittenValue,
  info: CallbackCallInfo,
  index: PythonWrapperIndex,
  fallback: FallbackTypeSource,
): DependencyTarget | null {
  const module = index.filesByPath.get(written.file)?.module ?? null;
  const matched = firstWithin(written.node, (node) =>
    writtenInjectorCall(node, info, module, index),
  );
  if (matched === null) {
    return null;
  }
  if (matched.unread) {
    return {
      file: written.file,
      name: null,
      node: null,
      callee: oneLineDependency(matched.call.text),
    };
  }
  if (matched.handed !== null) {
    const handed = matched.handed;
    return {
      file: written.file,
      name: handed.type === "identifier" ? handed.text : null,
      node: handed,
      callee: oneLineDependency(handed.text),
    };
  }
  const typed = resolveFallbackType(fallback);
  if (typed !== null) {
    return {
      file: typed.file,
      name: typed.node.type === "identifier" ? typed.node.text : null,
      node: typed.node,
      callee: oneLineDependency(typed.node.text),
    };
  }
  return {
    file: written.file,
    name: null,
    node: null,
    callee: oneLineDependency(matched.call.text),
  };
}

function parameterTypeTarget(
  annotation: PyNode | null,
  file: string,
  index: PythonWrapperIndex,
): WrittenValue | null {
  if (annotation === null) {
    return null;
  }
  const target = annotationTarget(annotation);
  if (target === null) {
    return null;
  }
  if (target.type === "identifier") {
    const alias = index.aliasValueOf(file, target.text);
    const behind = alias === null ? null : aliasTypeTarget(alias);
    if (behind !== null) {
      return behind;
    }
  }
  return { file, node: target };
}

function aliasTypeTarget(alias: WrittenValue): WrittenValue | null {
  const form = genericFormOf(alias.node);
  const first = form?.args[0] ?? null;
  return first === null ? null : { file: alias.file, node: first };
}

/** The name an annotation is written as when it is a bare name, `CurrentUser`. */
function aliasNameOf(annotation: PyNode | null): string | null {
  const written =
    annotation?.type === "type"
      ? (children(annotation)[0] ?? null)
      : annotation;
  return written?.type === "identifier" ? written.text : null;
}

function writtenInjectorCall(
  node: PyNode,
  info: CallbackCallInfo,
  module: ModuleBinding | null,
  index: PythonWrapperIndex,
): { call: PyNode; handed: PyNode | null; unread: boolean } | null {
  const callee = node.type === "call" ? field(node, "function") : null;
  if (callee === null) {
    return null;
  }
  const classified = classifyInjectorCallee(callee, info, module, index);
  if (classified.kind === "none") {
    return null;
  }
  if (classified.kind === "unread") {
    return { call: node, handed: null, unread: true };
  }
  const { method } = classified;
  const { args, keywordArgs } = readCallArguments(field(node, "arguments"));
  const handed =
    args[method.at]?.node ??
    (method.keyword === undefined
      ? undefined
      : keywordArgs[method.keyword]?.node) ??
    null;
  return { call: node, handed, unread: false };
}

type InjectorCalleeClassification =
  | {
      kind: "injector";
      method: { readonly at: number; readonly keyword?: string };
    }
  | { kind: "unread" }
  | { kind: "none" };

function classifyInjectorCallee(
  callee: PyNode,
  info: CallbackCallInfo,
  module: ModuleBinding | null,
  index: PythonWrapperIndex,
): InjectorCalleeClassification {
  const written = writtenCalleeName(callee);
  if (info.modules.length === 0) {
    const method = written === null ? undefined : info.methods.get(written);
    return method === undefined
      ? { kind: "none" }
      : { kind: "injector", method };
  }
  const origins = injectorOriginsOf(callee, module, index.options.facts);
  const fromPack = origins.find((origin) =>
    info.modules.some((mod) => inModule(origin.module, mod)),
  );
  if (fromPack !== undefined) {
    const method = info.methods.get(fromPack.name);
    return method === undefined
      ? { kind: "none" }
      : { kind: "injector", method };
  }
  if (
    origins.some((origin) => index.isExternalModule(origin.module)) ||
    index.isProjectCallee(callee)
  ) {
    return { kind: "none" };
  }
  if (
    (written !== null && info.methods.has(written)) ||
    origins.some((origin) => info.methods.has(origin.name))
  ) {
    return { kind: "unread" };
  }
  return { kind: "none" };
}

function injectorOriginsOf(
  callee: PyNode,
  module: ModuleBinding | null,
  facts: Database | undefined,
): ImportOrigin[] {
  if (facts !== undefined) {
    return importOriginsOf(callee, facts);
  }
  const single = module === null ? null : originOf(callee, module);
  return single === null
    ? []
    : [{ ...single, inProject: single.module.startsWith(".") }];
}

function writtenCalleeName(callee: PyNode): string | null {
  const name =
    callee.type === "attribute" ? field(callee, "attribute") : callee;
  return name?.type === "identifier" ? name.text : null;
}

/** Each parameter's default, and its annotation when it has no default. */
function parameterDefaults(
  definitionNode: PyNode,
): { value: PyNode | null; annotation: PyNode | null }[] {
  return children(field(definitionNode, "parameters")).map((parameter) => ({
    value: field(parameter, "value"),
    annotation: field(parameter, "type"),
  }));
}

/** How far into an annotation the search for an injector call goes. `Annotated[T, Depends(f)]` needs three, and the rest is headroom. */
const MAX_ANNOTATION_DEPTH = 6;

/** The first node at or inside `node`, in source order, that `found` gives something for. */
function firstWithin<T>(
  node: PyNode | null,
  found: (node: PyNode) => T | null,
  depth = 0,
): T | null {
  if (node === null || depth > MAX_ANNOTATION_DEPTH) {
    return null;
  }
  const here = found(node);
  if (here !== null) {
    return here;
  }
  for (const child of children(node)) {
    const inside = firstWithin(child, found, depth + 1);
    if (inside !== null) {
      return inside;
    }
  }
  return null;
}

/**
 * The unit for one wrapper. What a return means depends on the form: a
 * dependency hands on by returning, a middleware hands on by calling its
 * continuation and responds by returning, an error handler responds by
 * returning a value. A raise is the same outcome it is in a route.
 */
function wrapperUnit(
  target: ReachedFunction,
  declared: FormOf,
  options: WrapperIndexOptions,
): RawCodeStructure {
  return unitAround(
    target,
    declared.pattern,
    {
      continuations: continuationsIn(target.node, declared.form, options.facts),
      continuationName: null,
      form: declared.form,
      nameKind: "binding",
    },
    options,
  );
}

/**
 * The unit for the closure a project's decorator hands back. It hands
 * on where it calls the function the decorator was given, and every
 * `return` that does not make that call responds on its own.
 */
function closureUnit(
  target: ReachedFunction,
  closure: DecoratorClosure,
  options: WrapperIndexOptions,
): RawCodeStructure {
  return unitAround(
    target,
    closure.pattern,
    {
      continuations: callsThrough(
        target.node,
        closure.continuation,
        options.facts,
      ),
      continuationName: closure.continuation,
      form: null,
      nameKind: "label",
    },
    options,
  );
}

/** How a wrapper's body is read: where it hands on, and what its name is. */
interface WrapperReading {
  continuations: Continuation[];
  /** The name the continuation is called by, recorded where the wrapper hands on. */
  continuationName: string | null;
  /** The pack's form, which says when a `return` hands on. A closure has none, and its returns respond. */
  form: PyWrapperForm | null;
  nameKind: "binding" | "label";
}

function unitAround(
  target: ReachedFunction,
  pattern: PythonDiscoveryPattern,
  reading: WrapperReading,
  options: WrapperIndexOptions,
): RawCodeStructure {
  const { file, node, name, exportPath } = target;
  const body = field(node, "body");
  const range = rangeOf(node);
  const raised = raisedResponses(body, {
    calls: pattern.responseStatusCalls ?? [],
    module: file.module,
    facts: options.facts,
    constants: pattern.statusCodeConstants ?? {},
  });
  const terminals = bodyTerminals(body, raised, reading.continuations);
  const effects = invocationSites(node, options.facts);
  const extra = recognizedBodyEffects(
    node,
    options.storageFor(file),
    options.facts,
  );
  const delegate = (at: PyNode, to: string | null = null): TerminalBranch => ({
    terminal: {
      kind: "delegate",
      statusCode: null,
      body: null,
      exceptionType: null,
      message: null,
      component: null,
      renderTree: null,
      delegateTarget: to,
      emitEvent: null,
      location: rangeOf(at),
    },
    location: rangeOf(at),
  });
  const respond = (statement: PyNode): TerminalBranch => {
    const branch = returnBranch(statement, {
      pattern,
      responseShape: { reading: absentReading },
      declaredStatus: {
        reading: absentReading,
        ...(pattern.defaultStatusCode !== undefined
          ? { libraryDefault: pattern.defaultStatusCode }
          : {}),
      },
      module: file.module,
      facts: options.facts,
    });
    const handedError = handedErrorAt(statement, node, reading.form, {
      pattern,
      module: file.module,
      facts: options.facts,
    });
    return handedError === undefined ? branch : { ...branch, handedError };
  };
  const branchOf = (terminal: BodyTerminal): TerminalBranch => {
    if (terminal.type === "raise") {
      return {
        terminal: terminal.terminal,
        location: rangeOf(terminal.statement),
      };
    }
    if (terminal.type === "continuation") {
      return delegate(terminal.statement, reading.continuationName);
    }
    if (
      reading.form !== null &&
      returnHandsOn(terminal.statement, reading.form)
    ) {
      return delegate(terminal.statement);
    }
    return respond(terminal.statement);
  };

  const enumerated =
    body === null
      ? []
      : enumerateBodyBranches({
          body,
          terminals,
          raised,
          effects,
          branchOf,
          fallthrough: delegate(node),
          facts: options.facts,
        });
  const branches = enumerated.map((branch) => withBodyEffects(branch, extra));

  return {
    identity: {
      name,
      nameKind: reading.nameKind,
      kind: "middleware",
      file: file.displayPath,
      range,
      span: spanOf(node),
      exportName: exportPath[0] ?? name,
      exportPath,
    },
    boundaryBinding: null,
    parameters: [],
    branches,
    bodyContent: body === null ? "absent" : bodyContentOf(body),
    dependencyCalls: [],
    declaredContract: null,
  };
}

/**
 * Whether a `return` hands the request on rather than ending it, per the
 * form. An error handler that returns None sends nothing of its own,
 * the same as one that runs off its end, so the library or the server
 * decides what goes back.
 */
function returnHandsOn(statement: PyNode, form: PyWrapperForm): boolean {
  if (form.type === "dependency") {
    return true;
  }
  if (form.continuationParam !== undefined) {
    return false;
  }
  if (form.throwParam !== undefined || form.returnedValueResponds === true) {
    return returnsNothing(statement);
  }
  return true;
}

/**
 * On a path through an exception handler, the attribute of the exception
 * it was handed that the path sends as the status, `exc.status_code` in
 * `JSONResponse(status_code=exc.status_code)`, so each raise it catches
 * is sent with its own status.
 */
function handedErrorAt(
  statement: PyNode,
  handler: PyNode,
  form: PyWrapperForm | null,
  reading: {
    pattern: PythonDiscoveryPattern;
    module: ModuleBinding;
    facts: Database | undefined;
  },
): HandedError | undefined {
  const position =
    form?.type === "decoratedWrapper" ? form.throwParam : undefined;
  const written =
    position === undefined
      ? null
      : returnedStatusExpression(statement, reading.pattern, reading);
  const object =
    written?.type === "attribute" ? field(written, "object") : null;
  const attribute =
    written?.type === "attribute" ? field(written, "attribute") : null;
  if (
    position === undefined ||
    object === null ||
    attribute === null ||
    !isParameterAt(object, handler, position, reading.module)
  ) {
    return undefined;
  }
  return { tests: [], statusFrom: [attribute.text] };
}

/** Whether a name in a function's own body is the parameter it takes at this position. */
function isParameterAt(
  name: PyNode,
  func: PyNode,
  position: number,
  module: ModuleBinding,
): boolean {
  const scope = scopeAt(name, module);
  const declared = children(field(func, "parameters"))[position];
  return (
    name.type === "identifier" &&
    scope.node === func &&
    resolveName(scope, name.text)?.kind === "parameter" &&
    declared !== undefined &&
    parameterNameAndType(declared)?.name === name.text
  );
}

function returnsNothing(statement: PyNode): boolean {
  const returned = statement.namedChild(0);
  return (
    returned === undefined || returned === null || returned.type === "none"
  );
}

/**
 * The calls of the continuation parameter, `await call_next(request)` in
 * Starlette middleware. What follows one in the body is not read.
 */
function continuationsIn(
  node: PyNode,
  form: PyWrapperForm,
  facts: Database | undefined,
): Continuation[] {
  if (
    form.type !== "decoratedWrapper" ||
    form.continuationParam === undefined
  ) {
    return [];
  }
  const params = children(field(node, "parameters"));
  const param = params[form.continuationParam];
  const continuation =
    param === undefined
      ? null
      : (field(param, "name")?.text ??
        (param.type === "identifier" ? param.text : null));
  return continuation === null ? [] : callsThrough(node, continuation, facts);
}

/**
 * Whether a middleware may send something other than what its
 * continuation returned. Its unit stops at the call, so a `return` after
 * it of anything else, such as a page sent in place of a 404, is unread.
 */
function mayReplaceResponse(
  node: PyNode,
  form: PyWrapperForm,
  facts: Database | undefined,
): boolean {
  const calling = continuationsIn(node, form, facts).map(
    ({ statement }) => statement,
  );
  const first = calling[0];
  if (first === undefined) {
    return false;
  }
  const handedBack = new Set(calling.flatMap(resultName));
  return returnStatements(field(node, "body")).some(
    (statement) =>
      spanOf(statement).start > spanOf(first).start &&
      !calling.some((one) => one.id === statement.id) &&
      !returnsName(statement, handedBack),
  );
}

/** The name a statement gives the continuation's result, `response` in `response = await call_next(request)`. */
function resultName(statement: PyNode): string[] {
  const written =
    statement.type === "expression_statement" ? statement.namedChild(0) : null;
  const left = written?.type === "assignment" ? field(written, "left") : null;
  return left?.type === "identifier" ? [left.text] : [];
}

function returnsName(statement: PyNode, names: ReadonlySet<string>): boolean {
  const value = statement.namedChild(0);
  return value?.type === "identifier" && names.has(value.text);
}

/** The calls in a function's body of the name `callee`. */
function callsThrough(
  node: PyNode,
  callee: string,
  facts: Database | undefined,
): Continuation[] {
  const body = field(node, "body");
  if (body === null) {
    return [];
  }
  const found: Continuation[] = [];
  for (const call of bodyCalls(body, facts)) {
    const called = field(call, "function");
    const statement =
      called?.type === "identifier" && called.text === callee
        ? enclosingStatement(call, body)
        : null;
    if (statement !== null) {
      found.push({ statement, call });
    }
  }
  return found;
}

/** Whether a statement is `return callee(...)` or `return await callee(...)`. */
function returnsCallTo(statement: PyNode, callee: string): boolean {
  if (statement.type !== "return_statement") {
    return false;
  }
  const value = statement.namedChild(0);
  const call = value?.type === "await" ? value.namedChild(0) : value;
  return call?.type === "call" && field(call, "function")?.text === callee;
}

/**
 * The function a decorator hands back when it is written in the
 * decorator's own body, `def wrapper(...)` followed by `return wrapper`.
 */
function closureReturnedBy(decorator: PyNode): PyNode | null {
  const statements = children(field(decorator, "body"));
  const returned = statements
    .find((statement) => statement.type === "return_statement")
    ?.namedChild(0);
  if (returned?.type !== "identifier") {
    return null;
  }
  for (const statement of statements) {
    const { definition } = stripDecorators(statement);
    if (
      definition.type === "function_definition" &&
      field(definition, "name")?.text === returned.text
    ) {
      return definition;
    }
  }
  return null;
}
