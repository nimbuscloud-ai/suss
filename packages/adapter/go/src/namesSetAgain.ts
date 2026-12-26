/**
 * A call's receiver and arguments, read as what a name was set to by
 * then. The facts settle `g` in `g = g.Group("/v1")` to one value for the
 * whole function, so a route on the second `g` would read as made on the
 * first. A package's variable that one statement sets, as `setup` sets
 * `router`, is what that statement gives it.
 *
 * A name a branch may have set either way comes to no one call, and each
 * call it may be is in `receiverCalls`.
 */

import { factValueOps } from "@suss/recognize/ops";
import { once } from "@suss/resolution";

import { factSourceOf } from "./factSource.js";
import {
  isUniverseName,
  localDeclarationOf,
  nameKey,
  nodeKey,
} from "./facts/names.js";
import { writtenAndChecked } from "./optionsPassed.js";
import { stringValueOf } from "./values/evaluator.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { declaredValueOf } from "./values/writes.js";
import {
  isMisreadByFacts,
  isParameter,
  lastWrittenTo,
  mayBeSetAgain,
} from "./valuesBefore.js";
import { fileWritten, withVariableNamed } from "./variableBehind.js";

import type { Database } from "@suss/datalog";
import type { CallOps, ValueOps } from "@suss/extractor";
import type { GoParsedFile } from "./facts/modules.js";
import type { ReadAt } from "./handlerReads.js";
import type { Written } from "./nameUses.js";
import type { GoNode } from "./parser.js";
import type { ThroughCalls } from "./throughCalls.js";
import type { WhenUsed } from "./whenUsed.js";

/** What sets each package-level variable, by the package's directory and the name. */
export type PackageVariables = ReadonlyMap<string, readonly VariableSet[]>;

/** A value a package-level variable is given, and the file that gives it. */
interface VariableSet {
  readonly file: string;
  /** The value, or null for one written some way this doesn't read. */
  readonly value: GoNode | null;
}

/** The value an expression writes, with the expression. */
export function readAt(node: GoNode, file: string, db: Database): ReadAt {
  const bare = peelParens(node);
  return {
    value: factValueOps(keyRead(bare, file), factSourceOf(db)),
    node: bare,
  };
}

/**
 * A value as it is where it is read. The facts key a name on its
 * declaration, so one the function set again would still be taken for
 * what the caller passed, and so would one a nested function reads.
 */
export function asReadHere(
  read: ReadAt,
  file: string,
  whenUsed: WhenUsed | undefined,
  db: Database,
): ReadAt {
  const { node, value } = read;
  if (node === null || node.type === "func_literal") {
    return read;
  }
  if (whenUsed?.mayHaveChanged(node, file) === true) {
    // Another caller may pass this parameter something that hasn't changed, so each is still read by itself.
    const parameter = isParameterAsPassed(node) ? {} : NO_PARAMETER;
    return { node, value: Object.assign(value, parameter, UNREAD) };
  }
  if (!isSetAgain(node)) {
    const variable = () => whenUsed?.variableBehind(node, file) ?? null;
    return { node, value: withVariableNamed(value, variable) };
  }
  const text = () => stringValueOf(node, db);
  const here = { ...UNREAD, text, evaluatedWith: text };
  return { node, value: Object.assign(value, NO_PARAMETER, here) };
}

/** Whether an expression is a parameter that nothing in its function sets again. */
function isParameterAsPassed(node: GoNode): boolean {
  const declared = localDeclarationOf(node)?.declaration.name;
  return (
    declared !== undefined && isParameter(declared) && !mayBeSetAgain(node)
  );
}

/** Whether a name may be something other than what the caller passed, or is another name for one, as `q := p` makes `q`. */
function isSetAgain(node: GoNode, depth = 0): boolean {
  if (node.type !== "identifier" || depth > NAME_DEPTH) {
    return false;
  }
  const declared = localDeclarationOf(node)?.declaration.name;
  const from = declared === undefined ? null : declaredValueOf(declared);
  return (
    mayBeSetAgain(node) ||
    (from !== null &&
      from !== undefined &&
      isSetAgain(peelParens(from), depth + 1))
  );
}

const NO_PARAMETER = {
  parameterAt: () => null,
  parameterNamed: () => null,
  callbackParameter: () => null,
};
const NO_ONE_VALUE = {
  asCall: () => null,
  asCalls: () => [],
  function: () => null,
};
const UNREAD = {
  text: () => null,
  evaluatedWith: () => null,
  url: () => null,
};

