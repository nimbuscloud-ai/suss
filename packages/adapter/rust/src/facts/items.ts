/**
 * The facts about what Rust declares: functions and closures with their
 * parameters, structs, enums and unions with their fields and variants,
 * traits, impl blocks, constants, statics, type aliases, `mod` and `use`
 * declarations, and what each module exports.
 *
 * An impl block puts its methods on the type it is for, from any file of
 * the crate, and a trait impl makes the type extend the trait. A method
 * from an impl compiled only for tests is left off a type that has a
 * method of that name in other code, so a call in normal code never
 * reaches the test one. Every item a module declares is exported,
 * private ones too, because a child module can read its parent's private
 * items. A test declaration is exported only to the module's test view.
 */

import {
  boundName,
  identifierName,
  itemReach,
  pathSegments,
  useReach,
} from "../modules.js";
import { nodeKey, valueKeyOf } from "./keys.js";
import {
  bindingsIn,
  importOutside,
  instanceTypeKey,
  isPublic,
  isWithin,
  localNamed,
  moduleKeyOf,
  NAMED_TYPES,
  outsidePath,
  selfDeclarationOf,
  selfTypeOf,
  testViewOf,
  typeNameNode,
  useFrom,
  variantsOf,
  viewSeenBy,
} from "./names.js";
import { isWrappingVariant } from "./values.js";
import { patternPositions, variantField, writtenVariant } from "./variants.js";

import type { Database } from "@suss/datalog";
import type {
  OneUseTarget,
  Reach,
  Reader,
  RustModule,
  UsePath,
} from "../modules.js";
import type { RustNode } from "../parser.js";
import type { DeclaredItem, Found, RustFactContext } from "./names.js";

/** The key test code or other code reads a declaration through, in the module that declares it. */
function declarationView(
  module: RustModule,
  reach: Reach,
  testFile: boolean,
): string {
  const key = moduleKeyOf(module);
  return reach.testOnly || testFile ? testViewOf(key) : key;
}

/** Every item a module declares, exported under its name, and its test view, which sees all the module does. */
export function emitModuleItems(
  db: Database,
  module: RustModule,
  testFile: boolean,
): void {
  const key = moduleKeyOf(module);
  db.add("reExportsAll", [testViewOf(key), key]);
  for (const [name, items] of module.items) {
    for (const item of items) {
      const view = declarationView(module, itemReach(module, item), testFile);
      db.add("exportsAs", [view, name, nodeKey(module.file, item.node)]);
    }
  }
}

/** Whether a `use` is at the top of its module, where its names are the module's. */
function isModuleLevel(declaration: RustNode): boolean {
  const parent = declaration.parent;
  return (
    parent === null ||
    parent.type === "source_file" ||
    (parent.type === "declaration_list" && parent.parent?.type === "mod_item")
  );
}

/**
 * What one name a `use` brings in refers to, keyed on the node that
 * declares it, in each module the declaration is in. A module-level one
 * is the module's too: `pub use` re-exports what it imports, any other
 * `use` exports the name it binds, and a glob re-exports all of a
 * module's names.
 */
export function emitUse(
  ctx: RustFactContext,
  declaration: RustNode,
  use: UsePath,
): void {
  const key = nodeKey(ctx.file.path, use.node);
  const moduleLevel = isModuleLevel(declaration);
  for (const reader of ctx.places.readersAt(declaration)) {
    const module = reader.module;
    const view = declarationView(
      module,
      useReach(module, use),
      ctx.file.testCode !== null,
    );
    for (const target of ctx.paths.resolve(useFrom(reader, use), module)) {
      if (use.glob) {
        emitGlob(ctx, { reader, view, use, moduleLevel }, target);
        continue;
      }

      emitUseTarget(ctx, key, reader, target);
      if (moduleLevel) {
        emitUseExport(ctx.db, { view, key, use }, reader, target);
      }
    }
  }
}

