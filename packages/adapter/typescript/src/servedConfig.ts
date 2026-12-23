/**
 * What a framework's config file serves beside the routes: the rules in
 * the object it exports, and the paths that the library functions around
 * that object add.
 *
 * `export default withPlugin(config)` exports what `withPlugin` returns.
 * The store's rules follow the call to `config` when a pack says the
 * function gives it back, so this asks them where the export came from
 * and reads each object it ends at. A call the rules can't follow still
 * shows the config it was passed. That object is read as well, and an
 * entry with the function's name says that it may add more.
 */

import { Node, SyntaxKind } from "ts-morph";

import { factValueOps } from "@suss/recognize/ops";

import { addedLaterTo, type KeyWritten } from "./addedLater.js";
import {
  arrayElementsOf,
  valueWrittenAt,
  writtenInObject,
} from "./discovery/resolveValue.js";
import { isFunctionRoot } from "./discovery/shared.js";
import { isNotYetPlaceholder } from "./facts/assignments.js";
import {
  givenToExports,
  isObjectAssign,
  readsExports,
} from "./facts/commonJs.js";
import { nodeId } from "./facts/extract.js";
import { nodeOfValue, noteValueNode } from "./resolve/callOps.js";
import { factSourceFor } from "./resolve/factSource.js";
import { opsOverFacts } from "./resolve/opsOverFacts.js";
import {
  anyPathEntry,
  type EntryPlace,
  firstLine,
  inFile,
  patternEntry,
  requestsOf,
  type Syntax,
} from "./servedPatterns.js";
import { type Rule, rulesIn } from "./servedRules.js";
import { pickedValues } from "./walk/pickedValues.js";
import { propertyNameOf } from "./walk/propertyName.js";
import { statementsOfKind } from "./walk/rawDescent.js";
import { returnedValues } from "./walk/returnedValues.js";
import { peelValue } from "./walk/unwrap.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type {
  CallOps,
  ConfigWrapper,
  ConfigWrapperOption,
  ConfigWrapperPath,
  Imported,
  ServedConfig,
  ValueOps,
} from "@suss/extractor";
import type {
  CallExpression,
  ObjectLiteralExpression,
  SourceFile,
} from "ts-morph";
import type { ResolutionStore, SourceFound } from "./facts/store.js";

/** A file, with the store that has the facts of the program it's read in. */
export interface OpenedFile {
  readonly sourceFile: SourceFile;
  readonly store: ResolutionStore;
}

/**
 * The rules the config file's exported object sends requests elsewhere
 * with, any key that moves every route, and what the functions around
 * the object add. A config suss cannot read may do any of these, so it
 * covers every path.
 */
export function configEntries(
  declared: ServedConfig,
  file: string,
  opened: OpenedFile | null,
  syntax: Syntax,
): ServedBesideEntry[] {
  const exported = opened === null ? [] : exportedBy(opened);
  if (opened === null || exported.length === 0) {
    return [anyPathEntry("config", inFile(file, CONFIG_OBJECT))];
  }
  const { store } = opened;
  const chain = new ConfigChain(declared.wrappers ?? [], store);
  const { unread } = totalOf(exported.map((one) => chain.export(one)));
  const read: KeyReader = (name, value) =>
    keyEntries(declared, name, value, file, syntax, store);
  return distinct([
    ...(unread === 0
      ? []
      : [anyPathEntry("config", inFile(file, CONFIG_OBJECT))]),
    ...[...chain.objects].flatMap((one) =>
      objectEntries(declared, valueOpsOf(one, store), read),
    ),
    ...chain.keys.flatMap(({ name, value }) =>
      name === null
        ? [anyPathEntry("config", inFile(file, OTHER_KEY))]
        : read(name, noteValueNode(valueOpsOf(value, store), value)),
    ),
    ...[...chain.wrappers].flatMap(([call, use]) =>
      entriesAddedBy(use, call, syntax),
    ),
    ...[...chain.unknown].map(([name, at]) => wrapperEntry(name, at)),
  ]);
}

/** What the file gives the framework: its default export, or every value it gives `module.exports` or a key of it, the last one first. */
function exportedBy({ sourceFile, store }: OpenedFile): readonly KeyWritten[] {
  const [assignment] = statementsOfKind(
    sourceFile,
    SyntaxKind.ExportAssignment,
  ).filter((one) => !one.isExportEquals());
  const given = assignment === undefined ? givenToExports(sourceFile) : [];
  if (given.length > 0) {
    return [...given].reverse();
  }
  // The export table leaves out `export default config` where `config` is
  // written again, since it lists declarations and not what they contain.
  const value =
    store.exportsOf(sourceFile).get("default")?.[0] ??
    assignment?.getExpression();
  return value === undefined ? [] : [{ name: null, value }];
}

