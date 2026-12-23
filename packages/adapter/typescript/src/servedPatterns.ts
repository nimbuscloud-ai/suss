/**
 * The entries a file-convention framework's own files give: a path
 * written in the framework's syntax, read as a route path when it says
 * nothing a route path cannot, and otherwise as a regular expression.
 */

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { ServedBesideDeclaration } from "@suss/extractor";

export type Syntax = NonNullable<ServedBesideDeclaration["patternSyntax"]>;

export type EntryKind = ServedBesideEntry["by"];

/** What the source writes for an entry, and where. */
export type EntryPlace = Required<
  Pick<ServedBesideEntry, "file" | "line" | "written">
>;

/** The place of something a file says as a whole, or whose own line isn't known. */
export function inFile(file: string, written: string): EntryPlace {
  return { file, line: 1, written };
}

/** The first line of some source text, for an entry's `written`. */
export function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").slice(0, 200);
}

/** The requests a path in the framework's syntax takes, or any request when suss doesn't read that part of the syntax. */
export function patternEntry(
  by: EntryKind,
  path: string,
  place: EntryPlace,
  syntax: Syntax,
): ServedBesideEntry {
  return { by, ...requestsOf(path, syntax), ...place };
}

/** An entry whose requests suss couldn't read, so it may serve any path. */
export function anyPathEntry(
  by: EntryKind,
  place: EntryPlace,
): ServedBesideEntry {
  return { by, ...place };
}

/**
 * The requests a rule's path takes, as a route path when the syntax
 * says nothing a route path cannot, and otherwise as a regular
 * expression. Null when the path uses a part of the syntax not read.
 */
export function requestsOf(
  written: string,
  syntax: Syntax,
): { path: string } | { pattern: string } | null {
  if (syntax === "routePath" || !/[(){}\\]/.test(written)) {
    return { path: written };
  }
  const pattern = pathToRegexpSource(written);
  return pattern === null ? null : { pattern };
}

const PARAMETER = /^:([A-Za-z0-9_]+)/;

/**
 * A path-to-regexp pattern, as Next.js writes its matchers, rewrites and
 * redirects, as a regular expression over the request path. A parameter
 * with `?`, `*` or `+` takes the slash before it along, the way the
 * library reads it. Null for a `{}` group, which is not read.
 */
export function pathToRegexpSource(written: string): string | null {
  let out = "";
  let at = 0;
  while (at < written.length) {
    const piece = pieceAt(written, at);
    if (piece === null) {
      return null;
    }
    if (piece.kind === "text") {
      out += piece.source;
      at = piece.end;
      continue;
    }
    const next = written[piece.end] ?? "";
    const modifier = /[?*+]/.test(next) ? next : "";
    const slash = modifier !== "" && out.endsWith("\\/");
    const before = slash ? out.slice(0, -2) : out;
    out = `${before}(?:${slash ? "\\/" : ""}(?:${piece.source}))${modifier}`;
    at = piece.end + modifier.length;
  }
  return `^${out}\\/?$`;
}

interface Piece {
  kind: "text" | "group";
  source: string;
  end: number;
}

function pieceAt(written: string, at: number): Piece | null {
  const char = written[at] as string;
  if (char === "{" || char === "}") {
    return null;
  }
  if (char === "\\") {
    return {
      kind: "text",
      source: escaped(written[at + 1] ?? ""),
      end: at + 2,
    };
  }
  const parameter = PARAMETER.exec(written.slice(at));
  if (parameter !== null) {
    const after = at + parameter[0].length;
    if (written[after] === "(") {
      return groupAt(written, after);
    }
    return { kind: "group", source: "[^/]+", end: after };
  }
  if (char === "(") {
    return groupAt(written, at);
  }
  return { kind: "text", source: escaped(char), end: at + 1 };
}

/** The regular expression in the parentheses at `open`, kept as written. */
function groupAt(written: string, open: number): Piece | null {
  let depth = 0;
  for (let at = open; at < written.length; at += 1) {
    const char = written[at];
    if (char === "\\") {
      at += 1;
      continue;
    }
    if (char === "(") {
      depth += 1;
    }
    if (char === ")") {
      depth -= 1;
    }
    if (depth === 0) {
      return {
        kind: "group",
        source: written.slice(open + 1, at),
        end: at + 1,
      };
    }
  }
  return null;
}

function escaped(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
