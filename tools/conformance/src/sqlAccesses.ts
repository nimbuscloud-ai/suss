/**
 * What a program did to its tables, from the SQL it sent.
 *
 * A recording script hands over the statements in the order they went
 * out, taken from the library's own log or from a stand-in for the
 * driver. A transaction decides whether a write stays, so BEGIN, COMMIT,
 * ROLLBACK and the savepoint statements have to be among them. Bound
 * values can be `?`, `$1`, `%s`, `%(name)s` or `:name`.
 *
 * A statement this can't read stops the recording, because leaving it
 * out would make the program look as if it did less than it did.
 */

import nodeSqlParser from "node-sql-parser";

import { sortedSet } from "./rows.js";

export interface SqlAccess {
  readonly table: string;
  readonly access: "read" | "write";
  /** The columns a write sets or a read asks for. Empty for `*` and for a DELETE. */
  readonly columns: string[];
  /** The columns the WHERE clause tests. */
  readonly filters: string[];
  /** Whether the write is still there at the end. Always true for a read. */
  readonly stays: boolean;
}

type Access = Omit<SqlAccess, "stays">;

type Node = Readonly<Record<string, unknown>>;

const parser = new nodeSqlParser.Parser();

const QUOTED = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`/;
const BOUND_VALUE = /%\(\w+\)s|%s|\$\d+|\?\d*|(?<!:):\w+/;
const QUOTED_OR_BOUND = new RegExp(
  `(${QUOTED.source})|${BOUND_VALUE.source}`,
  "g",
);

/**
 * The statement in a spelling the parser reads. It doesn't take a bound
 * value everywhere, and takes a number wherever one can be. It reads
 * `"slug"` without a table as text, and always reads backticks as a name.
 */
function forParser(sql: string): string {
  return sql.replace(QUOTED_OR_BOUND, (_, quoted: string | undefined) => {
    if (quoted === undefined) {
      return "1";
    }

    return quoted.startsWith('"') ? `\`${quoted.slice(1, -1)}\`` : quoted;
  });
}

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null;
}

function nodesOf(value: unknown): Node[] {
  return Array.isArray(value) ? value.filter(isNode) : [];
}

interface ColumnRef {
  readonly table: string | null;
  readonly column: string;
}

function columnRefsIn(value: unknown): ColumnRef[] {
  if (Array.isArray(value)) {
    return value.flatMap(columnRefsIn);
  }

  if (!isNode(value)) {
    return [];
  }

  if (value.type === "column_ref" && typeof value.column === "string") {
    return [
      {
        table: typeof value.table === "string" ? value.table : null,
        column: value.column,
      },
    ];
  }

  return Object.values(value).flatMap(columnRefsIn);
}

interface TableRef {
  readonly table: string;
  /** What the statement calls it, which is its alias when it has one. */
  readonly calledAs: string;
}

function tableRefs(value: unknown, sql: string): TableRef[] {
  return nodesOf(value).map((node) => {
    if (typeof node.table !== "string") {
      throw new Error(`This reads from something that isn't a table: ${sql}`);
    }

    return {
      table: node.table,
      calledAs: typeof node.as === "string" ? node.as : node.table,
    };
  });
}

/** The columns that belong to one table. A column without a table can only be told apart when there is one table. */
function columnsOf(
  refs: readonly ColumnRef[],
  table: TableRef,
  tables: readonly TableRef[],
  sql: string,
): string[] {
  const own = refs.filter((ref) => {
    if (ref.table === null && tables.length > 1) {
      throw new Error(`${ref.column} doesn't say which table it is in: ${sql}`);
    }

    return ref.table === null || ref.table === table.calledAs;
  });
  return sortedSet(own.map((ref) => ref.column).filter((name) => name !== "*"));
}

function writeOf(ast: Node, columns: readonly string[], sql: string): Access[] {
  const tables = tableRefs(ast.table ?? ast.from, sql);
  return tables.map((table) => ({
    table: table.table,
    access: "write",
    columns: sortedSet(columns),
    filters: columnsOf(columnRefsIn(ast.where), table, tables, sql),
  }));
}

function namesIn(columns: unknown): string[] {
  return Array.isArray(columns)
    ? columns.filter((name) => typeof name === "string")
    : [];
}

/**
 * The columns an INSERT gives a value. A library that lists every column
 * writes NULL for the ones the program didn't set, such as the id.
 */
function columnsFilled(ast: Node): string[] {
  const rows = isNode(ast.values)
    ? nodesOf(ast.values.values).map((row) => nodesOf(row.value))
    : [];
  return namesIn(ast.columns).filter(
    (_, place) =>
      rows.length === 0 || rows.some((row) => row[place]?.type !== "null"),
  );
}

