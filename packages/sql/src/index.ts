/**
 * Reads what a SQL statement touches: which tables, which fields, and
 * what it picks rows by.
 *
 * A pack that finds a query written as SQL instead of through an ORM
 * passes the text here and gets back the same `SqlAccess` records its
 * own recognizer would have produced. The statement is parsed with a
 * grammar, so a join contributes every table it reads and a `WHERE`
 * contributes a selector.
 *
 * A statement the grammar rejects is rewritten and tried again. If it
 * still fails the result is empty, and nothing is guessed from the
 * words in the text. The README lists the dialects and what is left out.
 */

import bigquery from "node-sql-parser/build/bigquery.js";
import mysql from "node-sql-parser/build/mysql.js";
import postgresql from "node-sql-parser/build/postgresql.js";
import sqlite from "node-sql-parser/build/sqlite.js";

import { dispatchByType, parseBoundaryName, patternHole } from "@suss/ir-core";

import type { BoundaryName, DispatchTable } from "@suss/ir-core";

/** One table a statement touches, and what it does to it. */
export interface SqlAccess {
  /**
   * The table, with a hole for each part of its name the caller couldn't
   * read, such as `archive_{table}` or `{table}`. Null when none of the
   * name was read and the caller couldn't say where it comes from.
   */
  table: string | null;
  /**
   * The namespaces written in front of the table, outermost first.
   * BigQuery writes `project.dataset.table`, and keeping the whole
   * string as the table would record a name no provider declares. A
   * part the caller could not resolve, and every part outside it, is
   * left out.
   */
  qualifier: string[];
  kind: "read" | "write";
  /** The fields the statement lists, or `["*"]` for a whole row. */
  fields: string[];
  /** The fields it picks rows by. */
  selector: string[];
  /**
   * The placeholder that gives a column its value, where the statement
   * writes one: `tenant_id = $1` in a `WHERE`, a column of an `INSERT`
   * and its place under `VALUES`, an assignment in a `SET`. Present only
   * when the caller asked for it and a column is given one.
   */
  placeholders?: SqlPlaceholder[];
}

/** An access whose table is still written the way the statement has it. */
interface ParsedAccess extends SqlAccess {
  table: string;
}

/** One column the statement gives a placeholder's value. */
export interface SqlPlaceholder {
  field: string;
  /** Which of the access's lists the column is in. */
  clause: "fields" | "selector";
  /** `$1` is 1, counted the way the driver counts; `:tenant` is `tenant`. */
  placeholder: number | string;
}

export interface SqlReadOptions {
  /** Which dialect the statement is written in. */
  dialect?: string;
  /** Whether to say which placeholder gives each column its value. */
  placeholders?: boolean;
}

interface SqlParser {
  astify(sql: string, options: { database: string }): unknown;
}

interface ParserModule {
  Parser: new () => SqlParser;
}

const POSTGRESQL: Grammar = {
  module: postgresql as ParserModule,
  database: "postgresql",
};

/** The grammars, keyed by the store name a pack declares. */
const DIALECTS: Record<string, Grammar> = {
  postgresql: POSTGRESQL,
  mysql: {
    module: mysql as ParserModule,
    database: "mysql",
    bindsByPosition: true,
  },
  sqlite: {
    module: sqlite as ParserModule,
    database: "sqlite",
    bindsByPosition: true,
    doubleQuotedColumns: true,
    fallback: POSTGRESQL,
  },
  bigquery: { module: bigquery as ParserModule, database: "bigquery" },
};

interface Grammar {
  module: ParserModule;
  database: string;
  /**
   * Whether the dialect writes a bind as a bare `?`, counted by where it
   * appears. The tree does not keep that order, so each `?` is numbered
   * as `$1`, `$2` before parsing, which these grammars also read.
   */
  bindsByPosition?: boolean;
  /**
   * Whether the grammar parses an unqualified `"col"` as a
   * `double_quote_string` node instead of a `column_ref`, as the SQLite
   * grammar does.
   */
  doubleQuotedColumns?: boolean;
  /**
   * A second grammar to try when this dialect's own rejects a statement
   * the engine itself accepts, such as `ON CONFLICT` or a join in
   * parentheses in SQLite.
   */
  fallback?: Grammar;
}

/** Every table a statement touches. Empty when the dialect is unknown or the statement cannot be parsed. */
export function readSqlAccess(
  sql: string,
  options: SqlReadOptions = {},
): SqlAccess[] {
  const grammar = DIALECTS[options.dialect ?? "postgresql"];
  if (grammar === undefined) {
    return [];
  }
  const withPython = pythonBinds(sql);
  const numbered =
    grammar.bindsByPosition === true ? numberedBinds(withPython) : withPython;
  return accessesInSql(numbered, grammar)
    .map(qualified)
    .filter((access): access is SqlAccess => access !== null)
    .map((access) =>
      options.placeholders === true ? access : withoutPlaceholders(access),
    );
}

/** Python DB-API `%s` and `%(name)s` binds in code, outside strings and comments. */
const PYTHON_BIND = /(?<![\w)\]]|%)%(?:\(([A-Za-z_]\w*)\))?s(?![\w$])/g;

function pythonBinds(sql: string): string {
  let count = 0;
  const rewritten = replaceInCode(sql, PYTHON_BIND, (match) => {
    const name = match[1];
    if (name !== undefined) {
      return `:${name}`;
    }
    count += 1;
    return `$${count}`;
  });
  return rewritten === sql ? sql : replaceInCode(rewritten, /%%/g, () => "%");
}

/** Each bare `?` outside a quoted string or a comment, numbered in the order the statement writes them. */
function numberedBinds(sql: string): string {
  let count = 0;
  return sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|-{2}[^\n]*|\/\*[\s\S]*?\*\/|\?/g,
    (token) => {
      if (token !== "?") {
        return token;
      }
      count += 1;
      return `$${count}`;
    },
  );
}

function withoutPlaceholders(access: SqlAccess): SqlAccess {
  const { placeholders: _left, ...rest } = access;
  return rest;
}

/**
 * Tries a grammar across three readings of the statement, and falls back
 * to `grammar.fallback` when all three fail.
 */
function accessesInSql(sql: string, grammar: Grammar): ParsedAccess[] {
  const own = accessesWithGrammar(sql, grammar);
  if (own !== null) {
    return own;
  }
  return grammar.fallback !== undefined
    ? (accessesWithGrammar(sql, grammar.fallback) ?? [])
    : [];
}

/**
 * Tries three readings with one grammar, each only when the one before
 * it fails to parse: first as written, then with the spellings the
 * grammar rejects rewritten, then with a leading `WITH` clause split
 * off so each query is parsed on its own.
 */
function accessesWithGrammar(
  sql: string,
  grammar: Grammar,
): ParsedAccess[] | null {
  const written = parsedAccesses(sql, grammar);
  if (written !== null) {
    return written;
  }
  const readable = rewrittenForGrammar(sql);
  const rewritten = readable === sql ? null : parsedAccesses(readable, grammar);
  return rewritten ?? accessesAroundWith(readable, grammar);
}

