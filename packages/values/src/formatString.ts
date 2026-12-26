/**
 * Format strings, such as `"/%02d/%(id)s"` and `"/{:02d}/{id}"`: the text
 * and the placeholders one is made of, and what a placeholder writes for
 * its argument.
 *
 * The end of a placeholder says how the argument is written. That is
 * called its spec here, and it's `02d` in `%02d`, in `%(page)02d` and in
 * `{page:02d}`. A language supplies a table with what each letter writes.
 * A spec suss can't write exactly, such as `.1f`, leaves a hole.
 */

import {
  type ConstantText,
  STRINGS_ONLY,
  textsOfConstant,
  WHOLE_NUMBERS,
  withZeros,
} from "./constantText.js";
import {
  concat,
  force,
  hole,
  inPlaceOf,
  literalOf,
  text,
  type Value,
} from "./value.js";

export interface Placeholder {
  /** The argument it writes, by position or by name. */
  readonly takes: number | string;
  readonly spec: string;
}

export type FormatPiece = { readonly text: string } | Placeholder;

/** What a language writes for a value by the letter that ends a spec, with `""` for a spec without one. */
export type SpecLetters = Readonly<
  Partial<Record<string, (value: Value) => Value | null>>
>;

export interface FormatArguments {
  readonly positional: readonly Value[];
  /** A dict, a hash or the keyword arguments. */
  readonly named?: Value;
}

type Groups = Readonly<Record<string, string | undefined>>;

/** A placeholder before it is counted, with null for the next argument in turn. */
interface Read {
  readonly takes: number | string | null;
  readonly spec: string;
}

/**
 * The pieces of `template`, where `form` matches a placeholder and `read`
 * says what it is. Null when `read` gives null, for a string the language
 * refuses or a placeholder that changes which argument the others take.
 */
export function formatPieces(
  template: string,
  form: RegExp,
  read: (groups: Groups) => { readonly text: string } | Read | null,
): FormatPiece[] | null {
  const pieces: FormatPiece[] = [];
  let last = 0;
  let next = 0;
  for (const match of template.matchAll(form)) {
    const piece = read(match.groups ?? {});
    if (piece === null) {
      return null;
    }
    pieces.push({ text: template.slice(last, match.index) });
    last = match.index + match[0].length;
    if ("text" in piece) {
      pieces.push(piece);
      continue;
    }
    pieces.push({ takes: piece.takes ?? next, spec: piece.spec });
    next += piece.takes === null ? 1 : 0;
  }
  pieces.push({ text: template.slice(last) });
  return pieces;
}