/** What the name a `use` binds is: a module, a name off a module, an enum's variant, or an outside crate's path. */
function emitUseTarget(
  ctx: RustFactContext,
  key: string,
  reader: Reader,
  target: OneUseTarget,
): void {
  const { db } = ctx;
  const outside = outsidePath(target);
  if (outside !== null) {
    const name = target.rest.at(-1);
    const module = outsidePath({ ...target, rest: target.rest.slice(0, -1) });
    if (name !== undefined && module !== null) {
      importOutside(ctx, key, module, name);
      return;
    }
    importOutside(ctx, key, outside, "*");
    return;
  }

  if (target.kind !== "module") {
    return;
  }
  const [name, variant] = target.rest;
  if (name === undefined) {
    db.add("imports", [key, viewSeenBy(target.module, reader.testOnly), "*"]);
    return;
  }

  if (variant === undefined) {
    db.add("imports", [key, viewSeenBy(target.module, reader.testOnly), name]);
    return;
  }
  const enumTarget = { ...target, rest: [name] };
  for (const declared of ctx.paths.itemsAt(reader, enumTarget)) {
    const found = variantsOf(declared.item).get(variant);
    if (found !== undefined && target.rest.length === 2) {
      db.add("binds", [key, nodeKey(declared.file, found)]);
    }
  }
}

/** `pub use x::y` re-exports y, and any other `use` exports the name it binds as the import it is. */
function emitUseExport(
  db: Database,
  bound: { view: string; key: string; use: UsePath },
  reader: Reader,
  target: OneUseTarget,
): void {
  const { view, key, use } = bound;
  const name = use.alias ?? use.segments.at(-1);
  if (name === undefined || name === "_") {
    return;
  }
  const imported = target.rest.at(-1);
  const reExported =
    use.visibility !== null &&
    imported !== undefined &&
    target.rest.length >= 1;
  if (reExported && target.kind === "module" && target.rest.length === 1) {
    db.add("reExports", [
      view,
      name,
      viewSeenBy(target.module, reader.testOnly),
      imported,
    ]);
    return;
  }

  const outside = outsidePath({ ...target, rest: target.rest.slice(0, -1) });
  if (reExported && outside !== null) {
    db.add("reExports", [view, name, outside, imported]);
    return;
  }
  db.add("exportsAs", [view, name, key]);
}

/** A `use x::*` as one module reads it. */
interface GlobUse {
  readonly reader: Reader;
  readonly view: string;
  readonly use: UsePath;
  readonly moduleLevel: boolean;
}

/**
 * The names a module lists itself, which win over a glob's: its items, its
 * child modules and what its `use` declarations bind. One behind a `cfg`
 * the glob isn't behind is left out, since a build without it takes the
 * glob's name.
 */
function namesOverGlob(
  ctx: RustFactContext,
  { reader, use }: GlobUse,
  target: OneUseTarget,
): string[] {
  const { module } = reader;
  const around = new Set(
    useReach(module, use).predicates.map((one) => JSON.stringify(one)),
  );
  const wins = (reach: Reach): boolean =>
    (reader.testOnly || !reach.testOnly) &&
    reach.predicates.every((one) => around.has(JSON.stringify(one)));

  const own = new Map<string, Found[]>();
  const note = (name: string, found: Found): void => {
    own.set(name, [...(own.get(name) ?? []), found]);
  };
  for (const [name, items] of module.items) {
    for (const item of items) {
      if (wins(itemReach(module, item))) {
        const key = nodeKey(module.file, item.node);
        note(name, { kind: "item", key, module, item });
      }
    }
  }
  for (const one of module.uses) {
    const name = boundName(one);
    if (name !== null && wins(useReach(module, one))) {
      const key = nodeKey(module.file, one.node);
      note(name, { kind: "use", key, module, use: one });
    }
  }
  const replaced = [...own].flatMap(([name, declared]) =>
    ctx.paths.replacesGlobbed(reader, declared, target, name) ? [name] : [],
  );
  const modules = [...module.children].flatMap(([name, children]) =>
    children.some(wins) && ctx.paths.bringsOnlyModule(reader, target, name)
      ? [name]
      : [],
  );
  return [...replaced, ...modules];
}

