/**
 * The keys of a model in the two directions a route reads it: the ones
 * its request may use, and the ones its response is sent with under the
 * route's options. It starts from what the class says and follows the
 * library's own order: a key a field is given, then the model's alias
 * generator, then the attribute's name.
 *
 * A key suss can't settle is the attribute's name, and comes back with
 * the reason beside the record.
 */

import { keyUnder } from "./keyRules.js";
import { filterFrom, type KeyFilter, truthAt } from "./responseFilters.js";
import { mayBeAbsent, unionOf } from "./unions.js";

import type { TypeShape, UnsettledKey } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { DecoratorArg } from "./decorators.js";
import type {
  ComputedField,
  Direction,
  FieldSettings,
  GeneratedKey,
  ModelClass,
  ModelField,
  RequestKeys,
  Setting,
} from "./models.js";
import type { PyResponseModelOptions } from "./pack.js";
import type { PyNode } from "./parser.js";

/** Which way a class is read, and for a response how the route sends it. */
export type ModelReading = RequestReading | ResponseReading;

export interface RequestReading {
  direction: "accepted";
}

export interface ResponseReading {
  direction: "sent";
  /** Whether a key is sent under its alias. Null leaves it to the model's settings. */
  byAlias: Setting<boolean> | null;
  /** A key whose value is None is left out. */
  withoutNone: boolean;
  /** A key is left out when its value was never set, or is its default. */
  withoutUnset: boolean;
  only: KeyFilter | null;
  without: KeyFilter | null;
  /** The key under which a filter says what applies to every item of a list. */
  everyItem: string | null;
  /** Why the route may leave out any key, with what keys a definition read that way. */
  unread: { suffix: string; reason: string } | null;
}

/** What suss couldn't settle about a key, and why. */
type Unsettled = Pick<UnsettledKey, "about" | "reason">;

/** A key of one record that suss couldn't settle. The definition is added once the record has its key. */
export type UnsettledInRecord = Omit<UnsettledKey, "definition">;

export interface KeyedRecord {
  shape: TypeShape;
  unsettled: readonly UnsettledInRecord[];
}

/** How the keys are read for a request. */
export const REQUEST: RequestReading = { direction: "accepted" };

/** How the library sends a response when the route doesn't say. */
export function plainResponse(
  options: PyResponseModelOptions | undefined,
): ResponseReading {
  const unstated = options?.byAlias?.unstated;
  return {
    direction: "sent",
    byAlias: unstated === undefined ? null : { kind: "set", value: unstated },
    withoutNone: false,
    withoutUnset: false,
    only: null,
    without: null,
    everyItem: options?.everyItem ?? null,
    unread: null,
  };
}

const DECORATOR_UNREAD = {
  suffix: "unread",
  reason:
    "the route's decorator decides which keys are sent in a way suss can't read",
};

const LIST_UNREAD = {
  suffix: "unread_list",
  reason:
    "suss can't settle which attributes of a list the route sends or leaves out, because it lists them outside the key for every item",
};

/** How the keywords of a route's decorator say its response model is sent. */
export function responseReadingOf(
  options: PyResponseModelOptions | undefined,
  keywords: Readonly<Record<string, DecoratorArg>>,
  facts: Database | undefined,
): ResponseReading {
  const plain = plainResponse(options);
  if (options === undefined) {
    return plain;
  }
  const given = (keyword: string | undefined): PyNode | null =>
    (keyword === undefined ? undefined : keywords[keyword])?.node ?? null;
  const flag = (keyword: string | undefined): boolean | null => {
    const node = given(keyword);
    return node === null ? false : truthAt(node, facts);
  };
  const byAlias = given(options.byAlias?.keyword);
  const none = flag(options.excludeNone);
  const unset = flag(options.excludeUnset);
  const defaults = flag(options.excludeDefaults);
  const only = filterFrom(given(options.include), facts);
  const without = filterFrom(given(options.exclude), facts);
  const unread = [none, unset, defaults, only, without].some(
    (each) => each === null || each === "unread",
  );
  return {
    ...plain,
    byAlias:
      byAlias === null ? plain.byAlias : aliasSetting(byAlias, options, facts),
    withoutNone: none === true,
    withoutUnset: unset === true || defaults === true,
    only: only === "unread" ? null : only.filter,
    without: without === "unread" ? null : without.filter,
    unread: unread ? DECORATOR_UNREAD : null,
  };
}

