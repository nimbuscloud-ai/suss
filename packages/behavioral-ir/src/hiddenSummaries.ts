/**
 * Writes `<hidden>` in place of the passwords, tokens and keys in
 * summaries, before anything stores them.
 *
 * It looks at everything a summary has, metadata and quoted source too, so
 * a field that somebody adds later needs no change here. A hidden value
 * turns into what suss writes for one it couldn't read, so no check takes
 * two of them for the same or for different values: an argument into the
 * variable `<hidden>`, a type into `text`, and any other value into an
 * `unresolved`. Numbers stay, since most of the ones beside such a name
 * are limits.
 */

import { type BoundaryBinding, boundaryKey } from "@suss/ir-core";

import {
  canHaveText,
  hintsIn,
  type Marks,
  marksFor,
  newPartsOf,
  partsFromCache,
} from "./hiddenHints.js";
import {
  hiddenInText,
  isSecret,
  isTypeUnder,
  type NameRead,
  nameIn,
  type Part,
  quotedText,
  ruleOf,
  SECRETS_KEY,
} from "./hiddenRules.js";
import { hideSecretValue } from "./hiddenText.js";
import { HIDDEN_VALUE, isTelling } from "./hiddenValues.js";
import { canBeValue, givesValue, isWrapping } from "./secretCalls.js";
import { withoutSecrets } from "./secretsRead.js";

type Node = Record<string, unknown>;

type Name = NameRead | null;

/** The keys that say what an entry such as `{ name, value }` is about. */
const ENTRY_NAME_KEYS = ["name", "key", "field", "variable"] as const;

const COMPARING_CALL = /equal|eql|compare/i;

/** A first argument that can be the name of the second one, and isn't a URL or a sentence. */
const BARE_NAME = /^[^/\s]+$/;

const NONE: ReadonlySet<string> = new Set();

/** What each condition, effect and transition was before something in it was hidden. It's only in the memory of this process. */
const ORIGINALS = new WeakMap<Node, Node>();

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An argument of a call says its kind. A type doesn't, and neither does a part of a summary with the same key, `body` or `args`. */
const isArgument = (value: unknown): boolean =>
  isNode(value) && typeof value.kind === "string";

const isSummary = (value: unknown): value is Node =>
  isNode(value) && isNode(value.identity) && Array.isArray(value.transitions);

/** The text of a literal, whichever way a summary writes it. */
function literalText(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }

  const literal =
    isNode(value) && (value.kind === "string" || value.type === "literal");
  return literal && typeof value.value === "string" ? value.value : null;
}

/** The text an argument passes, also with a call such as `Some("...")` around it. */
function passedText(argument: unknown): string | null {
  const wrapped =
    isNode(argument) &&
    isWrapping(argument.callee) &&
    Array.isArray(argument.args);
  return literalText(wrapped ? (argument.args as unknown[])[0] : argument);
}

/** One run over a set of summaries, or over the records of one cache entry. */
class Hiding {
  /** The objects that can have something to hide, out of the item this is in. */
  private hints: ReadonlySet<unknown> | null = null;
  private sharedSeen = new Map<unknown, unknown>();
  /** What was under the name of a secret here, which can be here again under another name. */
  private hiddenByName = new Set<string>();
  private repeated: ReadonlySet<string> = NONE;

  private readonly parts: Record<Part, (value: object, node: Node) => unknown> =
    {
      arguments: (value, call) => this.arguments(value, call),
      attributes: (value) =>
        isNode(value) ? this.written(value) : this.value(value, null, false),
      definitions: (value) => this.definitions(value),
      metadata: (value) => this.metadata(value),
      shared: (value) => this.sharedItems(value),
      tested: (value, node) => this.tested(value, node),
      transitions: (value) => this.transitions(value),
      unnamed: (value) => this.unnamed(value),
    };

  /**
   * One summary, or one record of a cache with the summaries in it. A
   * summary hides the same values alone and in a record, since a later run
   * can take it from either.
   */
  one(item: unknown): unknown {
    if (typeof item !== "object" || item === null || this.hints !== null) {
      return this.inTwoPasses(item);
    }

    const hints = hintsIn(item);
    if (!hints.has(item)) {
      return item;
    }

    this.hints = hints;
    const hidden = this.inTwoPasses(item);
    this.hints = null;
    return hidden;
  }