const CONFIG_OBJECT = "the object the config file exports";
const OTHER_KEY = "a key the config spreads or computes";

/** What a key of the config says the app serves. */
type KeyReader = (name: string, value: ValueOps) => ServedBesideEntry[];

function keyEntries(
  declared: ServedConfig,
  name: string,
  value: ValueOps,
  file: string,
  syntax: Syntax,
  store: ResolutionStore,
): ServedBesideEntry[] {
  if (declared.unread.includes(name)) {
    return [anyPathEntry("config", inFile(file, name))];
  }
  const rule = declared.rules.find(({ key }) => key === name);
  return rule === undefined
    ? []
    : ruleEntries(value, rule.by, file, syntax, store);
}

/** What the keys written in one config object say it serves. */
function objectEntries(
  declared: ServedConfig,
  config: ValueOps,
  read: KeyReader,
): ServedBesideEntry[] {
  const names = [...declared.unread, ...declared.rules.map(({ key }) => key)];
  return names.flatMap((name) => {
    const value = config.property(name);
    return value === null ? [] : read(name, value);
  });
}

/** Whether an object is written with a spread or a computed key suss can't read, so a key that isn't there may be. */
function mayHaveOtherKeys(object: ValueOps): boolean {
  return (
    object.entries("nothing").some((entry) => entry.key === null) ||
    object.spreadsUnread?.() !== false
  );
}

/** Every rule in the lists the function returns, and one entry for all it returns that suss can't read. */
function ruleEntries(
  rules: ValueOps,
  by: "rewrite" | "redirect",
  file: string,
  syntax: Syntax,
  store: ResolutionStore,
): ServedBesideEntry[] {
  const returned = returnedBy(rules, store);
  const found = rulesIn(
    returned.filter((one) => one !== null),
    store,
    syntax,
  );
  const entries = found.rules.map((rule) => ruleEntry(rule, by, syntax));
  return found.complete && !returned.includes(null)
    ? entries
    : [...entries, anyPathEntry(by, inFile(file, `the rules ${by}s returns`))];
}

/** Why a rule may not serve a request, for the reason a finding gives. */
const RULE_DOUBTS = {
  pathUnread: "suss couldn't read its path",
  partUnread: "suss couldn't read all of its path",
  asksMore: "it asks for more than the path, such as a host or a header",
};

function ruleEntry(
  rule: Rule,
  by: "rewrite" | "redirect",
  syntax: Syntax,
): ServedBesideEntry {
  const requests = rule.path === null ? null : requestsOf(rule.path, syntax);
  const doubts = [
    ...(requests === null ? [RULE_DOUBTS.pathUnread] : []),
    ...(rule.partUnread ? [RULE_DOUBTS.partUnread] : []),
    ...(rule.asksMore ? [RULE_DOUBTS.asksMore] : []),
  ];
  return {
    by,
    ...requests,
    ...placeOf(rule.at, rule.written),
    ...(doubts.length === 0 ? {} : { mayNotServe: doubts.join(", and ") }),
  };
}

/** What the function a value comes to returns, with null for whatever isn't in the source. */
function returnedBy(value: ValueOps, store: ResolutionStore): (Node | null)[] {
  const returned = value.function?.()?.returns?.() ?? [];
  if (returned.length > 0) {
    return returned.map(nodeOfValue);
  }
  // The ops have one function or none, so this follows the ones in
  // `dev ? devRules : undefined`, and any a condition assigns.
  const written = nodeOfValue(value);
  return written === null ? [null] : returnedFrom(written, store, new Set());
}

function returnedFrom(
  value: Node,
  store: ResolutionStore,
  asked: Set<Node>,
): (Node | null)[] {
  if (asked.has(value)) {
    return [];
  }
  asked.add(value);
  const ends = store.sourcesOf([value]).get(value) ?? [];
  return ends.flatMap(({ node, leaf }) => {
    const written = node === null ? null : valueWrittenAt(node, leaf.path);
    if (written === null) {
      return [null];
    }
    if (isNotYetPlaceholder(written)) {
      return [];
    }
    if (isFunctionRoot(written)) {
      const returned = returnedValues(written);
      return returned.length === 0 ? [null] : returned;
    }
    const next = pickedValues(written) ?? (written === node ? [] : [written]);
    return next.length === 0
      ? [null]
      : next.flatMap((one) => returnedFrom(one, store, asked));
  });
}