function aliasSetting(
  node: PyNode,
  options: PyResponseModelOptions,
  facts: Database | undefined,
): Setting<boolean> {
  const truth = truthAt(node, facts);
  return truth === null
    ? {
        kind: "unread",
        reason: `the route's \`${options.byAlias?.keyword ?? ""}\`, which decides its key, is written in a way suss can't read`,
      }
    : { kind: "set", value: truth };
}

/** What a definition read this way is keyed under, after the class. */
export function readingSuffix(reading: ModelReading): string {
  if (reading.direction === "accepted") {
    return ":request";
  }
  const { byAlias, only, without } = reading;
  const said = [
    byAlias === null ? "model_alias" : null,
    byAlias?.kind === "unread" ? "unread_alias" : null,
    byAlias?.kind === "set" && !byAlias.value ? "attribute" : null,
    reading.withoutNone ? "without_none" : null,
    reading.withoutUnset ? "without_unset" : null,
    only === null ? null : `only(${filterText(only)})`,
    without === null ? null : `without(${filterText(without)})`,
    reading.unread === null ? null : reading.unread.suffix,
  ];
  return [":response", ...said.filter((each) => each !== null)].join(":");
}

function filterText(filter: KeyFilter): string {
  return [...filter]
    .map(([name, inside]) =>
      inside === "whole" ? name : `${name}(${filterText(inside)})`,
    )
    .sort()
    .join(",");
}

/** The reading of a list's items or a dictionary's values: the library reads a filter there only under the key for every item. */
export function forItems(reading: ModelReading): ModelReading {
  if (
    reading.direction === "accepted" ||
    (reading.only === null && reading.without === null)
  ) {
    return reading;
  }
  const inside = (filter: KeyFilter | null): KeyFilter | null => {
    const every =
      reading.everyItem === null ? undefined : filter?.get(reading.everyItem);
    return every === undefined || every === "whole" ? null : every;
  };
  const only = inside(reading.only);
  const without = inside(reading.without);
  const listed = only === null && without === null;
  return {
    ...reading,
    only,
    without,
    unread: listed ? LIST_UNREAD : reading.unread,
  };
}

/** The reading of one field's value, under the part of each filter that is about it. */
function forField(
  reading: ResponseReading,
  field: string,
  excluded: KeyFilter | null,
): ResponseReading {
  const inside = (filter: KeyFilter | null): KeyFilter | null => {
    const part = filter?.get(field);
    return part === undefined || part === "whole" ? null : part;
  };
  return {
    ...reading,
    only: inside(reading.only),
    without: inside(reading.without) ?? excluded,
  };
}

/** Reads a type written in the model, in the direction of the field it is the value of. */
export type ReadType = (type: PyNode, reading: ModelReading) => TypeShape;

export function requestRecord(model: ModelClass, read: ReadType): KeyedRecord {
  const properties: Record<string, TypeShape> = {};
  const requiredAnyOf: Array<{ keys: string[] }> = [];
  const unsettled: UnsettledInRecord[] = [];
  for (const field of model.fields) {
    const { keys, reasons } = acceptedKeys(field, model);
    const value = read(field.type, REQUEST);
    const optional = field.mayBeUnset || keys.length > 1;
    for (const key of keys) {
      properties[key] = optional ? mayBeAbsent(value) : value;
      unsettled.push(
        ...reasons.map((reason) => ({ key, about: "name" as const, reason })),
      );
    }
    // A request may leave out any one of the keys, and needs one of them.
    if (!field.mayBeUnset && keys.length > 1) {
      requiredAnyOf.push({ keys });
    }
  }
  const shape: TypeShape =
    requiredAnyOf.length === 0
      ? { type: "record", properties }
      : { type: "record", properties, requiredAnyOf };
  return { shape, unsettled };
}