/** The names a module declares with no `pub` on any of them, which only code inside it can read. */
function namesKeptPrivate(module: RustModule): string[] {
  const shown = new Map<string, boolean>();
  const note = (name: string, open: boolean): void => {
    shown.set(name, open || shown.get(name) === true);
  };
  for (const [name, items] of module.items) {
    note(
      name,
      items.some((item) => isPublic(item.node)),
    );
  }
  for (const use of module.uses) {
    const name = boundName(use);
    if (name !== null) {
      note(name, use.visibility !== null);
    }
  }
  return [...shown].flatMap(([name, open]) => (open ? [] : [name]));
}

/** The glob's view forwards the names of the module it reads, less the ones a glob doesn't bring in. */
function emitForwarded(
  ctx: RustFactContext,
  glob: GlobUse,
  target: Extract<OneUseTarget, { kind: "module" }>,
): void {
  const { reader, view } = glob;
  const from = viewSeenBy(target.module, reader.testOnly);
  const kept = isWithin(reader.module, target.module)
    ? []
    : namesKeptPrivate(target.module);
  const left = new Set([...namesOverGlob(ctx, glob, target), ...kept]);
  for (const name of left) {
    ctx.db.add("exportsOver", [view, name, from]);
  }
  ctx.db.add("reExportsAll", [view, from]);
}

/** A glob of an enum exports each variant, less a name the module lists itself. */
function emitVariantsForwarded(
  ctx: RustFactContext,
  glob: GlobUse,
  target: OneUseTarget,
): void {
  const own = new Set(namesOverGlob(ctx, glob, target));
  for (const { file, item } of ctx.paths.itemsAt(glob.reader, target)) {
    for (const [name, variant] of variantsOf(item)) {
      if (!own.has(name)) {
        ctx.db.add("exportsAs", [glob.view, name, nodeKey(file, variant)]);
      }
    }
  }
}

/** A module-level glob re-exports all of the module it reads, to its test view as test code sees it too. */
function emitGlob(
  ctx: RustFactContext,
  glob: GlobUse,
  target: OneUseTarget,
): void {
  const { reader, view, moduleLevel } = glob;
  const outside = outsidePath(target);
  if (outside !== null) {
    ctx.db.add("importsModule", [ctx.file.path, outside]);
  }

  if (!moduleLevel) {
    return;
  }

  if (outside !== null) {
    ctx.db.add("reExportsAll", [view, outside]);
    return;
  }

  if (target.kind !== "module") {
    return;
  }

  if (target.rest.length > 0) {
    emitVariantsForwarded(ctx, glob, target);
    return;
  }
  emitForwarded(ctx, glob, target);
  const testView = testViewOf(moduleKeyOf(reader.module));
  if (view !== testView) {
    const inTests = { ...reader, testOnly: true };
    emitForwarded(ctx, { ...glob, reader: inTests, view: testView }, target);
  }
}

/** `mod x;` and `mod x { .. }` export the module, and the declaration is the whole module, read as a namespace. */
export function emitMod(ctx: RustFactContext, item: RustNode): void {
  const name = identifierName(item.childForFieldName("name")?.text ?? "");
  const key = nodeKey(ctx.file.path, item);
  const around = item.parent ?? item;
  for (const reader of ctx.places.readersAt(around)) {
    const children = (reader.module.children.get(name) ?? []).filter(
      (child) => child.start === null || child.start === item.startIndex,
    );
    for (const child of children) {
      const view = viewSeenBy(reader.module, child.testOnly);
      ctx.db.add("exportsAs", [view, name, key]);
      ctx.db.add("imports", [key, viewSeenBy(child, reader.testOnly), "*"]);
    }
  }
}

