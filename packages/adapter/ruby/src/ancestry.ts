/**
 * The ancestor chain a lookup walks to find the method behind a class,
 * in the order Ruby's `Module#ancestors` gives. A reopened class is one
 * place in the chain, an included module's own chain goes in as a unit,
 * and an ancestor already in the chain is not added again.
 */

import {
  bareCallArgumentGroups,
  bareCalls,
  bodyStatements,
  EXTEND_CALL,
  field,
  INCLUDE_CALL,
  instanceMethodsByName,
  PREPEND_CALL,
  runStatements,
} from "./ast.js";
import { resolveConstantFile } from "./constantPath.js";
import { definedNamesOf } from "./defineMethod.js";
import { nodeId } from "./facts/values.js";
import { constantRefCandidates, walkDefinitions } from "./scope.js";

import type { Database } from "@suss/datalog";
import type { BlockConfigures, BodyBlocks } from "./ast.js";
import type {
  ConstantFileCache,
  ConstantPathConvention,
} from "./constantPath.js";
import type { DynamicBody, DynamicNames } from "./defineMethod.js";
import type { RbNode } from "./parser.js";
import type { ClassInfo, ConstantRef } from "./scope.js";

/** One class or module body a walk reached, with the definitions its own file makes, since a bare constant is shadowed per file. */
export interface ReachedBody {
  info: ClassInfo;
  knownClasses: ReadonlySet<string>;
  /** Absolute path of the file the block is written in. */
  file: string;
}

/**
 * One ancestor: every block reopening its name, the name alone when
 * nothing reached it, or the library's own class the walk stopped at.
 * Blocks stay together because Ruby treats a reopened class as one
 * place in the chain. The root is kept by name so a caller can tell a
 * chain that ended at the library from one that ended at nothing.
 */
export type AncestorEntry =
  | { type: "bodies"; name: string; blocks: ReachedBody[] }
  | { type: "unfollowed"; name: string }
  | { type: "root"; name: string };

/** A class and everything it inherits from, in Ruby's own method-lookup order. */
export type Ancestry = readonly AncestorEntry[];

/** What reading a class body needs besides the body: the run's facts, and what the packs declare about blocks written in one. */
export interface BodyReading {
  readonly facts?: Database | undefined;
  readonly bodyBlocks?: BodyBlocks | undefined;
  /** What each class defines under a name the source computes, by class key. */
  readonly dynamicNames?: DynamicNames | undefined;
}

/** What a walk needs to reach a class it knows only by name. */
export interface AncestorLookup {
  /** Directory the constant-to-path convention resolves an ancestor's name against. */
  root: string;
  /** Further directories tried after `root`, each as the top of the namespace. */
  autoloadRoots?: readonly string[];
  pathConvention: ConstantPathConvention;
  /** Acronyms the convention keeps as one word, `ActivityPub` to `activitypub`. */
  acronyms?: readonly string[];
  /**
   * The library's own classes a project's chain ends at. Reaching one
   * ends a walk with nothing left unfollowed.
   */
  ancestryRootClassNames: readonly string[];
  /** What this run's constant lookups have already read from the disk. */
  constantFiles: ConstantFileCache;
  parsedFile(absPath: string): Promise<RbNode | null>;
  /**
   * The blocks the file being read defines under a name, consulted
   * before the path convention, since a constant defined in the same
   * file is visible without a file of its own.
   */
  localDefinition?(qualifiedName: string): ReachedBody[] | null;
  /**
   * The blocks any file in the run defines under a name, consulted after
   * `localDefinition` and before the path convention. The path convention
   * then only finds a class the run did not read.
   */
  definedInRun?(qualifiedName: string): Promise<ReachedBody[] | null>;
}

/**
 * Every block a file defines under `qualifiedName`, or null when no file
 * the constant-to-path convention points at defines it. A class nested
 * in its namespace's own file, `Order::NotPaid` written inside
 * `order.rb`, is found there, since loading `Order` defines it.
 */