/** Each key a request may use for a field. */
function acceptedKeys(
  field: ModelField,
  model: ModelClass,
): { keys: string[]; reasons: string[] } {
  const { acceptsAlias, acceptsName } = model.settings;
  const alias = keysFor(field.name, field.settings, "accepted", model);
  const reasons = [alias, acceptsAlias, acceptsName].flatMap((each) =>
    each?.kind === "unread" ? [each.reason] : [],
  );
  // A setting suss can't read counts as the one that accepts more.
  const byAlias = acceptsAlias?.kind !== "set" || acceptsAlias.value;
  const byName = acceptsName?.kind === "unread" || isTrue(acceptsName);
  const aliases =
    alias.kind === "set" ? alias.value : [...(alias.among ?? []), field.name];
  const keys = [
    ...(byAlias ? aliases : []),
    ...(byName || !byAlias ? [field.name] : []),
  ];
  const settled = keys.every((key) => key === field.name);
  return {
    keys: [...new Set(keys)],
    reasons: settled && alias.kind === "set" ? [] : [...new Set(reasons)],
  };
}

export function responseRecord(
  model: ModelClass,
  reading: ResponseReading,
  read: ReadType,
  facts: Database | undefined,
): KeyedRecord {
  const properties: Record<string, TypeShape> = {};
  const unsettled: UnsettledInRecord[] = [
    ...(reading.unread === null
      ? []
      : [{ about: "sent" as const, reason: reading.unread.reason }]),
    // A method that sends the whole model may send any keys.
    ...(model.sentBy === null
      ? []
      : [{ about: "name" as const, reason: model.sentBy }]),
  ];
  const byAlias = reading.byAlias ?? model.settings.sendsAlias ?? ATTRIBUTE;
  const add = (
    each: ModelField | ComputedField,
    settings: FieldSettings,
    value: TypeShape,
    doubts: readonly Unsettled[],
  ): void => {
    const { key, reason } =
      model.sentBy === null
        ? sentKey(each.name, settings, byAlias, model)
        : { key: each.name, reason: null };
    properties[key] = value;
    const named: Unsettled[] =
      reason === null ? [] : [{ about: "name", reason }];
    unsettled.push(
      ...onePerReason([...named, ...doubts]).map((doubt) => ({
        key,
        ...doubt,
      })),
    );
  };

  for (const field of model.fields) {
    const { settings } = field;
    if (!isSent(field.name, reading) || isTrue(settings.exclude)) {
      continue;
    }
    const excluded = filterFrom(settings.excludeInside ?? null, facts);
    const inside = forField(
      reading,
      field.name,
      excluded === "unread" ? null : excluded.filter,
    );
    const value = sentValue(field, inside, read);
    const left =
      (reading.withoutUnset && field.mayBeUnset) ||
      settings.excludeIf === true ||
      settings.exclude?.kind === "unread";
    add(field, settings, left ? mayBeAbsent(value) : value, [
      ...(settings.exclude?.kind === "unread"
        ? [{ about: "sent" as const, reason: settings.exclude.reason }]
        : []),
      ...(field.sentBy !== null && field.sentBy.type === null
        ? [{ about: "value" as const, reason: field.sentBy.reason }]
        : []),
      ...(excluded === "unread"
        ? [
            {
              about: "sent" as const,
              reason:
                "the attributes of its value a response leaves out aren't written in a way suss can read",
            },
          ]
        : []),
    ]);
  }
  for (const each of model.computed) {
    if (isSent(each.name, reading)) {
      const value: TypeShape =
        each.type === null ? { type: "unknown" } : read(each.type, reading);
      add(each, each.settings, withoutNull(value, reading), []);
    }
  }
  return { shape: { type: "record", properties }, unsettled };
}