/** The accesses in a statement, or null when the grammar rejects it and the caller should try another reading. */
function parsedAccesses(
  sql: string,
  grammar: Grammar,
  defined: Set<string> = new Set(),
): ParsedAccess[] | null {
  let parsed: unknown;
  try {
    parsed = new grammar.module.Parser().astify(sql, {
      database: grammar.database,
    });
  } catch {
    return null;
  }
  const options: ParseOptions = {
    doubleQuotedColumns: grammar.doubleQuotedColumns === true,
  };
  const statements = Array.isArray(parsed) ? parsed : [parsed];
  return statements.flatMap((statement) =>
    accessesIn(statement, defined, EMPTY_SCOPE, options),
  );
}

const QUALIFIER_SEPARATOR = ".";

/** A table name, split from the namespaces written in front of it. */
export interface QualifiedTable {
  table: string;
  /** The namespaces in front of the table, outermost first. */
  qualifier: string[];
}

/**
 * Splits a table name from the namespaces written in front of it.
 * Returns null when the table itself came through as a parameter. A
 * pack that reads a table off a call's argument splits it here too, so
 * the result matches the same table read out of a statement.
 */
export function splitQualifiedTable(name: string): QualifiedTable | null {
  const parts = name.split(QUALIFIER_SEPARATOR);
  const table = parts[parts.length - 1] ?? name;
  if (!isSettled(table)) {
    return null;
  }
  return { table, qualifier: namespacesAround(parts.slice(0, -1)) };
}

/**
 * The namespaces in front of a table, read from the table outward and
 * stopping at the first part that is empty or a parameter. The part
 * next to the table is the one a scope comes from, so reading a project
 * as if it were a dataset would record the access in the wrong place.
 */
function namespacesAround(namespaces: readonly string[]): string[] {
  const found: string[] = [];
  for (let index = namespaces.length - 1; index >= 0; index -= 1) {
    const part = namespaces[index];
    if (part === undefined || !isSettled(part)) {
      break;
    }
    found.unshift(part);
  }
  return found;
}

/** One parsed access, with its table split from its namespaces. Null for a table without a name. */
function qualified(access: ParsedAccess): SqlAccess | null {
  const parts = access.table.split(QUALIFIER_SEPARATOR);
  const table = parts.pop() ?? "";
  return table === ""
    ? null
    : {
        ...access,
        table: isSettled(table) ? table : nameWithHoles(table),
        qualifier: namespacesAround(parts),
      };
}

/**
 * What an unread part of a name is written as in the statement: the
 * label of its hole in hex, or a number when it has none. Every dialect
 * parses that as part of the name, so the rest of the statement still
 * reads, and two holes with one label are one table.
 */
const UNREAD_PART = /__suss_unread_([0-9a-f]*)__/gi;
const UNREAD_PART_START = "__suss_unread_";
const WITHOUT_LABEL = /__suss_unread_n\d+__/g;

function partLabelled(label: string): string {
  return `${UNREAD_PART_START}${Buffer.from(label).toString("hex")}__`;
}

function partWithoutLabel(hole: number): string {
  return `${UNREAD_PART_START}n${hole}__`;
}

/** A name in the boundary-name syntax, written so a statement can contain it. */
const AS_IDENTIFIER: DispatchTable<BoundaryName, string> = {
  literal: (name) => name.value,
  pattern: (name) =>
    name.parts
      .map((part) =>
        part.type === "text" ? part.text : partLabelled(part.label),
      )
      .join(""),
  reference: (name) => partLabelled(name.path.join(".")),
};

/** The table's name with a hole for each part nobody read, or null when that says nothing about it. */
function nameWithHoles(table: string): string | null {
  const labelled = table.replace(UNREAD_PART, (_part, label: string) =>
    patternHole(Buffer.from(label, "hex").toString()),
  );
  const read = labelled.replace(WITHOUT_LABEL, "");
  return read === "" || isParameter(read)
    ? null
    : labelled.replace(WITHOUT_LABEL, patternHole(""));
}

/**
 * Whether a part of a table's name is known. A caller that joins the
 * statement without `sqlFromParts` can still write a hole as `$1`.
 */
function isSettled(part: string): boolean {
  return part !== "" && !part.includes(UNREAD_PART_START) && !isParameter(part);
}

function isParameter(part: string): boolean {
  return /^\$\d+$/.test(part);
}

/**
 * Joins a tagged template's parts into SQL. A query interpolates a value
 * nearly every time, and a parameter is how the statement would pass a
 * value anyway, so a hole becomes `$1`, `$2` and the text parses with the
 * meaning it has at run time.
 *
 * `substitutions` replaces a hole wherever it is, for a caller that
 * knows the hole is a table, such as an interpolated schema object.
 * `settled` replaces a hole only where the statement writes a name, which
 * can have a hole for a part the caller couldn't read, as `{table}` does.
 */
export function sqlFromParts(
  parts: readonly string[],
  substitutions: ReadonlyArray<string | null> = [],
  settled: ReadonlyArray<string | null> = [],
): string {
  let state: ScanState = null;
  let previousWasName = false;
  return parts
    .map((part, index) => {
      if (index === 0) {
        state = stateAfter(state, part);
        return part;
      }
      const before = parts[index - 1] ?? "";
      const hasNextHole = index < parts.length - 1;
      const numbered = state === null && HAND_NUMBERED.test(before);
      const names =
        !numbered &&
        namePosition(state, before, part, previousWasName, hasNextHole);
      const value = numbered ? String(index) : `$${index}`;
      const inHole = names ? nameInHole(settled[index - 1], index) : value;
      previousWasName = names;
      state = stateAfter(state, part);
      return `${substitutions[index - 1] ?? inHole}${part}`;
    })
    .join("");
}

function nameInHole(settled: string | null | undefined, hole: number): string {
  return settled === null || settled === undefined
    ? partWithoutLabel(hole)
    : dispatchByType(AS_IDENTIFIER, parseBoundaryName(settled));
}

/** The source writes the `$` of a parameter itself, as in `WHERE id = $${n}`. */
const HAND_NUMBERED = /(?:^|[^\w$])\$$/;

/**
 * The keywords a table name follows. Postgres code nearly always leaves
 * a table unquoted, so checking for a quote alone would miss most
 * interpolated tables.
 */
const TABLE_KEYWORD = /\b(?:from|join|into|update|table)\s+$/i;