  private inTwoPasses(item: unknown): unknown {
    const around = this.hiddenByName;
    const sharedAround = this.sharedSeen;
    this.sharedSeen = new Map();
    this.hiddenByName = new Set();
    let hidden = this.contents(item);
    if (this.hiddenByName.size > 0) {
      this.sharedSeen = new Map();
      this.repeated = this.hiddenByName;
      hidden = this.contents(hidden);
      this.repeated = NONE;
      for (const text of this.hiddenByName) {
        around.add(text);
      }
    }

    this.hiddenByName = around;
    this.sharedSeen = sharedAround;
    return hidden;
  }

  private contents(item: unknown): unknown {
    return isSummary(item)
      ? withItsNewKey(item, this.fields(item, null, false))
      : this.value(item, null, false);
  }

  /** The second pass looks for texts, which can be anywhere. */
  private leavesOut(value: object, name: Name): boolean {
    return (
      name === null && this.repeated === NONE && this.hints?.has(value) !== true
    );
  }

  /** `name` is the secret's name when what's beside the value has one, and null otherwise. */
  private value(value: unknown, name: Name, inType: boolean): unknown {
    if (typeof value === "string") {
      return name === null ? hiddenInText(value) : this.named(value, name);
    }

    if (
      typeof value !== "object" ||
      value === null ||
      this.leavesOut(value, name)
    ) {
      return value;
    }

    return Array.isArray(value)
      ? changedItems(value, (item) => this.value(item, name, inType))
      : this.node(value as Node, name, inType);
  }

  private named(text: string, name: NameRead): string {
    const hidden = hideSecretValue(text, name);
    if (hidden === HIDDEN_VALUE && text !== hidden && isTelling(text)) {
      this.hiddenByName.add(text);
    }
    return hidden;
  }

  private node(node: Node, name: Name, inType: boolean): unknown {
    const { type, kind, value } = node;
    if (typeof value === "string") {
      if (type === "literal") {
        return this.literal(node, value, name, inType);
      }

      if (kind === "string") {
        return this.argument(node, value, name);
      }
    }

    if (type === "comparison") {
      return this.comparison(node);
    }

    if (type === "derived") {
      return this.derived(node, name);
    }

    if (kind === "call" && name !== null && isWrapping(node.callee)) {
      return withField(node, "args", this.value(node.args, name, false));
    }

    const ofPair = kind === "array" ? nameInPair(node.items) : null;
    if (ofPair !== null && Array.isArray(node.items)) {
      const items = changedItems(node.items, (item, at) =>
        this.value(item, at === 1 ? ofPair : name, false),
      );
      return withField(node, "items", items);
    }

    if (isSummary(node)) {
      return this.repeated === NONE ? this.one(node) : node;
    }

    return this.fields(node, name, inType && !isArgument(node));
  }

  private literalValue(value: string, name: Name): string {
    if (this.repeated.has(value)) {
      return HIDDEN_VALUE;
    }

    return name === null ? hiddenInText(value) : this.named(value, name);
  }

  private argument(node: Node, value: string, name: Name): Node {
    const hidden = this.withTextHidden(node, value, name);
    return hidden ?? { kind: "identifier", name: HIDDEN_VALUE };
  }

  private literal(
    node: Node,
    value: string,
    name: Name,
    inType: boolean,
  ): Node {
    const hidden = this.withTextHidden(node, value, name);
    if (hidden !== null) {
      return hidden;
    }

    return inType
      ? { type: "text" }
      : { type: "unresolved", sourceText: HIDDEN_VALUE };
  }

  /** The literal with the secrets in its text replaced and its list of them taken off, or null when all of the text is hidden. */
  private withTextHidden(node: Node, value: string, name: Name): Node | null {
    const { [SECRETS_KEY]: read, ...rest } = node;
    const left = Array.isArray(read) ? this.withoutRead(value, read) : value;
    const hidden = left === HIDDEN_VALUE ? left : this.literalValue(left, name);
    if (hidden === HIDDEN_VALUE) {
      return null;
    }

    return withValue(read === undefined ? node : rest, hidden);
  }