/** A known wrapper the config goes through. `options` is the call its caller passes the options to, or null when the function itself was passed on. */
interface WrapperUse {
  /** What the pack says about the function, one for each range of versions. suss doesn't know which one the project uses, so all of them count. */
  readonly declared: readonly ConfigWrapper[];
  readonly options: CallOps | null;
  readonly name: string;
}

/** How many configs a value comes to, and how many places it may come from that aren't one. */
interface Followed {
  readonly configs: number;
  readonly unread: number;
}

const NOWHERE: Followed = { configs: 0, unread: 0 };
const CONFIG: Followed = { configs: 1, unread: 0 };
const UNREAD: Followed = { configs: 0, unread: 1 };

function totalOf(parts: readonly Followed[]): Followed {
  return {
    configs: parts.reduce((sum, part) => sum + part.configs, 0),
    unread: parts.reduce((sum, part) => sum + part.unread, 0),
  };
}

/** The way from a config file's export back to each object it may be, and the functions on the way. */
class ConfigChain {
  /** Each object written out that the framework may be given. */
  readonly objects = new Set<Node>();
  /** Each known wrapper, by where the source calls it or passes it on. */
  readonly wrappers = new Map<Node, WrapperUse>();
  /** Each function no pack describes that a config was passed to, by name. */
  readonly unknown = new Map<string, Node>();
  /** Each key given a value after the object was written. */
  readonly keys: KeyWritten[] = [];
  /** Every call on the way, which says whose argument a parameter has. */
  private readonly passed = new Set<Node>();
  private readonly asked = new Set<Node>();

  constructor(
    private readonly declared: readonly ConfigWrapper[],
    private readonly store: ResolutionStore,
  ) {}

  /** Follows what a file exports, or takes note of the one key it exports. */
  export(written: KeyWritten): Followed {
    if (written.name === null) {
      return this.follow(written.value);
    }
    this.keys.push(written);
    return NOWHERE;
  }

  /** Follows a value to the configs it may be. A place already followed counts for nothing the second time, as in `config = withPlugin(config)`. */
  follow(value: Node): Followed {
    if (this.asked.has(value)) {
      return NOWHERE;
    }
    this.asked.add(value);
    const members = this.store.sourceMembersOf(value);
    for (const member of members) {
      if (Node.isCallExpression(member)) {
        this.passThrough(member);
      }
    }
    const ends = this.store.sourcesOf([value]).get(value) ?? [];
    return totalOf([
      ...ends.map((end) => this.followEnd(end)),
      ...members.map((member) => this.followAdded(member)),
    ]);
  }

  /** What the file adds to a value on the way once it's in a variable. */
  private followAdded(value: Node): Followed {
    const added = addedLaterTo(value, this.store);
    this.keys.push(...added.keys);
    for (const call of added.passedTo) {
      if (!this.passed.has(call) && this.wrapperCalledAt(call) === null) {
        this.unknown.set(firstLineOf(everythingPassed(call).callee), call);
      }
    }
    return totalOf(added.merged.map((one) => this.follow(one)));
  }

  private passThrough(call: CallExpression): void {
    if (this.passed.has(call)) {
      return;
    }
    this.passed.add(call);
    const use = this.wrapperCalledAt(call);
    if (use === null) {
      return;
    }
    this.wrappers.set(call, use);
    for (const { plugins } of use.declared) {
      const list = call.getArguments()[plugins ?? -1];
      if (list !== undefined) {
        this.readPlugins(list);
      }
    }
  }

  private followEnd({ leaf, node, parameterOf }: SourceFound): Followed {
    // The value `module.exports = wrap(module.exports)` is passed is the
    // one an earlier line gave it.
    if (node !== null && readsExports(node, leaf.path)) {
      return totalOf(
        givenToExports(node.getSourceFile()).map((one) => this.export(one)),
      );
    }
    const written = node === null ? null : valueWrittenAt(node, leaf.path);
    if (written === null) {
      return UNREAD;
    }
    if (written !== node) {
      return this.follow(written);
    }
    if (parameterOf !== null) {
      return this.followCallers(written);
    }
    const value = peelValue(written);
    // `cond ? { output: "export" } : undefined` has nothing to spread.
    if (isNotYetPlaceholder(value)) {
      return NOWHERE;
    }
    if (Node.isObjectLiteralExpression(value)) {
      return this.followObject(value);
    }
    if (Node.isCallExpression(value)) {
      return this.followThrough(value);
    }
    // A framework that takes a function as its config calls it for one.
    const values = isFunctionRoot(value)
      ? returnedValues(value)
      : (pickedValues(value) ?? []);
    return values.length === 0
      ? UNREAD
      : totalOf(values.map((one) => this.follow(one)));
  }

