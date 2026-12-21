/**
 * Which form a macro call is read in, and its tokens read that way.
 *
 * Whoever defines a macro decides what its tokens mean, so a pack says
 * which form its own macros take, and the standard library's are listed
 * here. A macro no list mentions is read as an argument list when its
 * tokens are in parentheses, and stays one opaque value otherwise, or
 * when its tokens don't parse. Nothing inside an unread macro is guessed.
 */

import { reparse, takenBetween } from "./reparse.js";
import {
  delimiterOf,
  pathText,
  textInside,
  tokenGroups,
  tokensIn,
} from "./tokens.js";

import type { RustNode } from "../parser.js";
import type { TakenText } from "./reparse.js";

/**
 * How a pack says its macro's tokens read: as an argument list, `f(..)`;
 * as JSON whose values are Rust expressions, `json!({ "id": id })`; or as
 * items, `lazy_static! { static ref X: T = ..; }`.
 */
export type MacroForm = "argumentList" | "jsonBody" | "items";

/** One macro of a pack's library, under each path the library lets it be written. */
export interface MacroDeclaration {
  /** Such as `["serde_json::json", "json"]`. */
  readonly path: readonly string[];
  readonly form: MacroForm;
}

/** What a standard library macro gives, beside the form its tokens read in. */
export interface StandardMacro {
  readonly form: MacroForm | "list" | "opaque";
  /** The position of the format string, for a macro whose value is the text it formats. */
  readonly formatsAt?: number;
  /** Whether its value is its arguments joined, as `concat!` gives. */
  readonly joins?: boolean;
  /** How many of its arguments are expressions, for a macro whose later tokens are a pattern. */
  readonly expressions?: number;
}

const ARGUMENTS: StandardMacro = { form: "argumentList" };

/**
 * The standard library's macros. `env!` and `option_env!` read a variable
 * when the crate is compiled, so they are calls of the macro and never a
 * read of the environment at run time. `vec!` is the list it builds.
 * `matches!` and the two `assert_matches` take a pattern after their
 * first argument, and `stringify!` takes any tokens as text, so none of
 * them has those tokens read as code.
 */
const STANDARD_MACROS: Readonly<Record<string, StandardMacro>> = {
  format: { form: "argumentList", formatsAt: 0 },
  format_args: { form: "argumentList", formatsAt: 0 },
  concat: { form: "argumentList", joins: true },
  matches: { form: "argumentList", expressions: 1 },
  assert_matches: { form: "argumentList", expressions: 1 },
  debug_assert_matches: { form: "argumentList", expressions: 1 },
  stringify: { form: "opaque" },
  vec: { form: "list" },
  thread_local: { form: "items" },
  ...Object.fromEntries(
    [
      "print",
      "println",
      "eprint",
      "eprintln",
      "write",
      "writeln",
      "panic",
      "unreachable",
      "todo",
      "unimplemented",
      "assert",
      "assert_eq",
      "assert_ne",
      "debug_assert",
      "debug_assert_eq",
      "debug_assert_ne",
      "dbg",
      "env",
      "option_env",
    ].map((name) => [name, ARGUMENTS]),
  ),
};

const STANDARD_CRATES: ReadonlySet<string> = new Set(["std", "core", "alloc"]);

/** The standard library macro a path is written as, bare or under `std`, `core` or `alloc`. */
export function standardMacro(path: string): StandardMacro | null {
  const segments = path.split("::");
  const [crate] = segments;
  const name = segments.at(-1) ?? "";
  const standard =
    segments.length === 1 ||
    (segments.length === 2 &&
      crate !== undefined &&
      STANDARD_CRATES.has(crate));
  return standard && Object.hasOwn(STANDARD_MACROS, name)
    ? (STANDARD_MACROS[name] ?? null)
    : null;
}

/** A macro call's path as written, such as `format` or `serde_json::json`. */
export function macroPathOf(invocation: RustNode): string {
  const path = invocation.childForFieldName("macro");
  return path === null ? "" : pathText([path]);
}

/** How one macro call's tokens were read. */
export type MacroReading =
  | {
      readonly form: "argumentList";
      /** The tokens parsed as `f(..)`, a call whose arguments are the macro's. */
      readonly call: RustNode;
      readonly standard: StandardMacro | null;
    }
  | { readonly form: "list"; readonly list: RustNode }
  | { readonly form: "jsonBody"; readonly tokens: readonly RustNode[] }
  | { readonly form: "items"; readonly items: readonly RustNode[] }
  | { readonly form: "opaque"; readonly reason: string };