/** The accesses of one parsed statement, by the parser's name for its kind. */
const ACCESSES_OF: Record<string, (ast: Node, sql: string) => Access[]> = {
  insert: (ast, sql) => writeOf(ast, columnsFilled(ast), sql),
  replace: (ast, sql) => writeOf(ast, columnsFilled(ast), sql),
  update: (ast, sql) =>
    writeOf(ast, namesIn(nodesOf(ast.set).map((one) => one.column)), sql),
  delete: (ast, sql) => writeOf(ast, [], sql),
  select: (ast, sql) => {
    const tables = tableRefs(ast.from, sql);
    return tables.map((table) => ({
      table: table.table,
      access: "read",
      columns: columnsOf(columnRefsIn(ast.columns), table, tables, sql),
      filters: columnsOf(columnRefsIn(ast.where), table, tables, sql),
    }));
  },
};

function accessesIn(sql: string): Access[] {
  const { ast } = parser.parse(forParser(sql), {
    database: "sqlite",
  });
  return nodesOf(Array.isArray(ast) ? ast : [ast]).flatMap((one) => {
    const read = ACCESSES_OF[String(one.type)];
    if (read === undefined) {
      throw new Error(`No rule for this kind of statement: ${sql}`);
    }

    return read(one, sql);
  });
}

/** One open transaction or savepoint, and what was written since it began. */
interface Level {
  readonly savepoint: string | null;
  readonly written: Array<{ stays: boolean }>;
}

/** The transactions that are open while the statements are read. */
class Transactions {
  private readonly levels: Level[] = [];

  wrote(access: { stays: boolean }): void {
    this.levels.at(-1)?.written.push(access);
  }

  begin(savepoint: string | null): void {
    this.levels.push({ savepoint, written: [] });
  }

  commit(): void {
    this.levels.length = 0;
  }

  rollback(): void {
    this.undoFrom(0);
    this.levels.length = 0;
  }

  /** Its writes now depend on the transaction around it. */
  release(savepoint: string): void {
    const place = this.placeOf(savepoint);
    const released = this.levels.splice(place);
    const outer = this.levels.at(-1);
    outer?.written.push(...released.flatMap((level) => level.written));
  }

  /** The savepoint itself stays open. */
  rollbackTo(savepoint: string): void {
    const place = this.placeOf(savepoint);
    this.undoFrom(place);
    this.levels.length = place;
    this.begin(savepoint);
  }

  private undoFrom(place: number): void {
    for (const level of this.levels.slice(place)) {
      for (const access of level.written) {
        access.stays = false;
      }
    }
  }

  private placeOf(savepoint: string): number {
    const place = this.levels
      .map((level) => level.savepoint)
      .lastIndexOf(savepoint);
    if (place === -1) {
      throw new Error(`No savepoint ${savepoint} is open.`);
    }

    return place;
  }
}

const NAME = `["\`]?(\\w+)["\`]?`;

/** In this order, because a ROLLBACK TO is also a ROLLBACK. */
const TRANSACTION_STATEMENTS: ReadonlyArray<
  [RegExp, (open: Transactions, name: string) => void]
> = [
  [/^(?:begin|start transaction)\b/i, (open) => open.begin(null)],
  [/^(?:commit|end)\b/i, (open) => open.commit()],
  [new RegExp(`^savepoint\\s+${NAME}`, "i"), (open, name) => open.begin(name)],
  [
    new RegExp(`^release\\s+(?:savepoint\\s+)?${NAME}`, "i"),
    (open, name) => open.release(name),
  ],
  [
    new RegExp(
      `^rollback\\s+(?:transaction\\s+)?to\\s+(?:savepoint\\s+)?${NAME}`,
      "i",
    ),
    (open, name) => open.rollbackTo(name),
  ],
  [/^rollback\b/i, (open) => open.rollback()],
];

/** Every table access of the statements, in their order. */
export function sqlAccesses(statements: readonly string[]): SqlAccess[] {
  const open = new Transactions();
  const accesses: Array<Access & { stays: boolean }> = [];
  for (const statement of statements) {
    const sql = statement.trim();
    const transaction = TRANSACTION_STATEMENTS.flatMap(([pattern, apply]) => {
      const match = pattern.exec(sql);
      return match === null ? [] : [() => apply(open, match[1] ?? "")];
    }).at(0);
    if (transaction !== undefined) {
      transaction();
      continue;
    }

    for (const one of accessesIn(sql)) {
      const access = { ...one, stays: true };
      accesses.push(access);
      if (access.access === "write") {
        open.wrote(access);
      }
    }
  }
  return accesses;
}
