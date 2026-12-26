/**
 * The standard library macros the value engine reads: `format!` and
 * `format_args!` as a template of their format string's parts, `concat!`
 * as its arguments one after the other, and `vec!` as the list it
 * builds. Any other macro is a value nobody knows.
 *
 * A macro's tokens are parsed again the first time the lowering asks for
 * them, and kept, so the engine sees the same argument nodes on every
 * read. A key the facts give for a node inside a macro's tokens is found
 * in that parse too.
 */

import { fileEnd, fileStart } from "../facts/keys.js";
import { LITERAL_TYPES, stringLiteralValue } from "../facts/literals.js";
import { valuesIn } from "../facts/values.js";
import { capturedName, formatParts } from "../macros/format.js";
import { readMacro } from "../macros/forms.js";

import type { FormatPart, NameHole } from "../macros/format.js";
import type { MacroReading } from "../macros/forms.js";
import type { RustNode } from "../parser.js";

const readings = new WeakMap<RustNode, MacroReading>();

/** A macro call's tokens, read in the form the standard library gives its macro. */
export function macroReading(invocation: RustNode): MacroReading {
  const known = readings.get(invocation);
  if (known !== undefined) {
    return known;
  }
  const reading = readMacro(invocation, []);
  readings.set(invocation, reading);
  return reading;
}

const captured = new WeakMap<RustNode, Map<number, RustNode | null>>();

function capturedOnce(format: RustNode, hole: NameHole): RustNode | null {
  let names = captured.get(format);
  if (names === undefined) {
    names = new Map();
    captured.set(format, names);
  }
  if (!names.has(hole.at)) {
    names.set(hole.at, capturedName(format, hole));
  }
  return names.get(hole.at) ?? null;
}

/** The arguments of a macro read as an argument list, with `name = value` apart. */
function argumentsOf(call: RustNode): {
  positional: RustNode[];
  keyword: [string, RustNode][];
} {
  const positional: RustNode[] = [];
  const keyword: [string, RustNode][] = [];
  for (const argument of valuesIn(call.childForFieldName("arguments"))) {
    const name = argument.childForFieldName("left");
    const value = argument.childForFieldName("right");
    if (
      argument.type === "assignment_expression" &&
      name?.type === "identifier" &&
      value !== null
    ) {
      keyword.push([name.text, value]);
      continue;
    }
    positional.push(argument);
  }
  return { positional, keyword };
}

/** `concat!("a", x, 1)`: each literal as its text, and each other argument as a value. */
function joinedParts(args: readonly RustNode[]): FormatPart[] {
  return args.map((argument) => {
    const text = LITERAL_TYPES.has(argument.type)
      ? (stringLiteralValue(argument) ?? argument.text)
      : null;
    return text === null ? { value: argument, spec: "" } : { text };
  });
}

/** The parts of the text a `format!` or a `concat!` call gives, or null for any other macro. */
export function textParts(invocation: RustNode): FormatPart[] | null {
  const reading = macroReading(invocation);
  if (reading.form !== "argumentList" || reading.standard === null) {
    return null;
  }
  const { positional, keyword } = argumentsOf(reading.call);
  if (reading.standard.joins === true) {
    return joinedParts(positional);
  }
  const at = reading.standard.formatsAt;
  if (at === undefined) {
    return null;
  }
  return formatParts(
    positional[at],
    { positional: positional.slice(at + 1), keyword },
    capturedOnce,
  );
}

/** The elements `vec![a, b]` builds, or null for any other macro. */
export function listElements(invocation: RustNode): RustNode[] | null {
  const reading = macroReading(invocation);
  return reading.form === "list" ? valuesIn(reading.list) : null;
}

/** The tree a macro's tokens were read into, to look for a node in. */
function readTreeOf(reading: MacroReading): RustNode | null {
  if (reading.form === "argumentList") {
    return reading.call;
  }
  return reading.form === "list" ? reading.list : null;
}

/** The macro call whose tokens a node is one of, below `root`. */
function macroAround(node: RustNode, root: RustNode): RustNode | null {
  let inTokens = false;
  for (let at: RustNode | null = node; at !== null && at !== root; ) {
    inTokens ||= at.type === "token_tree";
    if (inTokens && at.type === "macro_invocation") {
      return at;
    }
    at = at.parent;
  }
  return null;
}

/**
 * The innermost node spanning `start` to `end` in the file, searched from
 * `root`, the way a key gives one. A span inside a macro's tokens is
 * looked for in what the tokens read as.
 */
export function nodeSpanning(
  root: RustNode,
  start: number,
  end: number,
): RustNode | null {
  const offset = fileStart(root) - root.startIndex;
  const spans = (node: RustNode): boolean =>
    fileStart(node) === start && fileEnd(node) === end;
  let at: RustNode | null = root.descendantForIndex(
    start - offset,
    end - 1 - offset,
  );
  // The node found first can be a child that ends a byte short, as `x` is
  // in `x?`, or the keyword a literal is made of, as the `true` token is.
  while (
    at !== null &&
    fileStart(at) >= start &&
    fileEnd(at) <= end &&
    !(at.isNamed && spans(at))
  ) {
    at = at.parent;
  }
  const macro = at === null ? null : macroAround(at, root);
  if (macro !== null) {
    const tree = readTreeOf(macroReading(macro));
    return tree === null ? null : nodeSpanning(tree, start, end);
  }
  return at !== null && spans(at) ? at : null;
}