  private withoutRead(text: string, secrets: readonly string[]): string {
    for (const secret of secrets.filter(isTelling)) {
      this.hiddenByName.add(secret);
    }
    return withoutSecrets(text, secrets);
  }

  private fields(node: Node, name: Name, inType: boolean): Node {
    return changedFields(node, (value, key) =>
      this.anyField(node, key, value, name, inType),
    );
  }

  private anyField(
    node: Node,
    key: string,
    value: unknown,
    name: Name,
    inType: boolean,
  ): unknown {
    return canHaveText(value)
      ? this.field(node, key, value, name, inType)
      : value;
  }

  private field(
    node: Node,
    key: string,
    value: string | object,
    name: Name,
    inType: boolean,
  ): unknown {
    const rule = ruleOf(key);
    // A field of a body or of an argument can be called `metadata` or `args` too.
    const isPart = (!inType || rule.part === "tested") && !isArgument(value);
    if (rule.part !== null && isPart && typeof value === "object") {
      return this.parts[rule.part](value, node);
    }

    const own = rule.secret ? nameIn.text(key) : null;
    const passedOn =
      own === null && rule.sameName
        ? this.passedOn(node, key, value, name)
        : own;
    return this.value(value, passedOn, inType || isTypeUnder(rule, node));
  }

  /** The name of a secret that a value has from what it belongs to. */
  private passedOn(
    node: Node,
    key: string,
    value: string | object,
    name: Name,
  ): Name {
    // `from: "header"` says where a value is from, and isn't one.
    if (key === "from" && typeof value === "string") {
      return null;
    }

    return name ?? entryName(node);
  }

  /** The second pass leaves this out, because every route of an app has the same list of what else the app serves. */
  private metadata(metadata: object): unknown {
    if (!isNode(metadata)) {
      return this.value(metadata, null, false);
    }

    return this.repeated === NONE ? this.eachOnce(metadata, false) : metadata;
  }

  private definitions(definitions: object): unknown {
    if (!isNode(definitions) || this.repeated !== NONE) {
      return this.value(definitions, null, true);
    }

    return this.once(definitions, true, () => this.eachOnce(definitions, true));
  }

  /** The fields of an object, where one that nothing beside it says anything about is walked once. */
  private eachOnce(values: Node, inType: boolean): Node {
    return changedFields(values, (value, key) => {
      const rule = ruleOf(key);
      const asType = inType || isTypeUnder(rule, values);
      return rule.alone && typeof value === "object" && value !== null
        ? this.once(value, asType, () => this.value(value, null, asType))
        : this.anyField(values, key, value, null, inType);
    });
  }

  /** Many summaries share such an object, and all of them get what came out of the first walk. */
  private once(value: object, inType: boolean, walk: () => unknown): unknown {
    const marks = marksFor(inType);
    let walked = marks.walked.get(value);
    if (walked === undefined) {
      const around = this.hiddenByName;
      this.hiddenByName = new Set();
      const hidden = walk();
      walked = { hidden, byName: this.hiddenByName };
      this.hiddenByName = around;
      marks.walked.set(value, walked);
      if (hidden !== value) {
        marks.hidden(hidden);
      }
    }

    for (const text of walked.byName) {
      this.hiddenByName.add(text);
    }
    return walked.hidden;
  }

  /** A text this summary has under the name of a secret can be in here too, and then the marks don't count. */
  private transitions(transitions: object): unknown {
    const walk = () => this.sharedItems(transitions);
    if (this.repeated === NONE) {
      return this.once(transitions, false, walk);
    }

    const hidden = walk();
    marksFor(false).hidden(hidden);
    return hidden;
  }

  /** Every transition repeats the ones before it, as the same objects, and each is walked once and stays one object. */
  private sharedItems(items: object): unknown {
    if (!Array.isArray(items)) {
      return this.value(items, null, false);
    }

    return changedItems(items, (item) => {
      let hidden = this.sharedSeen.get(item);
      if (hidden === undefined) {
        hidden = this.value(item, null, false);
        this.sharedSeen.set(item, hidden);
        if (isNode(hidden) && hidden !== item) {
          ORIGINALS.set(hidden, item as Node);
        }
      }
      return hidden;
    });
  }

