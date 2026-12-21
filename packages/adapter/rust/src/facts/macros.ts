/**
 * States the facts of one Rust file's expressions, macro calls and
 * attributes, and walks into what a macro's tokens are read as.
 *
 * A macro call read as an argument list is a call of the macro's path
 * with the macro's arguments, and `name = value` is a keyword argument.
 * `format!`'s format string gives the parts and holes of a template, as
 * a template literal does. `vec!` is the list it builds, and `json!` the
 * object or list its JSON body writes. A macro read as items has its
 * expressions read here. An attribute is a decorator of the item it is
 * on, and each trait a `derive` lists is one too. The names written in a
 * macro's tokens don't get name facts yet.
 */

import { addEntryRows, addTemplateRows, VALUE_ENTRY } from "@suss/resolution";

import { attributedItem, attributesIn } from "../macros/attributes.js";
import { formatPieces } from "../macros/format.js";
import { macroPathOf, readMacro } from "../macros/forms.js";
import { readJson } from "../macros/json.js";
import { reparse } from "../macros/reparse.js";
import { fileStart, nodeKey, valueKeyOf } from "./keys.js";
import { LITERAL_TYPES, stringLiteralValue } from "./literals.js";
import {
  emitArray,
  emitWrittenValue,
  rowsOf,
  stateCall,
  VALUE_VISITORS,
  valuesIn,
} from "./values.js";

import type { Database } from "@suss/datalog";
import type { TemplatePiece, WrittenEntry } from "@suss/resolution";
import type {
  AttributeReading,
  WrittenAttribute,
} from "../macros/attributes.js";
import type { FormatHole } from "../macros/format.js";
import type {
  MacroDeclaration,
  MacroReading,
  StandardMacro,
} from "../macros/forms.js";
import type { JsonValue } from "../macros/json.js";
import type { RustNode } from "../parser.js";
import type { FileMacroTargets } from "./macroTargets.js";
import type { CallArguments, ExpressionContext, MacroRead } from "./values.js";

/** The nodes whose children are not expressions of the file: tokens, and what the macro and attribute readers read themselves. */
const LEFT_TO_READERS: ReadonlySet<string> = new Set([
  "token_tree",
  "macro_definition",
  "macro_invocation",
  "attribute_item",
  "inner_attribute_item",
]);

type Visitor = (ctx: ExpressionContext, node: RustNode) => void;

const VISITORS: Readonly<Record<string, Visitor>> = {
  ...VALUE_VISITORS,
  macro_invocation: emitMacro,
  attribute_item: emitAttributes,
};

/** Visits a tree's nodes in source order, a parse of a macro's tokens included. */
function walk(ctx: ExpressionContext, root: RustNode): void {
  const stack: RustNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    VISITORS[node.type]?.(ctx, node);
    if (LEFT_TO_READERS.has(node.type)) {
      continue;
    }
    const children = node.namedChildren;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined) {
        stack.push(child);
      }
    }
  }
}

/** Walks a node of a macro's tokens parsed again, and keeps it for the name walk. */
function walkReparsed(ctx: ExpressionContext, node: RustNode): void {
  ctx.reparsed.push(node);
  walk(ctx, node);
}

/** A call's arguments, with `name = value` written in a macro or an attribute as a keyword argument. */
function macroArguments(call: RustNode): CallArguments {
  const positional: RustNode[] = [];
  const keyword: (readonly [string, RustNode])[] = [];
  for (const argument of valuesIn(call.childForFieldName("arguments"))) {
    const name = argument.childForFieldName("left");
    const value = argument.childForFieldName("right");
    if (
      argument.type === "assignment_expression" &&
      name?.type === "identifier" &&
      value !== null
    ) {
      keyword.push([name.text, value]);
      continue;
    }
    positional.push(argument);
  }
  return { positional, keyword };
}

/** The callee key of a macro call: its path, read the way a name is. */
function macroCallee(ctx: ExpressionContext, invocation: RustNode): string {
  const path = invocation.childForFieldName("macro");
  return nodeKey(ctx.path, path ?? invocation);
}

