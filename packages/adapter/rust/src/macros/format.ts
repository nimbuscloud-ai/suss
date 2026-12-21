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
  | { readonly hole: FormatHole };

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
    pieces.push({ text }, { hole });
    text = "";
    at = close + 1;
  }
  pieces.push({ text });
  return pieces.filter((piece) => !("text" in piece) || piece.text !== "");
}