/** The parameters a function or a closure takes, other than `self`, in order. */
function emitParameters(
  ctx: RustFactContext,
  fnKey: string,
  parameters: readonly RustNode[],
  body: RustNode | null,
): number {
  let position = 0;
  for (const parameter of parameters) {
    if (
      parameter.type === "self_parameter" ||
      parameter.type === "attribute_item"
    ) {
      continue;
    }
    const pattern =
      parameter.type === "parameter"
        ? parameter.childForFieldName("pattern")
        : parameter;
    const type =
      parameter.type === "parameter"
        ? parameter.childForFieldName("type")
        : null;
    if (pattern !== null) {
      emitParameter(ctx, { fnKey, position, pattern, type, body });
    }
    position += 1;
  }
  return position;
}

function emitParameter(
  ctx: RustFactContext,
  parameter: {
    fnKey: string;
    position: number;
    pattern: RustNode;
    type: RustNode | null;
    body: RustNode | null;
  },
): void {
  const { db, file } = ctx;
  const { fnKey, position, pattern, type, body } = parameter;
  const key = nodeKey(file.path, pattern);
  db.add("paramOf", [fnKey, String(position), key]);
  const typeKey = instanceTypeKey(file.path, type);
  if (typeKey !== null) {
    db.add("instanceOf", [key, typeKey]);
  }

  if (pattern.type === "identifier") {
    db.add("paramNamed", [fnKey, pattern.text, key]);
    ctx.writes.given(key, pattern.text, pattern, body);
    return;
  }
  emitPatternValue(ctx, pattern, key);
}

/** A function: its parameters, its `self`, the type it says it returns, and whether it is test code. */
export function emitFunction(ctx: RustFactContext, fn: RustNode): void {
  const { db, file } = ctx;
  const fnKey = nodeKey(file.path, fn);
  db.add("func", [fnKey]);
  if (ctx.places.inTests(fn)) {
    db.add("functionInTests", [fnKey]);
  }
  const parameters = fn.childForFieldName("parameters")?.namedChildren ?? [];
  emitParameters(ctx, fnKey, parameters, fn.childForFieldName("body"));
  emitSelfParameter(ctx, fn, fnKey);
  const returns = instanceTypeKey(
    file.path,
    fn.childForFieldName("return_type"),
  );
  if (returns !== null) {
    db.add("returnsClass", [fnKey, returns]);
  }
}

/** `self` is one of the type the impl is for, or of the trait a default method is written in. */
function emitSelfParameter(
  ctx: RustFactContext,
  fn: RustNode,
  fnKey: string,
): void {
  const body = fn.childForFieldName("body");
  const self = body === null ? null : selfDeclarationOf(body);
  if (self === null) {
    return;
  }
  const { db, file } = ctx;
  const key = nodeKey(file.path, self);
  db.add("selfReceiver", [fnKey, key, "instance"]);
  db.add("paramNamed", [fnKey, "self", key]);
  const type = selfTypeOf(fn);
  if (type !== null) {
    db.add("instanceOf", [key, nodeKey(file.path, type)]);
  }
}

export function emitClosure(ctx: RustFactContext, closure: RustNode): void {
  const { db, file } = ctx;
  const key = nodeKey(file.path, closure);
  db.add("func", [key]);
  if (ctx.places.inTests(closure)) {
    db.add("functionInTests", [key]);
  }
  const parameters =
    closure.childForFieldName("parameters")?.namedChildren ?? [];
  emitParameters(ctx, key, parameters, closure.childForFieldName("body"));
}

/** The value a pattern matches, and the type its path is written with, `Point` or `AppError::Database`, if it has one. */
interface Matched {
  readonly whole: string;
  readonly type: RustNode | null;
}

/**
 * What a part of a pattern is: a field or a position read off the value
 * the whole pattern matches. The path can be a struct or a variant, so
 * the part is read under both names. `Ok`, `Err` and `Some` are variants.
 */
