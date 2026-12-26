/** What Ruby's strings, symbols, regular expressions and heredocs are in a body. */

import { at } from "@suss/resolution/body";

import { heredocOf } from "./heredocs.js";
import { type Making, partsOf } from "./making.js";
import { unknown } from "./targets.js";

import type { Expression, Literal, Template } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

type Is = Template["is"];

export const literal = (
  node: RbNode,
  is: Literal["is"],
  text: string,
): Literal => ({ kind: "literal", ...at(node), is, text });

/** `"order #{id}"`, `:"order_#{id}"`, and `/order-#{id}/`, which stays as it's written. */
export const textOf = (node: RbNode, is: Is, making: Making): Expression =>
  joined(node, is, partsOf(node), making);

/** `"one " "two"`, which Ruby joins. */
export const chained = (node: RbNode, making: Making): Expression =>
  joined(node, "text", partsOf(node).flatMap(partsOf), making);

/** `?a` is a text with one character. */
export function character(node: RbNode): Expression {
  const written = node.text.slice(1);
  const text = written.startsWith("\\") ? unescaped(written) : written;
  return text === null ? unknown(node) : literal(node, "text", text);
}

function joined(
  node: RbNode,
  is: Is,
  pieces: readonly RbNode[],
  making: Making,
): Expression {
  const values = making.eachInOrder(
    pieces.map((piece) => () => pieceOf(piece, is, making)),
  );
  return allOfThem(node, is, values);
}

/** Texts and the values between them, or one text when there are no values. */
function allOfThem(
  node: RbNode,
  is: Is,
  values: readonly Expression[],
): Expression {
  const parts: (string | Expression)[] = [];
  for (const value of values) {
    const last = parts.at(-1);
    if (!isPiece(value)) {
      parts.push(value);
      continue;
    }
    if (typeof last === "string") {
      parts[parts.length - 1] = last + value.text;
      continue;
    }
    parts.push(value.text);
  }
  const [only = ""] = parts;
  return parts.length < 2 && typeof only === "string"
    ? literal(node, is, only)
    : { kind: "template", ...at(node), is, parts };
}

const isPiece = (value: Expression): value is Literal =>
  value.kind === "literal" && value.is === "text";

function pieceOf(piece: RbNode, is: Is, making: Making): Expression {
  if (piece.type === "interpolation") {
    return valueOfStatements(piece, making);
  }
  if (piece.type !== "escape_sequence" || is === "pattern") {
    return literal(piece, "text", piece.text);
  }
  const text = unescaped(piece.text);
  return text === null ? unknown(piece) : literal(piece, "text", text);
}

/** `#{log(id); id}` runs every statement and uses the last. */
function valueOfStatements(node: RbNode, making: Making): Expression {
  const statements = partsOf(node);
  const last = statements.pop();
  if (last === undefined) {
    return literal(node, "text", "");
  }
  for (const statement of statements) {
    making.give(statement, "nowhere");
  }
  return making.expression(last);
}

// ---------------------------------------------------------------------------
// Heredocs
// ---------------------------------------------------------------------------

/** `<<~SQL` takes the indentation that all its lines have away. */
export function heredoc(node: RbNode, making: Making): Expression {
  const pieces = heredocOf(node).filter(({ type }) => type !== "heredoc_end");
  const values = making.eachInOrder(
    pieces.map((piece) => () => pieceOf(piece, "text", making)),
  );
  const isContent = (index: number): boolean =>
    pieces[index]?.type === "heredoc_content";
  const first = values[0];
  // The first piece starts with the end of the line that has the `<<~SQL` in it.
  if (first !== undefined && isContent(0) && isPiece(first)) {
    values[0] = { ...first, text: first.text.replace(/^\n/, "") };
  }
  if (!node.text.startsWith("<<~")) {
    return allOfThem(node, "text", values);
  }
  if (values.some((value, index) => isContent(index) && hasTabs(value))) {
    return unknown(node, values);
  }
  const indentation = indentationOf(values, isContent);
  const startsLine = (index: number): boolean =>
    index === 0 || endsLine(values[index - 1]);
  return allOfThem(
    node,
    "text",
    values.map((value, index) =>
      isContent(index) && isPiece(value)
        ? {
            ...value,
            text: withoutIndentation(
              value.text,
              indentation,
              startsLine(index),
            ),
          }
        : value,
    ),
  );
}

const endsLine = (value: Expression | undefined): boolean =>
  value !== undefined && isPiece(value) && value.text.endsWith("\n");

/** Ruby counts a tab as up to eight places, which nobody writes in a heredoc of a Ruby file. */
const hasTabs = (value: Expression): boolean =>
  isPiece(value) && /^ *\t/m.test(value.text);

/** The least indentation of a line that has something else in it. */
function indentationOf(
  values: readonly Expression[],
  isContent: (index: number) => boolean,
): number {
  const found: number[] = [];
  let startsLine = true;
  values.forEach((value, index) => {
    if (!isContent(index) || !isPiece(value)) {
      if (startsLine) {
        found.push(0);
      }
      startsLine = false;
      return;
    }
    const lines = value.text.split("\n");
    lines.forEach((line, at) => {
      const isLast = at === lines.length - 1;
      const goesOn = isLast && index < values.length - 1;
      const isBlank = line.trim() === "" && !goesOn;
      if ((at > 0 || startsLine) && !isBlank) {
        found.push(line.length - line.trimStart().length);
      }
    });
    startsLine = false;
  });
  return found.length === 0 ? 0 : Math.min(...found);
}

const withoutIndentation = (
  text: string,
  indentation: number,
  startsLine: boolean,
): string =>
  text
    .split("\n")
    .map((line, index) =>
      index > 0 || startsLine
        ? line.slice(
            Math.min(indentation, line.length - line.trimStart().length),
          )
        : line,
    )
    .join("\n");

// ---------------------------------------------------------------------------
// Escapes
// ---------------------------------------------------------------------------

const ESCAPES: Readonly<Record<string, string>> = {
  a: "\u0007",
  b: "\b",
  e: "\u001b",
  f: "\f",
  n: "\n",
  r: "\r",
  s: " ",
  t: "\t",
  v: "\v",
  "\n": "",
};

/** What `\n` or `\u00e9` is, or null for `\C-a` and one that isn't valid. */
function unescaped(sequence: string): string | null {
  const code = sequence.slice(1);
  const known = ESCAPES[code];
  if (known !== undefined) {
    return known;
  }
  const hexadecimal =
    /^(?:u\{([\da-f ]+)\}|u([\da-f]{4})|x([\da-f]{1,2}))$/i.exec(code);
  if (hexadecimal !== null) {
    const digits = hexadecimal.slice(1).find((one) => one !== undefined) ?? "";
    return digits
      .trim()
      .split(/ +/)
      .map((one) => characterWith(Number.parseInt(one, 16)))
      .join("");
  }
  if (/^[0-7]{1,3}$/.test(code)) {
    return characterWith(Number.parseInt(code, 8));
  }
  return /^[cCMux]/.test(code) ? null : code;
}

const characterWith = (code: number): string =>
  code <= 0x10ffff ? String.fromCodePoint(code) : "";