/** The key the facts have for what an expression reads: a name's own, or the expression's. */
function keyRead(node: GoNode, file: string): string {
  if (node.type !== "identifier") {
    return nodeKey(file, node);
  }
  const local = localDeclarationOf(node);
  if (local !== null) {
    return nameKey(nodeKey(file, local.scope), node.text);
  }
  // A test's name may be its own package's, which has another key.
  return isUniverseName(node.text) || file.endsWith("_test.go")
    ? nodeKey(file, node)
    : nameKey(file.slice(0, file.lastIndexOf("/")), node.text);
}

/** Every write to a package-level variable in the files, leaving out what test code sets for what other code reads. */
export function packageVariables(
  files: readonly GoParsedFile[],
): PackageVariables {
  const found = new Map<string, VariableSet[]>();
  const declared = new Set<string>();
  const packages = new Map<string, Set<string>>();
  const inUse = files.filter((file) => file.testCode === null);
  for (const { packageDir, packageName } of inUse) {
    const names = packages.get(packageDir) ?? new Set();
    packages.set(packageDir, names.add(packageName));
  }
  // Two packages in one folder can each have a variable of one name.
  const production = inUse.filter(
    ({ packageDir }) => packages.get(packageDir)?.size === 1,
  );
  const add = (file: GoParsedFile, name: string, value: GoNode | null) => {
    const key = `${file.packageDir}#${name}`;
    found.set(key, [...(found.get(key) ?? []), { file: file.path, value }]);
  };
  for (const file of production) {
    for (const spec of packageSpecs(file.root)) {
      for (const name of spec.childrenForFieldName("name")) {
        declared.add(`${file.packageDir}#${name.text}`);
        const value = declaredValueOf(name);
        if (value !== undefined) {
          add(file, name.text, value);
        }
      }
    }
  }
  for (const file of production) {
    for (const statement of file.root.descendantsOfType(
      "assignment_statement",
    )) {
      for (const name of statement?.childForFieldName("left")?.namedChildren ??
        []) {
        const isPackages =
          name.type === "identifier" &&
          declared.has(`${file.packageDir}#${name.text}`) &&
          localDeclarationOf(name) === null;
        if (isPackages) {
          add(file, name.text, declaredValueOf(name) ?? null);
        }
      }
    }
  }
  return found;
}

function packageSpecs(root: GoNode): GoNode[] {
  return root.namedChildren
    .filter((child) => child.type === "var_declaration")
    .flatMap((child) =>
      child
        .descendantsOfType("var_spec")
        .filter((spec): spec is GoNode => spec !== null),
    );
}

/** What a name is at one read of it: each value it may have, or null when the facts are what say. */
interface NameAtRead {
  readonly values: readonly ReadAt[];
  /** Whether it may still be the argument the function was called with. */
  readonly fromCaller: boolean;
}

function nameAtRead(
  node: GoNode,
  { path, packageDir }: GoParsedFile,
  { variables, whenUsed }: Pick<NamesSet, "variables" | "whenUsed">,
  db: Database,
): NameAtRead | null {
  if (node.type !== "identifier") {
    return null;
  }
  const before = writtenAndChecked(node, path, whenUsed.optionsPassed);
  if (before !== null) {
    return {
      values: before.values.map((value) => readAt(value, path, db)),
      fromCaller: before.fromCaller,
    };
  }
  const values =
    localDeclarationOf(node) === null
      ? variableValues(`${packageDir}#${node.text}`, variables, db)
      : null;
  return values === null ? null : { values, fromCaller: false };
}

/** What sets a package-level variable, by its key, or null for a name that is no variable and one with a write this doesn't read. */
export function variableValues(
  key: string,
  variables: PackageVariables,
  db: Database,
): readonly ReadAt[] | null {
  const sets = variables.get(key) ?? [];
  const values = sets.flatMap(({ file, value }) =>
    value === null ? [] : [readAt(value, file, db)],
  );
  return sets.length === 0 || values.length < sets.length ? null : values;
}

