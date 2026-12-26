/**
 * Follows an app into the plugins it registers. A plugin is a function
 * the framework calls later with an app to register on:
 *
 *     app.register(orders, { prefix: "/v1" });
 *     async function orders(one) { one.get("/:id", show); }
 *
 * The project never calls `orders`, so the resolution facts can't say
 * what `one` is. Each plugin's parameter is treated as an app of its own,
 * mounted at the prefix. A plugin wrapped by a function the pack lists,
 * as `fp(orders)`, gets the outer app itself and no prefix.
 */

import { Node, type SourceFile } from "ts-morph";

import { recordMountPrefix } from "../depTracking.js";
import { nodeId } from "../facts/extract.js";
import { loadedFileOf, moduleLoadsOf } from "../facts/moduleLoads.js";
import { exportedDeclarationsOf } from "../moduleExports.js";
import { compareText } from "../shapes/typeText.js";
import { type ChangePlace, placeOf } from "./listChanges.js";
import { type ArgumentReader, mountReadersOf } from "./mountLoop.js";
import {
  methodsRegisteredOn,
  registrationSubjectIdsOf,
} from "./registrationCall.js";
import {
  functionValueOf,
  objectLiteralOf,
  propertyOf,
  scalarValueOf,
  writtenNodeOf,
} from "./resolveValue.js";
import { spreadsSomethingUnread } from "./routeOptions.js";
import { settledUsesOf } from "./settledUses.js";

