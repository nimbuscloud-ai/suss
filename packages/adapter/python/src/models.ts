/**
 * What a model class says about its keys: its settings, merged through
 * its bases the way the library merges them, its fields with what each
 * one's settings call says, and the properties it adds to a response. The
 * library comes from the pack. Another module turns this into the record
 * a request is validated against or a response is sent as.
 *
 * Anything written in a way suss can't follow is `unread`, with a reason
 * worded for a reader of the finding it ends up on.
 */

import {
  literalOf,
  settledConstantOf,
  takenOverUnread,
  truthOf,
} from "@suss/values";

import { children, classBases, field, stripDecorators } from "./ast.js";
import { returnStatements } from "./paths/bodyBranches.js";
import { kept, oncePerTree } from "./syntaxOnce.js";
import {
  calledDefinition,
  evaluatedValue,
  writtenNodeOf,
} from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { Origin, Value } from "@suss/values";
import type { ClassLineage } from "./annotations.js";
import type {
  PyCallArgument,
  PyKeyRule,
  PyModelConfigKeys,
  PyModelLibrary,
} from "./pack.js";
import type { PyNode } from "./parser.js";

/** A setting the source writes, or one suss can't read. Undefined where the source doesn't write one. */
export type Setting<T> =
  | { kind: "set"; value: T }
  | { kind: "unread"; reason: string };

/** A request is accepted as the model, and a response is sent as it. */
export type Direction = "accepted" | "sent";

/** What a generator gives an attribute in one direction: a key under the rule of one the pack lists, or something suss can't read. `none` is a generator set to `None`. */
export type GeneratedKey =
  | { kind: "shipped"; rule: PyKeyRule }
  | { kind: "none" }
  | { kind: "unread"; reason: string };

export type Generators = Record<Direction, GeneratedKey>;

export interface ModelSettings {
  aliasGenerator?: Generators;
  acceptsName?: Setting<boolean>;
  acceptsAlias?: Setting<boolean>;
  sendsAlias?: Setting<boolean>;
  /** What the settings say about one field, by the field's name. */
  fields: ReadonlyMap<string, FieldSettings>;
  /** Why the settings may say something of any field that suss can't read. */
  fieldsUnread?: string;
}

/** The keys a request may use for a field. `among` are the ones suss could read of a list it could not read whole. */
export type RequestKeys =
  | { kind: "set"; value: readonly string[] }
  | { kind: "unread"; reason: string; among?: readonly string[] };

export interface FieldSettings {
  request?: RequestKeys;
  response?: Setting<string>;
  /** Whether the keys above win over the model's generator. */
  priority?: Setting<number>;
  exclude?: Setting<boolean>;
  /** A response may leave the field out, as a function the call is passed decides. */
  excludeIf?: true;
  /** The attributes of the field's value a response leaves out, as written. */
  excludeInside?: PyNode;
}

/** A value some function of the project's sends in place of the field's own. */
export interface SentBy {
  /** The type it says it sends, or null when it doesn't say. */
  type: PyNode | null;
  reason: string;
}

export interface ModelField {
  name: string;
  /** The annotation, read in the scope of the class that declares the field. */
  type: PyNode;
  settings: FieldSettings;
  /** Whether a value may leave the field unset, because it has a default or suss can't tell. */
  mayBeUnset: boolean;
  sentBy: SentBy | null;
}

/** A property a response has and a request doesn't. */
export interface ComputedField {
  name: string;
  settings: FieldSettings;
  type: PyNode | null;
}

export interface ModelClass {
  /** The type of the one field that is the whole body, for a model that has one. */
  root: PyNode | null;
  settings: ModelSettings;
  fields: readonly ModelField[];
  computed: readonly ComputedField[];
  /** Why any key of a response may be something else: a method of the project's sends the model. */
  sentBy: string | null;
}

/** One annotated assignment in a class body. */
export interface DeclaredField {
  name: string;
  typeNode: PyNode;
  value: PyNode | null;
}

/**
 * What reading one model already worked out, for the next one. Most
 * models share their bases. Each map is keyed by a node of the class.
 */
export interface ModelMemo {
  models: Map<number, ModelClass | null>;
  /** What a class's own body says, and what it comes to with its bases. */
  ownSettings: Map<number, ModelSettings>;
  settings: Map<number, ModelSettings>;
  fields: Map<number, ModelField>;
  methods: Map<number, readonly DecoratedMethod[]>;
}

export function modelMemo(): ModelMemo {
  return {
    models: new Map(),
    ownSettings: new Map(),
    settings: new Map(),
    fields: new Map(),
    methods: new Map(),
  };
}