export async function reachDefinition(
  qualifiedName: string,
  lookup: AncestorLookup,
): Promise<ReachedBody[] | null> {
  const segments = qualifiedName.split("::");
  for (let length = segments.length; length > 0; length--) {
    const found = await definedInFileOf(
      segments.slice(0, length).join("::"),
      qualifiedName,
      lookup,
    );
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** The blocks defining `qualifiedName` in the file the convention gives for `fileConstant`. */
async function definedInFileOf(
  fileConstant: string,
  qualifiedName: string,
  lookup: AncestorLookup,
): Promise<ReachedBody[] | null> {
  const filePath = resolveConstantFile(
    lookup.root,
    fileConstant,
    lookup.pathConvention,
    lookup.acronyms,
    lookup.constantFiles,
    lookup.autoloadRoots,
  );
  if (filePath === null) {
    return null;
  }
  return blocksDefinedIn(filePath, qualifiedName, lookup.parsedFile);
}

/** The blocks one file defines under `qualifiedName`, or null when it defines none. */
export async function blocksDefinedIn(
  filePath: string,
  qualifiedName: string,
  parsedFile: AncestorLookup["parsedFile"],
): Promise<ReachedBody[] | null> {
  const fileRoot = await parsedFile(filePath);
  if (fileRoot === null) {
    return null;
  }
  const all: ClassInfo[] = [];
  walkDefinitions(fileRoot, (info) => all.push(info));
  const matches = all.filter((info) => info.qualifiedName === qualifiedName);
  if (matches.length === 0) {
    return null;
  }
  const knownClasses = new Set(all.map((info) => info.qualifiedName));
  return matches.map((info) => ({ info, knownClasses, file: filePath }));
}

export function ancestryOf(
  name: string,
  blocks: readonly ReachedBody[],
  lookup: AncestorLookup,
): Promise<Ancestry> {
  return chainOf(
    { type: "bodies", name, blocks: [...blocks] },
    lookup,
    new Set([name]),
  );
}

/**
 * Ruby computes ancestors as each `include` runs. It inserts the
 * module's own chain as a unit and skips anything already present. So
 * the superclass chain is built first and every later step is checked
 * against it, and a module the superclass already mixes in keeps the
 * place the superclass gave it.
 */
async function chainOf(
  self: Extract<AncestorEntry, { type: "bodies" }>,
  lookup: AncestorLookup,
  active: ReadonlySet<string>,
): Promise<AncestorEntry[]> {
  const superChain = await superclassChain(self, lookup, active);

  const present = new Set(superChain.map((ancestor) => ancestor.name));
  present.add(self.name);

  const mixins = await mixinChain(self, INCLUDE_CALL, lookup, active, present);
  const prepends = await mixinChain(
    self,
    PREPEND_CALL,
    lookup,
    active,
    present,
  );

  return [...prepends, self, ...mixins, ...superChain];
}

async function superclassChain(
  self: Extract<AncestorEntry, { type: "bodies" }>,
  lookup: AncestorLookup,
  active: ReadonlySet<string>,
): Promise<AncestorEntry[]> {
  const candidates = superclassCandidatesOf(self.blocks);
  const settled = await settleConstant(
    candidates,
    lookup.ancestryRootClassNames,
    lookup,
    active,
  );
  if (settled === null) {
    return unreadConstant(candidates);
  }
  if (settled.type === "root") {
    return [{ type: "root", name: settled.name }];
  }
  if (settled.type === "cycle") {
    return [];
  }
  return chainOf(
    { type: "bodies", name: settled.name, blocks: settled.blocks },
    lookup,
    new Set([...active, settled.name]),
  );
}

/** Which of a constant reference's candidates Ruby would take, the first match winning. */
type SettledConstant =
  | { type: "root"; name: string }
  /** A candidate the walk is already inside, which Ruby would reject as a cyclic ancestry. */
  | { type: "cycle"; name: string }
  | { type: "bodies"; name: string; blocks: ReachedBody[] };

/**
 * Tries each candidate in the order Ruby looks a constant up and
 * settles on the first one that is a library root, one the walk is
 * already inside, or one the run defines. Null when it is none of them.
 */
async function settleConstant(
  candidates: readonly string[],
  roots: readonly string[],
  lookup: AncestorLookup,
  active: ReadonlySet<string>,
): Promise<SettledConstant | null> {
  for (const candidate of candidates) {
    if (roots.includes(candidate)) {
      return { type: "root", name: candidate };
    }
    if (active.has(candidate)) {
      return { type: "cycle", name: candidate };
    }
    const blocks = await definitionOf(candidate, lookup);
    if (blocks !== null) {
      return { type: "bodies", name: candidate, blocks };
    }
  }
  return null;
}

/** The class or module a constant reference settles on, or null when the run defines none of its candidates. */
export async function reachConstant(
  candidates: readonly string[],
  lookup: AncestorLookup,
): Promise<{ name: string; blocks: ReachedBody[] } | null> {
  const settled = await settleConstant(candidates, [], lookup, new Set());
  return settled?.type === "bodies" ? settled : null;
}

/**
 * A constant none of the candidates defines, which Ruby would reject with
 * a NameError. The chain keeps the bare name, since a configured base
 * class is written that way, so an unread ancestor still matches it.
 */
function unreadConstant(candidates: readonly string[]): AncestorEntry[] {
  const bare = candidates.at(-1);
  return bare === undefined ? [] : [{ type: "unfollowed", name: bare }];
}

async function definitionOf(
  qualifiedName: string,
  lookup: AncestorLookup,
): Promise<ReachedBody[] | null> {
  const local = lookup.localDefinition?.(qualifiedName);
  if (local !== undefined && local !== null) {
    return local;
  }
  const inRun = await lookup.definedInRun?.(qualifiedName);
  if (inRun !== undefined && inRun !== null) {
    return inRun;
  }
  return reachDefinition(qualifiedName, lookup);
}

/**
 * What one kind of mixin call adds to the chain. Each module's whole
 * chain is computed on its own and then filtered, so two concerns that
 * share a base put it where Ruby puts it, after both concerns.
 */
async function mixinChain(
  self: Extract<AncestorEntry, { type: "bodies" }>,
  callName: string,
  lookup: AncestorLookup,
  active: ReadonlySet<string>,
  present: Set<string>,
): Promise<AncestorEntry[]> {
  let chain: AncestorEntry[] = [];
  for (const ref of moduleRefs(self.blocks, callName)) {
    const inserted = (await mixinEntries(ref, lookup, active, present)).filter(
      (ancestor) => !present.has(ancestor.name),
    );
    for (const ancestor of inserted) {
      present.add(ancestor.name);
    }
    chain = [...inserted, ...chain];
  }
  return chain;
}

/** The entries one mixed-in module puts in the chain: its own chain when the run defines it, or its name alone when it does not. */
async function mixinEntries(
  ref: ModuleRef,
  lookup: AncestorLookup,
  active: ReadonlySet<string>,
  present: ReadonlySet<string>,
): Promise<AncestorEntry[]> {
  if (ref.candidates.length === 0) {
    return [{ type: "unfollowed", name: ref.text }];
  }
  const settled = await settleConstant(ref.candidates, [], lookup, active);
  if (settled === null) {
    return unreadConstant(ref.candidates);
  }
  // Ruby skips a module the chain already has, and rejects a cyclic include.
  if (settled.type !== "bodies" || present.has(settled.name)) {
    return [];
  }
  return chainOf(
    { type: "bodies", name: settled.name, blocks: settled.blocks },
    lookup,
    new Set([...active, settled.name]),
  );
}

/** One argument to an `include` or `prepend` call. */
type ModuleRef = ConstantRef;

/**
 * The modules one kind of mixin call lists, in the order Ruby mixes them
 * in. Each call is inserted in front of the ones before it, and
 * `include A, B` mixes in B before A, so calls are read in source order
 * and one call's arguments backwards.
 */
function moduleRefs(
  blocks: readonly ReachedBody[],
  callName: string,
): ModuleRef[] {
  const refs: ModuleRef[] = [];
  for (const block of blocks) {
    if (block.info.bodyNode === null) {
      continue;
    }
    for (const group of bareCallArgumentGroups(block.info.bodyNode, callName)) {
      for (const arg of [...group].reverse()) {
        refs.push({
          text: arg.text,
          candidates: constantRefCandidates(arg, block.info.bodyNesting),
        });
      }
    }
  }
  return refs;
}

/** The modules a class's bodies extend, each as the chain it brings, by the name of the ancestor that extends them. */
export type ExtendedModules = ReadonlyMap<string, readonly Ancestry[]>;

/**
 * The modules each class in the ancestry extends, the last one first,
 * since Ruby looks there first. A concern extends the class that
 * includes it from inside a block, so an `extend` written straight in a
 * module's body, which extends the module itself, is left out.
 */
export async function extendedModules(
  ancestry: Ancestry,
  lookup: AncestorLookup,
): Promise<ExtendedModules> {
  const found = new Map<string, Ancestry[]>();
  for (const entry of ancestry) {
    if (entry.type !== "bodies") {
      continue;
    }
    for (const candidates of extendedConstants(entry.blocks)) {
      const reached = await reachConstant(candidates, lookup);
      if (reached === null) {
        continue;
      }
      const chain = await ancestryOf(reached.name, reached.blocks, lookup);
      found.set(entry.name, [chain, ...(found.get(entry.name) ?? [])]);
    }
  }
  return found;
}

function extendedConstants(blocks: readonly ReachedBody[]): string[][] {
  return blocks.flatMap(({ info }) => {
    const body = info.bodyNode;
    if (body === null) {
      return [];
    }
    return bareCalls(body, EXTEND_CALL)
      .filter((call) => info.kind === "class" || call.parent?.id !== body.id)
      .flatMap((call) => {
        const list = field(call, "arguments");
        return list === null ? [] : bodyStatements(list).reverse();
      })
      .map((module) => constantRefCandidates(module, info.bodyNesting))
      .filter((candidates) => candidates.length > 0);
  });
}

/** The first reopening that declares a superclass decides; Ruby rejects a second one that disagrees. */
function superclassCandidatesOf(
  blocks: readonly ReachedBody[],
): readonly string[] {
  for (const block of blocks) {
    if (block.info.superclassCandidates.length > 0) {
      return block.info.superclassCandidates;
    }
  }
  return [];
}

/** What searching an ancestry for one method name came to. */
export type MethodLookup =
  /** `block` is the ancestor body where the lookup matched; `file` and `enclosingQualifiedName` override it when the body lives in another file (as for a concern's class method). */
  | {
      type: "found";
      method: RbNode;
      block: ReachedBody;
      file?: string;
      enclosingQualifiedName?: string | null;
    }
  /**
   * `reason` finishes the sentence "could be answered by a method ...".
   * `cause` gives the reason as a value, for a caller deciding whether
   * to look further. `unreadAncestor` is a base whose file the run could
   * not open, and `dynamicDefine` is a `define_method` call whose body
   * can't be read, whose name didn't settle, or where more than one
   * definition in the ancestry matches.
   */
  | {
      type: "unsettled";
      reason: string;
      cause: "unreadAncestor" | "dynamicDefine";
      /** True when an ancestor past the unread one defines it in the project. */
      definedLater?: boolean;
    }
  | { type: "none" };

/** The file where a found method's node is written. */
export function methodFileOf(
  found: Extract<MethodLookup, { type: "found" }>,
): string {
  return found.file ?? found.block.file;
}

/** The class or module a found method's node is written inside. */
export function methodOwnerOf(
  found: Extract<MethodLookup, { type: "found" }>,
): string | null {
  return found.enclosingQualifiedName !== undefined
    ? found.enclosingQualifiedName
    : found.block.info.qualifiedName;
}

interface DynamicMatch {
  readonly block: ReachedBody;
  readonly body: DynamicBody | null;
}

interface ResolvedDynamic {
  readonly block: ReachedBody;
  readonly body: DynamicBody;
}

function sameDynamicBody(a: DynamicBody, b: DynamicBody): boolean {
  return a.file === b.file && a.node.id === b.node.id;
}

/** The single readable dynamic body among `matches`, or null when any body is unreadable or two distinct bodies match. */
function singleReadableBody(
  matches: readonly DynamicMatch[],
): ResolvedDynamic | null {
  let picked: ResolvedDynamic | null = null;
  for (const match of matches) {
    if (match.body === null) {
      return null;
    }
    if (picked === null) {
      picked = { block: match.block, body: match.body };
      continue;
    }
    if (!sameDynamicBody(picked.body, match.body)) {
      return null;
    }
  }
  return picked;
}

function foundDynamic(match: ResolvedDynamic): MethodLookup {
  return {
    type: "found",
    method: match.body.node,
    block: match.block,
    file: match.body.file,
    enclosingQualifiedName: match.body.enclosingQualifiedName,
  };
}

function unsettledDynamic(reason: string): MethodLookup {
  return {
    type: "unsettled",
    reason,
    cause: "dynamicDefine",
  };
}

/**
 * The method `name` resolves to. An unread ancestor nearer than any
 * definition stops the search, since Ruby would have called that one
 * first. A `define_method` block or lambda is followed when the
 * ancestry has a single matching definition with a readable body; when
 * more than one matches, the name stayed unread, or the body can't be
 * read, the lookup stops as `dynamicDefine`.
 */
export function methodInAncestry(
  ancestry: Ancestry,
  name: string,
  read: BodyReading = {},
): MethodLookup {
  let patternMatch: ResolvedDynamic | null = null;
  for (const [index, entry] of ancestry.entries()) {
    if (entry.type === "root") {
      return patternMatch === null
        ? { type: "none" }
        : foundDynamic(patternMatch);
    }
    if (entry.type === "unfollowed") {
      if (patternMatch === null) {
        return {
          type: "unsettled",
          reason: `inherited from ${entry.name}, which this run did not read`,
          cause: "unreadAncestor",
          definedLater: definedInProjectAfter(ancestry, index, name, read),
        };
      }
      continue;
    }

    const found = definitionIn(entry.blocks, name, read);
    if (found.method !== null && found.block !== null) {
      if (patternMatch !== null) {
        return unsettledDynamic(
          "defined with define_method, where more than one definition matches",
        );
      }
      return { type: "found", method: found.method, block: found.block };
    }

    if (found.unreadableDefine) {
      return unsettledDynamic(
        "defined with define_method, whose name wasn't read here",
      );
    }

    if (found.exactMatches.length > 0) {
      const combined = [...found.exactMatches, ...found.patternMatches];
      const unique = singleReadableBody(combined);
      if (unique === null) {
        return unsettledDynamic(
          combined.some((match) => match.body === null)
            ? "defined with define_method without a readable body"
            : "defined with define_method, where more than one definition matches",
        );
      }
      if (
        patternMatch !== null &&
        !sameDynamicBody(patternMatch.body, unique.body)
      ) {
        return unsettledDynamic(
          "defined with define_method, where more than one definition matches",
        );
      }
      return foundDynamic(unique);
    }

    if (found.patternMatches.length > 0) {
      const unique = singleReadableBody(found.patternMatches);
      if (unique === null) {
        return unsettledDynamic(
          found.patternMatches.some((match) => match.body === null)
            ? "defined with define_method without a readable body"
            : "defined with define_method, where more than one definition matches",
        );
      }
      if (
        patternMatch !== null &&
        !sameDynamicBody(patternMatch.body, unique.body)
      ) {
        return unsettledDynamic(
          "defined with define_method, where more than one definition matches",
        );
      }
      patternMatch = unique;
    }
  }
  return patternMatch === null ? { type: "none" } : foundDynamic(patternMatch);
}

/** Whether an ancestor past `index` defines `name` in code the run read. */
function definedInProjectAfter(
  ancestry: Ancestry,
  index: number,
  name: string,
  read: BodyReading,
): boolean {
  return ancestry.slice(index + 1).some((entry) => {
    if (entry.type === "root" || entry.type === "unfollowed") {
      return false;
    }
    const found = definitionIn(entry.blocks, name, read);
    return (
      found.method !== null ||
      found.exactMatches.length > 0 ||
      found.patternMatches.length > 0
    );
  });
}

/**
 * The method `name` resolves to with the ancestors this run did not read
 * passed over. A caller uses it where the project registers the method by
 * name itself, as `before_action :check_access` does, since a library
 * module in between is unlikely to define a method the project wrote.
 */
export function methodPastUnreadAncestors(
  ancestry: Ancestry,
  name: string,
  read: BodyReading = {},
): MethodLookup {
  return methodInAncestry(
    ancestry.filter((entry) => entry.type !== "unfollowed"),
    name,
    read,
  );
}

/** What one ancestor's blocks show about `name`: its last `def`, and any matching `define_method` entries. */
function definitionIn(
  blocks: readonly ReachedBody[],
  name: string,
  read: BodyReading,
): {
  method: RbNode | null;
  block: ReachedBody | null;
  exactMatches: DynamicMatch[];
  patternMatches: DynamicMatch[];
  unreadableDefine: boolean;
} {
  let method: RbNode | null = null;
  let block: ReachedBody | null = null;
  const exactMatches: DynamicMatch[] = [];
  const patternMatches: DynamicMatch[] = [];
  let unreadableDefine = false;
  for (const candidate of blocks) {
    const body = candidate.info.bodyNode;
    if (body === null) {
      continue;
    }
    const found = instanceMethodsByName(body, read.bodyBlocks).get(name);
    if (found !== undefined) {
      method = found;
      block = candidate;
    }
    const defined = definedNamesOf(
      read.dynamicNames,
      nodeId(candidate.file, candidate.info.node),
    );
    unreadableDefine ||= defined.unreadable;
    const exactBodies = defined.bodiesByName.get(name);
    if (exactBodies !== undefined) {
      for (const dynamicBody of exactBodies) {
        exactMatches.push({ block: candidate, body: dynamicBody });
      }
    } else if (defined.names.has(name)) {
      exactMatches.push({ block: candidate, body: null });
    }
    for (const entry of defined.patterns) {
      if (entry.pattern.test(name)) {
        patternMatches.push({ block: candidate, body: entry.body });
      }
    }
  }
  return { method, block, exactMatches, patternMatches, unreadableDefine };
}

/** A statement one of the bodies in an ancestry runs. */
export interface InheritedStatement {
  readonly block: ReachedBody;
  readonly statement: RbNode;
  /** Where the class or module it is written in comes in the ancestry. */
  readonly at: number;
}

/** Every statement of every body reached, most distant ancestor first, so a nearer declaration overwrites what it inherits. */
export function inheritedStatements(
  ancestry: Ancestry,
  blockConfigures?: BlockConfigures,
): InheritedStatement[] {
  const statements: InheritedStatement[] = [];
  for (const [at, entry] of [...ancestry.entries()].reverse()) {
    if (entry.type !== "bodies") {
      continue;
    }
    for (const block of entry.blocks) {
      const body = block.info.bodyNode;
      if (body === null) {
        continue;
      }
      for (const statement of runStatements(body, blockConfigures)) {
        statements.push({ block, statement, at });
      }
    }
  }
  return statements;
}