function emitPart(
  ctx: RustFactContext,
  pattern: RustNode,
  { whole, type }: Matched,
  part: string,
): void {
  const key = nodeKey(ctx.file.path, pattern);
  const binding = bindingIn(ctx, pattern);
  if (pattern.type === "identifier" && binding === null) {
    return;
  }
  if (type === null || !isWrappingVariant(type)) {
    ctx.db.add("readsProperty", [key, whole, part]);
  }
  const variant = writtenVariant(type);
  if (variant !== null) {
    ctx.db.add("readsProperty", [key, whole, variantField(variant, part)]);
  }

  if (binding !== null) {
    ctx.writes.given(key, binding.text, binding, null);
    return;
  }
  emitPatternValue(ctx, pattern, key);
}

/** The pattern itself when it is one name it binds, so a later write to the name adds to what the pattern gave it. */
export function bindingIn(
  ctx: RustFactContext,
  pattern: RustNode,
): RustNode | null {
  const named =
    pattern.type === "identifier" ||
    pattern.type === "shorthand_field_identifier";
  return named && bindingsIn(ctx, pattern).length > 0 ? pattern : null;
}

/** The parts of a tuple or a tuple struct pattern, by position. A `_` reads nothing. */
function emitPositions(
  ctx: RustFactContext,
  pattern: RustNode,
  matched: Matched,
): void {
  for (const [index, part] of patternPositions(pattern).entries()) {
    if (part.type !== "_") {
      emitPart(ctx, part, matched, String(index));
    }
  }
}

type PatternValue = (
  ctx: RustFactContext,
  pattern: RustNode,
  value: string,
) => void;

const PASS_ON: PatternValue = (ctx, pattern, value) => {
  for (const inner of pattern.namedChildren) {
    if (inner.fieldName !== "condition") {
      emitPatternValue(ctx, inner, value);
    }
  }
};

/** What a pattern binds, given the key of the value it matches. */
const PATTERN_VALUES: Readonly<Record<string, PatternValue>> = {
  identifier: (ctx, pattern, value) => {
    const key = nodeKey(ctx.file.path, pattern);
    if (key !== value && bindingIn(ctx, pattern) !== null) {
      ctx.db.add("binds", [key, value]);
      ctx.writes.given(key, pattern.text, pattern, null);
    }
  },
  tuple_pattern: (ctx, pattern, value) =>
    emitPositions(ctx, pattern, { whole: value, type: null }),
  tuple_struct_pattern: (ctx, pattern, value) =>
    emitPositions(ctx, pattern, {
      whole: value,
      type: pattern.childForFieldName("type"),
    }),
  struct_pattern: (ctx, pattern, value) => {
    const matched = { whole: value, type: pattern.childForFieldName("type") };
    for (const field of pattern.namedChildren) {
      const name = field.childForFieldName("name");
      if (field.type !== "field_pattern" || name === null) {
        continue;
      }
      emitPart(
        ctx,
        field.childForFieldName("pattern") ?? name,
        matched,
        identifierName(name.text),
      );
    }
  },
  ref_pattern: PASS_ON,
  mut_pattern: PASS_ON,
  reference_pattern: PASS_ON,
  or_pattern: PASS_ON,
  match_pattern: PASS_ON,
  captured_pattern: (ctx, pattern, value) => {
    const [name, inner] = pattern.namedChildren;
    if (name !== undefined) {
      ctx.db.add("binds", [nodeKey(ctx.file.path, name), value]);
    }

    if (inner !== undefined) {
      emitPatternValue(ctx, inner, value);
    }
  },
};

/** States the value of each name a pattern binds, read off the value keyed `value` that the pattern matches. */
export function emitPatternValue(
  ctx: RustFactContext,
  pattern: RustNode,
  value: string,
): void {
  PATTERN_VALUES[pattern.type]?.(ctx, pattern, value);
}