/** Where `[` opens a quoted name. Anywhere else it's an array or an index, and a hole in it is a value. */
const BRACKET_NAME_BEFORE =
  /(?:^|[,.(]\s*|\b(?:select|from|join|into|update|table|set|where|and|or|on|by|as|using|returning|having)\s+)$/i;

/** Whether the statement writes a name, or part of one, where this hole goes. */
function namePosition(
  state: ScanState,
  before: string,
  after: string,
  previousWasName: boolean,
  hasNextHole: boolean,
): boolean {
  if (state === "'" || state === "--" || state === "/*") {
    return false;
  }
  if (state !== null) {
    return true;
  }
  return (
    TABLE_KEYWORD.test(before) ||
    /[\w$]$/.test(before) ||
    /^[\w$]/.test(after) ||
    /[\w$]\.$/.test(before) ||
    (previousWasName && (before === "." || before === "")) ||
    /^\.[A-Za-z_$]/.test(after) ||
    (hasNextHole && after === ".")
  );
}

/** The string, quoted name or comment a hole is in, by what opened it, except `]` for a name in brackets. */
type ScanState = null | "'" | '"' | "`" | "]" | "--" | "/*";

const CLOSED_BY: Record<NonNullable<ScanState>, string> = {
  "'": "'",
  '"': '"',
  "`": "`",
  "]": "]",
  "--": "\n",
  "/*": "*/",
};

/** What is still open after a piece of a template, or null for none. */
function stateAfter(open: ScanState, part: string): ScanState {
  let state = open;
  let index = 0;
  while (index < part.length) {
    if (state === null) {
      state = openedAt(part, index);
      index += state?.length ?? 1;
      continue;
    }

    const end = CLOSED_BY[state];
    if (!part.startsWith(end, index)) {
      index += 1;
      continue;
    }

    // Two quotes in a row are one quote inside the text.
    const doubled = end === state && state !== "]" && part[index + 1] === end;
    state = doubled ? state : null;
    index += doubled ? 2 : end.length;
  }
  return state;
}

function openedAt(part: string, index: number): ScanState {
  const two = part.slice(index, index + 2);
  if (two === "--" || two === "/*") {
    return two;
  }

  const one = part[index];
  if (one === "'" || one === '"' || one === "`") {
    return one;
  }
  return one === "[" && BRACKET_NAME_BEFORE.test(part.slice(0, index))
    ? "]"
    : null;
}

/** A stretch of a statement the grammar reads as text rather than code. */
interface TextRun {
  /** One character past the end of the run. */
  end: number;
  /** Whether it is a comment rather than a literal or a quoted name. */
  comment: boolean;
}

/** What closes a run of text, by what opened it. */
const TEXT_RUNS: ReadonlyArray<{
  open: string;
  close: string;
  comment: boolean;
}> = [
  { open: "--", close: "\n", comment: true },
  { open: "/*", close: "*/", comment: true },
  { open: "'", close: "'", comment: false },
  { open: '"', close: '"', comment: false },
  { open: "`", close: "`", comment: false },
];

/** What opens and closes a Postgres dollar-quoted literal. */
const DOLLAR_TAG = /\$(?:[A-Za-z_]\w*)?\$/y;

/** The run of text that opens at `index`, or null when `index` is in code. */
function textRunAt(sql: string, index: number): TextRun | null {
  DOLLAR_TAG.lastIndex = index;
  const tag = DOLLAR_TAG.exec(sql)?.[0];
  if (tag !== undefined) {
    return { end: closingAt(sql, index + tag.length, tag), comment: false };
  }
  for (const run of TEXT_RUNS) {
    if (sql.startsWith(run.open, index)) {
      const from = index + run.open.length;
      return { end: closingAt(sql, from, run.close), comment: run.comment };
    }
  }
  return null;
}

/** One character past the closer, or the end when nothing closed it. */
function closingAt(sql: string, from: number, close: string): number {
  const at = sql.indexOf(close, from);
  return at === -1 ? sql.length : at + close.length;
}

/**
 * Which characters are code, as opposed to a literal, a quoted name or
 * a comment. The rewrites apply to code only, because rewriting inside
 * text would change the statement's meaning.
 */
function codeMask(sql: string): boolean[] {
  const mask = new Array<boolean>(sql.length).fill(true);
  let index = 0;
  while (index < sql.length) {
    const run = textRunAt(sql, index);
    if (run === null) {
      index += 1;
      continue;
    }
    for (let at = index; at < run.end; at += 1) {
      mask[at] = false;
    }
    index = run.end;
  }
  return mask;
}

/** The statement with every match that starts in code rewritten. */
function replaceInCode(
  sql: string,
  pattern: RegExp,
  rewrite: (match: RegExpMatchArray) => string,
): string {
  const mask = codeMask(sql);
  let rewritten = "";
  let from = 0;
  for (const match of sql.matchAll(pattern)) {
    const at = match.index;
    if (at === undefined || mask[at] === false) {
      continue;
    }
    rewritten += sql.slice(from, at) + rewrite(match);
    from = at + match[0].length;
  }
  return rewritten + sql.slice(from);
}

/** A name a type can go by, quoted or bare. */
const TYPE_WORD = String.raw`(?:"[^"]*"|\w+)`;

/** The optional length or precision after a type, as in `varchar(20)` or `numeric(10, 2)`. */
const TYPE_SIZE = String.raw`(?:\s*\(\s*\d+\s*(?:,\s*\d+\s*)?\))?`;

/** The words after a type name the standard writes as more than one word, as in `double precision`. */
const TYPE_TAIL = String.raw`(?:\s+(?:precision|varying|with(?:out)?\s+time\s+zone))?`;

/** A type a statement can cast to, including a schema-qualified name and array dimensions. */
const CAST_TYPE =
  `${TYPE_WORD}(?:\\s*\\.\\s*${TYPE_WORD})?` +
  `${TYPE_SIZE}${TYPE_TAIL}${TYPE_SIZE}(?:\\s*\\[\\s*\\])*`;

/** A parameter with a cast, such as `$1::text`. */
const PARAMETER_CAST = new RegExp(
  String.raw`(\$\d+)(?:\s*::\s*${CAST_TYPE})+`,
  "gi",
);

/** A row-locking clause on a select, such as `FOR UPDATE SKIP LOCKED`. */
const LOCKING_CLAUSE = new RegExp(
  String.raw`\bfor\s+(?:no\s+key\s+update|key\s+share|update|share)` +
    String.raw`(?:\s+of\s+${TYPE_WORD}(?:\s*,\s*${TYPE_WORD})*)?` +
    String.raw`(?:\s+(?:nowait|skip\s+locked))?`,
  "gi",
);

/** A numbered parameter in a `LIMIT` or `OFFSET` clause, which MySQL and SQLite reject after `?` is numbered. */
const LIMIT_PARAMETER =
  /\blimit\s+(?:\$\d+(?:\s*,\s*(?:\$\d+|\d+))?|\d+\s*,\s*\$\d+)|\boffset\s+\$\d+/gi;

/**
 * The statement with parameter casts, locking clauses and numbered
 * `LIMIT` or `OFFSET` bounds rewritten. The grammar rejects them, and
 * none of them changes which tables or column placeholders are touched.
 */
function rewrittenForGrammar(sql: string): string {
  const uncast = replaceInCode(sql, PARAMETER_CAST, castAwayFrom);
  const unlocked = replaceInCode(uncast, LOCKING_CLAUSE, nothing);
  return replaceInCode(unlocked, LIMIT_PARAMETER, zeroLimit);
}

/** The parameter a cast was written on, without the cast. */
function castAwayFrom(match: RegExpMatchArray): string {
  return match[1] ?? "";
}

/** The `LIMIT` or `OFFSET` clause with each numbered bound replaced by `0`. */
function zeroLimit(match: RegExpMatchArray): string {
  return (match[0] ?? "").replace(/\$\d+/g, "0");
}

/** The replacement for a clause that is removed. */
function nothing(): string {
  return "";
}

/** One query in a `WITH` clause, and its name. */
interface CommonTable {
  name: string;
  body: string;
}

/** A `WITH` clause, split from the statement that comes after it. */
interface SplitWith {
  tables: CommonTable[];
  main: string;
}

/**
 * The accesses in a statement that starts with a `WITH` clause, parsed
 * one query at a time. The grammar accepts the clause only in front of
 * a select, so for an insert, update or delete the separate parts are
 * all that can be parsed. Returns null when there is no `WITH` clause
 * or one of its parts fails to parse, so a fallback grammar can still
 * try the statement whole or split.
 */
function accessesAroundWith(
  sql: string,
  grammar: Grammar,
): ParsedAccess[] | null {
  const split = splitWith(sql);
  if (split === null) {
    return null;
  }
  const names = new Set<string>();
  const inside: ParsedAccess[] = [];
  for (const table of split.tables) {
    // A query in a `WITH` can read from a sibling defined before it, so
    // each name is added after its own query is read.
    const part = parsedAccesses(table.body, grammar, names);
    if (part === null) {
      return null;
    }
    inside.push(...part);
    names.add(table.name);
  }
  if (split.main.trim() === "") {
    return inside;
  }
  const own = parsedAccesses(split.main, grammar, names);
  return own === null ? null : [...own, ...inside];
}

/** The queries in a leading `WITH` clause and the statement after it, or null when there is no such clause or it does not parse. */
function splitWith(sql: string): SplitWith | null {
  const mask = codeMask(sql);
  let index = nextToken(sql, 0);
  if (!wordAt(sql, index, "with")) {
    return null;
  }
  index = pastWord(sql, index, "with");
  if (wordAt(sql, index, "recursive")) {
    index = pastWord(sql, index, "recursive");
  }
  const tables: CommonTable[] = [];
  for (;;) {
    const named = nameAt(sql, index);
    if (named === null) {
      return null;
    }
    index = afterColumnList(sql, mask, nextToken(sql, named.end));
    if (index === -1 || !wordAt(sql, index, "as")) {
      return null;
    }
    index = pastMaterialized(sql, pastWord(sql, index, "as"));
    const end = afterGroup(sql, mask, index);
    if (end === null) {
      return null;
    }
    tables.push({ name: named.name, body: sql.slice(index + 1, end - 1) });
    index = nextToken(sql, end);
    if (sql[index] !== ",") {
      return { tables, main: sql.slice(index) };
    }
    index = nextToken(sql, index + 1);
  }
}

/** The index past a query's optional column list, or -1 when the list is not closed. */
function afterColumnList(sql: string, mask: boolean[], index: number): number {
  if (sql[index] !== "(") {
    return index;
  }
  const end = afterGroup(sql, mask, index);
  return end === null ? -1 : nextToken(sql, end);
}

/** The index past an optional `MATERIALIZED` or `NOT MATERIALIZED`. */
function pastMaterialized(sql: string, index: number): number {
  const past = wordAt(sql, index, "not") ? pastWord(sql, index, "not") : index;
  return wordAt(sql, past, "materialized")
    ? pastWord(sql, past, "materialized")
    : past;
}

/** The index of the next token, past whitespace and comments. */
function nextToken(sql: string, from: number): number {
  let index = from;
  while (index < sql.length) {
    if (/\s/.test(sql[index] ?? "")) {
      index += 1;
      continue;
    }
    const run = textRunAt(sql, index);
    if (run === null || !run.comment) {
      return index;
    }
    index = run.end;
  }
  return index;
}

/** Whether `word` appears at `index` as a whole word, ignoring case. */
function wordAt(sql: string, index: number, word: string): boolean {
  const written = sql.slice(index, index + word.length).toLowerCase();
  return written === word && !/\w/.test(sql[index + word.length] ?? "");
}

/** The index of the next token after `word` at `index`. */
function pastWord(sql: string, index: number, word: string): number {
  return nextToken(sql, index + word.length);
}

/** The name a `WITH` clause gives a query, and where it ends. */
function nameAt(
  sql: string,
  index: number,
): { name: string; end: number } | null {
  if (sql[index] === '"') {
    const close = sql.indexOf('"', index + 1);
    return close === -1
      ? null
      : { name: sql.slice(index + 1, close), end: close + 1 };
  }
  const word = /^\w+/.exec(sql.slice(index))?.[0];
  return word === undefined ? null : { name: word, end: index + word.length };
}

/** One character past the parenthesis group opened at `index`. */
function afterGroup(
  sql: string,
  mask: boolean[],
  index: number,
): number | null {
  if (sql[index] !== "(" || mask[index] === false) {
    return null;
  }
  let depth = 0;
  for (let at = index; at < sql.length; at += 1) {
    if (mask[at] === false) {
      continue;
    }
    if (sql[at] === "(") {
      depth += 1;
      continue;
    }
    if (sql[at] !== ")") {
      continue;
    }
    depth -= 1;
    if (depth === 0) {
      return at + 1;
    }
  }
  return null;
}

interface Node {
  type?: string;
  [key: string]: unknown;
}

/**
 * Tables from enclosing statements that a subquery in an expression can
 * refer to, and where a qualified reference to one of them lands.
 */
interface OuterTable {
  fields: string[];
  selector: string[];
  bound: SqlPlaceholder[];
  written: boolean;
}

interface EnclosingScope {
  /** Outer tables in scope, keyed by table name and alias, innermost winning. */
  tables: ReadonlyMap<string, OuterTable>;
  /** Whether an enclosing statement already puts a source in scope. */
  hasOuterSource: boolean;
}

const EMPTY_SCOPE: EnclosingScope = {
  tables: new Map(),
  hasOuterSource: false,
};

interface ParseOptions {
  readonly doubleQuotedColumns: boolean;
}

const DEFAULT_OPTIONS: ParseOptions = { doubleQuotedColumns: false };

/**
 * `defined` contains every query name from an enclosing `WITH` clause. A
 * read of one of those names is a read of that query, so it is not
 * reported as a table.
 */
function accessesIn(
  statement: unknown,
  defined: Set<string>,
  outer: EnclosingScope = EMPTY_SCOPE,
  options: ParseOptions = DEFAULT_OPTIONS,
): ParsedAccess[] {
  const node = asNode(statement);
  if (node === null) {
    return [];
  }
  // An insert, update or delete can start with a `WITH` as well as a
  // select, so the clause is read before looking at the statement type.
  const clause = commonTables(node, defined, options);
  return [...ownAccesses(node, clause.names, outer, options), ...clause.inside];
}

/** What the statement itself touches, leaving its `WITH` clause aside. */
function ownAccesses(
  node: Node,
  defined: Set<string>,
  outer: EnclosingScope,
  options: ParseOptions,
): ParsedAccess[] {
  if (node.type === "select") {
    // The parser links each branch of a set operation after the first
    // through `_next`, and each branch reads its own tables.
    return [
      ...selectAccesses(node, defined, outer, options),
      ...accessesIn(node._next, defined, outer, options),
    ];
  }
  if (node.type === "insert") {
    return insertAccesses(node, defined, options);
  }
  if (node.type === "update") {
    return updateAccesses(node, defined, options);
  }
  if (node.type === "delete") {
    return deleteAccesses(node, defined, options);
  }
  return [];
}

/**
 * An insert writes one table. Its rows can come from a query instead of
 * a list of values, and that query is read as a separate statement for
 * the tables it reads.
 */
function insertAccesses(
  node: Node,
  defined: Set<string>,
  options: ParseOptions,
): ParsedAccess[] {
  const conflict = conflictClauses(node, options);
  const columnSlots = columnSlotsOf(node.columns);
  const listedColumns = columnSlots.filter(
    (name): name is string => name !== null,
  );
  const sources = sourcesIn(node.table, defined, EMPTY_SCOPE, options);
  const valueNode = asNode(node.values);
  const valueQuery = valueNode === null ? null : subqueryOf(valueNode);
  const fromValues =
    valueQuery !== null
      ? accessesIn(valueQuery, defined, EMPTY_SCOPE, options)
      : subqueriesIn(node.values).flatMap((sub) =>
          accessesIn(sub, defined, EMPTY_SCOPE, options),
        );
  const extraClauses = [
    ...otherClauses(node, INSERT_HANDLED_KEYS),
    ...(valueQuery === null ? [node.values] : []),
    ...conflict.readExpressions,
    ...sources.onClauses,
  ];
  const stated: Stated = {
    fields: [
      ...unqualified(listedColumns),
      ...refsIn(node.returning, options),
      ...conflict.fields,
    ],
    read: [...refsIn(extraClauses, options), ...sources.usingRefs],
    selector: conflict.selector,
    bound: boundInRows(columnSlots, node.values),
  };
  return [
    ...accessesAcross(
      sources,
      firstTable(node.table),
      stated,
      defined,
      EMPTY_SCOPE,
      [
        node.conflict,
        node.on_duplicate_update,
        node.returning,
        ...otherClauses(node, INSERT_HANDLED_KEYS),
        ...sources.onClauses,
      ],
      options,
    ),
    ...fromValues,
  ];
}

/**
 * An update writes its first table and reads the rest. Depending on the
 * grammar, the other tables come in a `FROM` clause or are joined to
 * the table being written.
 */
function updateAccesses(
  node: Node,
  defined: Set<string>,
  options: ParseOptions,
): ParsedAccess[] {
  const sources = sourcesAcross([node.table, node.from], defined, options);
  const readClauses = [
    ...otherClauses(node, UPDATE_HANDLED_KEYS),
    ...setValues(node.set),
    ...sources.onClauses,
  ];
  const stated: Stated = {
    fields: [...setTargets(node.set), ...refsIn(node.returning, options)],
    read: [...refsIn(readClauses, options), ...sources.usingRefs],
    selector: refsIn(node.where, options),
    bound: [...boundInSet(node.set), ...boundInWhere(node.where, options)],
  };
  return accessesAcross(
    sources,
    firstTable(node.table),
    stated,
    defined,
    EMPTY_SCOPE,
    [node.where, node.returning, ...readClauses],
    options,
  );
}

/**
 * A delete writes the table it removes rows from and reads every other
 * table in its `FROM`.
 */
function deleteAccesses(
  node: Node,
  defined: Set<string>,
  options: ParseOptions,
): ParsedAccess[] {
  const written = deletedTable(node);
  const sources = withTable(
    sourcesIn(node.from, defined, EMPTY_SCOPE, options),
    written,
  );
  const readClauses = [
    ...otherClauses(node, DELETE_HANDLED_KEYS),
    ...sources.onClauses,
  ];
  const stated: Stated = {
    fields: refsIn(node.returning, options),
    read: [...refsIn(readClauses, options), ...sources.usingRefs],
    selector: refsIn(node.where, options),
    bound: boundInWhere(node.where, options),
  };
  return accessesAcross(
    sources,
    written,
    stated,
    defined,
    EMPTY_SCOPE,
    [node.where, node.returning, ...readClauses],
    options,
  );
}

/**
 * The fields an `ON CONFLICT` clause uses on the table the insert
 * writes: the columns it matches an existing row by and the columns it
 * sets, with its `WHERE` as the selector. The other grammars write the
 * clause as `ON DUPLICATE KEY UPDATE`, which has no condition.
 */
function conflictClauses(
  node: Node,
  options: ParseOptions,
): Pick<Stated, "fields" | "selector"> & { readExpressions: unknown[] } {
  const conflict = asNode(node.conflict);
  const action = asNode(asNode(conflict?.action)?.expr);
  const duplicate = asNode(node.on_duplicate_update);
  return {
    fields: [
      ...refsIn(conflict?.target, options),
      ...setTargets(action?.set),
      ...setTargets(duplicate?.set),
    ],
    selector: refsIn(action?.where, options),
    readExpressions: [...setValues(action?.set), ...setValues(duplicate?.set)],
  };
}

/** The tables a `WITH` clause reads, and the names it gives its queries. */
interface CommonTables {
  names: Set<string>;
  inside: ParsedAccess[];
}

/**
 * Reads the queries in a `WITH` clause. The tables they read go in
 * `inside`, and each query's name goes in `names` so the rest of the
 * statement does not report it as a table.
 */
function commonTables(
  node: Node,
  outer: Set<string>,
  options: ParseOptions,
): CommonTables {
  const names = new Set(outer);
  const inside: ParsedAccess[] = [];
  for (const entry of Array.isArray(node.with) ? node.with : []) {
    const cte = asNode(entry);
    if (cte === null) {
      continue;
    }
    const name = rawColumnName(cte.name);
    if (name === null) {
      continue;
    }
    // A query in a `WITH` can read from a sibling defined before it, so
    // each name is added after its own query is read.
    inside.push(
      ...accessesIn(statementOf(cte.stmt), names, EMPTY_SCOPE, options),
    );
    names.add(name);
  }
  return { names, inside };
}

/**
 * The table a `DELETE` removes rows from. The BigQuery grammar reads the
 * `FROM` keyword itself as the table and leaves the name in the alias, so
 * in that case the alias is the table.
 */
function deletedTable(node: Node): string | null {
  const first = asNode(Array.isArray(node.table) ? node.table[0] : null);
  const aliased = first === null ? null : stringOf(first.as);
  if (first !== null && stringOf(first.table) === "FROM" && aliased !== null) {
    return aliased;
  }
  return firstTable(node.from) ?? firstTable(node.table);
}

/** The fields a statement refers to, split by role. */
interface Stated {
  /** The fields a select lists, or the target/returned fields a write writes. */
  fields: FieldRef[];
  /** Every other column read anywhere in the statement (JOIN ON/USING, GROUP BY, HAVING, ORDER BY, SET values, etc.). */
  read: FieldRef[];
  /** The fields it picks rows by in `WHERE`. */
  selector: FieldRef[];
  /** The fields given a placeholder's value. */
  bound: BoundRef[];
}

const SELECT_HANDLED_KEYS: ReadonlySet<string> = new Set([
  "with",
  "_next",
  "from",
  "columns",
  "where",
]);

const UPDATE_HANDLED_KEYS: ReadonlySet<string> = new Set([
  "with",
  "_next",
  "table",
  "from",
  "set",
  "where",
  "returning",
]);

const INSERT_HANDLED_KEYS: ReadonlySet<string> = new Set([
  "with",
  "_next",
  "table",
  "columns",
  "values",
  "conflict",
  "on_duplicate_update",
  "returning",
]);

const DELETE_HANDLED_KEYS: ReadonlySet<string> = new Set([
  "with",
  "_next",
  "table",
  "from",
  "where",
  "returning",
]);

/** Every clause on a statement node other than the ones handled separately. */
function otherClauses(node: Node, skip: ReadonlySet<string>): unknown[] {
  const out: unknown[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (!skip.has(key) && value !== null && value !== undefined) {
      out.push(value);
    }
  }
  return out;
}

/** Output aliases declared in a SELECT's projection list (`expr AS alias`). */
function selectAliasesOf(columns: unknown): ReadonlySet<string> {
  const aliases = new Set<string>();
  for (const entry of Array.isArray(columns) ? columns : []) {
    const alias = stringOf(asNode(entry)?.as);
    if (alias !== null) {
      aliases.add(alias);
    }
  }
  return aliases;
}

/** A select reads every table in its `FROM`, every column in every clause, and any subqueries in its expressions. */
function selectAccesses(
  statement: Node,
  names: Set<string>,
  outer: EnclosingScope,
  options: ParseOptions,
): ParsedAccess[] {
  const sources = sourcesIn(statement.from, names, outer, options);
  const aliases = selectAliasesOf(statement.columns);
  const extraClauses = [
    ...otherClauses(statement, SELECT_HANDLED_KEYS),
    ...sources.onClauses,
  ];
  const extraRefs = refsIn(extraClauses, options).filter(
    (ref) => ref.table !== undefined || !aliases.has(ref.field),
  );
  const stated: Stated = {
    fields: refsIn(statement.columns, options),
    read: [...extraRefs, ...sources.usingRefs],
    selector: refsIn(statement.where, options),
    bound: boundInWhere(statement.where, options),
  };
  return accessesAcross(
    sources,
    null,
    stated,
    names,
    outer,
    [statement.columns, statement.where, ...extraClauses],
    options,
  );
}

/**
 * One access per table the statement reads or writes, with each field
 * on the table it is qualified with. An unqualified field goes on the
 * table being written, or else on the only source in scope. When there
 * is more than one source, or an enclosing query puts another table in
 * scope, such a column could come from any of them, so it is left out.
 */
function accessesAcross(
  sources: FromSources,
  written: string | null,
  stated: Stated,
  defined: Set<string>,
  outer: EnclosingScope,
  expressions: readonly unknown[],
  options: ParseOptions,
): ParsedAccess[] {
  const named = [...new Set(sources.tables.values())];
  const only =
    !outer.hasOuterSource && named.length === 1 && !sources.derived
      ? (named[0] ?? null)
      : null;

  const ownByTable = new Map<string, OuterTable>();
  for (const table of named) {
    if (!defined.has(table)) {
      ownByTable.set(table, {
        fields: [],
        selector: [],
        bound: [],
        written: table === written,
      });
    }
  }

  placeRefs(
    stated.fields,
    "fields",
    sources,
    ownByTable,
    outer,
    written ?? only,
  );
  placeRefs(stated.read, "read", sources, ownByTable, outer, only);
  placeRefs(stated.selector, "selector", sources, ownByTable, outer, only);
  placeBound(stated.bound, sources, ownByTable, outer, {
    fields: written ?? only,
    selector: only,
  });

  const childTables = new Map(outer.tables);
  for (const alias of sources.derivedAliases) {
    childTables.delete(alias);
  }
  for (const [name, table] of sources.tables) {
    const target = ownByTable.get(table);
    if (target === undefined) {
      childTables.delete(name);
    } else {
      childTables.set(name, target);
    }
  }
  const childScope: EnclosingScope = {
    tables: childTables,
    hasOuterSource:
      outer.hasOuterSource || sources.tables.size > 0 || sources.derived,
  };
  const inExpressions = subqueriesIn(expressions).flatMap((sub) =>
    accessesIn(sub, defined, childScope, options),
  );

  const own = [...ownByTable.entries()].map(
    ([table, collected]): ParsedAccess => ({
      table,
      qualifier: [],
      kind: collected.written ? "write" : "read",
      fields: collected.fields,
      selector: collected.selector,
      ...(collected.bound.length > 0 ? { placeholders: collected.bound } : {}),
    }),
  );
  return [...own, ...sources.inside, ...inExpressions];
}

function addUnique(list: string[], value: string): void {
  if (!list.includes(value)) {
    list.push(value);
  }
}

/**
 * Resolves a field or selector reference to an own table or, when
 * qualified with a name from an enclosing query, to that outer table.
 */
function targetFor(
  qualifier: string | undefined,
  only: string | null,
  sources: FromSources,
  ownByTable: ReadonlyMap<string, OuterTable>,
  outer: EnclosingScope,
): { target: OuterTable; isOuter: boolean } | null {
  if (qualifier === undefined) {
    const own = only === null ? undefined : ownByTable.get(only);
    return own === undefined ? null : { target: own, isOuter: false };
  }
  if (sources.derivedAliases.has(qualifier)) {
    return null;
  }
  const ownName = sources.tables.get(qualifier);
  if (ownName !== undefined) {
    const own = ownByTable.get(ownName);
    return own === undefined ? null : { target: own, isOuter: false };
  }
  const inherited = outer.tables.get(qualifier);
  return inherited === undefined ? null : { target: inherited, isOuter: true };
}

function placeRefs(
  refs: readonly FieldRef[],
  clause: "fields" | "read" | "selector",
  sources: FromSources,
  ownByTable: ReadonlyMap<string, OuterTable>,
  outer: EnclosingScope,
  only: string | null,
): void {
  for (const ref of refs) {
    const found = targetFor(ref.table, only, sources, ownByTable, outer);
    if (found === null) {
      continue;
    }
    // A read on a table being written (including from a subquery or a
    // SET/ON/USING expression) counts as read (`selector`), not written (`fields`).
    const list =
      clause === "selector" ||
      (clause === "read" && found.target.written) ||
      (found.isOuter && found.target.written)
        ? found.target.selector
        : found.target.fields;
    addUnique(list, ref.field);
  }
}

/**
 * The placeholders one statement gives each table's columns. An
 * unqualified column goes where `placeRefs` puts it for its clause,
 * so a placeholder is never on a column the access does not list.
 */
function placeBound(
  refs: readonly BoundRef[],
  sources: FromSources,
  ownByTable: ReadonlyMap<string, OuterTable>,
  outer: EnclosingScope,
  only: Record<SqlPlaceholder["clause"], string | null>,
): void {
  for (const ref of refs) {
    const found = targetFor(
      ref.table,
      only[ref.clause],
      sources,
      ownByTable,
      outer,
    );
    if (found === null) {
      continue;
    }
    const clause: SqlPlaceholder["clause"] =
      found.isOuter && found.target.written ? "selector" : ref.clause;
    found.target.bound.push({
      field: ref.field,
      clause,
      placeholder: ref.placeholder,
    });
  }
}

/** Everything a `FROM` reads from: tables, and queries written in place of a table. */
interface FromSources {
  /** Each table, keyed by its own name and by its alias. */
  tables: Map<string, string>;
  /** Aliases given to queries written in place of a table. */
  derivedAliases: Set<string>;
  /** Join conditions on `FROM` entries, which can contain subqueries of their own. */
  onClauses: unknown[];
  /** Column references named in `JOIN ... USING (...)` clauses. */
  usingRefs: FieldRef[];
  /** What a query written in place of a table reads. */
  inside: ParsedAccess[];
  /**
   * Whether the `FROM` reads from a query written in place of a table.
   * An unqualified column could come from that query, so it cannot be
   * placed on a table.
   */
  derived: boolean;
}

/**
 * The tables in a `FROM`, keyed by their own name and by their alias
 * when there is one. A query written in place of a table is read for
 * its own tables instead.
 */
function sourcesIn(
  from: unknown,
  defined: Set<string>,
  outer: EnclosingScope,
  options: ParseOptions = DEFAULT_OPTIONS,
): FromSources {
  const tables = new Map<string, string>();
  const derivedAliases = new Set<string>();
  const onClauses: unknown[] = [];
  const usingRefs: FieldRef[] = [];
  const inside: ParsedAccess[] = [];
  const seenTables: string[] = [];
  let derived = false;
  for (const node of entriesOf(from, onClauses)) {
    if (node.on !== undefined) {
      onClauses.push(node.on);
    }
    const priorTables = [...seenTables];
    const priorDerived = derived;
    const table = stringOf(node.table);
    const alias = stringOf(node.as);
    if (table === null) {
      // The alias refers to the query's own columns, so it is left out
      // of `tables`.
      if (alias !== null) {
        derivedAliases.add(alias);
      }
      const query = statementOf(node.expr);
      derived = derived || query !== null;
      inside.push(...accessesIn(query, defined, outer, options));
      if (
        Array.isArray(node.using) &&
        !priorDerived &&
        priorTables.length === 1
      ) {
        for (const entry of node.using) {
          const field = columnName(entry);
          if (field !== null) {
            usingRefs.push({ table: priorTables[0], field });
          }
        }
      }
      continue;
    }
    tables.set(table, table);
    if (alias !== null) {
      tables.set(alias, table);
    }
    if (!seenTables.includes(table)) {
      seenTables.push(table);
    }
    if (Array.isArray(node.using)) {
      for (const entry of node.using) {
        const field = columnName(entry);
        if (field === null) {
          continue;
        }
        usingRefs.push({ table: alias ?? table, field });
        if (!priorDerived && priorTables.length === 1) {
          usingRefs.push({ table: priorTables[0], field });
        }
      }
    }
  }
  return { tables, derivedAliases, onClauses, usingRefs, inside, derived };
}

/**
 * The entries of a `FROM`, with each join in parentheses replaced by the
 * entries in it, as in `a LEFT JOIN (b JOIN c ON ..) ON ..`.
 */
function entriesOf(from: unknown, outerOn?: unknown[]): Node[] {
  if (Array.isArray(from)) {
    return from.flatMap((entry) => entriesOf(entry, outerOn));
  }
  const node = asNode(from);
  if (node === null) {
    return [];
  }
  const joined = joinInParentheses(node);
  if (joined === null) {
    return [node];
  }
  if (outerOn !== undefined && node.on !== undefined) {
    outerOn.push(node.on);
  }
  return entriesOf([...joined, node.joins], outerOn);
}

/** The entries of a join in parentheses, which the Postgres grammar puts one level deeper than MySQL's. */
function joinInParentheses({ expr }: Node): unknown[] | null {
  const listed = asNode(expr)?.type === "tables" ? asNode(expr)?.expr : expr;
  return Array.isArray(listed) ? listed : null;
}

/**
 * The statement inside a node, past the `ast` wrapper one grammar puts
 * around it. A query written in place of a table and a query in a
 * `WITH` clause can each come with or without the wrapper.
 */
function statementOf(value: unknown): unknown {
  const node = asNode(value);
  if (node === null) {
    return null;
  }
  return node.ast ?? node;
}

/** The sources from several clauses of one statement, merged. */
function sourcesAcross(
  clauses: readonly unknown[],
  defined: Set<string>,
  options: ParseOptions,
): FromSources {
  const tables = new Map<string, string>();
  const derivedAliases = new Set<string>();
  const onClauses: unknown[] = [];
  const usingRefs: FieldRef[] = [];
  const inside: ParsedAccess[] = [];
  let derived = false;
  for (const clause of clauses) {
    const found = sourcesIn(clause, defined, EMPTY_SCOPE, options);
    for (const [name, table] of found.tables) {
      tables.set(name, table);
    }
    for (const alias of found.derivedAliases) {
      derivedAliases.add(alias);
    }
    onClauses.push(...found.onClauses);
    usingRefs.push(...found.usingRefs);
    inside.push(...found.inside);
    derived = derived || found.derived;
  }
  return { tables, derivedAliases, onClauses, usingRefs, inside, derived };
}

/**
 * Adds the written table to the sources when it is missing. One grammar
 * leaves a delete's table out of the `FROM` it parses, so the table is
 * put first.
 */
function withTable(sources: FromSources, table: string | null): FromSources {
  if (table === null || sources.tables.has(table)) {
    return sources;
  }
  return { ...sources, tables: new Map([[table, table], ...sources.tables]) };
}

function firstTable(value: unknown): string | null {
  return (
    [...sourcesIn(value, new Set(), EMPTY_SCOPE).tables.values()][0] ?? null
  );
}

/** The select inside a subquery node, with or without the `ast` wrapper. */
function subqueryOf(node: Node): Node | null {
  if (node.type === "select") {
    return node;
  }
  const inner = asNode(node.ast);
  return inner?.type === "select" ? inner : null;
}

/**
 * Top-level subqueries written inside an expression (`WHERE`, `SELECT`,
 * `EXISTS`, `SET`), stopping at each subquery so its own walk handles
 * anything nested inside it.
 */
function subqueriesIn(value: unknown): Node[] {
  const found: Node[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const record = asNode(node);
    if (record === null) {
      return;
    }
    const sub = subqueryOf(record);
    if (sub !== null) {
      found.push(sub);
      return;
    }
    for (const entry of Object.values(record)) {
      walk(entry);
    }
  };
  walk(value);
  return found;
}

interface FieldRef {
  table: string | undefined;
  field: string;
}

/** A column reference node, including an unqualified `"col"` where the grammar misreads it as a string. */
function columnRefOf(record: Node, options: ParseOptions): FieldRef | null {
  if (record.type === "column_ref") {
    const field = columnName(record.column);
    return field === null
      ? null
      : { table: stringOf(record.table) ?? undefined, field };
  }
  if (options.doubleQuotedColumns && record.type === "double_quote_string") {
    const field = columnName(record.value);
    return field === null ? null : { table: undefined, field };
  }
  return null;
}

/** Every field an expression refers to, stopping before any subquery. */
function refsIn(
  value: unknown,
  options: ParseOptions = DEFAULT_OPTIONS,
): FieldRef[] {
  const found: FieldRef[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const element of node) {
        walk(element);
      }
      return;
    }
    const record = asNode(node);
    if (record === null || subqueryOf(record) !== null) {
      return;
    }
    const ref = columnRefOf(record, options);
    if (ref !== null) {
      found.push(ref);
      return;
    }
    if (comparesColumn(record, options)) {
      walk(record.left);
      walk(withoutQuotedText(record.right));
      return;
    }
    for (const entry of Object.values(record)) {
      walk(entry);
    }
  };
  walk(value);
  return found;
}