/** What reading a model needs from the annotation reader, which knows the files' scopes. */
export interface ModelSource {
  library: PyModelLibrary;
  facts: Database | undefined;
  memo: ModelMemo;
  /** The callables some pack of the run says make a relationship to another table. */
  relationshipMakers: readonly string[];
  lineageOf(cls: PyNode): ClassLineage;
  /** The project classes a class lists as its bases, first to last. */
  projectBases(cls: PyNode): PyNode[];
  /** The project class a name refers to where it is written. */
  classNamed(name: PyNode): PyNode | null;
  /** Where a name comes from, past a project module that re-exports it. */
  originOf(node: PyNode): Origin | null;
  declaredFields(cls: PyNode): readonly DeclaredField[];
  /** What an `Annotated[...]` lists after its type, through an alias of one. */
  annotatedWith(annotation: PyNode): readonly PyNode[];
}

/** How far a name, or a function that returns a field's settings, is followed. */
const MAX_FOLLOWED = 6;

const unread = (reason: string): { kind: "unread"; reason: string } => ({
  kind: "unread",
  reason,
});

/** The model a class is, or null when it doesn't descend from one of the library's. */
export function readModel(cls: PyNode, source: ModelSource): ModelClass | null {
  return kept(source.memo.models, cls.id, () => modelOf(cls, source));
}

function modelOf(cls: PyNode, source: ModelSource): ModelClass | null {
  const { library } = source;
  const lineage = source.lineageOf(cls);
  const outside = new Set(lineage.outside.map(dotted));
  if (!library.bases.some((base) => outside.has(base))) {
    return null;
  }
  return {
    root: rootType(cls, lineage, outside, source),
    settings: settingsOf(cls, source, []),
    fields: fieldsOf(cls, lineage, source),
    computed: [...members(cls, source, ownComputed).values()],
    sentBy: modelSerializer(lineage, source),
  };
}

/** What Python itself decorates a method of a model with. */
const LANGUAGE_DECORATORS = ["property", "staticmethod", "classmethod"];

const packagesOf = new WeakMap<PyModelLibrary, ReadonlySet<string>>();

/**
 * Whether a file imports a name straight from one of the packages the
 * library is in, or uses one of Python's own decorators. Only a name
 * imported from a project's module may be one that module re-exports, so
 * these settle without asking the facts.
 */
export function isFromLibrary(
  origin: Origin,
  library: PyModelLibrary,
): boolean {
  if (origin.module === "builtins") {
    return LANGUAGE_DECORATORS.includes(origin.name);
  }
  const packages = packagesOf.get(library) ?? packagesIn(library);
  packagesOf.set(library, packages);
  return packages.has(packageOf(origin.module));
}

function packagesIn(library: PyModelLibrary): ReadonlySet<string> {
  const { config, fields, computedFields, serializers } = library;
  const names = [
    ...library.bases,
    ...config.callees,
    ...fields.callees,
    ...fields.aliasChoices,
    ...computedFields.decorators,
    ...serializers.model,
    ...serializers.field,
    ...serializers.annotated,
    ...library.aliasGenerators.map(({ callee }) => callee),
    ...library.generatorsByDirection.callees,
  ];
  return new Set(names.map(packageOf).filter((each) => each !== "builtins"));
}

function packageOf(name: string): string {
  return name.split(".")[0] ?? name;
}

function dotted(origin: Origin | null): string | null {
  return origin === null ? null : `${origin.module}.${origin.name}`;
}

function isOneOf(
  node: PyNode | null,
  callees: readonly string[],
  source: ModelSource,
): boolean {
  const origin = node === null ? null : dotted(source.originOf(node));
  return origin !== null && callees.includes(origin);
}

/** Whether the node is a call of one of these. */
export function callsOneOf(
  node: PyNode,
  callees: readonly string[],
  source: ModelSource,
): boolean {
  return (
    node.type === "call" && isOneOf(field(node, "function"), callees, source)
  );
}

/** What a class and its bases declare under each name, in the order a subclass's declaration replaces a base's. */
function members<T>(
  cls: PyNode,
  source: ModelSource,
  own: (cls: PyNode, source: ModelSource) => readonly (readonly [string, T])[],
  visited: Set<number> = new Set(),
): Map<string, T> {
  if (visited.has(cls.id)) {
    return new Map();
  }
  visited.add(cls.id);
  const inherited = source
    .projectBases(cls)
    .map((base) => members(base, source, own, visited));
  const merged = new Map<string, T>();
  for (const declared of [...inherited.reverse(), own(cls, source)]) {
    for (const [name, member] of declared) {
      merged.set(name, member);
    }
  }
  return merged;
}

function rootType(
  cls: PyNode,
  lineage: ClassLineage,
  outside: ReadonlySet<string | null>,
  source: ModelSource,
): PyNode | null {
  for (const root of source.library.roots) {
    if (root.base !== undefined && !outside.has(root.base)) {
      continue;
    }
    const declared = members(cls, source, (each) =>
      source
        .declaredFields(each)
        .filter(({ name }) => name === root.field)
        .map(({ name, typeNode }) => [name, typeNode] as const),
    ).get(root.field);
    const type = declared ?? typeArgumentOf(root.base, lineage, source);
    if (type !== null) {
      return type;
    }
  }
  return null;
}