/**
 * The key a format string's `{name}` reads when no argument is written
 * under that name: the variable of that name, read where the macro is
 * called. The name is parsed at its place in the string so it has a node.
 * A string with an escape before the name is left unread.
 */
function capturedKey(
  ctx: ExpressionContext,
  format: RustNode,
  hole: Extract<FormatHole, { kind: "name" }>,
): string | null {
  const quote = format.text.indexOf('"');
  if (!format.text.slice(quote + 1).startsWith(hole.name, hole.at)) {
    return null;
  }
  const root = reparse(
    { text: hole.name, at: fileStart(format) + quote + 1 + hole.at },
    { before: "", after: ";" },
    format,
  );
  const name = root.namedChildren[0]?.namedChildren[0];
  if (name?.type !== "identifier") {
    return null;
  }
  ctx.reparsed.push(name);
  return nodeKey(ctx.path, name);
}

/** The key of the value one `{..}` writes, or null when it isn't written as this reader reads. */
function holeKey(
  ctx: ExpressionContext,
  format: RustNode,
  hole: FormatHole,
  argument: RustNode | undefined,
): string | null {
  if (argument !== undefined) {
    return valueKeyOf(ctx.path, argument);
  }
  return hole.kind === "name" ? capturedKey(ctx, format, hole) : null;
}

/** The keys of the values each `{..}` writes, or null when one of them isn't read. */
function holeKeys(
  ctx: ExpressionContext,
  format: RustNode,
  holes: readonly FormatHole[],
  args: CallArguments,
): string[] | null {
  const named = new Map(args.keyword);
  const positional = args.positional.slice(1);
  let next = 0;
  const keys: string[] = [];
  for (const hole of holes) {
    const argument =
      hole.kind === "name"
        ? named.get(hole.name)
        : positional[hole.kind === "index" ? hole.index : next];
    next += hole.kind === "next" ? 1 : 0;
    const key = holeKey(ctx, format, hole, argument);
    if (key === null) {
      return null;
    }
    keys.push(key);
  }
  return keys;
}

/** The template `format!("/users/{id}")` writes, with each hole the value of what it reads. */
function formatTemplate(
  ctx: ExpressionContext,
  args: CallArguments,
): TemplatePiece[] | null {
  const [format] = args.positional;
  const text = format === undefined ? null : stringLiteralValue(format);
  const pieces = text === null ? null : formatPieces(text);
  if (format === undefined || pieces === null) {
    return null;
  }
  const holes = pieces.flatMap((piece) =>
    "hole" in piece ? [piece.hole] : [],
  );
  const keys = holeKeys(ctx, format, holes, args);
  if (keys === null) {
    return null;
  }
  let at = 0;
  return pieces.map((piece) => {
    if ("text" in piece) {
      return piece;
    }
    const hole = keys[at] as string;
    at += 1;
    return { hole };
  });
}

/** `concat!("a", x, 1)` writes each literal as text and each other value as a hole. */
function joinedTemplate(
  ctx: ExpressionContext,
  args: CallArguments,
): TemplatePiece[] {
  return args.positional.map((argument) => {
    const text = LITERAL_TYPES.has(argument.type)
      ? (stringLiteralValue(argument) ?? argument.text)
      : null;
    return text === null ? { hole: valueKeyOf(ctx.path, argument) } : { text };
  });
}

/** The template a standard library macro's value is, for the macros whose value is text. */
function templateOf(
  ctx: ExpressionContext,
  standard: StandardMacro | null,
  args: CallArguments,
): TemplatePiece[] | null {
  if (standard?.joins === true) {
    return joinedTemplate(ctx, args);
  }
  return standard?.formatsAt === undefined
    ? null
    : formatTemplate(ctx, {
        positional: args.positional.slice(standard.formatsAt),
        keyword: args.keyword,
      });
}

/** A key a JSON object writes out as a string. */
function writtenJsonKey(tokens: readonly RustNode[]): string | null {
  const [only, ...rest] = tokens;
  return only === undefined || rest.length > 0
    ? null
    : stringLiteralValue(only);
}