/** Whether the node has a column on its left, such as `status = "open"` or `status IN ("open")`. */
function comparesColumn(record: Node, options: ParseOptions): boolean {
  const left = record.type === "binary_expr" ? asNode(record.left) : null;
  return left !== null && columnRefOf(left, options) !== null;
}

/**
 * What a column is compared with, minus any `"open"` in it. SQLite takes
 * that for a text when the table has no such column, so reading it as a
 * column would report one that doesn't exist.
 */
function withoutQuotedText(right: unknown): unknown {
  const node = asNode(right);
  const values = node?.type === "expr_list" ? node.value : [right];
  return Array.isArray(values)
    ? values.filter((value) => asNode(value)?.type !== "double_quote_string")
    : right;
}

/** A column given a placeholder's value, before it is put on a table. */
interface BoundRef extends FieldRef {
  clause: SqlPlaceholder["clause"];
  placeholder: number | string;
}

/**
 * The placeholder a node is, or null for anything else. The grammars
 * parse `$1` as a variable and `:tenant` as a parameter. A bare `?` is
 * counted by where it appears in the text, which the tree does not keep
 * in a form this reads, so it is left out.
 */
function placeholderOf(value: unknown): number | string | null {
  const node = asNode(value);
  if (node?.type === "var" && node.prefix === "$") {
    return typeof node.name === "number" ? node.name : null;
  }
  return node?.type === "param" ? stringOf(node.value) : null;
}