/** `list[Parcel]` in `class Parcels(RootModel[list[Parcel]])`. */
function typeArgumentOf(
  base: string | undefined,
  lineage: ClassLineage,
  source: ModelSource,
): PyNode | null {
  if (base === undefined) {
    return null;
  }
  const bases = lineage.classes.flatMap((each) =>
    children(field(each, "superclasses")),
  );
  const generic = bases.find(
    (each) =>
      each.type === "subscript" &&
      isOneOf(field(each, "value"), [base], source),
  );
  return generic === undefined ? null : field(generic, "subscript");
}

/** The settings of a class: each base's in turn, the later over the earlier, and then its own. */
function settingsOf(
  cls: PyNode,
  source: ModelSource,
  within: readonly number[],
): ModelSettings {
  if (within.includes(cls.id)) {
    return NO_SETTINGS;
  }
  const path = [...within, cls.id];
  return kept(source.memo.settings, cls.id, () =>
    mergedSettings([
      ...source.projectBases(cls).map((base) => settingsOf(base, source, path)),
      ownSettings(cls, source, path),
      classKeywords(cls, source),
    ]),
  );
}

const NO_SETTINGS: ModelSettings = { fields: new Map() };

/** The settings of each layer in turn, a later one over an earlier one. */
function mergedSettings(layers: readonly ModelSettings[]): ModelSettings {
  const merged: ModelSettings = Object.assign({}, ...layers);
  return {
    ...merged,
    fields: new Map(layers.flatMap((each) => [...each.fields])),
  };
}

/** Settings that may be anything, for a config suss can't read. */
function unreadSettings(reason: string): ModelSettings {
  return {
    aliasGenerator: { accepted: unread(reason), sent: unread(reason) },
    acceptsName: unread(reason),
    acceptsAlias: unread(reason),
    sendsAlias: unread(reason),
    fields: new Map(),
  };
}

function ownSettings(
  cls: PyNode,
  source: ModelSource,
  within: readonly number[],
): ModelSettings {
  return kept(source.memo.ownSettings, cls.id, () =>
    settingsInBody(cls, source, within),
  );
}

function settingsInBody(
  cls: PyNode,
  source: ModelSource,
  within: readonly number[],
): ModelSettings {
  const { attribute, innerClass } = source.library.config;
  const { assigned, classes } = bodyOf(cls);
  const settings = assigned.get(attribute);
  if (settings !== undefined) {
    return settingsFrom(settings, source, within, 0);
  }
  const inner = classes.get(innerClass);
  return inner === undefined
    ? NO_SETTINGS
    : innerClassSettings(inner, source, within);
}

/** What the statements of a class body are, as far as a model's settings and methods go. */
interface ClassBody {
  /** Each name the body assigns, with the value it assigns last. */
  assigned: Map<string, PyNode>;
  /** Each class written in the body. */
  classes: Map<string, PyNode>;
  methods: WrittenMethod[];
}

/** A method or a property with decorators, each as the call or the name it is written as. */
interface WrittenMethod {
  name: string;
  definition: PyNode;
  decorators: readonly PyNode[];
}

const bodyOf = oncePerTree((cls): ClassBody => {
  const body: ClassBody = {
    assigned: new Map(),
    classes: new Map(),
    methods: [],
  };
  for (const statement of children(field(cls, "body"))) {
    BODY_STATEMENTS[statement.type]?.(statement, body);
  }
  return body;
});

const BODY_STATEMENTS: Record<
  string,
  (statement: PyNode, body: ClassBody) => void
> = {
  expression_statement: (statement, body) => {
    const [assignment] = children(statement);
    const isOne = assignment?.type === "assignment";
    const left = isOne ? field(assignment, "left") : null;
    const right = isOne ? field(assignment, "right") : null;
    if (left?.type === "identifier" && right !== null) {
      body.assigned.set(left.text, right);
    }
  },
  class_definition: (statement, body) => {
    const name = field(statement, "name")?.text;
    if (name !== undefined) {
      body.classes.set(name, statement);
    }
  },
  decorated_definition: (statement, body) => {
    const { definition, decorators } = stripDecorators(statement);
    const name = field(definition, "name")?.text;
    if (name !== undefined && definition.type === "function_definition") {
      const written = decorators.flatMap((each) => each.namedChild(0) ?? []);
      body.methods.push({ name, definition, decorators: written });
    }
  },
};

/** A nested `Config`, which an older version reads its attributes from, over whatever it descends from. */
function innerClassSettings(
  inner: PyNode,
  source: ModelSource,
  within: readonly number[],
): ModelSettings {
  const bases = classBases(inner).map((base) =>
    innerBaseSettings(base, source, within),
  );
  const own = [...bodyOf(inner).assigned].map(([name, value]) =>
    settingNamed(name, value, source),
  );
  return mergedSettings([...bases.reverse(), ...own]);
}

