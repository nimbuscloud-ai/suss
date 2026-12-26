/**
 * What a value can have been when it's used. The facts read a value where
 * it was first written, so after `cfg := &config{Base: "/a"}` and
 * `cfg.Base = "/b"`, a helper that reads `cfg.Base` is told `/a`. Paths,
 * routers, handlers and middleware all ask here whether something later
 * may have changed what they read, and read nothing when that can't be
 * settled.
 *
 * A name set again, a nested function that runs after a later write, a
 * struct's field a statement sets again, and a list with an element
 * written or appended are all changes.
 */

import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import { isFallback, ownerOf } from "./fieldSets.js";
import { hasElementSet } from "./listWrites.js";
import { asReadHere, readAt } from "./namesSetAgain.js";
import { importsOf } from "./nameUses.js";
import { isAllSeen, optionsPassed, textPassed } from "./optionsPassed.js";
import { fieldsOf } from "./routerTypes.js";
import { stringValueOf } from "./values/evaluator.js";
import { argumentsOf } from "./values/expressions.js";
import { namedOf, peelParens } from "./values/nodes.js";
import { declaredValueOf } from "./values/writes.js";
import {
  isMisreadByFacts,
  isNestedRead,
  isParameter,
  isUnordered,
  mayBeSetAgain,
  valuesBefore,
  writtenBefore,
} from "./valuesBefore.js";
import {
  afterSlash,
  fileWritten,
  isTrimmedField,
  variableBehind,
} from "./variableBehind.js";

import type { Database } from "@suss/datalog";
import type { FieldSets, StructFields } from "./fieldSets.js";
import type { HandedValues } from "./handedValues.js";
import type { ReadAt } from "./handlerReads.js";
import type { PackageVariables } from "./namesSetAgain.js";
import type { NameUses } from "./nameUses.js";
import type { OptionsPassed } from "./optionsPassed.js";
import type { GoNode } from "./parser.js";
import type { VariableBehind } from "./variableBehind.js";

export interface WhenUsed {
  /** Whether what an expression reads may have changed since the facts' value for it was written. */
  readonly mayHaveChanged: (node: GoNode, file: string) => boolean;
  /** Whether it may have changed with no order that says what it is, so reading the names in it one by one doesn't settle it either. */
  readonly isUnsettled: (node: GoNode, file: string) => boolean;
  /** Each element a list may have where it is read, or null when suss can't list them all. */
  readonly itemsAt: (list: GoNode, file: string) => readonly ReadAt[] | null;
  /** Each value a statement gives the field an expression reads, on whichever struct of that type. None for any other expression. */
  readonly fieldValues: (read: GoNode, file: string) => readonly ReadAt[];
  /** What the only struct literal in the program to give a field a value gives it, or null when anything else may set the field. */
  readonly builtWith: (read: GoNode, file: string) => ReadAt | null;
  /** Whether a field of a parameter may come from a literal whose value the facts have no call for. They then have only what the other literals give it. */
  readonly isBuiltUnread: (read: GoNode, file: string) => boolean;
  /** Whether an expression is a field or a package's variable that a router, a handler or middleware is kept in and that may have been given another one. */
  readonly isReplaced: (node: GoNode, file: string) => boolean;
  /** The same for what a method is called on, which costs less, since a router is no text. */
  readonly isReceiverReplaced: (node: GoNode, file: string) => boolean;
  /** Whether a call is of an interface's method, so it may run another type's than the one the facts found. */
  readonly isOnInterface: (call: GoNode, file: string) => boolean;
  readonly variableBehind: VariableBehind;
  /** What each call gives a field of the options struct it passes. */
  readonly optionsPassed: OptionsPassed;
}

/** How many names, fields and lists one value is followed through. */
const DEPTH = 8;

/** Which names count as changed, and what that says of each parameter and field asked about so far. */
interface Change {
  readonly isChanged: (name: GoNode) => boolean;
  /** Whether some call gives a field something other than the facts' value for it, or leaves it out of the struct it passes. */
  readonly isPassedOther: (read: GoNode, file: string) => boolean;
  readonly passed: Map<string, boolean>;
  /** What has been asked about on the way to an answer that isn't known yet. */
  readonly asking: Set<string>;
}