/**
 * The key of a value a JSON body writes as Rust. A literal written as one
 * token is that token. Anything else, a lone name included, is parsed on
 * its own so the name walk can read it, and its facts are stated by
 * walking it.
 */
function jsonExpressionKey(
  ctx: ExpressionContext,
  tokens: readonly RustNode[],
  invocation: RustNode,
): string | null {
  const [first, ...rest] = tokens;
  const last = tokens.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }

  if (rest.length === 0 && LITERAL_TYPES.has(first.type)) {
    emitWrittenValue(ctx, first);
    return valueKeyOf(ctx.path, first);
  }
  const root = reparse(
    {
      text: first.tree.source.slice(first.startIndex, last.endIndex),
      at: fileStart(first),
    },
    { before: "f(", after: ");" },
    invocation,
  );
  const call = root.namedChildren[0]?.namedChildren[0] ?? null;
  const [argument, ...others] = valuesIn(
    call?.childForFieldName("arguments") ?? null,
  );
  if (root.hasError || argument === undefined || others.length > 0) {
    return null;
  }
  walkReparsed(ctx, argument);
  return valueKeyOf(ctx.path, argument);
}

/** The keys of the values, or null when one of them wasn't read. */
function everyKey(keys: readonly (string | null)[]): string[] | null {
  const read = keys.filter((key): key is string => key !== null);
  return read.length === keys.length ? read : null;
}

/** A JSON object or list with each value under its written key or its position. */
function emitJsonCollection(
  ctx: ExpressionContext,
  key: string,
  held: readonly { name: string | null; value: string }[],
): void {
  const { db } = ctx;
  db.add("objectValue", [key]);
  const entries: WrittenEntry[] = held.map(({ name, value }) => {
    if (name !== null) {
      db.add("holdsProperty", [key, name, value]);
    }
    return { key: value, form: VALUE_ENTRY };
  });
  addEntryRows(rowsOf(ctx), key, entries);
}

type JsonEmitters = {
  readonly [K in JsonValue["kind"]]: (
    ctx: ExpressionContext,
    value: Extract<JsonValue, { kind: K }>,
    key: string | null,
    invocation: RustNode,
  ) => string | null;
};

/** A key the program works out, `[k]: v`, puts the value under the key that expression gives. */
function emitComputedKey(
  ctx: ExpressionContext,
  key: string,
  position: number,
  tokens: readonly RustNode[],
  value: string,
  invocation: RustNode,
): boolean {
  const computed = jsonExpressionKey(ctx, tokens, invocation);
  if (computed === null) {
    return false;
  }
  ctx.db.add("holdsUnderKey", [key, value]);
  ctx.db.add("computedKeyAt", [key, String(position), computed]);
  return true;
}

const JSON_EMITTERS: JsonEmitters = {
  object: (ctx, value, given, invocation) => {
    const key = given ?? nodeKey(ctx.path, value.tree);
    const values = everyKey(
      value.entries.map((entry) =>
        emitJson(ctx, entry.value, null, invocation),
      ),
    );
    if (values === null) {
      return null;
    }
    const names = value.entries.map((entry) => writtenJsonKey(entry.key));
    const computed = value.entries.every(
      (entry, position) =>
        names[position] !== null ||
        emitComputedKey(
          ctx,
          key,
          position,
          entry.key,
          values[position] as string,
          invocation,
        ),
    );
    if (!computed) {
      return null;
    }
    emitJsonCollection(
      ctx,
      key,
      values.map((held, position) => ({
        name: names[position] ?? null,
        value: held,
      })),
    );
    return key;
  },
  array: (ctx, value, given, invocation) => {
    const key = given ?? nodeKey(ctx.path, value.tree);
    const items = everyKey(
      value.items.map((item) => emitJson(ctx, item, null, invocation)),
    );
    if (items === null) {
      return null;
    }
    emitJsonCollection(
      ctx,
      key,
      items.map((item, position) => ({ name: String(position), value: item })),
    );
    return key;
  },
  null: (ctx, value) => {
    emitWrittenValue(ctx, value.token);
    return nodeKey(ctx.path, value.token);
  },
  expression: (ctx, value, _given, invocation) =>
    jsonExpressionKey(ctx, value.tokens, invocation),
};