function innerBaseSettings(
  base: PyNode,
  source: ModelSource,
  within: readonly number[],
): ModelSettings {
  const owner = base.type === "attribute" ? field(base, "object") : null;
  const model = owner?.type === "identifier" ? source.classNamed(owner) : null;
  if (model !== null) {
    return settingsOf(model, source, within);
  }
  const shared = base.type === "identifier" ? source.classNamed(base) : null;
  return shared === null || within.includes(shared.id)
    ? NO_SETTINGS
    : innerClassSettings(shared, source, [...within, shared.id]);
}

/** `class Parcel(BaseModel, populate_by_name=True)`. */
function classKeywords(cls: PyNode, source: ModelSource): ModelSettings {
  const keywords = children(field(cls, "superclasses")).filter(
    (each) => each.type === "keyword_argument",
  );
  return mergedSettings(
    keywords.map((keyword) => {
      const name = field(keyword, "name");
      const value = field(keyword, "value");
      return name === null || value === null
        ? NO_SETTINGS
        : settingNamed(name.text, value, source);
    }),
  );
}

type SettingsForm = (
  node: PyNode,
  source: ModelSource,
  within: readonly number[],
  depth: number,
) => ModelSettings;

/** Each way a model's settings are written. Anything else is unread. */
const SETTINGS_FORMS: Record<string, SettingsForm> = {
  dictionary: partsOf,
  call: (node, source, within, depth) => {
    const read = callsOneOf(node, source.library.config.callees, source);
    const args = field(node, "arguments");
    return read && args !== null
      ? partsOf(args, source, within, depth)
      : settingsUnread(node);
  },
  // `{**Base.model_config}`, and `model_config = Base.model_config`.
  attribute: (node, source, within) => {
    const owner = field(node, "object");
    const model =
      owner?.type === "identifier" ? source.classNamed(owner) : null;
    return model !== null &&
      field(node, "attribute")?.text === source.library.config.attribute
      ? settingsOf(model, source, within)
      : settingsUnread(node);
  },
  binary_operator: (node, source, within, depth) => {
    const sides = [field(node, "left"), field(node, "right")];
    return field(node, "operator")?.text === "|"
      ? mergedSettings(
          sides.flatMap((side) =>
            side === null ? [] : [settingsFrom(side, source, within, depth)],
          ),
        )
      : settingsUnread(node);
  },
};

function settingsUnread(node: PyNode): ModelSettings {
  return unreadSettings(
    `the model's settings are written as \`${firstLine(node)}\`, which suss doesn't follow`,
  );
}

function settingsFrom(
  node: PyNode,
  source: ModelSource,
  within: readonly number[],
  depth: number,
): ModelSettings {
  const written = followed(node, source);
  const form = SETTINGS_FORMS[written.type];
  return form === undefined || depth > MAX_FOLLOWED
    ? settingsUnread(node)
    : form(written, source, within, depth + 1);
}

/** The settings a dictionary or an argument list writes, in order, with what each splat brings. */
function partsOf(
  node: PyNode,
  source: ModelSource,
  within: readonly number[],
  depth: number,
): ModelSettings {
  return mergedSettings(
    children(node).map((part) => {
      if (part.type === "dictionary_splat") {
        const inner = part.namedChild(0);
        return inner === null
          ? NO_SETTINGS
          : settingsFrom(inner, source, within, depth);
      }
      const named = namedPart(part, source);
      return named === null
        ? NO_SETTINGS
        : settingNamed(named.name, named.value, source);
    }),
  );
}

/** One `name=value` of a call, or one `"name": value` of a dictionary. */
function namedPart(
  part: PyNode,
  source: ModelSource,
): { name: string; value: PyNode } | null {
  const isPair = part.type === "pair";
  const name = field(part, isPair ? "key" : "name");
  const value = field(part, "value");
  if (name === null || value === null) {
    return null;
  }
  const read = isPair ? stringAt(name, source) : name.text;
  return read === null ? null : { name: read, value };
}

/** A name read as what the facts say it was written as, however many names that goes through. */
function followed(node: PyNode, source: ModelSource): PyNode {
  if (node.type === "parenthesized_expression") {
    const inner = node.namedChild(0);
    return inner === null ? node : followed(inner, source);
  }
  return node.type === "identifier"
    ? (writtenNodeOf(node, source.facts) ?? node)
    : node;
}

type SettingReader = (node: PyNode, source: ModelSource) => ModelSettings;

const SETTING_READERS: Record<keyof PyModelConfigKeys, SettingReader> = {
  aliasGenerator: (node, source) => ({
    ...NO_SETTINGS,
    aliasGenerator: generatorsFrom(node, source),
  }),
  acceptsName: (node, source) => ({
    ...NO_SETTINGS,
    acceptsName: truthSetting(node, source),
  }),
  acceptsAlias: (node, source) => ({
    ...NO_SETTINGS,
    acceptsAlias: truthSetting(node, source),
  }),
  sendsAlias: (node, source) => ({
    ...NO_SETTINGS,
    sendsAlias: truthSetting(node, source),
  }),
  fields: settingsByField,
};

