/**
 * An argument as the source writes it, and the same argument with every
 * part computed at run time blanked out.
 *
 * Two calls that pass `"user:#{id}:posts"` and `"user:#{user.id}:posts"`
 * write the same key with a different value in the hole, so they share
 * a group. A bare name or a call is computed as a whole, so it blanks to
 * one hole and every such value groups together. The adapters record an
 * interpolated string as the text they read, so the holes are found in
 * that text by the syntax each language uses for them.
 */

import { HIDDEN_VALUE } from "@suss/behavioral-ir";

import type { RecordedArgument } from "../calls/passedArguments.js";

export interface SpelledArgument {
  /** The argument as the source writes it. */
  spelled: string;
  /** The same text with each computed part replaced by `_`. */
  blanked: string;
}

/** The hole every computed value blanks to. */
export const HOLE = "_";

/** How each language spells a null the caller wrote, keyed by the caller file's extension. */
const NULL_WORD: Record<string, string> = {
  rb: "nil",
  py: "None",
};

/** What comes between a keyword argument's name and its value, keyed the same way. */
const KEYWORD_MARK: Record<string, string> = {
  rb: ": ",
  py: "=",
};

export function spellArgument(
  argument: RecordedArgument,
  file: string,
): SpelledArgument {
  if (argument === null) {
    return { spelled: "?", blanked: HOLE };
  }
  return SPELLERS[argument.kind](argument as never, file);
}

/** A value the summaries record as a literal, such as a default or a value a condition compares with. */
export type LiteralValue = string | number | boolean | null;

/** A literal spelled the way a caller that wrote it out would be, so the two compare equal. */
export function spellLiteral(value: LiteralValue, file: string): string {
  return spellArgument(argumentOfLiteral(value), file).blanked;
}

function argumentOfLiteral(value: LiteralValue): RecordedArgument {
  if (value === null) {
    return { kind: "null" };
  }
  if (typeof value === "string") {
    return { kind: "string", value };
  }
  if (typeof value === "number") {
    return { kind: "number", value };
  }
  return { kind: "boolean", value };
}

/** The literal an argument writes out, or undefined for one computed at run time. */
export function literalOf(
  argument: RecordedArgument,
): LiteralValue | undefined {
  if (argument === null) {
    return undefined;
  }
  return LITERAL_OF[argument.kind]?.(argument as never);
}

const LITERAL_OF: Partial<{
  [K in NonNullable<RecordedArgument>["kind"]]: (
    argument: Extract<NonNullable<RecordedArgument>, { kind: K }>,
  ) => LiteralValue;
}> = {
  string: (argument) => argument.value,
  number: (argument) => argument.value,
  boolean: (argument) => argument.value,
  null: () => null,
};

type Speller<K extends string> = (
  argument: Extract<NonNullable<RecordedArgument>, { kind: K }>,
  file: string,
) => SpelledArgument;

const SPELLERS: {
  [K in NonNullable<RecordedArgument>["kind"]]: Speller<K>;
} = {
  string: (argument) => same(JSON.stringify(argument.value)),
  number: (argument) => same(String(argument.value)),
  boolean: (argument) => same(String(argument.value)),
  null: (_argument, file) => same(NULL_WORD[extensionOf(file)] ?? "null"),
  undefined: () => same("undefined"),
  object: (argument, file) => {
    const fields = spelledFields(argument.fields, file, ": ");
    return {
      spelled: `{${fields.spelled}}`,
      blanked: `{${fields.blanked}}`,
    };
  },
  keywords: (argument, file) =>
    spelledFields(
      argument.fields,
      file,
      KEYWORD_MARK[extensionOf(file)] ?? ": ",
    ),
  array: (argument, file) => {
    const items = argument.items.map((item) => spellArgument(item, file));
    return {
      spelled: `[${items.map((item) => item.spelled).join(", ")}]`,
      blanked: `[${items.map((item) => item.blanked).join(", ")}]`,
    };
  },
  template: (argument) => writtenText(argument.sourceText),
  // Calls with a hidden value go in one group that says so.
  identifier: (argument) =>
    argument.name === HIDDEN_VALUE
      ? same(HIDDEN_VALUE)
      : writtenText(argument.name),
  call: (argument, file) => ({
    spelled: `${argument.callee}(${argument.args.map((arg) => spellArgument(arg, file).spelled).join(", ")})`,
    blanked: HOLE,
  }),
};

function same(text: string): SpelledArgument {
  return { spelled: text, blanked: text };
}

function spelledFields(
  fields: Record<string, RecordedArgument>,
  file: string,
  mark: string,
): SpelledArgument {
  const spelled = Object.entries(fields).map(([name, value]) => ({
    name,
    ...spellArgument(value, file),
  }));
  return {
    spelled: spelled
      .map((one) => `${one.name}${mark}${one.spelled}`)
      .join(", "),
    blanked: spelled
      .map((one) => `${one.name}${mark}${one.blanked}`)
      .join(", "),
  };
}

function extensionOf(file: string): string {
  return file.slice(file.lastIndexOf(".") + 1);
}

/**
 * Text the adapter copied from the source. A string literal with
 * interpolation keeps its fixed parts. Anything else is an expression,
 * computed as a whole.
 */
function writtenText(text: string): SpelledArgument {
  const spelled = text.replace(/\s+/g, " ").trim();
  const quoting = QUOTINGS.find((one) => one.opens.test(spelled));
  if (quoting === undefined) {
    return { spelled, blanked: HOLE };
  }
  return { spelled, blanked: blankHoles(spelled, quoting) };
}

interface Quoting {
  opens: RegExp;
  hole: RegExp;
  /** Text that looks like a hole and is not one, such as Python's `{{`. */
  escape?: RegExp;
}

/**
 * The ways a string literal with holes starts, and how a hole opens in
 * it. Ruby writes `"#{x}"`, JavaScript `` `${x}` ``, and Python
 * `f"{x}"`, where `{{` is a brace and not a hole.
 */
const QUOTINGS: readonly Quoting[] = [
  { opens: /^`/, hole: /\$\{/y },
  {
    opens: /^(?:[rR]?[fF]|[fF][rR])["']/,
    hole: /\{/y,
    escape: /\{\{|\}\}/y,
  },
  { opens: /^["']/, hole: /#\{/y },
];

/** The text with the inside of every hole replaced by `_`, braces counted so a hole may contain braces. */
function blankHoles(text: string, quoting: Quoting): string {
  let blanked = "";
  let at = 0;
  while (at < text.length) {
    const escaped = matchAt(quoting.escape, text, at);
    if (escaped !== null) {
      blanked += escaped;
      at += escaped.length;
      continue;
    }
    const opened = matchAt(quoting.hole, text, at);
    if (opened === null) {
      blanked += text[at];
      at += 1;
      continue;
    }
    const close = closingBrace(text, at + opened.length);
    blanked += `${opened}${HOLE}}`;
    at = close + 1;
  }
  return blanked;
}

/** The text a sticky pattern matches starting at `at`, or null. */
function matchAt(
  pattern: RegExp | undefined,
  text: string,
  at: number,
): string | null {
  if (pattern === undefined) {
    return null;
  }
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? null;
}

function closingBrace(text: string, from: number): number {
  let depth = 1;
  for (let at = from; at < text.length; at += 1) {
    depth += BRACE_DEPTH[text[at] ?? ""] ?? 0;
    if (depth === 0) {
      return at;
    }
  }
  return text.length - 1;
}

const BRACE_DEPTH: Record<string, number> = { "{": 1, "}": -1 };