  /** What a client compares a field with has the name of that field, the last one in the path. */
  private tested(values: object, test: Node): unknown {
    if (!Array.isArray(values) || !Array.isArray(test.path)) {
      return this.value(values, null, false);
    }

    const name = secretAmong([lastOf(test.path)]);
    return changedItems(values, (value) =>
      typeof value === "string"
        ? this.literalValue(value, name)
        : this.value(value, null, false),
    );
  }

  /** Each side of a comparison has the name of the other one. */
  private comparison(node: Node): Node {
    const left = this.value(node.left, secretAmong(namesOf(node.right)), false);
    const right = this.value(
      node.right,
      secretAmong(namesOf(node.left)),
      false,
    );
    return withField(withField(node, "left", left), "right", right);
  }

  /** A value read off another one. The arguments of a call in between are source text. */
  private derived(node: Node, name: Name): Node {
    const { derivation } = node;
    const written = isNode(derivation) ? derivation.args : undefined;
    if (!isNode(derivation) || !Array.isArray(written)) {
      return this.fields(node, name, false);
    }

    const compared = COMPARING_CALL.test(String(derivation.method))
      ? secretAmong(namesOf(node.from))
      : null;
    const secret = secretOfCall(
      derivation.method,
      written.map(unquoted),
      written.length - 1,
    );
    const args = changedItems(written, (argument, at) =>
      this.writtenValue(
        String(argument),
        at === secret?.at ? secret.name : compared,
      ),
    );
    const own = this.fields(withField(derivation, "args", args), null, false);
    return this.fields(withField(node, "derivation", own), null, false);
  }

  /**
   * A call's arguments. The first one or the call itself can say that one is
   * a secret, and a call that compares two values gives each the name of the
   * other. A story's `args` are source text.
   */
  private arguments(args: object, call: Node): unknown {
    if (!Array.isArray(args)) {
      return this.written(args as Node);
    }

    const compared = COMPARING_CALL.test(String(call.callee ?? ""))
      ? secretAmong(args.flatMap(namesOf))
      : null;
    const secret = secretOfCall(
      call.callee,
      args.map(passedText),
      args.filter((argument) => !isOptions(argument)).length - 1,
    );
    return changedItems(args, (argument, at) =>
      this.value(argument, at === secret?.at ? secret.name : compared, false),
    );
  }

  /**
   * A map where the text under a name isn't the value of what has the name.
   * It's one of suss's own words, as `platform` for `DB_PASSWORD` is, or
   * the name of something else, as the table of a class in `src/token.py`.
   */
  private unnamed(values: object): unknown {
    return isNode(values)
      ? changedFields(values, (value) => this.value(value, null, false))
      : this.value(values, null, false);
  }

  /** Values written as source text by their name, such as an element's attributes. */
  private written(values: Node): Node {
    return changedFields(values, (value, key) =>
      typeof value === "string"
        ? this.writtenValue(value, secretAmong([nameIn.text(key)]))
        : this.value(value, null, false),
    );
  }

  /** Only a quoted text is a value. Without the quotes it's an expression. */
  private writtenValue(source: string, name: Name): string {
    const quoted = name === null ? null : quotedText(source);
    return name === null || quoted === null
      ? hiddenInText(source)
      : `${quoted.before}${this.named(quoted.inside, name)}${quoted.after}`;
  }
}

/**
 * A summary's id can end with the key of its boundary. The key has the path
 * in small letters and with `{name}` for `:name`, where the rules for a path
 * don't find every token. So when a boundary lost a token, its id gets the
 * key that the boundary has now.
 */
function withItsNewKey(read: Node, hidden: Node): Node {
  const { id, boundaryBinding: before } = read.identity as Node;
  const identity = hidden.identity as Node;
  const after = identity.boundaryBinding;
  if (before === after || typeof id !== "string") {
    return hidden;
  }

  const was = boundaryKey(before as BoundaryBinding);
  const is = boundaryKey(after as BoundaryBinding);
  const renamed = hiddenInText(id.replace(`#${was}`, () => `#${is}`));
  return withField(hidden, "identity", withField(identity, "id", renamed));
}

