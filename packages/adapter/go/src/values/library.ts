/**
 * What Go's standard library does to the strings a route path or a URL
 * is built from: `path.Join` and `url.JoinPath`, which drop extra
 * slashes and dot segments the way `path.Clean` does, and the verbs of
 * `fmt.Sprintf`. Over literals each gives exactly what Go gives. With a
 * hole among the arguments, the plain evaluator gets a template with the
 * same slashes, and a sound one gets a hole wherever Go's rules could
 * change the text around the hole.
 */

import {
  concat,
  constantOf,
  force,
  hole,
  literalOf,
  piecesOf,
  string,
  text,
  textPiece,
} from "@suss/values";

import type { Piece, Value } from "@suss/values";

/** Go's `path.Clean`: one slash between segments, `.` dropped, `..` taken back, no slash at the end. */
export function cleanPath(path: string): string {
  if (path === "") {
    return ".";
  }
  const rooted = path.startsWith("/");
  const kept: string[] = [];
  let backed = 0;
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }

    if (segment !== "..") {
      kept.push(segment);
      continue;
    }

    if (kept.length > backed) {
      kept.pop();
      continue;
    }

    if (!rooted) {
      kept.push("..");
      backed = kept.length;
    }
  }
  const joined = kept.join("/");
  if (rooted) {
    return `/${joined}`;
  }
  return joined === "" ? "." : joined;
}

/** Go's `path.Join` over literals: the elements from the first non-empty one, a slash between each, run through `path.Clean`. */
export function joinPathLiterals(elements: readonly string[]): string {
  const first = elements.findIndex((element) => element !== "");
  if (first === -1) {
    return "";
  }
  return cleanPath(elements.slice(first).join("/"));
}

/** Runs of slashes in a literal piece become one. */
function oneSlash(piece: Piece): Piece {
  if (piece.kind !== "text") {
    return piece;
  }
  return textPiece(piece.options.map((option) => option.replace(/\/+/g, "/")));
}

/** The pieces without a slash at the end, unless the whole path is a single slash. */
function withoutTrailingSlash(pieces: readonly Piece[]): Piece[] {
  const last = pieces.at(-1);
  if (last?.kind !== "text" || last.options.length !== 1) {
    return [...pieces];
  }
  const only = last.options[0] ?? "";
  if (!only.endsWith("/") || (pieces.length === 1 && only === "/")) {
    return [...pieces];
  }
  return [...pieces.slice(0, -1), textPiece([only.slice(0, -1)])];
}

/**
 * `path.Join` with a hole among its elements: the elements with a slash
 * between, each run of slashes made one, and no slash at the end. An
 * element that is the empty literal is left out, as Go leaves it out.
 */
export function joinPathTemplate(elements: readonly Value[]): Value {
  const kept = elements
    .map(force)
    .filter((element) => literalOf(element) !== "");
  const joined = string(
    kept.flatMap((element, index) => [
      ...(index === 0 ? [] : [textPiece(["/"])]),
      ...piecesOf(element),
    ]),
  );
  const slashes = piecesOf(joined).map(oneSlash);
  return string(withoutTrailingSlash(piecesOf(string(slashes))));
}

/** `path.Join` and `filepath.Join`: exact over literals, else a template, or a hole for a sound reader. */
export function joinedPath(elements: readonly Value[], sound: boolean): Value {
  const literals = elements.map(literalOf);
  if (literals.every((literal) => literal !== null)) {
    return text(joinPathLiterals(literals as string[]));
  }
  return sound ? hole("value") : joinPathTemplate(elements);
}