/** What one setting says. One that doesn't decide a key comes back empty. */
function settingNamed(
  name: string,
  value: PyNode,
  source: ModelSource,
): ModelSettings {
  const { keys } = source.library.config;
  const decided = (Object.keys(SETTING_READERS) as (keyof PyModelConfigKeys)[])
    .filter((each) => keys[each].includes(name))
    .map((each) => SETTING_READERS[each](value, source));
  return mergedSettings(decided);
}

/** `{"code": "parcelCode", "note": {"exclude": True}}`. */
function settingsByField(node: PyNode, source: ModelSource): ModelSettings {
  const written = followed(node, source);
  if (written.type !== "dictionary") {
    return { ...NO_SETTINGS, fieldsUnread: settingIsUnread(node) };
  }
  const fields = new Map<string, FieldSettings>();
  for (const pair of children(written)) {
    const named = namedPart(pair, source);
    if (named === null) {
      return { ...NO_SETTINGS, fieldsUnread: settingIsUnread(node) };
    }
    fields.set(named.name, settingsForField(named.value, source));
  }
  return { fields };
}

function settingsForField(node: PyNode, source: ModelSource): FieldSettings {
  const written = followed(node, source);
  if (written.type === "dictionary") {
    return fieldSettingsFrom(keywordsIn(written, source), source);
  }
  const alias = stringAt(written, source);
  return alias === null
    ? unreadField(settingIsUnread(node))
    : {
        request: { kind: "set", value: [alias] },
        response: { kind: "set", value: alias },
        priority: EXPLICIT,
      };
}

function settingIsUnread(node: PyNode): string {
  return `the model's settings say \`${firstLine(node)}\` of it, which suss doesn't follow`;
}

/** A generator is `None`, one of the functions the pack lists, or a pair of them, one for each direction. */
function generatorsFrom(node: PyNode, source: ModelSource): Generators {
  const { generatorsByDirection: directed } = source.library;
  const known = generatedBy(node, source);
  if (known !== null) {
    return { accepted: known, sent: known };
  }
  const written = followed(node, source);
  if (!callsOneOf(written, directed.callees, source)) {
    const key = generatedBy(written, source) ?? generatorUnread(node);
    return { accepted: key, sent: key };
  }
  const given = (at: PyCallArgument): GeneratedKey | null => {
    const argument = argumentOf(written, at);
    if (argument === null) {
      return null;
    }
    const key =
      generatedBy(argument, source) ??
      generatedBy(followed(argument, source), source);
    return key?.kind === "none" ? null : (key ?? generatorUnread(argument));
  };
  const shared = given(directed.alias) ?? { kind: "none" as const };
  return {
    accepted: given(directed.validationAlias) ?? shared,
    sent: given(directed.serializationAlias) ?? shared,
  };
}

function generatedBy(node: PyNode, source: ModelSource): GeneratedKey | null {
  if (node.type === "none") {
    return { kind: "none" };
  }
  const origin = dotted(source.originOf(node));
  const shipped = source.library.aliasGenerators.find(
    ({ callee }) => callee === origin,
  );
  return shipped === undefined ? null : { kind: "shipped", rule: shipped.rule };
}

function generatorUnread(node: PyNode): GeneratedKey {
  return unread(
    `the model's alias generator, \`${firstLine(node)}\`, is a function suss doesn't run`,
  );
}

/** The argument a call passes at a position or under a keyword, in the syntax it is written in. */
function argumentOf(call: PyNode, at: PyCallArgument): PyNode | null {
  const args = children(field(call, "arguments"));
  const keyword = args.find(
    (each) =>
      each.type === "keyword_argument" &&
      field(each, "name")?.text === at.keyword,
  );
  if (keyword !== undefined) {
    return field(keyword, "value");
  }
  const positional = args.filter(
    (each) =>
      each.type !== "keyword_argument" && each.type !== "dictionary_splat",
  );
  return at.argument === undefined ? null : (positional[at.argument] ?? null);
}

function fieldsOf(
  cls: PyNode,
  lineage: ClassLineage,
  source: ModelSource,
): ModelField[] {
  const serializers = fieldSerializers(lineage, source);
  return [...fieldsByName(cls, source, new Set()).values()].map((each) => ({
    ...each,
    sentBy:
      serializers.get(each.name) ??
      serializers.get(source.library.serializers.everyField) ??
      each.sentBy,
  }));
}

/**
 * The fields of a class by name. What a class's settings list for a field
 * gives way to what the field says in that class, and wins over what a
 * base says of it.
 */