/** `%02d`, Python's `%(id)s`, Ruby's `%<id>s` and `%{id}`, and `%%`. It matches any other `%` alone. */
const PERCENT_FORM =
  /%(?:(?<sign>%)|\{(?<shown>[^}]*)\}|(?:\((?<key>[^)]*)\)|<(?<name>[^>]*)>)?(?<spec>[-+# 0]*\d*(?:\.\d*)?[a-zA-Z]))?/g;

/** The pieces of a string with `%` placeholders. Null for one with `%[1]s` or `%*d` in it. */
export function percentPieces(template: string): FormatPiece[] | null {
  return formatPieces(
    template,
    PERCENT_FORM,
    ({ sign, shown, key, name, spec }) => {
      if (sign !== undefined) {
        return { text: sign };
      }
      if (shown !== undefined) {
        return { takes: shown, spec: "s" };
      }
      return spec === undefined ? null : { takes: key ?? name ?? null, spec };
    },
  );
}

/** `"/api/%s" % v`, `"/%s/%s" % (a, b)`, `"/%(id)s" % {"id": v}` and `format("/%s", v)`. */
export function percentFormatted(
  template: Value,
  args: FormatArguments,
  letters: SpecLetters,
): Value {
  const literal = literalOf(template);
  return filled(
    literal === null ? null : percentPieces(literal),
    args,
    letters,
  );
}

/** What the right side of a `%` gives: the items of a tuple or an array, the fields of a dict or a hash, or the one value. */
export function formatArguments(operand: Value): FormatArguments {
  const forced = force(operand);
  return {
    positional:
      forced.kind === "sequence"
        ? forced.items.map((item) => item.value)
        : [forced],
    named: forced,
  };
}

/** The string `pieces` write with `args`. An argument suss can't write leaves a hole. */
export function filled(
  pieces: readonly FormatPiece[] | null,
  args: FormatArguments,
  letters: SpecLetters,
): Value {
  return pieces === null
    ? hole("value")
    : concat(
        pieces.map((piece) =>
          "text" in piece ? text(piece.text) : writtenAt(piece, args, letters),
        ),
        STRINGS_ONLY,
      );
}

/** What fills one placeholder. A hole takes the name in the placeholder, as one bound to a name does. */
function writtenAt(
  placeholder: Placeholder,
  args: FormatArguments,
  letters: SpecLetters,
): Value {
  const { takes, spec } = placeholder;
  const isNamed = typeof takes === "string";
  const unread = hole(isNamed ? takes : "value");
  const argument = argumentFor(placeholder, args);
  if (argument === null) {
    return unread;
  }
  const forced = force(argument);
  return isNamed && forced.kind === "hole"
    ? inPlaceOf(forced, unread)
    : (writtenIn(spec, argument, letters) ?? unread);
}

function argumentFor(
  { takes }: Placeholder,
  { positional, named }: FormatArguments,
): Value | null {
  if (typeof takes === "number") {
    return positional[takes] ?? null;
  }
  const from = named === undefined ? null : force(named);
  const item = from?.kind === "record" ? from.fields.get(takes) : undefined;
  return item?.presence === "one" ? item.value : null;
}

/** A width with zeros is read only where the whole spec writes a number. */
const SPEC = /^(?:(?<zeros>0\d*)(?=[diu]?$))?(?<letter>[a-z?]?)$/;

/** What a placeholder with this spec writes for `value`, or null when suss can't say. A value nobody knows stays as it is. */
export function writtenIn(
  spec: string,
  value: Value,
  letters: SpecLetters,
): Value | null {
  const { kind } = force(value);
  if (kind === "hole") {
    return value;
  }
  const { zeros, letter } = SPEC.exec(spec)?.groups ?? {};
  const write = letter === undefined ? undefined : letters[letter];
  if (write === undefined) {
    return null;
  }
  if (zeros === undefined) {
    return write(value);
  }
  return kind === "constant" ? asText(value, withZeros(Number(zeros))) : null;
}

/** The letters `%` has in both Python and Ruby. */
export function percentLetters(written: ConstantText): SpecLetters {
  const whole = (value: Value) => asText(value, WHOLE_NUMBERS);
  return { s: (value) => asText(value, written), d: whole, i: whole, u: whole };
}

/** A string as it is and a constant as the language writes it, or null for any other value and for a constant it has no text for. */
export function asText(value: Value, written: ConstantText): Value | null {
  const forced = force(value);
  const hasText =
    forced.kind === "string" ||
    (forced.kind === "constant" && textsOfConstant(forced, written) !== null);
  return hasText ? concat([value], written) : null;
}

/** Text no language escapes a character of when it puts the text in quotes. */
const NOTHING_ESCAPED = /^[^\\'"\P{ASCII}\p{Cc}]*$/u;

/** A string in quotes, as `repr` writes it in Python and `{:?}` in Rust, and a constant as the language writes it. */
export function quoted(
  value: Value,
  quote: string,
  written: ConstantText,
): Value | null {
  if (force(value).kind === "constant") {
    return asText(value, written);
  }
  const literal = literalOf(value);
  return literal !== null && NOTHING_ESCAPED.test(literal)
    ? concat([text(quote), value, text(quote)], written)
    : null;
}