/** `let x = v;` writes v to x, and `let (a, b) = v;` reads each part off v. */
export function emitLet(ctx: RustFactContext, statement: RustNode): void {
  const pattern = statement.childForFieldName("pattern");
  const value = statement.childForFieldName("value");
  if (pattern === null) {
    return;
  }
  const key = nodeKey(ctx.file.path, pattern);
  const typeKey = instanceTypeKey(
    ctx.file.path,
    statement.childForFieldName("type"),
  );
  if (typeKey !== null) {
    ctx.db.add("instanceOf", [key, typeKey]);
  }

  if (pattern.type === "identifier") {
    if (value !== null && bindingsIn(ctx, pattern).length > 0) {
      ctx.writes.write(key, pattern.text, {
        value,
        at: statement,
        list: statement.parent,
        file: ctx.file.path,
      });
    }
    return;
  }

  if (value !== null) {
    emitPatternValue(ctx, pattern, valueKeyOf(ctx.file.path, value));
  }
}

/** `x = v` writes v to the local x, and `x += v` writes a value no fact states. */
export function emitAssignment(
  ctx: RustFactContext,
  assignment: RustNode,
): void {
  const left = assignment.childForFieldName("left");
  if (left?.type !== "identifier") {
    return;
  }
  const right =
    assignment.type === "assignment_expression"
      ? assignment.childForFieldName("right")
      : null;
  const at =
    assignment.parent?.type === "expression_statement"
      ? assignment.parent
      : assignment;
  for (const local of localNamed(ctx, left, left.text) ?? []) {
    if (local.kind === "local") {
      ctx.writes.write(local.key, left.text, {
        value: right,
        at,
        list: null,
        file: ctx.file.path,
      });
    }
  }
}

/** Each arm's pattern matches the value the `match` is on. */
export function emitMatch(ctx: RustFactContext, match: RustNode): void {
  const value = match.childForFieldName("value");
  const arms = match.childForFieldName("body")?.namedChildren ?? [];
  if (value === null) {
    return;
  }
  const valueKey = valueKeyOf(ctx.file.path, value);
  for (const arm of arms) {
    const pattern = arm.childForFieldName("pattern");
    if (arm.type === "match_arm" && pattern !== null) {
      emitPatternValue(ctx, pattern, valueKey);
    }
  }
}

/** `if let` and `while let` match their pattern against the value. */
export function emitLetCondition(
  ctx: RustFactContext,
  condition: RustNode,
): void {
  const pattern = condition.childForFieldName("pattern");
  const value = condition.childForFieldName("value");
  if (pattern !== null && value !== null) {
    emitPatternValue(ctx, pattern, valueKeyOf(ctx.file.path, value));
  }
}

/** A field's own name, for a struct's or a union's field. */
const OWN_NAME = (field: string): string => field;

/**
 * The key each field of a struct, a union or an enum variant is read
 * under, with its written type, stated under the name `stated` gives it.
 * A tuple struct or a tuple variant is called to make one, `Point(1, 2)`,
 * so it is its own constructor, and each positional field is the
 * parameter at its position. A read of `p.0` then reaches the argument.
 */
function emitFields(
  ctx: RustFactContext,
  owner: string,
  body: RustNode | null,
  stated: (field: string) => string = OWN_NAME,
): void {
  const { db, file } = ctx;
  if (body?.type === "field_declaration_list") {
    for (const field of body.namedChildren) {
      const name = field.childForFieldName("name");
      if (field.type !== "field_declaration" || name === null) {
        continue;
      }
      const key = nodeKey(file.path, field);
      db.add("holdsProperty", [owner, stated(identifierName(name.text)), key]);
      const typeKey = instanceTypeKey(
        file.path,
        field.childForFieldName("type"),
      );
      if (typeKey !== null) {
        db.add("instanceOf", [key, typeKey]);
      }
    }
    return;
  }

  const types =
    body?.type === "ordered_field_declaration_list"
      ? body.childrenForFieldName("type")
      : [];
  if (types.length > 0) {
    db.add("initializes", [owner, owner]);
  }
  for (const [position, type] of types.entries()) {
    const key = `${owner}#${position}`;
    db.add("holdsProperty", [owner, stated(String(position)), key]);
    db.add("paramOf", [owner, String(position), key]);
    const typeKey = instanceTypeKey(file.path, type);
    if (typeKey !== null) {
      db.add("instanceOf", [key, typeKey]);
    }
  }
}

