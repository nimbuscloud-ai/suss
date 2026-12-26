/**
 * indentedParts.ts: the statements, names, literals and calls of a Python
 * or a Ruby file.
 *
 * They are found by the indentation and by the shape of the words, since
 * the programs are small and written in one style. A line that opens a
 * bracket and closes it on a later line has to close it at the
 * indentation it opened at. Names inside a string aren't found.
 */

import type {
  Call,
  EditLanguage,
  SourceParts,
  Span,
  Statement,
} from "./editLanguage.js";

/** What differs between the two languages when a file is read this way. */
interface Words {
  /** A line that goes on with the statement above it, at the same indentation. */
  readonly goesOn: RegExp;
  readonly unwrapped: RegExp;
  readonly keywords: ReadonlySet<string>;
}

const PYTHON: Words = {
  goesOn: /^(?:else|elif|except|finally)\b|^[)\]}]/,
  unwrapped: /^(?:import|from)\b|^@/,
  keywords: new Set(
    "and as async await class def elif else except finally for from global if import in is lambda not or pass raise return try while with yield".split(
      " ",
    ),
  ),
};

const RUBY: Words = {
  goesOn: /^(?:end|else|elsif|when|rescue|ensure)\b|^[)\]}]/,
  unwrapped: /^require\b/,
  keywords: new Set(
    "and begin case class def do else elsif end ensure if in module not or raise rescue return self super then unless until when while yield".split(
      " ",
    ),
  ),
};

export const PYTHON_EDITS: EditLanguage = {
  isSource: (file) => file.endsWith(".py"),
  partsOf: (_file, text) => partsWith(PYTHON, text),
  wrapped: (statement, name, indent) =>
    `if ${name}:\n${indent}    ${deeper(statement, "    ")}`,
  exportsOf: (text) =>
    [...text.matchAll(/^(?:async )?(?:def|class) (\w+)|^(\w+) = /gm)].map(
      ([, called, constant = ""]) => called ?? constant,
    ),
  lateCall: ({ file, name, alias, argument }) =>
    `from ${pythonModule(file)} import ${name} as ${alias}\n${alias}(${argument})\n`,
  lateArguments: ['"late"', "lambda: 1", "{}"],
  constant: "ADDED_HERE = 1\n",
  comment: "# A line above.\n",
};

export const RUBY_EDITS: EditLanguage = {
  isSource: (file) => file.endsWith(".rb"),
  partsOf: (_file, text) => partsWith(RUBY, text),
  wrapped: (statement, name, indent) =>
    `if ${name}\n${indent}  ${deeper(statement, "  ")}\n${indent}end`,
  exportsOf: rubyCalls,
  lateCall: ({ name, argument }) => `${name}(${argument})\n`,
  lateArguments: ['"late"', "-> { 1 }", "{}"],
  constant: "ADDED_HERE = 1\n",
  comment: "# A line above.\n",
};

function deeper(statement: string, by: string): string {
  return statement.replaceAll("\n", `\n${by}`);
}

function pythonModule(file: string): string {
  return file.replace(/(?:\/__init__)?\.py$/, "").replaceAll("/", ".");
}

/** Ruby imports nothing, so another file calls `Orders.load` or `Orders.new` by its constant. */
function rubyCalls(text: string): string[] {
  let owner = "";
  return [
    ...text.matchAll(/^(class|module) ([\w:]+)|^\s+def self\.(\w+)/gm),
  ].flatMap(([, kind, opened, method]) => {
    owner = opened ?? owner;
    if (method !== undefined) {
      return [`${owner}.${method}`];
    }
    return kind === "class" ? [`${owner}.new`] : [];
  });
}

function partsWith(words: Words, text: string): SourceParts {
  const tokens = tokensIn(text);
  return {
    statements: statementsIn(words, text),
    names: tokens
      .filter(
        ({ kind, text: said }) => kind === "name" && !words.keywords.has(said),
      )
      .map(spanOf),
    literals: tokens.filter(({ kind }) => kind === "literal").map(spanOf),
    calls: callsIn(words, text, tokens),
  };
}

interface Line extends Span {
  readonly indent: number;
  readonly said: string;
}