/** The first of these names that is one of a secret. */
function secretAmong(names: Iterable<Name>): Name {
  for (const name of names) {
    if (name !== null && isSecret(name)) {
      return name;
    }
  }
  return null;
}

/** What `{ name, value }`, a parameter with a default or a column with its source is called, when that's a secret. */
function entryName(node: Node): Name {
  const named = isNode(node.at) ? node.at : node;
  return secretAmong(
    ENTRY_NAME_KEYS.map((key) => nameOf(literalText(named[key]))),
  );
}

/** The first text of a list such as `["x-api-key", "..."]`, when it's the name of a secret and the second one its value. */
function nameInPair(items: unknown): Name {
  const texts = Array.isArray(items) ? items.map(passedText) : [];
  const [first = null, second = null] = texts;
  const isPair = texts.length === 2 && second !== null && canBeValue(second);
  return isPair ? nameInFirst(first) : null;
}

/** The name of a secret that the text before a value is, and null for a URL's path such as `/token`. */
const nameInFirst = (first: string | null): Name =>
  first !== null && BARE_NAME.test(first) ? secretAmong([nameOf(first)]) : null;

/** An object with options, or Python's and Ruby's named arguments, after the values of a call. */
const isOptions = (argument: unknown): boolean =>
  isNode(argument) &&
  (argument.kind === "object" || argument.kind === "keywords");

/** Which argument of a call is a secret, and its name. The call's own name can say it, or the first argument. */
function secretOfCall(
  called: unknown,
  texts: ReadonlyArray<string | null>,
  last: number,
): { at: number; name: NameRead } | null {
  const callee = String(called ?? "");
  const own = last < 0 ? null : secretAmong([nameIn.callee(callee, last)]);
  if (own !== null) {
    return { at: last, name: own };
  }

  const [first = null, second = null] = texts;
  const name = nameInFirst(first);
  return name !== null && givesValue(callee, second) ? { at: 1, name } : null;
}

const unquoted = (source: unknown): Name => nameIn.quotes(String(source));

/** What the source calls a value: its last field, the header it's read from, or its variable. */
function namesOf(value: unknown): Name[] {
  return isNode(value)
    ? (NAMES_OF[String(value.type ?? value.kind)]?.(value) ?? [])
    : [];
}

const nameOf = (value: unknown): Name =>
  typeof value === "string" ? nameIn.text(value) : null;

const nameAtEnd = (value: unknown): Name =>
  typeof value === "string" ? nameIn.expression(value) : null;

const lastOf = (names: unknown): Name =>
  Array.isArray(names) ? nameOf(names.at(-1)) : null;

const NAMES_OF: Record<string, (value: Node) => Name[]> = {
  input: (value) => [lastOf(value.path) ?? nameOf(value.inputRef)],
  dependency: (value) => [lastOf(value.accessChain) ?? nameOf(value.name)],
  state: (value) => [nameOf(value.name)],
  identifier: (value) => [nameAtEnd(value.name)],
  unresolved: (value) => [nameAtEnd(value.sourceText)],
  derived: ({ from, derivation }) =>
    isNode(derivation)
      ? (NAMES_READ[String(derivation.type)]?.(derivation, from) ?? [])
      : [],
};

const NAMES_READ: Record<string, (derivation: Node, from: unknown) => Name[]> =
  {
    propertyAccess: ({ property }) => [nameOf(property)],
    destructured: ({ field }) => [nameOf(field)],
    indexAccess: ({ index }) => [nameOf(index)],
    awaited: (_derivation, from) => namesOf(from),
    methodCall: ({ args }, from) => [
      ...(Array.isArray(args) ? args.map(unquoted) : []),
      ...namesOf(from),
    ],
  };

function withField(node: Node, key: string, value: unknown): Node {
  return node[key] === value ? node : { ...node, [key]: value };
}

/** The literal with another text, and without the source it was read from. */
function withValue(node: Node, value: string): Node {
  if (node.value === value) {
    return node;
  }

  const { raw: _, ...rest } = node;
  return { ...rest, value };
}

