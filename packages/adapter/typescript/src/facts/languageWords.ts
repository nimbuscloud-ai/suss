/**
 * What the language's own library does, said the way a pack says what
 * its library does.
 *
 * `Object.assign(target, ...sources)` hands back `target`, and no file
 * suss reads says so, because the function is part of the runtime. The
 * store adds these words to every run, whatever packs it has. The
 * extractor records a call of a global under `GLOBAL_MODULE` and the
 * global's dotted name, so a project value called `Object` is declared
 * somewhere else and does not match.
 *
 * `f.bind(x)` hands back a function that runs `f`. That word matches on
 * the method's name alone, like a `.bind` a project class declares.
 */

import { GLOBAL_MODULE } from "@suss/resolution";

import type { UnwrapsByName } from "@suss/resolution";

export const OBJECT_ASSIGN: UnwrapsByName = {
  module: GLOBAL_MODULE,
  name: "Object.assign",
  argument: 0,
};

export const LANGUAGE_WRAPPERS: readonly UnwrapsByName[] = [
  OBJECT_ASSIGN,
  { module: GLOBAL_MODULE, name: "Object.freeze", argument: 0 },
];

export const LANGUAGE_RECEIVER_RETURNS: readonly string[] = ["bind"];

/** The methods the language gives every function. */
export type FunctionMethod = "call" | "apply" | "bind";

export interface FunctionMethodUse {
  /** Whether calling the method runs the function, which `bind` does not. */
  runs: boolean;
  /** Which argument the function is handed first, or null when they go in an array. */
  argumentsFrom: number | null;
}

/**
 * `fn.call(self, a)` and `fn.apply(self, [a])` run `fn`, and
 * `fn.bind(self)` hands back a function that runs it.
 */
export const FUNCTION_METHODS: Readonly<
  Record<FunctionMethod, FunctionMethodUse>
> = {
  call: { runs: true, argumentsFrom: 1 },
  apply: { runs: true, argumentsFrom: null },
  bind: { runs: false, argumentsFrom: 1 },
};

/**
 * The globals that the language spec says only look at what they are
 * given and never run the program's code on an ordinary object.
 * `Object.freeze` stops later writes and keeps every field as it was.
 * `Number` and `Object.entries` are left out, since converting a value
 * calls its `valueOf` and reading a field runs its getter.
 */
export const LANGUAGE_CALLS_LEAVING_ARGUMENTS_ALONE: ReadonlySet<string> =
  new Set([
    "Object.freeze",
    "Object.keys",
    "Object.getOwnPropertyNames",
    "Object.isFrozen",
    "Object.isSealed",
    "Object.isExtensible",
    "Object.is",
    "Array.isArray",
    "Boolean",
    "Number.isInteger",
    "Number.isSafeInteger",
    "Number.isFinite",
    "Number.isNaN",
  ]);

/** The globals that convert their first argument to a number. */
export const NUMBER_GLOBALS: ReadonlySet<string> = new Set([
  "Number",
  "parseInt",
  "parseFloat",
  "BigInt",
]);

/** The ones that give NaN for a missing value. `BigInt` throws instead. */
export const NAN_WITHOUT_VALUE: ReadonlySet<string> = new Set([
  "Number",
  "parseInt",
  "parseFloat",
  "Number.parseInt",
  "Number.parseFloat",
]);

/** The globals that convert their first argument to another type. */
export const CONVERTING_GLOBALS: ReadonlySet<string> = new Set([
  ...NUMBER_GLOBALS,
  "String",
]);

/**
 * The globals that read what they are given, called or built with `new`,
 * and write none of it back. Reading may run a getter, `toJSON` or
 * `valueOf` the program defines, so the value engine trusts only the
 * stricter list above. Whether a run writes through a value reads both.
 */
export const LANGUAGE_CALLS_READING_ARGUMENTS: ReadonlySet<string> = new Set([
  ...LANGUAGE_CALLS_LEAVING_ARGUMENTS_ALONE,
  ...CONVERTING_GLOBALS,
  "JSON.stringify",
  "JSON.parse",
  "Object.entries",
  "Object.values",
  "Object.hasOwn",
  "Object.getPrototypeOf",
  "Object.getOwnPropertyDescriptor",
  "Object.getOwnPropertyDescriptors",
  "structuredClone",
  "encodeURIComponent",
  "decodeURIComponent",
  "encodeURI",
  "decodeURI",
  "isNaN",
  "isFinite",
  "Number.parseInt",
  "Number.parseFloat",
  "Date",
  "Date.parse",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "RegExp",
  "Map",
  "Set",
  "Math.abs",
  "Math.ceil",
  "Math.floor",
  "Math.round",
  "Math.trunc",
  "Math.sign",
  "Math.max",
  "Math.min",
  "Math.pow",
  "Math.sqrt",
]);

const ARRAY_READS: ReadonlySet<string> = new Set([
  "at",
  "entries",
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "keys",
  "lastIndexOf",
  "map",
  "reduce",
  "reduceRight",
  "slice",
  "some",
  "toLocaleString",
  "toReversed",
  "toSorted",
  "toString",
  "values",
]);

const MAP_READS: ReadonlySet<string> = new Set([
  "entries",
  "forEach",
  "get",
  "has",
  "keys",
  "values",
]);

const SET_READS: ReadonlySet<string> = new Set([
  "entries",
  "forEach",
  "has",
  "isDisjointFrom",
  "isSubsetOf",
  "isSupersetOf",
  "keys",
  "values",
]);