function linesIn(text: string): Line[] {
  let at = 0;
  return text.split("\n").flatMap((line) => {
    const said = line.trim();
    const indent = line.length - line.trimStart().length;
    const start = at + indent;
    at += line.length + 1;
    return said === "" || said.startsWith("#")
      ? []
      : [{ start, end: start + said.length, indent, said }];
  });
}

/** Each line that starts a statement, with the lines under it. */
function statementsIn(words: Words, text: string): Statement[] {
  const lines = linesIn(text);
  const lastOf = (at: number): number => {
    const { indent } = lines[at] as Line;
    let last = at;
    for (let next = lines[last + 1]; next !== undefined; ) {
      const goesOn = next.indent === indent && words.goesOn.test(next.said);
      if (next.indent <= indent && !goesOn) {
        break;
      }
      last += 1;
      next = lines[last + 1];
    }
    return last;
  };
  const spanAt = (at: number): Span => ({
    start: (lines[at] as Line).start,
    end: (lines[lastOf(at)] as Line).end,
  });
  return lines.flatMap((line, at) => {
    if (words.goesOn.test(line.said)) {
      return [];
    }
    const after = lastOf(at) + 1;
    return [
      {
        ...spanAt(at),
        next: lines[after]?.indent === line.indent ? spanAt(after) : null,
        canBeWrapped: !words.unwrapped.test(line.said),
      },
    ];
  });
}

interface Token extends Span {
  readonly kind: "name" | "literal" | "mark";
  readonly text: string;
}

const TOKENS =
  /#[^\n]*|(?<literal>\b[fr]?"(?:[^"\\\n]|\\.)*"|"(?:[^"\\\n]|\\.)*"|\b\d+\b|(?<![\w:]):[a-z_]\w*)|(?<name>@?[A-Za-z_]\w*[?!]?)|(?<mark>[()[\]{},])/g;

function tokensIn(text: string): Token[] {
  return [...text.matchAll(TOKENS)].flatMap((match) => {
    const kind = (["literal", "name", "mark"] as const).find(
      (one) => match.groups?.[one] !== undefined,
    );
    const [said] = match;
    return kind === undefined
      ? []
      : [
          {
            kind,
            text: said,
            start: match.index,
            end: match.index + said.length,
          },
        ];
  });
}

function spanOf({ start, end }: Span): Span {
  return { start, end };
}

/** Each `name(...)`, apart from the parameters of a definition. */
function callsIn(words: Words, text: string, tokens: readonly Token[]): Call[] {
  return tokens.flatMap((token, at) => {
    const open = tokens[at + 1];
    const isCall =
      token.kind === "name" &&
      !words.keywords.has(token.text) &&
      open?.text === "(" &&
      open.start === token.end &&
      !/\b(?:def|class) (?:self\.)?$/.test(text.slice(0, token.start));
    if (!isCall) {
      return [];
    }
    const inside = argumentsAfter(text, tokens, at + 1);
    return inside === null
      ? []
      : [{ start: token.start, open: open.end, ...inside }];
  });
}

const OPENS = new Set(["(", "[", "{"]);
const CLOSES = new Set([")", "]", "}"]);

/** The arguments between the bracket at `from` and the one that closes it. */
function argumentsAfter(
  text: string,
  tokens: readonly Token[],
  from: number,
): Pick<Call, "arguments" | "end"> | null {
  const cuts: number[] = [(tokens[from] as Token).end];
  let depth = 0;
  for (const token of tokens.slice(from)) {
    const mark = token.kind === "mark" ? token.text : "";
    depth += OPENS.has(mark) ? 1 : 0;
    depth -= CLOSES.has(mark) ? 1 : 0;
    if (depth === 0) {
      cuts.push(token.start);
      return { end: token.end, arguments: between(text, cuts) };
    }

    if (mark === "," && depth === 1) {
      cuts.push(token.start, token.end);
    }
  }
  return null;
}

/** The text between each pair of offsets, without the spaces around it. */
function between(text: string, cuts: readonly number[]): Span[] {
  return cuts.flatMap((start, at) => {
    const end = at % 2 === 0 ? cuts[at + 1] : undefined;
    const said = end === undefined ? "" : text.slice(start, end);
    const from = start + said.length - said.trimStart().length;
    return said.trim() === ""
      ? []
      : [{ start: from, end: from + said.trim().length }];
  });
}