/** Each `column = placeholder` comparison in a condition, stopping before any subquery. */
function boundInWhere(
  value: unknown,
  options: ParseOptions = DEFAULT_OPTIONS,
): BoundRef[] {
  const found: BoundRef[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const record = asNode(node);
    if (record === null || subqueryOf(record) !== null) {
      return;
    }
    if (record.type === "binary_expr" && record.operator === "=") {
      const pair =
        columnAndPlaceholder(record.left, record.right, options) ??
        columnAndPlaceholder(record.right, record.left, options);
      if (pair !== null) {
        found.push({ ...pair, clause: "selector" });
        return;
      }
    }
    for (const entry of Object.values(record)) {
      walk(entry);
    }
  };
  walk(value);
  return found;
}

function columnAndPlaceholder(
  column: unknown,
  placeholder: unknown,
  options: ParseOptions,
): Omit<BoundRef, "clause"> | null {
  const node = asNode(column);
  const ref = node === null ? null : columnRefOf(node, options);
  const given = placeholderOf(placeholder);
  if (ref === null || given === null) {
    return null;
  }
  return { ...ref, placeholder: given };
}

/** Each assignment in a `SET` whose value is a placeholder. */
function boundInSet(value: unknown): BoundRef[] {
  const found: BoundRef[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    const node = asNode(entry);
    const field = node === null ? null : columnName(node.column);
    const given = placeholderOf(node?.value);
    if (node !== null && field !== null && given !== null) {
      const table = stringOf(node.table) ?? undefined;
      found.push({ table, field, clause: "fields", placeholder: given });
    }
  }
  return found;
}