/**
 * The methods of the built-in types that change neither the value they
 * are called on nor what they are given, and keep none of what they are
 * given, by the lib interface that declares them. Whether a run writes
 * through a value is the only question that reads this. A callback one
 * of them runs gets the value's elements, so that question still follows
 * the callback. A string's `match`, `replace` and `search` and a RegExp's
 * `test` and `exec` are left out, since they move a global RegExp's
 * `lastIndex`. A promise's `then`, `catch` and `finally` keep the
 * callbacks they are given, so `Promise` lists none.
 */
export const BUILT_IN_METHODS_LEAVING_VALUES_ALONE: ReadonlyMap<
  string,
  ReadonlySet<string>
> = new Map([
  ["Array", ARRAY_READS],
  ["ReadonlyArray", ARRAY_READS],
  ["Map", MAP_READS],
  ["ReadonlyMap", MAP_READS],
  ["Set", SET_READS],
  ["ReadonlySet", SET_READS],
  [
    "String",
    new Set([
      "at",
      "charAt",
      "charCodeAt",
      "codePointAt",
      "concat",
      "endsWith",
      "includes",
      "indexOf",
      "isWellFormed",
      "lastIndexOf",
      "localeCompare",
      "normalize",
      "padEnd",
      "padStart",
      "repeat",
      "slice",
      "split",
      "startsWith",
      "substr",
      "substring",
      "toLocaleLowerCase",
      "toLocaleUpperCase",
      "toLowerCase",
      "toString",
      "toUpperCase",
      "toWellFormed",
      "trim",
      "trimEnd",
      "trimLeft",
      "trimRight",
      "trimStart",
      "valueOf",
    ]),
  ],
  [
    "Object",
    new Set([
      "hasOwnProperty",
      "isPrototypeOf",
      "propertyIsEnumerable",
      "toLocaleString",
      "toString",
      "valueOf",
    ]),
  ],
  [
    "Date",
    new Set([
      "getDate",
      "getDay",
      "getFullYear",
      "getHours",
      "getMilliseconds",
      "getMinutes",
      "getMonth",
      "getSeconds",
      "getTime",
      "getTimezoneOffset",
      "getUTCDate",
      "getUTCDay",
      "getUTCFullYear",
      "getUTCHours",
      "getUTCMilliseconds",
      "getUTCMinutes",
      "getUTCMonth",
      "getUTCSeconds",
      "toDateString",
      "toISOString",
      "toJSON",
      "toLocaleDateString",
      "toLocaleString",
      "toLocaleTimeString",
      "toString",
      "toTimeString",
      "toUTCString",
      "valueOf",
    ]),
  ],
  ["RegExp", new Set(["toString"])],
]);

/** The globals that say yes or no about what they are given. */
export const GLOBAL_TESTS: ReadonlySet<string> = new Set([
  "Array.isArray",
  "Boolean",
  "Number.isFinite",
  "Number.isInteger",
  "Number.isNaN",
  "Number.isSafeInteger",
  "Object.hasOwn",
  "Object.is",
  "isFinite",
  "isNaN",
]);

/** The methods of the built-in types that say yes or no. Any receiver's method of the name matches. */
export const TEST_METHODS: ReadonlySet<string> = new Set([
  "endsWith",
  "every",
  "has",
  "hasOwnProperty",
  "includes",
  "some",
  "startsWith",
  "test",
]);

/** The global that makes a promise of what it is given. */
export const PROMISE_OF = "Promise.resolve";

/** The methods that convert the value they are called on. */
export const CONVERTING_METHODS: ReadonlySet<string> = new Set(["toString"]);

/** The method a `Map` reads one entry through. */
export const MAP_ENTRY_READ = "get";

/** The method a program puts an entry into a `Map` through. */
export const MAP_ENTRY_WRITE = "set";

/** The array methods that change the array they are called on. */
export const ARRAY_RECEIVER_WRITES: ReadonlySet<string> = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

/**
 * The methods of an array, a `Map` or a `Set` that change what they are
 * called on. A method a project class declares under one of these names
 * matches too.
 */
export const RECEIVER_WRITES: ReadonlySet<string> = new Set([
  ...ARRAY_RECEIVER_WRITES,
  MAP_ENTRY_WRITE,
  "add",
  "delete",
  "clear",
]);

/** The array methods that run a callback once per element, passing it the element and then its position. */
export const ELEMENT_CALLBACK_METHODS: ReadonlySet<string> = new Set([
  "map",
  "forEach",
]);

/** The array method that builds a new list from what its callback returns for each element. */
export const MAPPING_METHOD = "map";

/** A global function that encodes or decodes one of its arguments. */
export interface GlobalCodec {
  /** The callee, spelled as a dotted path. */
  readonly callee: string;
  /** Which argument is the value encoded or decoded. */
  readonly argument: number;
  readonly codec: string;
}

/**
 * The language's own encoders. A call matches by how its callee is
 * spelled, so a project that declares a `JSON` of its own still matches,
 * the way every reader of a serialized payload has matched it.
 */
export const ENCODERS: readonly GlobalCodec[] = [
  { callee: "JSON.stringify", argument: 0, codec: "json" },
];

/** The language's own decoders, each the inverse of an encoder, matched the same way. */
export const DECODERS: readonly GlobalCodec[] = [
  { callee: "JSON.parse", argument: 0, codec: "json" },
];
