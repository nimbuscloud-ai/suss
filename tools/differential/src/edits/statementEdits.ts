/**
 * statementEdits.ts: one small edit to a TypeScript project, picked by a
 * few numbers.
 *
 * An edit removes, repeats, moves or wraps a statement, changes a name or
 * a literal, starts a call to another file's function, or takes a file
 * away. The result often has a type error, and sometimes a syntax error.
 * That's fine here, since a run that uses the cache has to agree with one
 * that doesn't whatever the code says.
 */

import path from "node:path";

import fc from "fast-check";
import { ts } from "ts-morph";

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
export function editPicked(files: Files, draw: EditDraw): AppliedEdit | null {
  const sources = Object.keys(files).filter(
    (one) => /\.tsx?$/.test(one) && files[one] !== null,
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
    source: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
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
  readonly source: ts.SourceFile;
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
  "remove a statement": ({ source, text, draw }) => {
    const one = pick(statementsIn(source), draw.at);
    return one === undefined ? null : replaced(text, one, "");
  },
  "repeat a statement": ({ source, text, draw }) => {
    const one = pick(statementsIn(source), draw.at);
    return one === undefined
      ? null
      : replaced(text, one, `${one.getText()}\n${one.getText()}`);
  },
  "swap two statements": ({ source, text, draw }) => {
    const all = statementsIn(source);
    const one = pick(all, draw.at);
    const next = all.find(
      (other) => other.parent === one?.parent && other.pos === one?.end,
    );
    if (one === undefined || next === undefined) {
      return null;
    }
    const swapped = `${next.getText()}\n${one.getText()}`;
    return {
      text: `${text.slice(0, one.getStart())}${swapped}${text.slice(next.end)}`,
      touched: `${one.getText()}\n${next.getText()}`,
    };
  },
  "move a statement": ({ source, text, draw }) => {
    const all = statementsIn(source);
    const one = pick(all, draw.at);
    const before = pick(
      all.filter((to) => one !== undefined && !isWithin(to, one)),
      draw.other,
    );
    if (one === undefined || before === undefined) {
      return null;
    }
    const moved = `${one.getText()}\n`;
    const to = before.getStart();
    const [from, end] = [one.getStart(), one.end];
    return {
      text:
        to <= from
          ? `${text.slice(0, to)}${moved}${text.slice(to, from)}${text.slice(end)}`
          : `${text.slice(0, from)}${text.slice(end, to)}${moved}${text.slice(to)}`,
      touched: `${one.getText()}\nto before\n${before.getText()}`,
    };
  },
  "wrap a statement in an if": ({ source, text, draw }) => {
    const one = pick(statementsIn(source).filter(canBeWrapped), draw.at);
    const name = pick(namesIn(source), draw.other);
    return one === undefined || name === undefined
      ? null
      : replaced(text, one, `if (${name.text}) {\n${one.getText()}\n}`);
  },
  "change a literal": ({ source, text, draw }) => {
    const all = nodesIn(source, ts.isLiteralExpression);
    const one = pick(all, draw.at);
    if (one === undefined) {
      return null;
    }
    const others = [...all.map((other) => other.getText()), '"changed"', "7"];
    return replaced(text, one, pick(others, draw.other) ?? '"changed"');
  },
  "change a name": ({ source, text, draw }) => {
    const all = namesIn(source);
    const one = pick(all, draw.at);
    const other = pick(all, draw.other);
    return one === undefined || other === undefined
      ? null
      : replaced(text, one, other.text);
  },
  "remove an argument": ({ source, text, draw }) => {
    const calls = nodesIn(source, ts.isCallExpression).filter(
      (call) => call.arguments.length > 0,
    );
    const call = pick(calls, draw.at);
    const last = call?.arguments.at(-1);
    if (call === undefined || last === undefined) {
      return null;
    }
    const kept = call.arguments.slice(0, -1).map((one) => one.getText());
    return {
      text: `${text.slice(0, call.arguments.pos)}${kept.join(", ")}${text.slice(last.end)}`,
      touched: call.getText(),
    };
  },
  "call another file's function": ({ source, text, files, draw }) => {
    const exported = Object.entries(files).flatMap(([file, other]) =>
      file === source.fileName || other === null
        ? []
        : [
            ...other.matchAll(
              /^export (?:async )?(?:function|const|class) (\w+)/gm,
            ),
          ].map(([, name = ""]) => ({ file, name })),
    );
    const called = pick(exported, draw.at);
    if (called === undefined) {
      return null;
    }
    const from = moduleSpecifier(source.fileName, called.file);
    const literal = pick(['"late"', "() => 1", "{}"], draw.other);
    const added = `import { ${called.name} as late${draw.other % 7} } from "${from}";\n(late${draw.other % 7} as any)(${literal});\n`;
    return { text: `${text}${added}`, touched: added };
  },
  "add a constant": ({ text }) => ({
    text: `${text}export const addedHere = 1;\n`,
    touched: "the end of the file",
  }),
  "add a line at the top": ({ text }) => ({
    text: `// A line above.\n${text}`,
    touched: "the start of the file",
  }),
};

function pick<T>(from: readonly T[], at: number): T | undefined {
  return from[at % Math.max(from.length, 1)];
}

function replaced(text: string, node: ts.Node, by: string): Edited {
  return {
    text: `${text.slice(0, node.getStart())}${by}${text.slice(node.end)}`,
    touched: node.getText(),
  };
}

function isWithin(node: ts.Node, outer: ts.Node): boolean {
  return node.getStart() >= outer.getStart() && node.end <= outer.end;
}

/** Every statement and class member, outer ones first. */
function statementsIn(source: ts.SourceFile): ts.Node[] {
  return nodesIn(
    source,
    (node): node is ts.Node =>
      (ts.isStatement(node) && !ts.isBlock(node)) || ts.isClassElement(node),
  );
}

function canBeWrapped(node: ts.Node): boolean {
  return (
    ts.isStatement(node) &&
    !ts.isImportDeclaration(node) &&
    !ts.isExportDeclaration(node)
  );
}

function namesIn(source: ts.SourceFile): ts.Identifier[] {
  return nodesIn(source, ts.isIdentifier);
}

function nodesIn<T extends ts.Node>(
  source: ts.SourceFile,
  matches: (node: ts.Node) => node is T,
): T[] {
  const found: T[] = [];
  const visit = (node: ts.Node): void => {
    if (matches(node)) {
      found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

function moduleSpecifier(from: string, to: string): string {
  const relative = path.posix
    .relative(path.posix.dirname(from), to)
    .replace(/\.tsx?$/, "");
  return relative.startsWith(".") ? relative : `./${relative}`;
}
