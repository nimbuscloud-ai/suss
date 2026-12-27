/**
 * What Python's own builtins do, said the way a pack says what its
 * library does. `int(tenant_id)` is a different value from `tenant_id`,
 * converted from it, and no file suss reads says so, because `int` is
 * part of the language.
 */

/** The builtins that convert their first argument to another type. */
export const CONVERTING_BUILTINS: ReadonlySet<string> = new Set([
  "int",
  "str",
  "float",
]);

/**
 * The builtins that only look at what they are given. On a list, a dict
 * or a tuple, which are all the evaluator follows, each runs only
 * Python's own code. `isinstance` is left out, since it hands its first
 * argument to the class's `__instancecheck__`.
 */
export const BUILTINS_LEAVING_ARGUMENTS_ALONE: ReadonlySet<string> = new Set([
  "len",
  "bool",
]);

/**
 * The builtins that read what they are given and write none of it back,
 * though reading may run a dunder method the program defines, so the
 * evaluator trusts only the stricter list above. Whether a run writes
 * through a value reads both. A builtin that iterates its argument is
 * left out, since iterating a generator moves it on.
 */
export const BUILTINS_READING_ARGUMENTS: ReadonlySet<string> = new Set([
  ...BUILTINS_LEAVING_ARGUMENTS_ALONE,
  ...CONVERTING_BUILTINS,
  "isinstance",
  "issubclass",
  "hasattr",
  "getattr",
  "callable",
  "repr",
  "hash",
  "id",
  "type",
  "print",
  "format",
  "abs",
  "round",
]);

/** The builtin types whose values no call can change. A tuple is one when each of its elements is. */
export const IMMUTABLE_TYPES: ReadonlySet<string> = new Set([
  "str",
  "int",
  "float",
  "bool",
  "bytes",
  "None",
]);

/** The builtin types a value's annotation or literal can say it has. */
export const BUILTIN_TYPES: ReadonlySet<string> = new Set([
  ...IMMUTABLE_TYPES,
  "tuple",
  "list",
  "dict",
  "set",
  "frozenset",
]);

/** What `typing` calls each builtin type it spells another way. */
export const TYPING_BUILTIN_TYPES: ReadonlyMap<string, string> = new Map([
  ["Tuple", "tuple"],
  ["List", "list"],
  ["Dict", "dict"],
  ["Set", "set"],
  ["FrozenSet", "frozenset"],
]);

/** The builtins that hand back a value of one builtin type whatever they are given, by that type. */
export const BUILTINS_RETURNING_TYPE: ReadonlyMap<string, string> = new Map([
  ["len", "int"],
  ["hash", "int"],
  ["id", "int"],
  ["ord", "int"],
  ["repr", "str"],
  ["chr", "str"],
]);

const STRING_READS = [
  "count",
  "endswith",
  "find",
  "index",
  "isalnum",
  "isalpha",
  "isascii",
  "isdigit",
  "islower",
  "isspace",
  "istitle",
  "isupper",
  "join",
  "lower",
  "lstrip",
  "partition",
  "removeprefix",
  "removesuffix",
  "replace",
  "rfind",
  "rindex",
  "rpartition",
  "rsplit",
  "rstrip",
  "split",
  "splitlines",
  "startswith",
  "strip",
  "upper",
  "zfill",
];

const SET_READS: ReadonlySet<string> = new Set([
  "isdisjoint",
  "issubset",
  "issuperset",
]);

/**
 * The methods of the builtin types that change neither the value they
 * are called on nor what they are given, and keep none of what they are
 * given, by type. Whether a run writes through a value is the only
 * question that reads this. A method that hands back part of the value,
 * such as a dict's `get` or a list's `copy`, is left out, since that
 * question doesn't follow what a call returns.
 */
export const BUILTIN_METHODS_LEAVING_VALUES_ALONE: ReadonlyMap<
  string,
  ReadonlySet<string>
> = new Map([
  [
    "str",
    new Set([
      ...STRING_READS,
      "capitalize",
      "casefold",
      "center",
      "encode",
      "expandtabs",
      "format",
      "format_map",
      "isdecimal",
      "isidentifier",
      "isnumeric",
      "isprintable",
      "ljust",
      "rjust",
      "swapcase",
      "title",
      "translate",
    ]),
  ],
  ["bytes", new Set([...STRING_READS, "decode", "hex"])],
  ["list", new Set(["count", "index"])],
  ["tuple", new Set(["count", "index"])],
  ["set", SET_READS],
  ["frozenset", SET_READS],
]);

/** The builtin that reads an attribute by a name it is given. */
export const ATTRIBUTE_GETTER = "getattr";

/** The method that `object[key]` runs. */
export const SUBSCRIPT_METHOD = "__getitem__";

/** The builtins that change an attribute of their first argument. */
export const ATTRIBUTE_WRITERS: ReadonlySet<string> = new Set([
  "setattr",
  "delattr",
]);

/**
 * The methods of a list, a dict or a set that change what they are
 * called on. A method a project class declares under one of these names
 * matches too.
 */
export const RECEIVER_WRITES: ReadonlySet<string> = new Set([
  "append",
  "extend",
  "insert",
  "remove",
  "pop",
  "clear",
  "sort",
  "reverse",
  "update",
  "setdefault",
  "popitem",
  "add",
  "discard",
  "difference_update",
  "intersection_update",
  "symmetric_difference_update",
  "__setitem__",
  "__delitem__",
]);

/** The builtin that pairs each element of a collection with its position, counting from 0. */
export const POSITION_COUNTER = "enumerate";

/** The builtin that builds each element of a new collection by calling a function on one element of another. */
export const MAPPING_BUILTIN = "map";

/** The method Python runs on a new instance. */
export const INIT_METHOD = "__init__";

/** The method Python runs when an instance is called. */
export const CALL_METHOD = "__call__";

/** The decorator that passes a method the class it was called on in place of an instance. */
export const CLASS_METHOD_DECORATOR = "classmethod";

/** The decorator that passes a method no receiver at all. */
export const STATIC_METHOD_DECORATOR = "staticmethod";

/** A standard library function, called as `module.name(...)`, that encodes or decodes one of its arguments. */
export interface ModuleCodec {
  readonly module: string;
  readonly name: string;
  /** Which positional argument is the value encoded or decoded. */
  readonly argument: number;
  readonly codec: string;
}

/** The standard library's encoders. `json.dumps(x)` encodes `x` as JSON. */
export const ENCODERS: readonly ModuleCodec[] = [
  { module: "json", name: "dumps", argument: 0, codec: "json" },
];

/**
 * The standard library's decoders, each the inverse of an encoder:
 * `json.loads(x)` decodes `x`. `json.load` reads a file, not a message,
 * so it is left out.
 */
export const DECODERS: readonly ModuleCodec[] = [
  { module: "json", name: "loads", argument: 0, codec: "json" },
];

/** The encoder `module.name(...)` calls, given whether the object is that module. */
export function encoderCalled(
  name: string,
  isModule: (module: string) => boolean,
): ModuleCodec | null {
  return codecCalled(ENCODERS, name, isModule);
}

/** The decoder `module.name(...)` calls, given whether the object is that module. */
export function decoderCalled(
  name: string,
  isModule: (module: string) => boolean,
): ModuleCodec | null {
  return codecCalled(DECODERS, name, isModule);
}

function codecCalled(
  table: readonly ModuleCodec[],
  name: string,
  isModule: (module: string) => boolean,
): ModuleCodec | null {
  return table.find((one) => one.name === name && isModule(one.module)) ?? null;
}
