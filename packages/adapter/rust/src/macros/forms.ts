/**
 * Which form a macro call is read in, and its tokens read that way.
 *
 * Whoever defines a macro decides what its tokens mean, so a pack says
 * which form its own macros take, and the standard library's are listed
 * here. A macro no list mentions is read as an argument list when its
 * tokens are in parentheses, and stays one opaque value otherwise, or
 * when its tokens don't parse. When the project defines it with
 * `macro_rules!`, the arms say which arguments are a pattern or a type.
 * Nothing inside an unread macro is guessed.
 */

import { reparse, takenBetween } from "./reparse.js";
import { argumentKinds } from "./rules.js";
import {
  delimiterOf,
  pathText,
  textInside,
  tokenGroups,
  tokensIn,
} from "./tokens.js";

import type { RustNode } from "../parser.js";
import type { TakenText } from "./reparse.js";
import type { ArgumentKind, MacroArm } from "./rules.js";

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
  return standard ? listedMacro(name) : null;
}

/** The standard library macro with this name, for a path the name reader has followed out of the project. */
export function listedMacro(name: string): StandardMacro | null {
  return Object.hasOwn(STANDARD_MACROS, name)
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
      /** The tokens parsed as `f(..)`, a call whose arguments are the macro's values. */
      readonly call: RustNode;
      readonly standard: StandardMacro | null;
      /** The arguments the project's own macro takes as a pattern or a type, each parsed where one goes. */
      readonly slots: readonly RustNode[];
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

/** What a macro call goes to, as the name reader works it out: a standard macro, or the arms of the project's own `macro_rules!`. */
export interface MacroTarget {
  readonly standard: StandardMacro | null;
  readonly arms: readonly MacroArm[] | null;
}

type Reader = (
  invocation: RustNode,
  tree: RustNode,
  target: MacroTarget,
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
  return groups.length < count ? null : textOf(groups.flat());
}

/**
 * The text inside a token tree with the groups at `left` turned to
 * spaces, each with the comma after it, or before it for the last one.
 * Every other token keeps its place, so `m!(x, Some(n), y)` reads as
 * `f(x, y)` with x and y where they are written.
 */
function withoutGroups(tree: RustNode, left: ReadonlySet<number>): TakenText {
  const inside = textInside(tree);
  const commas = tokensIn(tree).filter((token) => token.type === ",");
  const groups = tokenGroups(tree) ?? [];
  const pieces = [...left].flatMap((index) => {
    const comma = commas[index] ?? commas[index - 1];
    return [groups[index] ?? [], comma === undefined ? [] : [comma]].flatMap(
      (tokens) => textOf(tokens) ?? [],
    );
  });
  let text = inside.text;
  for (const piece of pieces) {
    const start = piece.at - inside.at;
    const end = start + piece.text.length;
    text = `${text.slice(0, start)}${" ".repeat(end - start)}${text.slice(end)}`;
  }
  return { text, at: inside.at };
}

/** The text from a run of tokens' first to its last, or null for none. */
function textOf(tokens: readonly RustNode[]): TakenText | null {
  const first = tokens[0];
  const last = tokens.at(-1);
  return first === undefined || last === undefined
    ? null
    : takenBetween(first, last);
}

const SLOTS: Readonly<
  Record<Exclude<ArgumentKind, "value">, { before: string; field: string }>
> = {
  pattern: { before: "let ", field: "pattern" },
  type: { before: "let _: ", field: "type" },
};

/** A pattern or a type a macro takes, parsed in a `let` where one goes, or null when it doesn't parse there. */
function slotOf(
  invocation: RustNode,
  taken: TakenText,
  kind: Exclude<ArgumentKind, "value">,
): RustNode | null {
  const slot = SLOTS[kind];
  const root = reparse(taken, { before: slot.before, after: ";" }, invocation);
  const [statement, ...rest] = root.namedChildren;
  return root.hasError ||
    rest.length > 0 ||
    statement?.type !== "let_declaration"
    ? null
    : statement.childForFieldName(slot.field);
}

/** The text the values of an argument list are parsed from: the leading ones a standard macro reads, or all of them but those left for a slot. */
function valueText(
  tree: RustNode,
  standard: StandardMacro | null,
  left: ReadonlySet<number>,
): TakenText | null {
  if (standard?.expressions !== undefined) {
    return leadingArguments(tree, standard.expressions);
  }
  return left.size === 0 ? textInside(tree) : withoutGroups(tree, left);
}

const READERS: Record<MacroReading["form"], Reader> = {
  argumentList: (invocation, tree, { standard, arms }) => {
    const groups = tokenGroups(tree) ?? [];
    const kinds = arms === null ? [] : argumentKinds(arms, groups.length);
    const left = new Set(
      kinds.flatMap((kind, index) => (kind === "value" ? [] : [index])),
    );
    const taken = valueText(tree, standard, left);
    const root =
      taken === null
        ? null
        : reparse(taken, { before: "f(", after: ");" }, invocation);
    const call = root === null ? null : onlyExpression(root, "call_expression");
    const slots = [...left].flatMap((index) => {
      const kind = kinds[index];
      const taken = textOf(groups[index] ?? []);
      const slot =
        kind === undefined || kind === "value" || taken === null
          ? null
          : slotOf(invocation, taken, kind);
      return slot === null ? [] : [slot];
    });
    return call === null
      ? UNPARSED
      : { form: "argumentList", call, standard, slots };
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
  opaque: (_invocation, _tree, { standard }) =>
    opaque(
      standard === null
        ? "no pack says how its tokens read, and they aren't in parentheses"
        : "the standard library reads its tokens as text, not code",
    ),
};

const NOTHING_KNOWN: MacroTarget = { standard: null, arms: null };

/**
 * The form a macro call reads in: a pack's word, the standard library's,
 * or the argument list when its tokens are in parentheses. A project's
 * own macro reads the way an unlisted one does, with its arms saying
 * what each argument is.
 */
function formOf(
  path: string,
  tree: RustNode,
  declared: readonly MacroDeclaration[],
  target: MacroTarget,
): { form: MacroReading["form"]; target: MacroTarget } {
  const declaration = declared.find((each) => each.path.includes(path));
  if (declaration !== undefined) {
    return { form: declaration.form, target: NOTHING_KNOWN };
  }

  if (target.standard !== null && target.arms === null) {
    return { form: target.standard.form, target };
  }
  return {
    form: delimiterOf(tree) === "(" ? "argumentList" : "opaque",
    target: { standard: null, arms: target.arms },
  };
}

/**
 * Reads a macro call's tokens in its form. Without a `target` from the
 * name reader, a path is a standard macro when it is written bare or
 * under `std`, `core` or `alloc`.
 */
export function readMacro(
  invocation: RustNode,
  declared: readonly MacroDeclaration[],
  target?: MacroTarget,
): MacroReading {
  const tree = invocation.namedChildren.find(
    (child) => child.type === "token_tree",
  );
  if (tree === undefined || tree.hasError) {
    return opaque("its tokens have a syntax error");
  }
  const path = macroPathOf(invocation);
  const chosen = formOf(path, tree, declared, target ?? writtenTarget(path));
  return READERS[chosen.form](invocation, tree, chosen.target);
}

function writtenTarget(path: string): MacroTarget {
  return { standard: standardMacro(path), arms: null };
}