export function emitStruct(ctx: RustFactContext, item: RustNode): void {
  const key = nodeKey(ctx.file.path, item);
  emitType(ctx, key, item);
  emitFields(ctx, key, item.childForFieldName("body"));
}

/**
 * A struct, enum or union is an object. One only tests compile is
 * `typeInTests`, so a call in other code never goes through a trait into
 * an impl for it.
 */
function emitType(ctx: RustFactContext, key: string, item: RustNode): void {
  ctx.db.add("objectValue", [key]);
  if (ctx.places.inTests(item)) {
    ctx.db.add("typeInTests", [key]);
  }
}

/** Each variant is a member of the enum, and an object that is one of it, with its own fields under its name. */
export function emitEnum(ctx: RustFactContext, item: RustNode): void {
  const { db, file } = ctx;
  const key = nodeKey(file.path, item);
  emitType(ctx, key, item);
  for (const variant of item.childForFieldName("body")?.namedChildren ?? []) {
    const name = variant.childForFieldName("name");
    if (variant.type !== "enum_variant" || name === null) {
      continue;
    }
    const variantName = identifierName(name.text);
    const variantKey = nodeKey(file.path, variant);
    db.add("holdsProperty", [key, variantName, variantKey]);
    db.add("objectValue", [variantKey]);
    db.add("extends", [variantKey, key]);
    emitFields(ctx, variantKey, variant.childForFieldName("body"), (field) =>
      variantField(variantName, field),
    );
  }
}

/**
 * A trait is an interface type, which the types with an impl block for
 * it implement. It has its methods, a default method's body or a
 * signature alone, and extends the traits it requires.
 */
export function emitTrait(ctx: RustFactContext, item: RustNode): void {
  const { db, file } = ctx;
  const key = nodeKey(file.path, item);
  db.add("objectValue", [key]);
  db.add("interfaceType", [key]);
  for (const member of item.childForFieldName("body")?.namedChildren ?? []) {
    const name = member.childForFieldName("name");
    if (name !== null && MEMBER_TYPES.has(member.type)) {
      db.add("holdsProperty", [
        key,
        identifierName(name.text),
        nodeKey(file.path, member),
      ]);
    }

    // `type Output;` has no type until an impl gives it one, so `Self::Output` comes to the declaration.
    if (member.type === "associated_type") {
      db.add("objectValue", [nodeKey(file.path, member)]);
    }
  }
  for (const bound of item.childForFieldName("bounds")?.namedChildren ?? []) {
    const base = typeNameNode(bound);
    if (base !== null && NAMED_TYPES.has(base.type)) {
      db.add("extends", [key, nodeKey(file.path, base)]);
    }
  }
}

const MEMBER_TYPES: ReadonlySet<string> = new Set([
  "function_item",
  "function_signature_item",
  "const_item",
  "associated_type",
  "type_item",
]);

/** A constant or a static is the value it is written with, and one of its written type. */
export function emitConstant(ctx: RustFactContext, item: RustNode): void {
  const { db, file } = ctx;
  const key = nodeKey(file.path, item);
  const value = item.childForFieldName("value");
  if (value !== null) {
    db.add("binds", [key, valueKeyOf(file.path, value)]);
  }
  const typeKey = instanceTypeKey(file.path, item.childForFieldName("type"));
  if (typeKey !== null) {
    db.add("instanceOf", [key, typeKey]);
  }
}

/** A type alias is the type it is written as, so `type Result<T> = std::result::Result<T, AppError>` reads through to it. */
export function emitTypeAlias(ctx: RustFactContext, item: RustNode): void {
  const key = nodeKey(ctx.file.path, item);
  const target = instanceTypeKey(ctx.file.path, item.childForFieldName("type"));
  // A type with no declaration, such as `u8` or a tuple, leaves the alias as the type reads come to.
  if (target === null) {
    ctx.db.add("objectValue", [key]);
    return;
  }
  ctx.db.add("binds", [key, target]);
}