export function whenUsed(
  { types, setsOf, setsOn, isAssigned }: StructFields,
  uses: () => NameUses,
  handed: HandedValues,
  variables: () => PackageVariables,
  db: Database,
): WhenUsed {
  const passedIn = optionsPassed({ types, setsOf }, uses, handed, db);
  /** Whether a name in an expression, in what it was set to or in what a caller passes for it, is one `isChanged` picks or has a field that was set again. */
  const changedIn = (
    node: GoNode,
    file: string,
    change: Change,
    depth = 0,
  ): boolean =>
    depth > DEPTH ||
    namesIn(node).some(
      (name) =>
        (isNestedRead(name) && change.isChanged(name)) ||
        fieldsRead(name).some(
          (read) =>
            isFieldSetAgain(read, file) ||
            change.isPassedOther(read, file) ||
            isBuiltChanged(read, file, change),
        ) ||
        isPassedChanged(name, file, change) ||
        valuesOf(name).some(
          (value) =>
            !contains(value, name) && changedIn(value, file, change, depth + 1),
        ),
    );

  /** Whether a caller passes a parameter something that may have changed by the time of the call. */
  const isPassedChanged = (
    name: GoNode,
    file: string,
    change: Change,
  ): boolean => {
    const declared = localDeclarationOf(name)?.declaration.name;
    if (declared === undefined || !isParameter(declared)) {
      return false;
    }
    if (!isTextType(declared.parent?.childForFieldName("type") ?? null)) {
      return false;
    }
    return askedOnce(change, nodeKey(file, declared), () =>
      handed(readAt(name, file, db).value).some(
        (one) =>
          one.node !== null &&
          changedIn(one.node, fileWritten(one.value, file), change),
      ),
    );
  };

  /** Whether a literal gives the field being read something that may have changed, as `options{Path: cfg.Base}` does for `o.Path`. */
  const isBuiltChanged = (
    read: GoNode,
    file: string,
    change: Change,
  ): boolean => {
    const operand = read.childForFieldName("operand");
    const name = read.childForFieldName("field")?.text ?? "";
    const type = operand === null ? null : types.typeOf(operand, file);
    const struct = type === null ? null : types.structOf(type);
    const owner = struct === null ? null : ownerOf(struct, name, types);
    const field =
      owner === null
        ? undefined
        : fieldsOf(owner).find((one) => one.name === name);
    if (owner === null || field === undefined || !isTextType(field.type)) {
      return false;
    }
    const key = `${owner.tree.rootNode.id}:${owner.startIndex}.${name}`;
    return askedOnce(change, key, () =>
      setsOf(owner, name).inLiterals.some((one) =>
        changedIn(one.node, one.file.path, change),
      ),
    );
  };

  /** Whether a value of this type may be a path or a list of them. */
  const isTextType = (type: GoNode | null): boolean =>
    type?.type === "slice_type"
      ? isTextType(type.childForFieldName("element"))
      : type?.type === "type_identifier" && types.structOf(type) === null;

  const misread: Change = {
    isChanged: (name) => isUnordered(name) || isMisreadByFacts(name),
    isPassedOther: (read, file) => {
      const passed = passedIn(read, file);
      return (
        passed?.includes("leftOut") === true ||
        textPassed(passed, db) === "several"
      );
    },
    passed: new Map(),
    asking: new Set(),
  };
  const unordered: Change = {
    isChanged: isUnordered,
    isPassedOther: () => false,
    passed: new Map(),
    asking: new Set(),
  };
  const mayHaveChanged = (node: GoNode, file: string): boolean =>
    changedIn(node, file, misread);

  const isReplaced = (written: GoNode, file: string): boolean => {
    const node = peelParens(written);
    if (node.type !== "identifier" || localDeclarationOf(node) !== null) {
      return node.type === "selector_expression" && isFieldSetAgain(node, file);
    }
    const key = `${file.slice(0, file.lastIndexOf("/"))}#${node.text}`;
    return (variables().get(key) ?? []).some(
      ({ value }) => value !== null && readsPackageName(value, node.text),
    );
  };

  const setsBehind = (
    operand: GoNode,
    field: string,
    file: string,
  ): FieldSets => {
    const type = types.typeOf(operand, file);
    const struct = type === null ? null : types.structOf(type);
    const owner = struct === null ? null : ownerOf(struct, field, types);
    return owner === null ? setsOn(operand, field) : setsOf(owner, field);
  };

  const fieldValues = (read: GoNode, file: string): readonly ReadAt[] => {
    const node = peelParens(read);
    const operand = node.childForFieldName("operand");
    if (node.type !== "selector_expression" || operand === null) {
      return [];
    }
    const field = node.childForFieldName("field")?.text ?? "";
    const { inLiterals, assigned } = setsBehind(operand, field, file);
    return [...inLiterals, ...assigned].flatMap((one) =>
      one === null ? [] : [readAt(one.node, one.file.path, db)],
    );
  };

  /** What the calls that may run give a field of the struct they pass, or null when suss can't see them all. */
  const givenByCalls = (
    read: GoNode,
    file: string,
  ): readonly ReadAt[] | null => {
    const passed = passedIn(read, file);
    return passed === null || !isAllSeen(passed)
      ? null
      : passed.flatMap((one) => (typeof one === "string" ? [] : [one]));
  };

  /** Each value a literal gives a field, for a field no statement sets. */
  const givenByLiterals = (read: GoNode, file: string): readonly ReadAt[] => {
    const node = peelParens(read);
    const operand = node.childForFieldName("operand");
    if (node.type !== "selector_expression" || operand === null) {
      return [];
    }
    const field = node.childForFieldName("field")?.text ?? "";
    const sets = setsBehind(operand, field, file);
    return sets.assigned.length > 0 || sets.isUntyped
      ? []
      : sets.inLiterals.map((one) => readAt(one.node, one.file.path, db));
  };

  const builtWith = (read: GoNode, file: string): ReadAt | null => {
    const [given, ...others] =
      givenByCalls(read, file) ?? givenByLiterals(read, file);
    if (given === undefined || others.length > 0) {
      return null;
    }
    const node = given.node ?? null;
    const name =
      node === null ? undefined : localDeclarationOf(node)?.declaration.name;
    if (node === null || name === undefined || !isParameter(name)) {
      return given;
    }
    const passed = isMisreadByFacts(node) ? [] : handed(given.value);
    return passed.length === 1 ? (passed[0] ?? null) : null;
  };

  const isBuiltUnread = (read: GoNode, file: string): boolean => {
    const operand = peelParens(read).childForFieldName("operand");
    const name =
      operand === null
        ? undefined
        : localDeclarationOf(peelParens(operand))?.declaration.name;
    if (operand === null || name === undefined || !isParameter(name)) {
      return false;
    }
    const field = peelParens(read).childForFieldName("field")?.text ?? "";
    const given =
      givenByCalls(read, file) ??
      setsBehind(operand, field, file).inLiterals.map((one) =>
        readAt(one.node, one.file.path, db),
      );
    return (
      given.length > 1 &&
      given.some((one) => {
        const from =
          one.node === null
            ? undefined
            : localDeclarationOf(one.node)?.declaration.name;
        const passed =
          from !== undefined && isParameter(from) ? handed(one.value) : [];
        return (passed.length > 0 ? passed : [one]).some(
          ({ value }) => value.asCall?.({ follow: "namesAndFields" }) == null,
        );
      })
    );
  };

  const several = new Map<FieldSets, boolean>();
  const setAgain = new Map<string, boolean>();
  const isFieldSetAgain = (read: GoNode, file: string): boolean => {
    const key = nodeKey(file, read);
    const known = setAgain.get(key) ?? mayBeSetAgainAt(read, file);
    setAgain.set(key, known);
    return known;
  };

  /** What sets a field that some statement assigns, or null for one that only literals do. */
  const setsAssigned = (read: GoNode, file: string): FieldSets | null => {
    const operand = read.childForFieldName("operand");
    const field = read.childForFieldName("field")?.text ?? "";
    if (
      operand === null ||
      !isAssigned(field) ||
      importsOf(operand, file, db).length > 0
    ) {
      return null;
    }
    const sets = setsBehind(operand, field, file);
    return sets.assigned.length === 0 ? null : sets;
  };

  const mayBeSetAgainAt = (read: GoNode, file: string): boolean => {
    const sets = setsAssigned(read, file);
    if (sets === null || isSetInOrder(read, sets, db)) {
      return false;
    }
    const field = read.childForFieldName("field")?.text ?? "";
    const isSeveral =
      several.get(sets) ??
      hasSeveral(sets, field, (value) => isDefault(value, db));
    several.set(sets, isSeveral);
    return isSeveral || !isWhatWasSet(read, sets, field, db);
  };

  // A router has no text, so none of its values is worth reading as one.
  const isReceiverReplaced = (written: GoNode, file: string): boolean => {
    const node = peelParens(written);
    if (node.type !== "selector_expression") {
      return isReplaced(node, file);
    }
    const sets = setsAssigned(node, file);
    const field = node.childForFieldName("field")?.text ?? "";
    return sets !== null && hasSeveral(sets, field, () => false);
  };

  const itemsAt = (
    list: GoNode,
    file: string,
    passed: ReadonlySet<string> = new Set(),
  ): readonly ReadAt[] | null => {
    const node = peelParens(list);
    const key = nodeKey(file, node);
    // `paths = append(paths, "/a")` comes back to a list whose items are already counted.
    if (passed.has(key)) {
      return [];
    }
    const within = new Set([...passed, key]);
    const inEach = (lists: readonly ReadAt[]): readonly ReadAt[] | null =>
      together(
        lists.map((one) =>
          one.node === null
            ? null
            : itemsAt(one.node, fileWritten(one.value, file), within),
        ),
      );
    const added = appended(node);
    if (added !== null) {
      const { to, items } = added;
      return together([
        itemsAt(to, file, within),
        ...items.map((item) =>
          item.type === "variadic_argument"
            ? itemsAt(namedOf(item)[0] ?? item, file, within)
            : [readAt(item, file, db)],
        ),
      ]);
    }
    const written = elementsOf(node);
    if (written !== null) {
      return written.map((one) => readAt(one, file, db));
    }
    if (node.type !== "identifier") {
      return mayHaveChanged(node, file) ? null : fromFacts(node, file, db);
    }
    if (hasElementSet(node, file, uses(), db)) {
      return null;
    }
    const before = writtenBefore(node);
    if (before !== null && before.values.length === 0 && !before.fromCaller) {
      return [];
    }
    if (valuesBefore(node) === null && mayBeSetAgain(node)) {
      return null;
    }
    const values = valuesOf(node);
    if (values.length > 0) {
      return inEach(values.map((value) => readAt(value, file, db)));
    }
    const given = handed(readAt(node, file, db).value);
    if (given.length === 0) {
      return fromFacts(node, file, db);
    }
    // Which caller's list, or which of a package's, isn't known here.
    const [first = null, ...others] = given.map((one) => inEach([one]));
    return first !== null && others.every((other) => haveSame(first, other))
      ? first
      : null;
  };

  const self: WhenUsed = {
    mayHaveChanged,
    fieldValues,
    isOnInterface: (call, file) => {
      const on = call
        .childForFieldName("function")
        ?.childForFieldName("operand");
      const type = on == null ? null : types.typeOf(peelParens(on), file);
      return type !== null && types.isInterface(type);
    },
    builtWith,
    isBuiltUnread,
    isReplaced,
    isReceiverReplaced,
    optionsPassed: passedIn,
    variableBehind: variableBehind(fieldValues, handed, db),
    isUnsettled: (node, file) => changedIn(node, file, unordered),
    itemsAt: (list, file) =>
      itemsAt(list, file)?.map((item) =>
        asReadHere(item, fileWritten(item.value, file), self, db),
      ) ?? null,
  };
  return self;
}