/** The items with each one changed, or the same list when none did. */
function changedItems(
  items: readonly unknown[],
  change: (item: unknown, at: number) => unknown,
): unknown[] {
  let changed: unknown[] | null = null;
  for (let at = 0; at < items.length; at++) {
    const item = change(items[at], at);
    if (item !== items[at]) {
      changed ??= [...items];
      changed[at] = item;
    }
  }
  return changed ?? (items as unknown[]);
}

/** The object with each field changed, or the same object when none did. */
function changedFields(
  node: Node,
  change: (value: unknown, key: string) => unknown,
): Node {
  let changed: Node | null = null;
  for (const key of Object.keys(node)) {
    const value = change(node[key], key);
    if (value !== node[key]) {
      changed ??= { ...node };
      changed[key] = value;
    }
  }
  return changed ?? node;
}

/**
 * The summaries, or anything a cache keeps beside them, with `<hidden>` in
 * place of each value that looks like a password, a token or a key. What
 * has none is the same object as before, and nothing given is changed.
 */
export function hideSecrets<T>(value: T): T {
  const hiding = new Hiding();
  return (
    Array.isArray(value)
      ? changedItems(value, (item) => hiding.one(item))
      : hiding.one(value)
  ) as T;
}

/** Says that nothing in a record that a cache read is left to hide, and nothing in the summaries of its units. */
export function recordFromCache(record: unknown): void {
  for (const part of partsFromCache(record)) {
    for (const value of [part, ...Object.values(part)]) {
      if (isSummary(value)) {
        alreadyHidden([value as unknown as Marked]);
      }
    }
  }
}

/**
 * A cache's record of one file with its values hidden. A part that came
 * from the cache is only looked at when a new one has something to hide,
 * since a text from the new one can be in the others too.
 */
export function hideSecretsInRecord<T>(record: T): T {
  const added =
    typeof record === "object" && record !== null ? newPartsOf(record) : null;
  return added !== null && hideSecrets(added) === added
    ? record
    : hideSecrets(record);
}

/**
 * A condition or an effect as it was before the hiding, for code that runs
 * the program and has to pass what it asks for. Whoever writes or prints
 * what came of that has to hide the value again. One from a file is given
 * back as it is, because nobody knows its value any more.
 */
export function beforeHiding<Item extends object>(item: Item): Item {
  let original: Node = item as Node;
  for (;;) {
    const earlier = ORIGINALS.get(original);
    if (earlier === undefined) {
      return original as Item;
    }
    original = earlier;
  }
}

/**
 * Says that nothing in these summaries is left to hide, so a later walk
 * skips most of each. It's for ones put together only from what
 * `hideSecrets` gave back, and for ones a cache read. The name of a cache
 * entry includes a hash of this code, so an entry from before a change to
 * the rules is never read.
 */
export function alreadyHidden<Summary extends Marked>(
  summaries: Summary[],
): Summary[] {
  for (const summary of summaries) {
    for (const [marks, part] of markedParts(summary)) {
      marks.hidden(part);
    }
  }
  return summaries;
}

/**
 * Says that a copy has the texts of the original, so nothing searches it
 * when the original had nothing to hide. It has to be called before anything
 * changes one of the two, and no later step may take a text out of the
 * original in place.
 */
export function markCopy<Summary extends Marked>(
  copy: Summary,
  original: Summary,
): Summary {
  const originals = markedParts(original);
  for (const [at, [marks, part]] of markedParts(copy).entries()) {
    marks.copied(part, originals[at]?.[1]);
  }
  return copy;
}

interface Marked {
  transitions: unknown;
  definitions?: unknown;
  metadata?: unknown;
}

function markedParts({
  transitions,
  definitions,
  metadata,
}: Marked): Array<[Marks, unknown]> {
  const said = isNode(metadata) ? metadata : {};
  return [
    [marksFor(false), transitions],
    [marksFor(true), definitions],
    ...Object.keys(said).map((key): [Marks, unknown] => [
      marksFor(isTypeUnder(ruleOf(key), said)),
      said[key],
    ]),
  ];
}