function fieldsByName(
  cls: PyNode,
  source: ModelSource,
  visited: Set<number>,
): Map<string, ModelField> {
  if (visited.has(cls.id)) {
    return new Map();
  }
  visited.add(cls.id);
  const listed = settingsOf(cls, source, []);
  const ownListed = ownSettings(cls, source, [cls.id]).fields;
  const fields = new Map<string, ModelField>();
  const inherited = source
    .projectBases(cls)
    .map((base) => fieldsByName(base, source, visited));
  for (const each of inherited
    .reverse()
    .flatMap((base) => [...base.values()])) {
    fields.set(each.name, {
      ...each,
      settings: { ...each.settings, ...ownListed.get(each.name) },
    });
  }
  for (const declared of source.declaredFields(cls)) {
    if (isField(declared, source)) {
      const field = kept(source.memo.fields, declared.typeNode.id, () =>
        fieldFrom(declared, source),
      );
      fields.set(field.name, {
        ...field,
        settings: { ...listedFor(field.name, listed), ...field.settings },
      });
    }
  }
  return fields;
}

/** What a model's settings list for one field, which may be anything when suss can't read the list. */
function listedFor(name: string, settings: ModelSettings): FieldSettings {
  const listed = settings.fields.get(name);
  return listed === undefined && settings.fieldsUnread !== undefined
    ? unreadField(settings.fieldsUnread)
    : (listed ?? {});
}

/** Neither the library's own attributes, nor private ones, nor a relationship to another table, are fields. */
function isField(declared: DeclaredField, source: ModelSource): boolean {
  const { config, fields } = source.library;
  return (
    declared.name !== config.attribute &&
    !declared.name.startsWith(fields.privatePrefix) &&
    !isRelationship(declared.value, source)
  );
}

function isRelationship(value: PyNode | null, source: ModelSource): boolean {
  return (
    value !== null &&
    source.relationshipMakers.length > 0 &&
    callsOneOf(value, source.relationshipMakers, source)
  );
}

function fieldFrom(declared: DeclaredField, source: ModelSource): ModelField {
  const { fields } = source.library;
  const metadata = source.annotatedWith(declared.typeNode);
  const calls = metadata.filter((each) =>
    callsOneOf(each, fields.callees, source),
  );
  const assigned =
    declared.value === null ? null : settingsIn(declared.value, source, 0);
  const defaults = [
    ...calls.map((call) => defaultOf(call, source)),
    ...(declared.value === null
      ? []
      : [assigned?.mayBeUnset ?? declared.value.type !== "ellipsis"]),
  ];
  return {
    name: declared.name,
    type: declared.typeNode,
    settings: Object.assign(
      {},
      ...calls.map((call) =>
        fieldSettingsFrom(keywordsIn(call, source), source),
      ),
      assigned?.settings,
    ),
    mayBeUnset: defaults.includes(true),
    sentBy: annotatedSerializer(metadata, source),
  };
}

/** What an assigned value says when it is a field's settings, or null when it is the field's plain default. */
function settingsIn(
  value: PyNode,
  source: ModelSource,
  depth: number,
): { settings: FieldSettings; mayBeUnset: boolean } | null {
  const node = followed(value, source);
  if (node.type !== "call" || depth > MAX_FOLLOWED) {
    return null;
  }
  if (callsOneOf(node, source.library.fields.callees, source)) {
    return {
      settings: fieldSettingsFrom(keywordsIn(node, source), source),
      mayBeUnset: defaultOf(node, source),
    };
  }
  const definition = calledDefinition(node, source.facts);
  const returned = returnStatements(
    definition === null ? null : field(definition, "body"),
  ).flatMap((statement) => {
    const given = statement.namedChild(0);
    return given === null ? [] : [settingsIn(given, source, depth + 1)];
  });
  const [only] = returned;
  if (returned.every((each) => each === null)) {
    return null;
  }
  return returned.length === 1 && only !== undefined && only !== null
    ? { settings: only.settings, mayBeUnset: true }
    : {
        settings: unreadField(
          `\`${firstLine(node)}\` gives the field its settings in more than one way, and suss doesn't follow which`,
        ),
        mayBeUnset: true,
      };
}

/** Whether a settings call gives the field a default. One that takes its arguments from a splat may. */
function defaultOf(call: PyNode, source: ModelSource): boolean {
  const { default: at, defaultFactory } = source.library.fields;
  const args = children(field(call, "arguments"));
  const splat = args.some(
    (each) => each.type === "list_splat" || each.type === "dictionary_splat",
  );
  const factory = argumentOf(call, { keyword: defaultFactory });
  const given = argumentOf(call, at);
  return (
    splat || factory !== null || (given !== null && given.type !== "ellipsis")
  );
}

/** What a call or a dictionary passes by name, and why it may pass more than suss can read. */
interface Keywords {
  given: ReadonlyMap<string, PyNode | Value>;
  open: string | null;
}

function keywordsIn(node: PyNode, source: ModelSource): Keywords {
  const given = new Map<string, PyNode | Value>();
  let open: string | null = null;
  for (const part of children(
    node.type === "call" ? field(node, "arguments") : node,
  )) {
    if (part.type === "dictionary_splat") {
      const inner = part.namedChild(0);
      const brought =
        inner === null ? NO_KEYWORDS : splatKeywords(inner, source);
      for (const [name, value] of brought.given) {
        given.set(name, value);
      }
      open = brought.open ?? open;
      continue;
    }
    const named = namedPart(part, source);
    if (named !== null) {
      given.set(named.name, named.value);
    }
  }
  return { given, open };
}

