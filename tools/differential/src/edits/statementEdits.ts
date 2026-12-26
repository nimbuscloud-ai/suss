/**
 * statementEdits.ts: one small edit to a project, picked by a few
 * numbers.
 *
 * An edit removes, repeats, moves or wraps a statement, changes a name or
 * a literal, starts a call to another file's function, or takes a file
 * away. The result often has a type error, and sometimes a syntax error.
 * That's fine here, since a run that uses the cache has to agree with one
 * that doesn't whatever the code says.
 */

import fc from "fast-check";

import type { EditLanguage, SourceParts, Span } from "./editLanguage.js";

/** Each file's text by its path in the project, or null for a file that isn't there. */
export type Files = Readonly<Record<string, string | null>>;

/** The numbers an edit is picked by. Each one wraps around what it picks from. */
export interface EditDraw {
  /** Which program is edited. */
  readonly program: number;
  readonly file: number;
  readonly kind: number;
  readonly at: number;
  readonly other: number;
}

const drawn = fc.nat({ max: 9_999 });

export const arbEdit: fc.Arbitrary<EditDraw> = fc.record({
  program: drawn,
  file: drawn,
  kind: drawn,
  at: drawn,
  other: drawn,
});

export interface AppliedEdit {
  readonly kind: EditKind;
  readonly file: string;
  /** What the edit touched, for whoever reads a failure. */
  readonly touched: string;
  readonly after: Files;
}

const EDIT_KINDS = [
  "remove a statement",
  "repeat a statement",
  "swap two statements",
  "move a statement",
  "wrap a statement in an if",
  "change a literal",
  "change a name",
  "remove an argument",
  "call another file's function",
  "add a constant",
  "add a line at the top",
  "remove the file",
] as const;

export type EditKind = (typeof EDIT_KINDS)[number];

/** The edit `draw` picks in these files, or null when the file has nothing of that kind to edit. */
export function editPicked(
  language: EditLanguage,
  files: Files,
  draw: EditDraw,
): AppliedEdit | null {
  const sources = Object.keys(files).filter(
    (one) => language.isSource(one) && files[one] !== null,
  );
  const file = pick(sources, draw.file);
  const kind = pick(EDIT_KINDS, draw.kind);
  if (file === undefined || kind === undefined) {
    return null;
  }

  const text = files[file] ?? "";
  if (kind === "remove the file") {
    return { kind, file, touched: file, after: { ...files, [file]: null } };
  }
  const edited = EDITS[kind]({
    language,
    parts: language.partsOf(file, text),
    file,
    text,
    files,
    draw,
  });
  return edited === null || edited.text === text
    ? null
    : {
        kind,
        file,
        touched: edited.touched,
        after: { ...files, [file]: edited.text },
      };
}

interface Editing {
  readonly language: EditLanguage;
  readonly parts: SourceParts;
  readonly file: string;
  readonly text: string;
  readonly files: Files;
  readonly draw: EditDraw;
}

interface Edited {
  readonly text: string;
  readonly touched: string;
}

type Edit = (editing: Editing) => Edited | null;