/** Each listed column of an insert, against its place in every row of `VALUES`. */
function boundInRows(
  columns: ReadonlyArray<string | null>,
  values: unknown,
): BoundRef[] {
  const rows = asNode(values)?.values;
  const found: BoundRef[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const items = asNode(row)?.value;
    columns.forEach((field, at) => {
      if (field === null) {
        return;
      }
      const given = placeholderOf(Array.isArray(items) ? items[at] : null);
      if (given !== null) {
        found.push({
          table: undefined,
          field,
          clause: "fields",
          placeholder: given,
        });
      }
    });
  }
  return found;
}

/** Fields written without a table. */
function unqualified(names: readonly string[]): FieldRef[] {
  return names.map((field) => ({ table: undefined, field }));
}

/**
 * The field each assignment in a `SET` writes, with its table when the
 * statement qualifies it. One grammar parses an assignment as a column
 * reference with the value attached, and another as a plain column next
 * to its table. Both put `column` and `table` on the entry.
 */
function setTargets(value: unknown): FieldRef[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const found: FieldRef[] = [];
  for (const entry of value) {
    const node = asNode(entry);
    const field = node === null ? null : columnName(node.column);
    if (node !== null && field !== null) {
      found.push({ table: stringOf(node.table) ?? undefined, field });
    }
  }
  return found;
}

/** The value expressions assigned in a `SET` clause (the right-hand sides, which are read). */
function setValues(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const found: unknown[] = [];
  for (const entry of value) {
    const rhs = asNode(entry)?.value;
    if (rhs !== undefined && rhs !== null) {
      found.push(rhs);
    }
  }
  return found;
}

/** Columns an insert lists, with null where a part of the name is unread so value indices stay aligned. */
function columnSlotsOf(value: unknown): Array<string | null> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((entry) => columnName(entry));
}

/** A column's raw name, bare or wrapped in a parser value node. */
function rawColumnName(value: unknown): string | null {
  const direct = stringOf(value);
  if (direct !== null) {
    return direct;
  }
  const node = asNode(value);
  if (node === null) {
    return null;
  }
  const own = stringOf(node.value);
  if (own !== null) {
    return own;
  }
  return node.expr === undefined ? null : rawColumnName(node.expr);
}

/** A column name, or null when a part of it is unread. */
function columnName(value: unknown): string | null {
  const name = rawColumnName(value);
  return name === null || name.includes(UNREAD_PART_START) ? null : name;
}

function stringOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNode(value: unknown): Node | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Node)
    : null;
}