function onePerReason(doubts: readonly Unsettled[]): Unsettled[] {
  return doubts.filter(
    (doubt, index) =>
      doubts.findIndex((other) => other.reason === doubt.reason) === index,
  );
}

const ATTRIBUTE: Setting<boolean> = { kind: "set", value: false };

function isTrue(setting: Setting<boolean> | undefined): boolean {
  return setting?.kind === "set" && setting.value;
}

function isSent(name: string, reading: ResponseReading): boolean {
  const { only, without } = reading;
  return (only === null || only.has(name)) && without?.get(name) !== "whole";
}

function sentValue(
  field: ModelField,
  reading: ResponseReading,
  read: ReadType,
): TypeShape {
  if (field.sentBy === null) {
    return withoutNull(read(field.type, reading), reading);
  }
  const value: TypeShape =
    field.sentBy.type === null
      ? { type: "unknown" }
      : read(field.sentBy.type, reading);
  return withoutNull(value, reading);
}

/** A key left out when its value is None is optional, and never null. */
function withoutNull(shape: TypeShape, reading: ResponseReading): TypeShape {
  const variants = shape.type === "union" ? shape.variants : [shape];
  const flat = variants.flatMap((each) =>
    each.type === "union" ? each.variants : [each],
  );
  if (!reading.withoutNone || !flat.some((each) => each.type === "null")) {
    return shape;
  }
  return unionOf([
    ...flat.filter((each) => each.type !== "null"),
    { type: "undefined" },
  ]);
}

/** The key one field is sent under. */
function sentKey(
  name: string,
  settings: FieldSettings,
  byAlias: Setting<boolean>,
  model: ModelClass,
): { key: string; reason: string | null } {
  const alias = keysFor(name, settings, "sent", model);
  const [key = name] = alias.kind === "set" ? alias.value : [];
  if (byAlias.kind === "set") {
    return byAlias.value
      ? { key, reason: alias.kind === "set" ? null : alias.reason }
      : { key: name, reason: null };
  }
  const same = alias.kind === "set" && key === name;
  return { key: name, reason: same ? null : byAlias.reason };
}

/**
 * The keys a field has in one direction under its alias. A generator
 * gives the key unless the field was given one, and over one whose
 * priority is 1.
 */
function keysFor(
  name: string,
  settings: FieldSettings,
  direction: Direction,
  model: ModelClass,
): RequestKeys {
  const given = givenKeys(settings, direction);
  const generator = model.settings.aliasGenerator?.[direction];
  if (generator === undefined) {
    return given ?? { kind: "set", value: [name] };
  }
  const generated = generatedKeys(generator, name);
  const { priority } = settings;
  if (
    given === undefined ||
    (priority?.kind === "set" && priority.value === 1)
  ) {
    return generated;
  }
  if (priority?.kind === "unread" && given.kind === "set") {
    return sameKeys(given, generated) ? given : priority;
  }
  return given;
}

type Generate = {
  [K in GeneratedKey["kind"]]: (
    generator: Extract<GeneratedKey, { kind: K }>,
    name: string,
  ) => RequestKeys;
};

const GENERATE: Generate = {
  shipped: ({ rule }, name) => ({ kind: "set", value: [keyUnder(rule, name)] }),
  none: (_none, name) => ({ kind: "set", value: [name] }),
  unread: (reason) => reason,
};

function generatedKeys(generator: GeneratedKey, name: string): RequestKeys {
  const generate = GENERATE[generator.kind] as (
    generator: GeneratedKey,
    name: string,
  ) => RequestKeys;
  return generate(generator, name);
}

function givenKeys(
  settings: FieldSettings,
  direction: Direction,
): RequestKeys | undefined {
  if (direction === "accepted") {
    return settings.request;
  }
  const { response } = settings;
  return response?.kind === "set"
    ? { kind: "set", value: [response.value] }
    : response;
}

function sameKeys(a: RequestKeys, b: RequestKeys): boolean {
  return (
    a.kind === "set" &&
    b.kind === "set" &&
    a.value.join("\n") === b.value.join("\n")
  );
}
