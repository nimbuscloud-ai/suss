/**
 * What Ruby's own methods do, said the way a pack says what its library
 * does. `%i[a b].freeze` and `list.dup` hand back the object they are
 * called on, so a name written as either one is the list. No file suss
 * reads says so, because both methods are part of the language.
 *
 * The resolution rules and the value evaluator read the same list, so a
 * value followed across files and one settled inside a file agree.
 */

export const RECEIVER_RETURNS: readonly string[] = ["freeze", "dup", "tap"];

/** The method that `object[key]` runs. */
export const SUBSCRIPT_METHOD = "[]";

/** Methods that give a list with every name of the list they are called on, however else they change it. */
export const KEEPS_ELEMENTS: ReadonlySet<string> = new Set([
  "flatten",
  "compact",
  "uniq",
  "freeze",
  "dup",
  "sort",
  "reverse",
]);

/** The methods of `Array` and `Hash` that change what they are called on, beside the ones whose name ends in `!`. */
export const COLLECTION_CHANGES: ReadonlySet<string> = new Set([
  "<<",
  "append",
  "clear",
  "concat",
  "delete",
  "delete_at",
  "delete_if",
  "fill",
  "insert",
  "keep_if",
  "pop",
  "prepend",
  "push",
  "replace",
  "shift",
  "store",
  "unshift",
  "update",
]);

/** `Hash`'s methods that read the entry under the key they are passed first, and whether the entry stays. */
export const HASH_ENTRY_METHODS: Readonly<
  Record<string, { readonly takesOut: boolean }>
> = {
  delete: { takesOut: true },
  dig: { takesOut: false },
  fetch: { takesOut: false },
};

/** `Array`'s method for its first entry, `args.first`. */
export const FIRST_ENTRY_METHOD = "first";

/** The names a method's unnamed `*` and `**` are known under, which no Ruby parameter can have. */
export const UNNAMED_REST = "*";
export const UNNAMED_KEYWORDS = "**";

/**
 * `tap` runs its block on the receiver before it hands the receiver back,
 * so `report.tap(&:read!)` calls `read!` on `report`.
 */
export const TAP_METHOD = "tap";

/**
 * Methods that run the block they are handed before they return, so a
 * call in the block runs where the method is called: a loop over a list
 * or a count, `tap`, and `class_eval` and its kin, which run the block on
 * a class or an object. Ruby defines them all, so no pack lists them.
 */
export const RUNS_BLOCK_IN_PLACE: ReadonlySet<string> = new Set([
  "each",
  "each_with_index",
  "each_with_object",
  "each_pair",
  "each_key",
  "each_value",
  "map",
  "times",
  "tap",
  "class_eval",
  "class_exec",
  "module_eval",
  "module_exec",
  "instance_eval",
  "instance_exec",
]);

/** The methods that convert the value they are called on to another type. */
export const CONVERTING_METHODS: ReadonlySet<string> = new Set([
  "to_i",
  "to_s",
  "to_f",
  "to_sym",
]);

/**
 * `Enumerable`'s methods that build a new array from what the block
 * returns for each element. `collect` is the same method as `map`.
 */
export const MAPPING_METHODS: ReadonlySet<string> = new Set(["map", "collect"]);

/** Kernel's functions that convert their first argument to another type. */
export const CONVERTING_FUNCTIONS: ReadonlySet<string> = new Set([
  "Integer",
  "String",
  "Float",
]);

/**
 * Methods every Ruby object has from `Object` and `Kernel`. A module that
 * calls one of these bare runs the language's own method, whichever
 * class includes it.
 */
export const OBJECT_METHODS: ReadonlySet<string> = new Set([
  "Array",
  "Float",
  "Hash",
  "Integer",
  "String",
  "abort",
  "binding",
  "block_given?",
  "caller",
  "catch",
  "class",
  "clone",
  "define_singleton_method",
  "dup",
  "eql?",
  "equal?",
  "eval",
  "exit",
  "extend",
  "fail",
  "format",
  "freeze",
  "frozen?",
  "hash",
  "inspect",
  "instance_of?",
  "instance_variable_defined?",
  "instance_variable_get",
  "instance_variable_set",
  "instance_variables",
  "is_a?",
  "itself",
  "kind_of?",
  "lambda",
  "loop",
  "method",
  "methods",
  "nil?",
  "object_id",
  "p",
  "pp",
  "print",
  "printf",
  "proc",
  "public_send",
  "puts",
  "raise",
  "rand",
  "require",
  "require_relative",
  "respond_to?",
  "send",
  "singleton_class",
  "sleep",
  "sprintf",
  "srand",
  "system",
  "tap",
  "then",
  "throw",
  "to_s",
  "warn",
  "yield_self",
]);

/** The methods that run, on the receiver, the method whose name is their first argument. */
export const SENDING_METHODS: ReadonlySet<string> = new Set([
  "send",
  "public_send",
  "__send__",
]);

/** The methods that define a method with the block they are given, so the block runs each time that method is called. */
export const METHOD_DEFINERS: ReadonlySet<string> = new Set([
  "define_method",
  "define_singleton_method",
]);

/** Kernel's method that hands back, as an object, the method whose name it is given. */
export const METHOD_REFERENCE = "method";

/** The method that runs a proc or a lambda, `f.call(x)`. */
export const INVOKE_METHOD = "call";

/** Kernel's methods that hand back the block they are given as a proc. */
export const BLOCK_WRAPPERS: ReadonlySet<string> = new Set(["proc", "lambda"]);

/** The class whose `new` hands back its block as a proc. */
export const PROC_CLASS = "Proc";

/**
 * The method every Ruby class runs to make one of itself. An instance
 * has no `new`, so a read of it keeps its plain name wherever it is
 * written, and the one rule for a construction matches that name.
 */
export const CONSTRUCTOR = "new";

/** The method Ruby runs on a new instance. */
export const INITIALIZE_METHOD = "initialize";

/** The method that returns the class an instance is one of. */
export const CLASS_OF_INSTANCE = "class";

/** Methods of a constant that encode or decode one of their arguments, `JSON.generate(x)`. */
export interface ConstantEncoder {
  readonly constant: string;
  readonly methods: readonly string[];
  /** Which positional argument is the value encoded or decoded. */
  readonly argument: number;
  readonly codec: string;
}

/** A method that encodes the value it is called on, `x.to_json`. */
export interface ReceiverEncoder {
  readonly method: string;
  readonly of: "receiver";
  readonly codec: string;
}

/**
 * The standard library's encoders. The `json` library adds `to_json` to
 * every object, so the value encoded can be the receiver.
 */
export const ENCODERS: readonly (ConstantEncoder | ReceiverEncoder)[] = [
  {
    constant: "JSON",
    methods: ["generate", "pretty_generate", "dump"],
    argument: 0,
    codec: "json",
  },
  { method: "to_json", of: "receiver", codec: "json" },
];

/**
 * The standard library's decoders, the inverse of the encoders above.
 * `JSON.load` also takes an IO, and a message it is handed is still a
 * decode of the message.
 */
export const DECODERS: readonly ConstantEncoder[] = [
  { constant: "JSON", methods: ["parse", "load"], argument: 0, codec: "json" },
];