  /** Notes an object, and follows each one it spreads. A key it computes, or spreads from somewhere suss can't read, may be any key. */
  private followObject(object: ObjectLiteralExpression): Followed {
    if (this.objects.has(object)) {
      return NOWHERE;
    }
    this.objects.add(object);
    const { spreads, properties } = writtenInObject(object);
    const unread = [
      ...spreads.filter((one) => this.follow(one).unread > 0),
      ...properties.filter((one) => propertyNameOf(one) === null),
    ];
    this.keys.push(...unread.map((value) => ({ name: null, value })));
    return CONFIG;
  }

  /** The config each call on the way passed as this parameter. */
  private followCallers(parameter: Node): Followed {
    const given = this.store
      .argumentsPassedTo(parameter)
      .filter(({ call }) => this.passed.has(call));
    return given.length === 0
      ? UNREAD
      : totalOf(given.map(({ argument }) => this.follow(argument)));
  }

  /** The config a call the rules stopped at was passed, and the call's function as one that may add to it. */
  private followThrough(call: CallExpression): Followed {
    const known = this.wrappers.get(call);
    if (known !== undefined) {
      const configs = known.declared.flatMap(
        ({ argument }) => call.getArguments()[argument] ?? [],
      );
      return configs.length === 0
        ? UNREAD
        : totalOf(configs.map((one) => this.follow(one)));
    }
    if (isObjectAssign(call)) {
      return totalOf(call.getArguments().map((one) => this.follow(one)));
    }
    const { callee, passed } = everythingPassed(call);
    // `plugins.reduce((config, plugin) => plugin(config), config)` calls
    // each function in the list on the config.
    const list = Node.isPropertyAccessExpression(callee)
      ? this.itemsOf(callee.getExpression())
      : null;
    const found = [...passed, ...(list ?? [])]
      .map((one) => this.followArgument(one))
      .filter((one) => one.configs > 0);
    if (found.length === 0) {
      return UNREAD;
    }
    this.unknown.set(firstLineOf(callee), call);
    return totalOf(found);
  }

  /** What a function suss doesn't know may have been passed: the config, a wrapper, or a list of either. */
  private followArgument(argument: Node): Followed {
    if (this.noteWrapper(argument)) {
      return NOWHERE;
    }
    const items = this.itemsOf(argument);
    return items === null
      ? this.follow(argument)
      : totalOf(items.map((item) => this.followArgument(item)));
  }

  /** Reads the list a function such as `withPlugins([withA, [withB, settings]], config)` takes, where each entry is a wrapper, or a wrapper with settings to add to the config. */
  private readPlugins(plugins: Node): void {
    const items = this.itemsOf(plugins);
    if (items === null) {
      this.unknown.set(firstLineOf(plugins), plugins);
      return;
    }
    for (const item of items) {
      const [plugin = item, ...settings] = this.itemsOf(item) ?? [item];
      if (!this.noteWrapper(plugin)) {
        this.unknown.set(firstLineOf(plugin), plugin);
      }
      for (const one of settings) {
        this.follow(one);
      }
    }
  }

  private itemsOf(value: Node): Node[] | null {
    const items = arrayElementsOf(value, this.store);
    return (
      items?.flatMap((item) =>
        Node.isSpreadElement(item)
          ? (this.itemsOf(item.getExpression()) ?? [item])
          : [item],
      ) ?? null
    );
  }

  /** Whether a value passed on as a function is a known wrapper, which is then noted. */
  private noteWrapper(value: Node): boolean {
    const use = this.wrapperPassedAs(value);
    if (use === null) {
      return false;
    }
    this.wrappers.set(value, use);
    return true;
  }

  private wrapperPassedAs(value: Node): WrapperUse | null {
    for (const { node } of this.store.sourcesOf([value]).get(value) ?? []) {
      const made = node === null ? null : peelValue(node);
      const options =
        made !== null && Node.isCallExpression(made) ? this.opsOf(made) : null;
      const declared = this.declared.filter((one) =>
        one.curried === true
          ? options?.isFrom(originOf(one)) === true
          : options === null &&
            this.store.importedAsOf(value, [one.module]).includes(one.name),
      );
      if (declared.length > 0) {
        return { declared, options, name: firstLineOf(value) };
      }
    }
    return null;
  }