function opaque(reason: string): MacroReading {
  return { form: "opaque", reason };
}

const UNPARSED = opaque(
  "its tokens don't parse in the form its macro is read in",
);

/** The one expression a parse of `before tokens after;` gives, or null when it gives anything else. */
function onlyExpression(root: RustNode, type: string): RustNode | null {
  const [statement, ...rest] = root.namedChildren;
  const expression = statement?.namedChildren[0];
  return root.hasError ||
    rest.length > 0 ||
    statement?.type !== "expression_statement" ||
    expression?.type !== type
    ? null
    : expression;
}

type Reader = (
  invocation: RustNode,
  tree: RustNode,
  standard: StandardMacro | null,
) => MacroReading;

/**
 * `static ref NAME: T = ..;` is how lazy_static writes an item, and Rust
 * itself writes it without `ref`. Each `ref` after `static` becomes spaces,
 * so every other token keeps its place.
 */
function withoutRef(tree: RustNode): string {
  const { text } = textInside(tree);
  const tokens = tokensIn(tree);
  const start = tree.startIndex + 1;
  let written = text;
  tokens.forEach((token, index) => {
    if (token.text === "ref" && tokens[index - 1]?.type === "static") {
      const at = token.startIndex - start;
      written = `${written.slice(0, at)}   ${written.slice(at + 3)}`;
    }
  });
  return written;
}

/** The text of a macro's first `count` arguments, or null when it has fewer. */
function leadingArguments(tree: RustNode, count: number): TakenText | null {
  const groups = tokenGroups(tree)?.slice(0, count) ?? [];
  const first = groups[0]?.[0];
  const last = groups.at(-1)?.at(-1);
  return groups.length < count || first === undefined || last === undefined
    ? null
    : takenBetween(first, last);
}

const READERS: Record<MacroReading["form"], Reader> = {
  argumentList: (invocation, tree, standard) => {
    const taken =
      standard?.expressions === undefined
        ? textInside(tree)
        : leadingArguments(tree, standard.expressions);
    const root =
      taken === null
        ? null
        : reparse(taken, { before: "f(", after: ");" }, invocation);
    const call = root === null ? null : onlyExpression(root, "call_expression");
    return call === null ? UNPARSED : { form: "argumentList", call, standard };
  },
  list: (invocation, tree) => {
    const root = reparse(
      textInside(tree),
      { before: "[", after: "];" },
      invocation,
    );
    const list = onlyExpression(root, "array_expression");
    return list === null ? UNPARSED : { form: "list", list };
  },
  jsonBody: (_invocation, tree) => ({
    form: "jsonBody",
    tokens: tokensIn(tree),
  }),
  items: (invocation, tree) => {
    const { at } = textInside(tree);
    const root = reparse(
      { text: withoutRef(tree), at },
      { before: "", after: "" },
      invocation,
    );
    return root.hasError
      ? UNPARSED
      : { form: "items", items: root.namedChildren };
  },
  opaque: (_invocation, _tree, standard) =>
    opaque(
      standard === null
        ? "no pack says how its tokens read, and they aren't in parentheses"
        : "the standard library reads its tokens as text, not code",
    ),
};

/** The form a macro call reads in: a pack's word, the standard library's, or the argument list when its tokens are in parentheses. */
function formOf(
  path: string,
  tree: RustNode,
  declared: readonly MacroDeclaration[],
): { form: MacroReading["form"]; standard: StandardMacro | null } {
  const declaration = declared.find((each) => each.path.includes(path));
  if (declaration !== undefined) {
    return { form: declaration.form, standard: null };
  }
  const standard = standardMacro(path);
  if (standard !== null) {
    return { form: standard.form, standard };
  }
  return {
    form: delimiterOf(tree) === "(" ? "argumentList" : "opaque",
    standard: null,
  };
}

/** Reads a macro call's tokens in its form. */
export function readMacro(
  invocation: RustNode,
  declared: readonly MacroDeclaration[],
): MacroReading {
  const tree = invocation.namedChildren.find(
    (child) => child.type === "token_tree",
  );
  if (tree === undefined || tree.hasError) {
    return opaque("its tokens have a syntax error");
  }
  const { form, standard } = formOf(macroPathOf(invocation), tree, declared);
  return READERS[form](invocation, tree, standard);
}