/** One impl block's members, on one type it is for. */
interface ImplMember {
  readonly name: string;
  readonly key: string;
  readonly inTests: boolean;
}

/**
 * Every impl block of each type the project declares, gathered over all
 * files, since a type's methods can be in any file of its crate. The
 * members are stated once every file is walked.
 */
export class ImplBlocks {
  private readonly members = new Map<string, ImplMember[]>();
  private readonly blocks = new Map<string, Set<string>>();

  add(type: string, block: string, members: readonly ImplMember[]): void {
    this.members.set(type, [...(this.members.get(type) ?? []), ...members]);
    const blocks = this.blocks.get(type) ?? new Set<string>();
    blocks.add(block);
    this.blocks.set(type, blocks);
  }

  /** The impl blocks of each type, by the type's key. */
  byType(): ReadonlyMap<string, readonly string[]> {
    return new Map(
      [...this.blocks].map(([type, blocks]) => [type, [...blocks]]),
    );
  }

  emit(db: Database): void {
    for (const [type, members] of this.members) {
      const inOtherCode = new Set(
        members
          .filter((member) => !member.inTests)
          .map((member) => member.name),
      );
      for (const member of members) {
        if (!member.inTests || !inOtherCode.has(member.name)) {
          db.add("holdsProperty", [type, member.name, member.key]);
        }
      }
    }
  }
}

/** The kinds of item an impl block can be for. */
const IMPLEMENTED_KINDS: ReadonlySet<string> = new Set([
  "struct",
  "enum",
  "union",
  "trait",
]);

/** The items a written type name refers to, through any `use` that leads to them. */
function typeItems(ctx: RustFactContext, type: RustNode): DeclaredItem[] {
  const { segments, absolute } = pathSegments(type);
  if (segments.length > 1) {
    return ctx.places.readersAt(type).flatMap((reader) => {
      const written = {
        segments,
        absolute,
        cfgTest: reader.testOnly,
        predicates: reader.predicates,
      };
      return ctx.paths
        .resolve(written, reader.module)
        .flatMap((target) => ctx.paths.itemsAt(reader, target));
    });
  }
  const declared = localNamed(ctx, type, type.text);
  if (declared !== null) {
    return declared.flatMap((one) =>
      one.kind === "item" ? [{ file: ctx.file.path, item: one.item }] : [],
    );
  }
  return ctx.places
    .readersAt(type)
    .flatMap((reader) =>
      ctx.paths
        .lookUp(reader, reader.module, type.text)
        .flatMap((found) => ctx.paths.itemsOf(reader, found)),
    );
}

/**
 * An impl block puts its functions and constants on each type it is for,
 * and an impl of a trait makes the type extend the trait. A generic impl
 * is keyed on the type without its parameters.
 */
export function emitImpl(ctx: RustFactContext, impl: RustNode): void {
  const { db, file } = ctx;
  const type = typeNameNode(impl.childForFieldName("type"));
  if (type === null || !NAMED_TYPES.has(type.type)) {
    return;
  }
  const body = impl.childForFieldName("body")?.namedChildren ?? [];
  const members = body.flatMap((member) => {
    const name = member.childForFieldName("name");
    return name !== null && MEMBER_TYPES.has(member.type)
      ? [
          {
            name: identifierName(name.text),
            key: nodeKey(file.path, member),
            inTests: ctx.places.inTests(member),
          },
        ]
      : [];
  });
  const trait = typeNameNode(impl.childForFieldName("trait"));
  const implKey = nodeKey(file.path, impl);
  const declared = typeItems(ctx, type).filter((one) =>
    IMPLEMENTED_KINDS.has(one.item.kind),
  );
  for (const one of declared) {
    const typeKey = nodeKey(one.file, one.item.node);
    ctx.impls.add(typeKey, implKey, members);
    if (trait !== null && NAMED_TYPES.has(trait.type)) {
      db.add("extends", [typeKey, nodeKey(file.path, trait)]);
      db.add("extendsNamed", [
        typeKey,
        pathSegments(trait).segments.join("::"),
      ]);
    }
  }
}