const NO_KEYWORDS: Keywords = { given: new Map(), open: null };

/** `**options`, as the dictionary it was written as or the record it evaluates to. */
function splatKeywords(node: PyNode, source: ModelSource): Keywords {
  const written = followed(node, source);
  if (written.type === "dictionary") {
    return keywordsIn(written, source);
  }
  const value = evaluatedValue(node, source.facts);
  const open = `its settings come from \`**${firstLine(node)}\`, which suss doesn't follow`;
  if (value.kind !== "record") {
    return { given: new Map(), open };
  }
  return {
    given: new Map([...value.fields].map(([name, item]) => [name, item.value])),
    open: value.open ? open : null,
  };
}

/** Keys a field is given by name win over the model's generator. */
const EXPLICIT: Setting<number> = { kind: "set", value: 2 };

function unreadField(reason: string): FieldSettings {
  return {
    request: unread(reason),
    response: unread(reason),
    priority: unread(reason),
  };
}

/** What a settings call says. `alias` is both keys, unless the call gives one of them apart. */
function fieldSettingsFrom(
  keywords: Keywords,
  source: ModelSource,
): FieldSettings {
  const names = source.library.fields;
  const { given } = keywords;
  const alias = stringSetting(given.get(names.alias), names.alias, source);
  const request =
    requestKeys(given.get(names.validationAlias), source) ??
    (alias?.kind === "set" ? { kind: "set", value: [alias.value] } : alias);
  const response =
    stringSetting(
      given.get(names.serializationAlias),
      names.serializationAlias,
      source,
    ) ?? alias;
  const priority = numberSetting(given.get(names.aliasPriority), source);
  const keyed = request !== undefined || response !== undefined;
  return {
    ...(keywords.open === null ? {} : unreadField(keywords.open)),
    ...(request === undefined ? {} : { request }),
    ...(response === undefined ? {} : { response }),
    ...(priority !== undefined || keyed
      ? { priority: priority ?? EXPLICIT }
      : {}),
    ...excludeSettings(given.get(names.exclude), source),
    ...(given.has(names.excludeIf) ? { excludeIf: true as const } : {}),
  };
}

function excludeSettings(
  written: PyNode | Value | undefined,
  source: ModelSource,
): Pick<FieldSettings, "exclude" | "excludeInside"> {
  if (written === undefined) {
    return {};
  }
  const node = isNode(written) ? followed(written, source) : null;
  return node?.type === "set" || node?.type === "dictionary"
    ? { excludeInside: node }
    : { exclude: truthSetting(written, source) };
}

/** The keys a request may use: one, or any of those an `AliasChoices` lists. */
function requestKeys(
  written: PyNode | Value | undefined,
  source: ModelSource,
): RequestKeys | undefined {
  const { validationAlias, aliasChoices } = source.library.fields;
  const node =
    written !== undefined && isNode(written) ? followed(written, source) : null;
  if (node === null || !callsOneOf(node, aliasChoices, source)) {
    const key = stringSetting(written, validationAlias, source);
    return key?.kind === "set" ? { kind: "set", value: [key.value] } : key;
  }
  const choices = children(field(node, "arguments")).map((each) =>
    stringAt(each, source),
  );
  const read = choices.filter((each): each is string => each !== null);
  return read.length === choices.length
    ? { kind: "set", value: read }
    : {
        ...unread(
          `its request keys, \`${firstLine(node)}\`, aren't all names suss can read`,
        ),
        among: read,
      };
}

function isNode(written: PyNode | Value): written is PyNode {
  return "type" in written;
}

function evaluated(written: PyNode | Value, source: ModelSource): Value {
  return isNode(written) ? evaluatedValue(written, source.facts) : written;
}

function stringAt(node: PyNode, source: ModelSource): string | null {
  const value = evaluatedValue(node, source.facts);
  return takenOverUnread(value) ? null : literalOf(value);
}

function stringSetting(
  written: PyNode | Value | undefined,
  keyword: string,
  source: ModelSource,
): Setting<string> | undefined {
  if (written === undefined) {
    return undefined;
  }
  const value = evaluated(written, source);
  if (settledConstantOf(value) === null) {
    return undefined;
  }
  const text = takenOverUnread(value) ? null : literalOf(value);
  return text === null
    ? unread(
        `its \`${keyword}\` is written${isNode(written) ? ` as \`${firstLine(written)}\`` : ""} in a way suss can't read as one key`,
      )
    : { kind: "set", value: text };
}

function numberSetting(
  written: PyNode | Value | undefined,
  source: ModelSource,
): Setting<number> | undefined {
  if (written === undefined) {
    return undefined;
  }
  const value = settledConstantOf(evaluated(written, source));
  if (value === null) {
    return undefined;
  }
  return typeof value === "number"
    ? { kind: "set", value }
    : unread(
        "whether its alias wins over the model's generator is written in a way suss can't read",
      );
}