const EDITS: Record<Exclude<EditKind, "remove the file">, Edit> = {
  "remove a statement": ({ parts, text, draw }) => {
    const one = pick(parts.statements, draw.at);
    return one === undefined ? null : replaced(text, one, "");
  },
  "repeat a statement": ({ parts, text, draw }) => {
    const one = pick(parts.statements, draw.at);
    if (one === undefined) {
      return null;
    }
    const written = textOf(text, one);
    return replaced(
      text,
      one,
      `${written}\n${indentOf(text, one.start)}${written}`,
    );
  },
  "swap two statements": ({ parts, text, draw }) => {
    const one = pick(parts.statements, draw.at);
    if (one === undefined || one.next === null) {
      return null;
    }
    const [first, second] = [textOf(text, one), textOf(text, one.next)];
    const both = { start: one.start, end: one.next.end };
    return replaced(
      text,
      both,
      `${second}\n${indentOf(text, one.start)}${first}`,
    );
  },
  "move a statement": ({ parts, text, draw }) => {
    const one = pick(parts.statements, draw.at);
    const before = pick(
      parts.statements.filter((to) => one !== undefined && !isWithin(to, one)),
      draw.other,
    );
    if (one === undefined || before === undefined) {
      return null;
    }
    const [from, to] = [
      indentOf(text, one.start),
      indentOf(text, before.start),
    ];
    const moved = `${textOf(text, one).replaceAll(`\n${from}`, `\n${to}`)}\n${to}`;
    return {
      text:
        before.start <= one.start
          ? `${text.slice(0, before.start)}${moved}${text.slice(before.start, one.start)}${text.slice(one.end)}`
          : `${text.slice(0, one.start)}${text.slice(one.end, before.start)}${moved}${text.slice(before.start)}`,
      touched: `${textOf(text, one)}\nto before\n${textOf(text, before)}`,
    };
  },
  "wrap a statement in an if": ({ language, parts, text, draw }) => {
    const one = pick(
      parts.statements.filter((statement) => statement.canBeWrapped),
      draw.at,
    );
    const name = pick(parts.names, draw.other);
    return one === undefined || name === undefined
      ? null
      : replaced(
          text,
          one,
          language.wrapped(
            textOf(text, one),
            textOf(text, name),
            indentOf(text, one.start),
          ),
        );
  },
  "change a literal": ({ parts, text, draw }) => {
    const one = pick(parts.literals, draw.at);
    if (one === undefined) {
      return null;
    }
    const written = parts.literals.map((other) => textOf(text, other));
    const others = [...written, '"changed"', "7"];
    return replaced(text, one, pick(others, draw.other) ?? '"changed"');
  },
  "change a name": ({ parts, text, draw }) => {
    const one = pick(parts.names, draw.at);
    const other = pick(parts.names, draw.other);
    return one === undefined || other === undefined
      ? null
      : replaced(text, one, textOf(text, other));
  },
  "remove an argument": ({ parts, text, draw }) => {
    const call = pick(
      parts.calls.filter((one) => one.arguments.length > 0),
      draw.at,
    );
    const last = call?.arguments.at(-1);
    if (call === undefined || last === undefined) {
      return null;
    }
    const start = call.arguments.at(-2)?.end ?? call.open;
    return {
      text: `${text.slice(0, start)}${text.slice(last.end)}`,
      touched: textOf(text, call),
    };
  },
  "call another file's function": ({ language, file, text, files, draw }) => {
    const exported = Object.entries(files).flatMap(([other, its]) =>
      other === file || its === null || !language.isSource(other)
        ? []
        : language.exportsOf(its).map((name) => ({ file: other, name })),
    );
    const called = pick(exported, draw.at);
    const argument = pick(language.lateArguments, draw.other);
    if (called === undefined || argument === undefined) {
      return null;
    }
    const added = language.lateCall({
      ...called,
      from: file,
      alias: `late${draw.other % 7}`,
      argument,
    });
    return { text: `${text}${added}`, touched: added };
  },
  "add a constant": ({ language, text }) => ({
    text: `${text}${language.constant}`,
    touched: "the end of the file",
  }),
  "add a line at the top": ({ language, text }) => ({
    text: `${language.comment}${text}`,
    touched: "the start of the file",
  }),
};

function pick<T>(from: readonly T[], at: number): T | undefined {
  return from[at % Math.max(from.length, 1)];
}

function textOf(text: string, { start, end }: Span): string {
  return text.slice(start, end);
}

/** The spaces its line starts with, which Python needs and the others don't mind. */
function indentOf(text: string, at: number): string {
  const line = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
  return /^ */.exec(line)?.[0] ?? "";
}

function replaced(text: string, one: Span, by: string): Edited {
  return {
    text: `${text.slice(0, one.start)}${by}${text.slice(one.end)}`,
    touched: textOf(text, one),
  };
}

function isWithin(one: Span, outer: Span): boolean {
  return one.start >= outer.start && one.end <= outer.end;
}