/**
 * What `ask` says of a parameter or a field, kept for the next time. Two
 * functions that call each other lead back to a parameter that is still
 * being asked about, which says nothing new and counts as unchanged. A
 * "no" on the way may rest on that, so it is kept only once the first
 * question of all has come to "no" as well.
 */
function askedOnce(
  { passed, asking }: Change,
  key: string,
  ask: () => boolean,
): boolean {
  const known = passed.get(key);
  if (known !== undefined || asking.has(key)) {
    return known ?? false;
  }
  const isFirst = asking.size === 0;
  asking.add(key);
  const is = ask();
  if (is) {
    passed.set(key, true);
  }
  if (isFirst) {
    for (const asked of is ? [] : asking) {
      passed.set(asked, false);
    }
    asking.clear();
  }
  return is;
}

/** The names an expression is written from. A function literal is the same function whatever the names in its body come to be. */
function namesIn(node: GoNode): GoNode[] {
  const own: Readonly<Record<string, readonly GoNode[]>> = {
    identifier: [node],
    func_literal: [],
  };
  const names =
    own[node.type] ??
    node.descendantsOfType("identifier").filter((one) => one !== null);
  return [...names];
}

/** What a local name was written as by the time it is read: the values its order gives, or the one it is declared with. */
function valuesOf(name: GoNode): readonly GoNode[] {
  const declared = localDeclarationOf(name)?.declaration.name;
  const value = declared === undefined ? undefined : declaredValueOf(declared);
  return valuesBefore(name) ?? (value === undefined ? [] : [value]);
}

