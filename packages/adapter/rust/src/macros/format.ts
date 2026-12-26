/**
 * The pieces of a format string, the first argument of `format!` and the
 * other standard library macros that format, by `std::fmt`'s syntax.
 *
 * `{}` takes the next argument by position, `{1}` the argument at 1, and
 * `{name}` the argument written `name = ..` or, without one, the variable
 * of that name where the macro is called. `{{` and `}}` write a brace. A
 * format spec after `:` changes how a value is written and not which one,
 * except a width or a precision taken from an argument (`{:1$}`, `{:.*}`),
 * which this reader leaves unread.
 */

import { fileStart } from "../facts/keys.js";
import { stringLiteralValue } from "../facts/literals.js";
import { reparse } from "./reparse.js";

import type { RustNode } from "../parser.js";

/** Which argument a `{..}` writes. */
export type FormatHole =
  | { readonly kind: "next" }
  | { readonly kind: "index"; readonly index: number }
  | {
      readonly kind: "name";
      readonly name: string;
      /** Where the name starts in the format string. */
      readonly at: number;
    };

export type FormatPiece =
  | { readonly text: string }
  | {
      readonly hole: FormatHole;
      /** What comes after the `:`, which says how the value is written. */
      readonly spec: string;
    };

const NAME = /^(?:r#)?[A-Za-z_][A-Za-z0-9_]*$/;

function holeOf(argument: string, at: number): FormatHole | null {
  const name = argument.trim();
  if (name === "") {
    return { kind: "next" };
  }

  if (/^\d+$/.test(name)) {
    return { kind: "index", index: Number(name) };
  }
  const start = at + argument.length - argument.trimStart().length;
  return NAME.test(name) ? { kind: "name", name, at: start } : null;
}

/** The pieces of a format string, or null when it is not one this reader reads. */
export function formatPieces(format: string): FormatPiece[] | null {
  const pieces: FormatPiece[] = [];
  let text = "";
  let at = 0;
  while (at < format.length) {
    const brace = format.slice(at).search(/[{}]/);
    if (brace === -1) {
      text += format.slice(at);
      break;
    }

    const open = at + brace;
    text += format.slice(at, open);
    const char = format[open] ?? "";
    if (format[open + 1] === char) {
      text += char;
      at = open + 2;
      continue;
    }

    const close = format.indexOf("}", open);
    if (char === "}" || close === -1) {
      return null;
    }
    const inside = format.slice(open + 1, close);
    const colon = inside.indexOf(":");
    const argument = colon === -1 ? inside : inside.slice(0, colon);
    const spec = colon === -1 ? "" : inside.slice(colon + 1);
    const hole = /[$*]/.test(spec) ? null : holeOf(argument, open + 1);
    if (hole === null) {
      return null;
    }
    pieces.push({ text }, { hole, spec });
    text = "";
    at = close + 1;
  }
  pieces.push({ text });
  return pieces.filter((piece) => !("text" in piece) || piece.text !== "");
}

export type NameHole = Extract<FormatHole, { kind: "name" }>;

/** A piece of the text a format string writes: its own text, or the value one `{..}` writes. */
export type FormatPart =
  | { readonly text: string }
  | { readonly value: RustNode; readonly spec: string };

/** The arguments after the format string, by position and by the name `name = ..` gives them. */
export interface FormatArguments {
  readonly positional: readonly RustNode[];
  readonly keyword: readonly (readonly [string, RustNode])[];
}

/**
 * The variable a format string's `{name}` reads when no argument is
 * written under that name, parsed at its place in the string so it has a
 * node of its own. Null for a string with an escape before the name.
 */
export function capturedName(
  format: RustNode,
  hole: NameHole,
): RustNode | null {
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
  return name?.type === "identifier" ? name : null;
}

/**
 * The parts `format!("/users/{id}", ..)` writes, each hole the argument
 * it takes. `capture` gives the variable a `{name}` reads with no
 * argument of that name. Null when the string or one of its holes isn't
 * read.
 */
export function formatParts(
  format: RustNode | undefined,
  args: FormatArguments,
  capture: (format: RustNode, hole: NameHole) => RustNode | null,
): FormatPart[] | null {
  const text = format === undefined ? null : stringLiteralValue(format);
  const pieces = text === null ? null : formatPieces(text);
  if (format === undefined || pieces === null) {
    return null;
  }
  const named = new Map(args.keyword);
  const parts: FormatPart[] = [];
  let next = 0;
  for (const piece of pieces) {
    if ("text" in piece) {
      parts.push(piece);
      continue;
    }
    const value = holeValue(format, piece.hole, args, named, next, capture);
    next += piece.hole.kind === "next" ? 1 : 0;
    if (value === null) {
      return null;
    }
    parts.push({ value, spec: piece.spec });
  }
  return parts;
}

function holeValue(
  format: RustNode,
  hole: FormatHole,
  args: FormatArguments,
  named: ReadonlyMap<string, RustNode>,
  next: number,
  capture: (format: RustNode, hole: NameHole) => RustNode | null,
): RustNode | null {
  if (hole.kind === "name") {
    return named.get(hole.name) ?? capture(format, hole);
  }
  return args.positional[hole.kind === "index" ? hole.index : next] ?? null;
}