/** The value a name has at a read, followed through other names set the same way, or null when it may have several. */
function onlyValue(
  node: GoNode,
  file: GoParsedFile,
  names: Pick<NamesSet, "variables" | "whenUsed">,
  db: Database,
  depth = 0,
): ReadAt | null {
  const at = nameAtRead(node, file, names, db);
  const [only] = at?.values ?? [];
  if (
    at === null ||
    only === undefined ||
    at.fromCaller ||
    at.values.length > 1
  ) {
    return null;
  }
  const next =
    only.node === null || depth > NAME_DEPTH
      ? null
      : onlyValue(only.node, file, names, db, depth + 1);
  return next ?? only;
}

/** The field an expression reads, straight or through locals, as `r` reads one after `r := s.router`. Other code may have set the field again by then. */
function fieldBehind(written: GoNode, depth = 0): GoNode | null {
  const node = peelParens(written);
  if (node.type === "selector_expression") {
    return node;
  }
  const declared =
    node.type === "identifier"
      ? localDeclarationOf(node)?.declaration.name
      : undefined;
  if (declared === undefined || depth > NAME_DEPTH) {
    return null;
  }
  const from = mayBeSetAgain(node)
    ? lastWrittenTo(node)
    : (declaredValueOf(declared) ?? null);
  return from === null ? null : fieldBehind(from, depth + 1);
}

/** How many names set to one another are followed. */
const NAME_DEPTH = 8;

const readsAt = new WeakMap<ValueOps, GoNode>();

/** The name an argument was written as, for one the facts misread there. A route table hands middleware on without the expression that writes it. */
export function misreadName(value: ValueOps): GoNode | null {
  return readsAt.get(value) ?? null;
}

/** What a call's receiver and arguments are read with. */
export interface NamesSet {
  readonly variables: PackageVariables;
  readonly whenUsed: WhenUsed;
  /** What an expression comes to when a call in it gives back what it was passed. */
  readonly through: (written: Written) => ThroughCalls;
  /** Whether a call passes options from a function that nothing calls, so it's left out. */
  readonly passesUnused: (call: Written) => boolean;
}

/**
 * The call's ops, with its receiver and its arguments read as what a
 * name was set to by then. A parameter a branch may have set again is
 * neither what the caller passed nor what the branch set, so nothing is
 * read off it.
 */