/** The items of every list, each written one once, since a list a branch adds to has the first ones either way. Null when one of them didn't read. */
function together(
  lists: readonly (readonly ReadAt[] | null)[],
): readonly ReadAt[] | null {
  const items = lists.flatMap((one) => one ?? []);
  return lists.includes(null)
    ? null
    : [...new Map(items.map((one) => [keyOf(one), one])).values()];
}

function haveSame(
  items: readonly ReadAt[],
  others: readonly ReadAt[] | null,
): boolean {
  return (
    others?.length === items.length &&
    items.every((item, i) => others[i] && keyOf(item) === keyOf(others[i]))
  );
}

function keyOf({ value, node }: ReadAt): string {
  return `${value.site?.()} ${node?.startIndex}`;
}

/** Whether an expression reads a package's name, rather than a local one that is spelled the same. */
function readsPackageName(value: GoNode, name: string): boolean {
  return namesIn(value).some(
    (one) => one.text === name && localDeclarationOf(one) === null,
  );
}

/** Each field read in the chain a name starts: `cfg.HTTP` and `cfg.HTTP.Base` for `cfg.HTTP.Base`, and `conf().Base` for a name that is called. */
function fieldsRead(name: GoNode): GoNode[] {
  const chain: GoNode[] = [];
  let at: GoNode | null = name;
  while (at !== null) {
    chain.push(at);
    at = readThrough(at);
  }
  return chain.filter((one) => one.type === "selector_expression");
}