function truthSetting(
  written: PyNode | Value,
  source: ModelSource,
): Setting<boolean> {
  const value = evaluated(written, source);
  const truth = takenOverUnread(value) ? null : truthOf(value);
  return truth === null
    ? unread(
        `a setting that decides its key is written${isNode(written) ? ` as \`${firstLine(written)}\`` : ""} in a way suss can't read as true or false`,
      )
    : { kind: "set", value: truth };
}

/** A method or a property of the class, with the decorators on it. */
interface DecoratedMethod {
  name: string;
  definition: PyNode;
  /** Each decorator as the call or the name it is written as, with where that comes from. */
  decorators: readonly { written: PyNode; origin: string | null }[];
}

function decoratedMethods(
  cls: PyNode,
  source: ModelSource,
): readonly DecoratedMethod[] {
  return kept(source.memo.methods, cls.id, () =>
    bodyOf(cls).methods.map((method) => ({
      ...method,
      decorators: method.decorators.map((written) => ({
        written,
        origin: decoratorOrigin(written, source),
      })),
    })),
  );
}

function decoratorOrigin(written: PyNode, source: ModelSource): string | null {
  const callee = written.type === "call" ? field(written, "function") : written;
  return callee === null ? null : dotted(source.originOf(callee));
}

/** The decorator of a method that is one of these. */
function decoratorAmong(
  method: DecoratedMethod,
  callees: readonly string[],
): PyNode | null {
  const found = method.decorators.find(
    ({ origin }) => origin !== null && callees.includes(origin),
  );
  return found?.written ?? null;
}

function ownComputed(
  cls: PyNode,
  source: ModelSource,
): (readonly [string, ComputedField])[] {
  const names = source.library.computedFields;
  return decoratedMethods(cls, source).flatMap((method) => {
    const decorator = decoratorAmong(method, names.decorators);
    if (decorator === null) {
      return [];
    }
    const { given, open } = keywordsIn(decorator, source);
    const response = stringSetting(given.get(names.alias), names.alias, source);
    const priority = numberSetting(given.get(names.aliasPriority), source);
    const settings: FieldSettings = {
      ...(open === null ? {} : unreadField(open)),
      ...(response === undefined ? {} : { response }),
      ...(priority !== undefined || response !== undefined
        ? { priority: priority ?? EXPLICIT }
        : {}),
    };
    const type =
      argumentOf(decorator, { keyword: names.returnType }) ??
      field(method.definition, "return_type");
    return [[method.name, { name: method.name, settings, type }] as const];
  });
}

function modelSerializer(
  lineage: ClassLineage,
  source: ModelSource,
): string | null {
  const method = lineage.classes
    .flatMap((cls) => decoratedMethods(cls, source))
    .find(
      (each) => decoratorAmong(each, source.library.serializers.model) !== null,
    );
  return method === undefined
    ? null
    : `\`${method.name}\` decides what the model is sent as, and suss doesn't run it`;
}

/** What sends each field, for the methods that list the fields they send. */
function fieldSerializers(
  lineage: ClassLineage,
  source: ModelSource,
): Map<string, SentBy> {
  const names = source.library.serializers;
  const found = new Map<string, SentBy>();
  for (const method of [...lineage.classes]
    .reverse()
    .flatMap((cls) => decoratedMethods(cls, source))) {
    const decorator = decoratorAmong(method, names.field);
    if (decorator === null || decorator.type !== "call") {
      continue;
    }
    const listed = children(field(decorator, "arguments")).filter(
      (each) => each.type !== "keyword_argument",
    );
    const sent: SentBy = {
      type: sentType(
        decorator,
        field(method.definition, "return_type"),
        source,
      ),
      reason: `\`${method.name}\` decides what it is sent as, and doesn't say its type`,
    };
    for (const each of listed) {
      const name = stringAt(each, source);
      if (name !== null) {
        found.set(name, sent);
      }
    }
  }
  return found;
}

/** The type a serializer says it sends, when it sends every value of the field. */
function sentType(
  call: PyNode,
  annotation: PyNode | null,
  source: ModelSource,
): PyNode | null {
  const { returnType, when } = source.library.serializers;
  const limited = argumentOf(call, { keyword: when.keyword });
  if (limited !== null && stringAt(limited, source) !== when.always) {
    return null;
  }
  return argumentOf(call, { keyword: returnType }) ?? annotation;
}

function annotatedSerializer(
  metadata: readonly PyNode[],
  source: ModelSource,
): SentBy | null {
  const serializer = metadata.find((each) =>
    callsOneOf(each, source.library.serializers.annotated, source),
  );
  return serializer === undefined
    ? null
    : {
        type: sentType(serializer, null, source),
        reason: `\`${firstLine(serializer)}\` decides what it is sent as, and doesn't say its type`,
      };
}

/** How a node is written, cut to one line for a reason someone reads. */
function firstLine(node: PyNode): string {
  const [line = ""] = node.text.split("\n");
  return line.length < node.text.length ? `${line}...` : line;
}