/** The facts of one JSON value, and its key, or null when a part of it doesn't parse. */
function emitJson(
  ctx: ExpressionContext,
  value: JsonValue,
  key: string | null,
  invocation: RustNode,
): string | null {
  const emit = JSON_EMITTERS[value.kind] as (
    ctx: ExpressionContext,
    value: JsonValue,
    key: string | null,
    invocation: RustNode,
  ) => string | null;
  return emit(ctx, value, key, invocation);
}

/** How a macro call came out: the form it was read in, or why it was left unread. */
type Emitted =
  | { readonly form: Exclude<MacroRead["form"], "opaque" | "attribute"> }
  | { readonly form: "opaque"; readonly reason: string };

type FormEmitters = {
  readonly [K in MacroReading["form"]]: (
    ctx: ExpressionContext,
    invocation: RustNode,
    reading: Extract<MacroReading, { form: K }>,
  ) => Emitted;
};

const FORM_EMITTERS: FormEmitters = {
  argumentList: (ctx, invocation, { call, standard, slots }) => {
    const args = macroArguments(call);
    const key = stateCall(ctx, invocation, macroCallee(ctx, invocation), args);
    const template = templateOf(ctx, standard, args);
    if (template !== null) {
      addTemplateRows(rowsOf(ctx), key, template);
    }
    walk(ctx, call.childForFieldName("arguments") ?? call);
    // The name walk reads only a keyword argument's value. The `leg` in
    // `leg = ..` says which argument it is, and writes to no local.
    ctx.reparsed.push(
      ...args.positional,
      ...args.keyword.map(([, value]) => value),
      ...slots,
    );
    return { form: "argumentList" };
  },
  list: (ctx, invocation, { list }) => {
    for (const element of list.namedChildren) {
      walkReparsed(ctx, element);
    }

    emitArray(ctx, list, nodeKey(ctx.path, invocation));
    return { form: "list" };
  },
  /**
   * A body whose top is an object or a list is keyed on the macro call,
   * which gives it as its value. Any other top is a written value whose
   * expression is read, with nothing stated about how the two relate.
   */
  jsonBody: (ctx, invocation, { tokens }) => {
    const value = readJson(tokens);
    const key = nodeKey(ctx.path, invocation);
    const collection = value?.kind === "object" || value?.kind === "array";
    const read =
      value === null
        ? null
        : emitJson(ctx, value, collection ? key : null, invocation);
    if (read === null) {
      return {
        form: "opaque",
        reason: "a part of its JSON body doesn't parse",
      };
    }

    if (!collection) {
      ctx.db.add("writtenValue", [key]);
    }
    return { form: "jsonBody" };
  },
  items: (ctx, _invocation, { items }) => {
    for (const item of items) {
      walkReparsed(ctx, item);
    }
    return { form: "items" };
  },
  opaque: (_ctx, _invocation, { reason }) => ({ form: "opaque", reason }),
};

/** A macro call, read in its form. One left unread is a written value with nothing more stated about it. */
function emitMacro(ctx: ExpressionContext, invocation: RustNode): void {
  const reading = readMacro(
    invocation,
    ctx.macros,
    ctx.macroTargets?.targetOf(invocation),
  );
  const emit = FORM_EMITTERS[reading.form] as (
    ctx: ExpressionContext,
    invocation: RustNode,
    reading: MacroReading,
  ) => Emitted;
  const emitted = emit(ctx, invocation, reading);
  const key = nodeKey(ctx.path, invocation);
  if (emitted.form === "opaque") {
    ctx.db.add("writtenValue", [key]);
  }
  ctx.read.push({
    of: "macro",
    key,
    path: macroPathOf(invocation),
    ...emitted,
  });
}