/** The field that holds what a chain reads next, as `call_expression` does what it calls. */
const READ_THROUGH: Readonly<Record<string, string>> = {
  selector_expression: "operand",
  index_expression: "operand",
  type_assertion_expression: "operand",
  call_expression: "function",
};

/** The expression around another that reads something off it, or null when the chain ends there. */
function readThrough(node: GoNode): GoNode | null {
  const outer = node.parent;
  if (outer === null) {
    return null;
  }
  const isDereference =
    outer.type === "unary_expression" && outer.text.startsWith("*");
  if (isDereference || outer.type === "parenthesized_expression") {
    return outer;
  }
  const field = READ_THROUGH[outer.type];
  return field !== undefined && outer.childForFieldName(field)?.id === node.id
    ? outer
    : null;
}

/** Whether the function that reads a field builds the struct and makes every assignment to the field itself, so the evaluator has them in order. */
function isSetInOrder(
  read: GoNode,
  { assigned }: FieldSets,
  db: Database,
): boolean {
  const operand = read.childForFieldName("operand");
  const declared =
    operand?.type === "identifier"
      ? localDeclarationOf(operand)?.declaration.name
      : undefined;
  const fn = enclosingFunction(read);
  return (
    declared !== undefined &&
    fn !== null &&
    !isParameter(declared) &&
    enclosingFunction(declared)?.id === fn.id &&
    assigned.every(
      (one) => one !== null && enclosingFunction(one.node)?.id === fn.id,
    ) &&
    stringValueOf(read, db) !== null
  );
}