import type {
  DiscoveryPattern,
  PatternPack,
  PluginRegistration,
} from "@suss/extractor";
import type { CallExpression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { GivenApp, ResolutionStore } from "../facts/store.js";
import type { UnreadPlugin } from "./mountBeside.js";

type RegistrationMatch = Extract<
  DiscoveryPattern["match"],
  { type: "registrationCall" }
>;

/** One plugin an app registers as an app of its own. */
export interface PluginMount {
  call: CallExpression;
  parent: Node;
  parameter: Node;
  /** Null when the call sets a prefix that doesn't read as a string. */
  prefix: string | null;
  /** What may change the list this is read from before a loop registers its entries. */
  changedAt?: ChangePlace;
}

export interface PluginUnread extends UnreadPlugin {
  parent: Node;
  /** What may add this plugin to the list a loop registers, when that is all suss knows of it. */
  changedAt?: ChangePlace;
}

export interface PluginApps {
  /** By pack, each plugin that gets an app of its own. */
  mounts: ReadonlyMap<string, readonly PluginMount[]>;
  /** By pack, each plugin suss couldn't follow. */
  unread: ReadonlyMap<string, readonly PluginUnread[]>;
  /** By pack, the parameter of every plugin followed, by node id. */
  parameters: ReadonlyMap<string, ReadonlySet<string>>;
  /** The calls whose plugin was followed, by node id. */
  followed: ReadonlySet<string>;
}

const KEY_START = "plugins:";

/**
 * Record which apps the plugins in a file get. Another file registers
 * them, so a cached walk of this one is redone when that changes.
 */
export function recordPluginApps(
  file: string,
  resolution: ResolutionStore,
): void {
  const key = `${KEY_START}${file}`;
  recordMountPrefix(key, describePluginApps(key, resolution));
}

export function isPluginAppsKey(id: string): boolean {
  return id.startsWith(KEY_START);
}

/** The apps the plugins in a file get, as one string a cached walk can compare. */
export function describePluginApps(
  key: string,
  resolution: ResolutionStore,
): string {
  return resolution
    .givenAppsIn(key.slice(KEY_START.length))
    .map(({ at, apps }) => `${at}>${apps.map((app) => nodeId(app.node))}`)
    .sort(compareText)
    .join("\n");
}

interface Held {
  /** The value to follow: an app's construction, or a plugin's parameter. */
  key: string;
  /** The app it is, which for a wrapped plugin is the one outside it. */
  app: GivenApp;
}

/**
 * Finds every plugin registered on an app a pack builds, and on the apps
 * those plugins get, and tells the store which app each call in them is
 * on. `packsByFile` gets any file this finds registrations in.
 */
export function findPluginApps(
  packsByFile: Map<SourceFile, PatternPack[]>,
  resolution: ResolutionStore,
  mayWalk: (file: SourceFile) => boolean,
): PluginApps {
  const mounts = new Map<string, PluginMount[]>();
  const unread = new Map<string, PluginUnread[]>();
  const parameters = new Map<string, Set<string>>();
  const followed = new Set<string>();
  for (const pack of new Set([...packsByFile.values()].flat())) {
    if (pack.plugins === undefined) {
      continue;
    }

    const plugins = pack.plugins;
    const own = new Set([
      ...methodsRegisteredOn(pack.discovery),
      ...(pack.registersUnread ?? []),
      plugins.method,
    ]);
    const admit = (file: SourceFile): boolean => {
      const applicable = packsByFile.get(file) ?? [];
      if (applicable.includes(pack)) {
        return true;
      }
      if (!mayWalk(file)) {
        return false;
      }

      packsByFile.set(file, [...applicable, pack]);
      return true;
    };

    const noteUnread = (one: PluginUnread): void => {
      const known = unread.get(pack.name) ?? [];
      known.push(one);
      unread.set(pack.name, known);
    };

    const followedHere = new Set<string>();
    parameters.set(pack.name, followedHere);
    const seen = new Set<string>();
    let next = appsBuiltBy(pack, packsByFile);
    const built = new Set(next.map((one) => one.key));
    while (next.length > 0) {
      const current = next.filter(({ key, app }) => {
        const pair = `${key}|${nodeId(app.node)}`;
        const isNew = !seen.has(pair);
        seen.add(pair);
        return isNew;
      });
      next = [];
      const uses = settledUsesOf(
        [...new Set(current.map((one) => one.key))],
        resolution,
      );
      for (const { key, app } of current) {
        for (const { call, method } of uses.get(key)?.calls ?? []) {
          const node = resolution.factAccess().nodeOf(call);
          if (node === undefined || !Node.isCallExpression(node)) {
            continue;
          }

          if (!built.has(key)) {
            if (own.has(method) && admit(node.getSourceFile())) {
              resolution.noteGivenRoutable(node.getSourceFile());
            }

            resolution.noteGivenApp(node, app);
          }

          if (method !== plugins.method) {
            continue;
          }

          const { readers, asWritten, changedAt } = mountReadersOf(
            node,
            resolution,
            partsReadPerEntry(node, plugins, resolution),
          );
          const registered = readers.flatMap((reader) => {
            const plugin = pluginAt(node, plugins, reader, resolution);
            if (plugin !== null && admit(plugin.parameter.getSourceFile())) {
              return [{ ...plugin, reader }];
            }

            const one = unreadPluginAt(node, plugins, reader, resolution);
            if (one !== null) {
              noteUnread({ ...one, parent: app.node });
            }

            return [];
          });
          const added =
            changedAt === undefined
              ? null
              : unreadPluginAt(node, plugins, asWritten, resolution);
          if (added !== null && changedAt !== undefined) {
            const place = placeOf(changedAt);
            noteUnread({ ...added, parent: app.node, changedAt: place });
          }

          if (registered.length === readers.length && changedAt === undefined) {
            followed.add(call);
          }

          for (const { parameter, sharesApp, reader } of registered) {
            followedHere.add(nodeId(parameter));
            resolution.noteGivenRoutable(parameter.getSourceFile());
            resolution.extractFiles([parameter.getSourceFile()]);
            const given = sharesApp ? app : { ...app, node: parameter };
            resolution.noteGivenApp(parameter, given);
            next.push({ key: nodeId(parameter), app: given });
            if (!sharesApp) {
              const known = mounts.get(pack.name) ?? [];
              known.push({
                call: node,
                parent: app.node,
                parameter,
                prefix: prefixSetBy(node, plugins, reader, resolution),
                ...(changedAt === undefined
                  ? {}
                  : { changedAt: placeOf(changedAt) }),
              });
              mounts.set(pack.name, known);
            }
          }
        }
      }
    }
  }
  return { mounts, unread, parameters, followed };
}

/** Each app the pack's constructors build, once, under the import that built it. */
function appsBuiltBy(
  pack: PatternPack,
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
): Held[] {
  const matches = new Map<string, RegistrationMatch>();
  for (const { match } of pack.discovery) {
    if (match.type === "registrationCall") {
      matches.set(`${match.importModule}|${match.importName}`, match);
    }
  }
  const held = new Map<string, Held>();
  for (const [file, packs] of packsByFile) {
    if (!packs.includes(pack)) {
      continue;
    }

    for (const match of matches.values()) {
      for (const node of registrationSubjectNodesOf(file, match)) {
        const { importModule, importName } = match;
        held.set(nodeId(node), {
          key: nodeId(node),
          app: { node, importModule, importName },
        });
      }
    }
  }
  return [...held.values()];
}

interface Plugin {
  parameter: Node;
  /** Whether it registers on the outer app, with no prefix. */
  sharesApp: boolean;
}

/**
 * What a loop's entry may give in `register(fp(r.plugin), { prefix: r.prefix })`:
 * the arguments, those of the wrapper, and the prefix in the options.
 */
function partsReadPerEntry(
  call: CallExpression,
  { targetPosition, optionsPosition, prefix }: PluginRegistration,
  resolution: ResolutionStore,
): Node[] {
  const args = call.getArguments();
  const target = args[targetPosition];
  const options = args[optionsPosition];
  const object =
    options === undefined ? null : objectLiteralOf(options, resolution);
  const written =
    object === null ? null : propertyOf(object, prefix, resolution);
  return [
    ...args,
    ...(Node.isCallExpression(target) ? target.getArguments() : []),
    ...(written === null ? [] : [written]),
  ];
}

/** The parameter a registered plugin gets its app in, or null for a plugin this can't follow into the project. */
function pluginAt(
  call: CallExpression,
  plugins: PluginRegistration,
  reader: ArgumentReader,
  resolution: ResolutionStore,
): Plugin | null {
  const target = call.getArguments()[plugins.targetPosition];
  if (target === undefined) {
    return null;
  }

  const argument = reader.value(target);
  const value = defaultExportLoadedBy(argument, resolution) ?? argument;
  const wrapped = wrappedPlugin(value, plugins, reader, resolution);
  const func = functionValueOf(wrapped?.plugin ?? value, resolution);
  const parameter = func === null ? undefined : appParameterOf(func, plugins);
  return parameter === undefined || !isProjectSource(parameter.getSourceFile())
    ? null
    : { parameter, sharesApp: wrapped?.sharesApp ?? false };
}

/** The plugin of a call `pluginAt` couldn't follow. Null for a function of the project that doesn't take the app, which adds nothing to it. */
function unreadPluginAt(
  call: CallExpression,
  plugins: PluginRegistration,
  reader: ArgumentReader,
  resolution: ResolutionStore,
): UnreadPlugin | null {
  const target = call.getArguments()[plugins.targetPosition];
  if (target === undefined) {
    return null;
  }

  const argument = reader.value(target);
  const wrapped = wrappedPlugin(argument, plugins, reader, resolution);
  const plugin = wrapped?.plugin ?? argument;
  const func = functionValueOf(plugin, resolution);
  if (
    func !== null &&
    isProjectSource(func.getSourceFile()) &&
    func.getParameters().length <= plugins.appParameter
  ) {
    return null;
  }

  return {
    call,
    plugin,
    prefix:
      wrapped?.sharesApp === true
        ? ""
        : prefixSetBy(call, plugins, reader, resolution),
    option: (key) => optionSetBy(call, key, plugins, reader, resolution),
  };
}

function appParameterOf(
  func: FunctionRoot,
  plugins: PluginRegistration,
): Node | undefined {
  const parameter = func.getParameters()[plugins.appParameter];
  return parameter !== undefined && Node.isIdentifier(parameter.getNameNode())
    ? parameter
    : undefined;
}

function isProjectSource(file: SourceFile): boolean {
  return !file.isDeclarationFile() && !file.isInNodeModules();
}

/** What `import("./orders.js")` gives a framework that registers a module's default export. */
function defaultExportLoadedBy(
  argument: Node,
  resolution: ResolutionStore,
): Node | null {
  const written = writtenNodeOf(argument, resolution) ?? argument;
  const load = moduleLoadsOf(written.getSourceFile()).find(
    (one) => one.at === written,
  );
  const file = load === undefined ? undefined : loadedFileOf(load);
  const [declaration] =
    file === undefined
      ? []
      : (exportedDeclarationsOf(file, resolution).get("default") ?? []);
  return declaration ?? null;
}

/** The plugin inside `fp(orders, options)`, and whether that shares the outer app. */
function wrappedPlugin(
  value: Node,
  { sharedBy, encapsulate }: PluginRegistration,
  reader: ArgumentReader,
  resolution: ResolutionStore,
): { plugin: Node; sharesApp: boolean } | null {
  const written = writtenNodeOf(value, resolution) ?? value;
  if (sharedBy === undefined || !Node.isCallExpression(written)) {
    return null;
  }

  const [plugin, options] = written.getArguments();
  if (
    plugin === undefined ||
    !resolution.originatesFrom(written.getExpression(), sharedBy)
  ) {
    return null;
  }

  const object =
    options === undefined ? null : objectLiteralOf(options, resolution);
  const setting =
    object === null || encapsulate === undefined
      ? null
      : propertyOf(object, encapsulate, resolution);
  return {
    plugin: reader.value(plugin),
    sharesApp: setting === null || scalarValueOf(setting, resolution) !== true,
  };
}

/** Empty when the call sets no prefix. A prefix gets the slash the framework puts in front of one written without it. */
function prefixSetBy(
  call: CallExpression,
  plugins: PluginRegistration,
  reader: ArgumentReader,
  resolution: ResolutionStore,
): string | null {
  const prefix = optionSetBy(call, plugins.prefix, plugins, reader, resolution);
  if (prefix === undefined) {
    return "";
  }

  return prefix === null || prefix === "" || prefix.startsWith("/")
    ? prefix
    : `/${prefix}`;
}

/** The string a call sets a plugin's option to, undefined when it doesn't set it, and null when suss can't tell. */
function optionSetBy(
  call: CallExpression,
  key: string,
  { optionsPosition }: PluginRegistration,
  reader: ArgumentReader,
  resolution: ResolutionStore,
): string | null | undefined {
  const options = call.getArguments()[optionsPosition];
  if (options === undefined) {
    return undefined;
  }

  const object = objectLiteralOf(reader.value(options), resolution);
  if (object === null) {
    return null;
  }

  const written = propertyOf(object, key, resolution);
  if (written === null) {
    return spreadsSomethingUnread(object, resolution) ? null : undefined;
  }

  return reader.text(written).text;
}

function registrationSubjectNodesOf(
  file: SourceFile,
  match: RegistrationMatch,
): Node[] {
  const ids = registrationSubjectIdsOf(file, [match]);
  const nodes: Node[] = [];
  if (ids.size === 0) {
    return nodes;
  }

  file.forEachDescendant((node) => {
    if (
      (Node.isCallExpression(node) ||
        Node.isNewExpression(node) ||
        Node.isParameterDeclaration(node)) &&
      ids.has(nodeId(node))
    ) {
      nodes.push(node);
    }
  });
  return nodes;
}