export function withNamesSetAgain(
  ops: CallOps,
  call: GoNode,
  file: GoParsedFile,
  names: NamesSet,
  db: Database,
): CallOps {
  const { whenUsed, through } = names;
  const callee = call.childForFieldName("function");
  const operand =
    callee?.type === "selector_expression"
      ? callee.childForFieldName("operand")
      : null;
  const receiver = operand === null ? null : peelParens(operand);
  const cameFrom = (node: GoNode | null | undefined): ThroughCalls =>
    node == null ? null : through({ node, file });
  const settled = (
    node: GoNode | null | undefined,
    from = cameFrom(node),
  ): ReadAt | null => {
    if (node === null || node === undefined) {
      return null;
    }
    const read =
      from === null || from === "lost"
        ? onlyValue(peelParens(node), file, names, db)
        : readAt(from.node, from.file.path, db);
    return read === null
      ? null
      : { ...read, value: asBuilt(read, file.path, whenUsed) };
  };
  // Most calls in a program aren't on a router, and following what each is made on asks the facts a question, so it waits until something reads the receiver.
  const madeOn = once(() => {
    const from = cameFrom(receiver);
    return {
      // The facts give a route on `keep(b).r` to every router `keep` is passed.
      isShared: from === "lost",
      at: receiver === null ? null : nameAtRead(receiver, file, names, db),
      madeAt: settled(receiver, from),
    };
  });
  const isFieldReplaced = ({ node, value }: ReadAt): boolean => {
    const field = node === null ? null : fieldBehind(node);
    return (
      field !== null &&
      whenUsed.isReceiverReplaced(field, fileWritten(value, file.path))
    );
  };
  const isMisread = (node: GoNode): boolean =>
    isMisreadByFacts(node) ||
    whenUsed.isReplaced(fieldBehind(node) ?? node, file.path);
  const asWritten = (): ValueOps | null => {
    const value = ops.receiverValue?.() ?? null;
    return value === null || receiver === null
      ? value
      : asBuilt({ node: receiver, value }, file.path, whenUsed);
  };
  const receiverRead = (): CallOps | null => {
    const { at, madeAt } = madeOn();
    if (madeAt !== null || at !== null) {
      return madeAt?.value.asCall?.({ follow: "namesAndFields" }) ?? null;
    }
    return (
      ops.receiver() ??
      asWritten()?.asCall?.({ follow: "namesAndFields" }) ??
      null
    );
  };
  const receiverCallsRead = (): readonly CallOps[] => {
    const { at, madeAt } = madeOn();
    if (at === null && madeAt === null) {
      return ops.receiverCalls?.() ?? [];
    }
    return madeAt === null && at !== null
      ? at.values.flatMap(
          ({ value }) => value.asCall?.({ follow: "namesAndFields" }) ?? [],
        )
      : [];
  };
  const receiverValueRead = (): ValueOps | null => {
    const { at, madeAt } = madeOn();
    if (madeAt !== null) {
      return madeAt.value;
    }
    return at === null ? asWritten() : (ops.receiverValue?.() ?? null);
  };
  const argumentRead = (position: number): ValueOps | null => {
    const node = argumentsOf(call)[position];
    const value = ops.valueAt(position);
    const known = settled(node);
    if (node === undefined || value === null) {
      return known?.value ?? value;
    }
    const bare = peelParens(node);
    if (known !== null) {
      if (!isFieldReplaced(known)) {
        return known.value;
      }
      readsAt.set(known.value, bare);
      return Object.assign(known.value, NO_PARAMETER, NO_ONE_VALUE);
    }
    const here = asReadHere({ node: bare, value }, file.path, whenUsed, db);
    if (!isMisread(bare)) {
      return asBuilt(here, file.path, whenUsed);
    }
    readsAt.set(here.value, bare);
    return Object.assign(here.value, NO_ONE_VALUE);
  };
  const settledCall = Object.create(ops, {
    receiver: { value: receiverRead },
    receiverCalls: { value: receiverCallsRead },
    receiverValue: { value: receiverValueRead },
    valueAt: { value: argumentRead },
  }) as CallOps;
  if (receiver === null) {
    return settledCall;
  }
  const isLost = (): boolean => {
    const { isShared, madeAt } = madeOn();
    if (isShared || madeAt !== null) {
      return isShared || (madeAt !== null && isFieldReplaced(madeAt));
    }
    return (
      isMisreadByFacts(receiver) ||
      whenUsed.isBuiltUnread(receiver, file.path) ||
      whenUsed.isReceiverReplaced(fieldBehind(receiver) ?? receiver, file.path)
    );
  };
  return withReceiverLost(settledCall, () =>
    isLost() ? unreadHere(receiver, file.path, db) : null,
  );
}

/** A field's value, read as what a struct literal gives the field when the facts have no call for it. They don't follow a literal into another method. */
function asBuilt(
  { node, value }: ReadAt,
  file: string,
  whenUsed: WhenUsed,
): ValueOps {
  const read = value.asCall?.bind(value);
  if (node?.type !== "selector_expression" || read === undefined) {
    return value;
  }
  const asCall: ValueOps["asCall"] = (how) => {
    const settled = read(how);
    if (how === undefined || how.follow === "names") {
      return settled;
    }
    const at = fileWritten(value, file);
    if (settled !== null) {
      return whenUsed.isBuiltUnread(node, at) ? null : settled;
    }
    const given = whenUsed.builtWith(node, at);
    return given === null
      ? null
      : (asBuilt(given, at, whenUsed).asCall?.(how) ?? null);
  };
  return Object.assign(value, { asCall });
}

/** The call with nothing read off its receiver when `lost` gives a value. Asked only once something reads the receiver, since most calls in a program aren't on a router. */
function withReceiverLost(ops: CallOps, lost: () => ValueOps | null): CallOps {
  return Object.create(ops, {
    receiver: {
      value: () => {
        const made = ops.receiver();
        return made === null || lost() === null ? made : null;
      },
    },
    receiverCalls: {
      value: () => {
        const made = ops.receiverCalls?.() ?? [];
        return made.length === 0 || lost() === null ? made : [];
      },
    },
    receiverValue: { value: () => lost() ?? ops.receiverValue?.() ?? null },
  }) as CallOps;
}

/** A name read as something suss can't say, by the key of the read, which the facts have nothing for. */
function unreadHere(node: GoNode, file: string, db: Database): ValueOps {
  const value = factValueOps(nodeKey(file, node), factSourceOf(db));
  return Object.assign(value, NO_PARAMETER, UNREAD, NO_ONE_VALUE);
}