/** Whether a field has more than one value, leaving out a default of `""` or `/` and what it falls back to when nothing set it. One set from itself, as in `cfg.Base = cfg.Base + "/v2"`, has the value it had before as well. */
function hasSeveral(
  { inLiterals, assigned }: FieldSets,
  field: string,
  isDefaultValue: (value: GoNode) => boolean,
): boolean {
  const sets = [...inLiterals, ...assigned].filter(
    (one) =>
      one === null ||
      !(
        isFallback(one.node, field) ||
        isTrimmedField(one.node, field) ||
        isDefaultValue(one.node)
      ),
  );
  return (
    sets.length > 1 ||
    sets.some((one) => one === null || readsField(one.node, field))
  );
}

function isDefault(value: GoNode, db: Database): boolean {
  const text = stringValueOf(value, db);
  return text !== null && /^\/*$/.test(text);
}

function readsField(value: GoNode, field: string): boolean {
  const reads =
    value.type === "selector_expression"
      ? [value]
      : value.descendantsOfType("selector_expression");
  return reads.some((one) => one?.childForFieldName("field")?.text === field);
}

/** Whether the facts' value for a field is the one its statement sets, since they may still have the default the struct was built with. */
function isWhatWasSet(
  read: GoNode,
  { assigned }: FieldSets,
  field: string,
  db: Database,
): boolean {
  const text = stringValueOf(read, db);
  // Two slashes in a path are read as one, so one left at the end of a base changes nothing.
  const asJoined = isBeforeSlash(read) ? text?.replace(/\/$/, "") : text;
  const isSameTrimmed = (value: GoNode): boolean =>
    afterSlash(value) === null
      ? !/^[/ ]|[/ ]$/.test(text ?? "")
      : /^\/[^/ ](.*[^/ ])?$/.test(asJoined ?? "");
  return (
    text === null ||
    assigned.every(
      (one) =>
        one !== null &&
        (isTrimmedField(one.node, field)
          ? isSameTrimmed(one.node)
          : stringValueOf(one.node, db) === text),
    )
  );
}

/** Whether the text joined on after a read starts with a slash, as in `cfg.Base + "/users"`. */
function isBeforeSlash(read: GoNode): boolean {
  const joined = read.parent;
  return (
    joined?.type === "binary_expression" &&
    joined.childForFieldName("left")?.id === read.id &&
    /^["`]\//.test(joined.childForFieldName("right")?.text ?? "")
  );
}

/** What `append(paths, "/a", more...)` adds, and the list it adds to. */
function appended(
  node: GoNode,
): { to: GoNode; items: readonly GoNode[] } | null {
  const isAppend =
    node.type === "call_expression" &&
    node.childForFieldName("function")?.text === "append";
  const [to, ...items] = isAppend ? argumentsOf(node) : [];
  return to === undefined ? null : { to, items };
}

/** The elements of a list written in place, or null for anything else, a map and a list that writes positions included. */
function elementsOf(node: GoNode): GoNode[] | null {
  if (node.type !== "composite_literal") {
    return null;
  }
  const elements = namedOf(node.childForFieldName("body"));
  const values = elements.flatMap((one) =>
    one.type === "literal_element" ? namedOf(one).slice(0, 1) : [],
  );
  const isPlain = values.every((one) => one.type !== "literal_value");
  return values.length === elements.length && isPlain ? values : null;
}

function fromFacts(
  node: GoNode,
  file: string,
  db: Database,
): readonly ReadAt[] | null {
  const items = readAt(node, file, db).value.items();
  return items.length === 0
    ? null
    : items.map((value) => ({ value, node: null }));
}

function contains(outer: GoNode, inner: GoNode): boolean {
  return (
    outer.startIndex <= inner.startIndex && outer.endIndex >= inner.endIndex
  );
}
