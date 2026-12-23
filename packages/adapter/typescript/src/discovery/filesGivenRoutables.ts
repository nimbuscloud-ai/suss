/**
 * Finds the files that register on an app they never import a framework
 * for: a function another file passes its app to, or a file importing
 * the app from the one that builds it.
 *
 *     // tasks.js, called as tasks(app)
 *     module.exports = (app) => app.get("/tasks", list);
 *
 * Nothing such a file imports says it registers routes, so the import
 * gate leaves it out. The app is followed through the resolution facts
 * instead, from each place a pack's constructor is called. An app
 * written to a field or stored on an object isn't followed.
 */

import { Node, type SourceFile } from "ts-morph";

import {
  methodsRegisteredOn,
  registrationSubjectIdsOf,
} from "./registrationCall.js";

import type { DiscoveryPattern, PatternPack } from "@suss/extractor";
import type { HeldUses } from "@suss/resolution";
import type { ResolutionStore } from "../facts/store.js";

type RegistrationMatch = Extract<
  DiscoveryPattern["match"],
  { type: "registrationCall" }
>;

/**
 * Give each such file the packs whose apps it registers on, in
 * `packsByFile`, and tell the store, so discovery asks about the
 * receivers in it. `mayWalk` says which files the run may read units from.
 */
export function addFilesGivenRoutables(
  packsByFile: Map<SourceFile, PatternPack[]>,
  resolution: ResolutionStore,
  mayWalk: (file: SourceFile) => boolean,
): void {
  const packs = new Set([...packsByFile.values()].flat());
  for (const pack of packs) {
    const matches = pack.discovery.flatMap((pattern) =>
      pattern.match.type === "registrationCall" ? [pattern.match] : [],
    );
    if (matches.length === 0) {
      continue;
    }

    const registering = filesRegisteringOn(
      routablesOf(pack, matches, packsByFile),
      methodsRegisteredOn(pack.discovery),
      resolution,
    );
    for (const file of registering) {
      const applicable = packsByFile.get(file) ?? [];
      if (!applicable.includes(pack)) {
        if (!mayWalk(file)) {
          continue;
        }

        packsByFile.set(file, [...applicable, pack]);
      }

      resolution.noteGivenRoutable(file);
    }
  }
}

/**
 * Every app and router the pack builds, and every parameter typed with
 * one. No store is passed, so a typed parameter stays itself and this
 * asks about no callers before the run has listed them.
 */
function routablesOf(
  pack: PatternPack,
  matches: readonly RegistrationMatch[],
  packsByFile: ReadonlyMap<SourceFile, readonly PatternPack[]>,
): string[] {
  const ids = new Set<string>();
  for (const [file, packs] of packsByFile) {
    if (!packs.includes(pack)) {
      continue;
    }

    for (const id of registrationSubjectIdsOf(file, matches)) {
      ids.add(id);
    }
  }
  return [...ids];
}

/** The files that call one of `methods` on a value built at one of `keys`. */
function filesRegisteringOn(
  keys: readonly string[],
  methods: ReadonlySet<string>,
  resolution: ResolutionStore,
): Set<SourceFile> {
  const { nodeOf } = resolution.factAccess();
  return new Set(
    [...settledUsesOf(keys, resolution).values()]
      .flatMap((one) => one.calls)
      .filter(({ method }) => methods.has(method))
      .flatMap(({ call }) => nodeOf(call)?.getSourceFile() ?? []),
  );
}

/**
 * Where the value built at each key goes. A function it is passed to may
 * pass it on again, so that function's file is read and the question
 * asked once more until no new file turns up.
 */
export function settledUsesOf(
  keys: readonly string[],
  resolution: ResolutionStore,
): ReadonlyMap<string, HeldUses> {
  const { nodeOf } = resolution.factAccess();
  const read = new Set<SourceFile>();
  const followed = new Set<string>();
  while (keys.length > 0) {
    const uses = resolution.heldUsesOf(keys);
    const passedTo = [...uses.values()]
      .flatMap((one) => one.arguments)
      .filter((call) => !followed.has(call));
    const callees = passedTo.flatMap((call) => {
      followed.add(call);
      const node = nodeOf(call);
      return Node.isCallExpression(node) ? [node.getExpression()] : [];
    });
    const files = [...resolution.resolveCalledFunctions(callees).values()]
      .flatMap((func) => (func === null ? [] : [func.getSourceFile()]))
      .filter((file) => !read.has(file) && isProjectSource(file));
    if (files.length === 0) {
      return uses;
    }

    for (const file of files) {
      read.add(file);
    }
    resolution.extractFiles(files);
  }
  return new Map();
}

function isProjectSource(file: SourceFile): boolean {
  return !file.isDeclarationFile() && !file.isInNodeModules();
}