  private wrapperCalledAt(call: CallExpression): WrapperUse | null {
    const name = firstLineOf(everythingPassed(call).callee);
    const ops = this.opsOf(call);
    const made = ops.callee();
    const curried = this.declared.filter(
      (one) => one.curried === true && made?.isFrom(originOf(one)) === true,
    );
    if (curried.length > 0) {
      return { declared: curried, options: made, name };
    }
    const direct = this.declared.filter(
      (one) => one.curried !== true && ops.isFrom(originOf(one)),
    );
    return direct.length === 0
      ? null
      : { declared: direct, options: ops, name };
  }

  private opsOf(call: CallExpression): CallOps {
    return opsOverFacts(call, {
      resolution: this.store,
      originatesFrom: (value, module) =>
        this.store.originatesFrom(value, module),
    });
  }
}

function originOf({ module, name }: ConfigWrapper): Imported {
  return { origin: "imported", importedFrom: [module], named: [name] };
}

/** The function a call goes to in the end, and what it's passed on the way: `f` with `a`, `b` and `c` for `f(a, b)(c)`. */
function everythingPassed(call: CallExpression): {
  callee: Node;
  passed: Node[];
} {
  const passed = [...call.getArguments()];
  let callee: Node = peelValue(call.getExpression());
  while (Node.isCallExpression(callee)) {
    passed.push(...callee.getArguments());
    callee = peelValue(callee.getExpression());
  }
  return { callee, passed };
}

function firstLineOf(node: Node): string {
  return firstLine(node.getText());
}

/** What a known wrapper serves, or that it may serve anything where suss can't read one of its options. */
function entriesAddedBy(
  { declared, options, name }: WrapperUse,
  at: Node,
  syntax: Syntax,
): ServedBesideEntry[] {
  const paths = declared.flatMap((one) => one.serves ?? []);
  return paths.flatMap((pieces) => {
    const path = pathFrom(pieces, options);
    if (path === "none") {
      return [];
    }
    return [
      path === "unread"
        ? wrapperEntry(name, at)
        : patternEntry("rewrite", path.text, placeOf(at, path.text), syntax),
    ];
  });
}

function placeOf(at: Node, written: string): EntryPlace {
  return {
    file: at.getSourceFile().getFilePath(),
    line: at.getStartLineNumber(),
    written,
  };
}

/** What an option comes to: text, nothing where the caller leaves it out or gives it no text, or a value suss can't read. */
type Read = { readonly text: string } | "none" | "unread";

function pathFrom(pieces: ConfigWrapperPath, options: CallOps | null): Read {
  let path = "";
  for (const piece of pieces) {
    const read =
      typeof piece === "string" ? { text: piece } : optionRead(piece, options);
    if (typeof read === "string") {
      return read;
    }
    path += read.text;
  }
  return { text: path };
}

function optionRead(
  { argument, option, whenUnset, before = "" }: ConfigWrapperOption,
  options: CallOps | null,
): Read {
  const unset: Read = whenUnset === undefined ? "none" : { text: whenUnset };
  const passed = options?.valueAt(argument) ?? null;
  if (passed === null || passed.nothing?.() === true) {
    return unset;
  }
  const object = passed.object?.() ?? null;
  if (object === null) {
    return "unread";
  }
  const value = object.property(option);
  if (value === null) {
    return mayHaveOtherKeys(object) ? "unread" : unset;
  }
  if (value.nothing?.() === true) {
    return unset;
  }
  const settled = value.evaluated?.() ?? null;
  if (typeof settled === "string") {
    return { text: `${before}${settled}` };
  }
  // `true` where a path goes has the library make one up as the app is
  // built, and no call in the source can be written to that one.
  return settled === null ? "unread" : "none";
}

function wrapperEntry(name: string, at: Node): ServedBesideEntry {
  return { by: "wrapper", ...placeOf(at, name) };
}

function valueOpsOf(node: Node, store: ResolutionStore): ValueOps {
  return factValueOps(
    nodeId(node),
    factSourceFor(store, (value, module) =>
      store.originatesFrom(value, module),
    ),
  );
}

function distinct(entries: readonly ServedBesideEntry[]): ServedBesideEntry[] {
  return [
    ...new Map(entries.map((one) => [JSON.stringify(one), one])).values(),
  ];
}