/** The traits a `derive` lists, each a decorator of the item. */
function emitDerived(
  ctx: ExpressionContext,
  item: string,
  call: RustNode,
): void {
  for (const derived of valuesIn(call.childForFieldName("arguments"))) {
    ctx.db.add("decoratedWith", [item, valueKeyOf(ctx.path, derived)]);
  }
}

type AttributeEmitters = {
  readonly [K in AttributeReading["kind"]]: (
    ctx: ExpressionContext,
    item: string,
    attribute: WrittenAttribute,
    reading: Extract<AttributeReading, { kind: K }>,
  ) => void;
};

const ATTRIBUTE_EMITTERS: AttributeEmitters = {
  call: (ctx, item, attribute, { call }) => {
    if (attribute.path === "derive") {
      emitDerived(ctx, item, call);
      return;
    }
    const callee = call.childForFieldName("function");
    const key = stateCall(
      ctx,
      call,
      callee === null ? nodeKey(ctx.path, call) : valueKeyOf(ctx.path, callee),
      macroArguments(call),
    );
    ctx.db.add("decoratedWith", [item, key]);
    walk(ctx, call.childForFieldName("arguments") ?? call);
  },
  path: (ctx, item, _attribute, { path }) => {
    ctx.db.add("decoratedWith", [item, valueKeyOf(ctx.path, path)]);
  },
  assigned: () => {},
  /** Still a decorator, a written value with nothing more stated about it. */
  opaque: (ctx, item, attribute) => {
    const key = nodeKey(ctx.path, attribute.written);
    ctx.db.add("writtenValue", [key]);
    ctx.db.add("decoratedWith", [item, key]);
  },
};

/** The attributes that are no decorator: a build's configuration, which the module reader reads. */
const CONFIGURATION: ReadonlySet<string> = new Set(["cfg"]);

/** Each attribute of an `attribute_item` is a decorator of the item it is written on, in source order. */
function emitAttributes(ctx: ExpressionContext, written: RustNode): void {
  const item = attributedItem(written);
  if (item === null) {
    return;
  }
  const itemKey = nodeKey(ctx.path, item);
  for (const attribute of attributesIn(written)) {
    const { reading } = attribute;
    if (CONFIGURATION.has(attribute.path) || reading.kind === "assigned") {
      continue;
    }
    const emit = ATTRIBUTE_EMITTERS[reading.kind] as (
      ctx: ExpressionContext,
      item: string,
      attribute: WrittenAttribute,
      reading: AttributeReading,
    ) => void;
    emit(ctx, itemKey, attribute, reading);
    ctx.read.push({
      of: "attribute",
      key: nodeKey(ctx.path, written),
      path: attribute.path,
      ...(reading.kind === "opaque"
        ? { form: "opaque", reason: reading.reason }
        : { form: "attribute" }),
    });
  }
}

/** What stating one file's expression facts needs. */
export interface FileExpressions {
  readonly db: Database;
  readonly path: string;
  readonly root: RustNode;
  /** Whether the whole file is test code. */
  readonly inTests: boolean;
  /** The macros the packs say how to read. */
  readonly macros: readonly MacroDeclaration[];
  /** What each macro call goes to, when the name reader has the project to follow its path in. */
  readonly macroTargets?: FileMacroTargets;
}

export interface ExpressionFacts {
  /** Each macro call and attribute of the file, and the form it was read in or why it was left unread. */
  readonly macros: readonly MacroRead[];
  /**
   * Each expression or item of a macro's tokens that was parsed again and
   * read, in source order. Their names are read by walking each one with
   * the name visitors. An attribute's arguments are left out, since they
   * are written for the attribute's macro rather than read as code.
   */
  readonly reparsed: readonly RustNode[];
}

/**
 * States the facts of one file's expressions, macro calls and attributes.
 * Load the grammar first, since macro tokens are parsed again without
 * waiting.
 */
export function emitExpressionFacts(file: FileExpressions): ExpressionFacts {
  const read: MacroRead[] = [];
  const reparsed: RustNode[] = [];
  walk({ ...file, read, reparsed }, file.root);
  return { macros: read, reparsed };
}