/** A URL cut into its scheme and host, and everything up to a query or a fragment. */
const URL_PARTS = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*)?([^?#]*)$/;

/** The characters `url.URL.EscapedPath` writes as they are, so a path made of them comes out unchanged. */
const PLAIN_PATH = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/]*$/;

/** `(*url.URL).JoinPath` on a path: a relative path stays relative, and a slash at the end of the last element is kept. */
function joinUrlPath(basePath: string, elements: readonly string[]): string {
  const relative = !basePath.startsWith("/");
  const joined = relative
    ? joinPathLiterals([`/${basePath}`, ...elements]).slice(1)
    : joinPathLiterals([basePath, ...elements]);
  const last = [basePath, ...elements].at(-1) ?? "";
  return last.endsWith("/") && !joined.endsWith("/") ? `${joined}/` : joined;
}

/** The URL `url.JoinPath` gives for literals, or null when Go's parse or its escaping could give something else. */
export function joinUrlLiterals(
  base: string,
  elements: readonly string[],
): string | null {
  const parts = URL_PARTS.exec(base);
  const origin = parts?.[1] ?? "";
  const basePath = parts?.[2] ?? "";
  const readable =
    parts !== null &&
    (origin !== "" || basePath.startsWith("/")) &&
    [basePath, ...elements].every((part) => PLAIN_PATH.test(part));
  if (!readable) {
    return null;
  }
  const path = joinUrlPath(basePath, elements);
  const slash =
    origin !== "" && path !== "" && !path.startsWith("/") ? "/" : "";
  return `${origin}${slash}${path}`;
}

/** Slashes run together between a template URL's pieces become one; the `//` after a scheme stays. */
function oneSlashAfterScheme(url: Value): Value {
  const forced = force(url);
  if (forced.kind !== "string") {
    return forced;
  }
  return string(
    forced.pieces.map((piece) =>
      piece.kind === "text"
        ? textPiece(
            piece.options.map((option) =>
              option.replace(
                /(^|[^:/])\/{2,}/g,
                (_run, before: string) => `${before}/`,
              ),
            ),
          )
        : piece,
    ),
  );
}

/**
 * `url.JoinPath(base, elem...)`, which gives a URL and an error. Over
 * literals both are exact. A plain reader with a hole gets the base, a
 * slash and the elements as a template, and an error it cannot read.
 */
export function joinedUrl(args: readonly Value[], sound: boolean): Value {
  const [base, ...elements] = args;
  const literals = args.map(literalOf);
  if (base !== undefined && literals.every((literal) => literal !== null)) {
    const url = joinUrlLiterals(
      literals[0] as string,
      literals.slice(1) as string[],
    );
    return url === null
      ? results(hole("value"), hole("err"))
      : results(text(url), nilValue());
  }

  if (sound || base === undefined || mayHaveQuery(base)) {
    return results(hole("value"), hole("err"));
  }
  const tail = joinPathTemplate(elements);
  const joined =
    literalOf(tail) === "" ? force(base) : concat([base, text("/"), tail]);
  return results(oneSlashAfterScheme(joined), hole("err"));
}

/** Whether a base URL's text may have a query or a fragment, which Go keeps after the joined path. */
function mayHaveQuery(base: Value): boolean {
  return piecesOf(base).some(
    (piece) =>
      piece.kind === "text" &&
      piece.options.some((option) => /[?#]/.test(option)),
  );
}

/** The value of `nil`. */
export function nilValue(): Value {
  return { kind: "constant", options: [null] };
}

/** Several results of one call, which the engine reads a position off. */
export function results(...values: readonly Value[]): Value {
  return {
    kind: "sequence",
    items: values.map((value) => ({ value, presence: "one" })),
  };
}

/** One verb of a format string: its flags, width and precision, and its letter. */
const FORMAT_VERB = /%([-+# 0]*)(\d*)((?:\.\d*)?)([a-zA-Z%])/y;

/** What a verb with no flags writes for an argument, when Go writes the argument's value as it is. */
const VERB_TEXT: Record<string, (value: Value) => Value | null> = {
  s: (value) => (value.kind === "string" ? value : null),
  v: (value) => {
    if (value.kind === "string") {
      return value;
    }
    const constant = constantOf(value);
    if (constant === null) {
      return text("<nil>");
    }
    return typeof constant === "number" || typeof constant === "boolean"
      ? text(String(constant))
      : null;
  },
  d: (value) => {
    const constant = constantOf(value);
    return typeof constant === "number" && Number.isInteger(constant)
      ? text(String(constant))
      : null;
  },
};

/** A hole for an argument a verb writes in a way the reader can't follow, named after the argument when it has a name. */
function verbHole(value: Value): Value {
  return hole(value.kind === "hole" ? value.name : "value");
}

/**
 * `fmt.Sprintf`: the format's text with each verb written from its
 * argument. `%s`, `%v` and `%d` with no flags write a value the reader
 * knows as Go would, and any other verb is a hole. `%%` is a percent
 * sign. A verb that takes its argument by index or its width from an
 * argument, or verbs and arguments that don't pair up, leave the whole
 * string unread, the same cases the facts leave out of a template.
 */
export function sprintf(format: Value, args: readonly Value[]): Value {
  const written = literalOf(format);
  if (written === null) {
    return hole("value");
  }
  const parts: Value[] = [];
  let used = 0;
  let at = 0;
  while (at < written.length) {
    const percent = written.indexOf("%", at);
    if (percent === -1) {
      parts.push(text(written.slice(at)));
      break;
    }
    parts.push(text(written.slice(at, percent)));
    FORMAT_VERB.lastIndex = percent;
    const verb = FORMAT_VERB.exec(written);
    if (verb === null) {
      return hole("value");
    }
    at = FORMAT_VERB.lastIndex;
    const [, flags, width, precision, letter = ""] = verb;
    if (letter === "%") {
      parts.push(text("%"));
      continue;
    }
    const argument = args[used];
    if (argument === undefined) {
      return hole("value");
    }
    used += 1;
    const value = force(argument);
    const plain = flags === "" && width === "" && precision === "";
    const exact = plain ? (VERB_TEXT[letter]?.(value) ?? null) : null;
    parts.push(exact ?? verbHole(value));
  }
  return used === args.length ? concat(parts) : hole("value");
}
